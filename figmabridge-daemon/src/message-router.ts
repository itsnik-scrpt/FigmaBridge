/**
 * MessageRouter: tracks connected plugin/engine clients and routes
 * BridgeMessages between them per the FigmaBridge protocol.
 * ------------------------------------------------------------------------
 * Routing rules:
 *  - HELLO            -> reply ACK to the sender; classify client as
 *                        PLUGIN or ENGINE based on clientType.
 *  - PING             -> reply PONG to the sender.
 *  - FULL_SYNC (plugin) -> store as latest state, broadcast to all engines.
 *  - PATCH (plugin)     -> broadcast to all engines.
 *  - ASSET (plugin)     -> hand off to AssetCache for storage (and
 *                          optional WebP conversion), then forward an
 *                          updated ASSET message (with localPath set, and
 *                          dataBase64 stripped) to all engines.
 *
 * Backpressure: before sending to any client, if the underlying socket's
 * `bufferedAmount` exceeds 8MB, the client is dropped (closed) and an
 * error is logged instead of letting the send queue grow unbounded.
 *
 * This class is transport-agnostic: it depends only on a minimal
 * `RoutableSocket` interface so it can be unit tested without a real
 * `ws.WebSocket`, and is driven by the `BridgeDaemonServer`.
 */

import { EventEmitter } from "events";
import * as path from "path";

import type {
  AckMessage,
  AssetMessage,
  BridgeClientType,
  BridgeMessage,
  FullSyncMessage,
  HelloMessage,
  PatchMessage,
  PongMessage,
} from "./vendor/ir";
import { createMessageId, serializeMessage } from "./vendor/ir";
import { AssetCache } from "./asset-cache";
import { Logger, logger as defaultLogger } from "./logger";

const BACKPRESSURE_LIMIT_BYTES = 8 * 1024 * 1024;

/** Minimal socket surface the router needs; satisfied by ws.WebSocket. */
export interface RoutableSocket {
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface ClientHandle {
  id: string;
  socket: RoutableSocket;
  clientType: BridgeClientType | null;
  clientName: string | null;
}

export interface MessageRouterEvents {
  /** Emitted whenever a plugin FULL_SYNC has been received, before broadcasting. */
  fullSyncReceived: (documentId: string, message: FullSyncMessage) => void;
  /** Emitted whenever a plugin PATCH has been received, before broadcasting. */
  patchReceived: (message: PatchMessage) => void;
  /** Emitted after an asset has been stored and the outgoing ASSET message prepared. */
  assetStored: (message: AssetMessage) => void;
  clientRegistered: (client: ClientHandle) => void;
  clientRemoved: (clientId: string) => void;
  error: (err: Error, context?: Record<string, unknown>) => void;
}

export declare interface MessageRouter {
  on<K extends keyof MessageRouterEvents>(event: K, listener: MessageRouterEvents[K]): this;
  emit<K extends keyof MessageRouterEvents>(
    event: K,
    ...args: Parameters<MessageRouterEvents[K]>
  ): boolean;
}

export class MessageRouter extends EventEmitter {
  private readonly clients: Map<string, ClientHandle> = new Map();
  private readonly log: Logger;
  private latestFullSync: FullSyncMessage | null = null;

  constructor(
    private readonly assetCache: AssetCache,
    log: Logger = defaultLogger
  ) {
    super();
    this.log = log.child("router");
  }

  /** Registers a newly connected socket before its HELLO handshake completes. */
  registerClient(id: string, socket: RoutableSocket): ClientHandle {
    const handle: ClientHandle = { id, socket, clientType: null, clientName: null };
    this.clients.set(id, handle);
    this.emit("clientRegistered", handle);
    return handle;
  }

  removeClient(id: string): void {
    if (this.clients.delete(id)) {
      this.emit("clientRemoved", id);
    }
  }

  getClient(id: string): ClientHandle | undefined {
    return this.clients.get(id);
  }

  listClients(): ClientHandle[] {
    return Array.from(this.clients.values());
  }

  listEngineClients(): ClientHandle[] {
    return this.listClients().filter((c) => c.clientType === "ENGINE");
  }

  listPluginClients(): ClientHandle[] {
    return this.listClients().filter((c) => c.clientType === "PLUGIN");
  }

  /** The most recent FULL_SYNC message received from any plugin, if any. */
  getLatestFullSync(): FullSyncMessage | null {
    return this.latestFullSync;
  }

  /**
   * Handles an inbound BridgeMessage from `clientId`, performing routing,
   * classification, and reply generation as appropriate. Asynchronous
   * because ASSET messages may require cache writes and optional WebP
   * conversion.
   */
  async handleMessage(clientId: string, message: BridgeMessage): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) {
      this.log.warn("received message for unknown client", { clientId, type: message.type });
      return;
    }

    switch (message.type) {
      case "HELLO":
        this.handleHello(client, message);
        return;
      case "PING":
        this.handlePing(client);
        return;
      case "FULL_SYNC":
        this.handleFullSync(client, message);
        return;
      case "PATCH":
        this.handlePatch(client, message);
        return;
      case "ASSET":
        await this.handleAsset(client, message);
        return;
      case "ACK":
      case "PONG":
        // Informational only; no routing action required.
        return;
      default: {
        const exhaustive: never = message;
        this.log.warn("unhandled message type", { message: exhaustive });
      }
    }
  }

  private handleHello(client: ClientHandle, message: HelloMessage): void {
    client.clientType = message.clientType;
    client.clientName = message.clientName;
    this.log.info("client identified", {
      clientId: client.id,
      clientType: message.clientType,
      clientName: message.clientName,
    });

    const ack: AckMessage = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "ACK",
      messageId: message.id,
      ok: true,
    };
    this.sendTo(client, ack);

    // A newly connected engine should immediately receive the latest
    // known state, if any, so it doesn't have to wait for the next
    // plugin-originated change.
    if (message.clientType === "ENGINE" && this.latestFullSync) {
      this.sendTo(client, this.latestFullSync);
    }
  }

  private handlePing(client: ClientHandle): void {
    const pong: PongMessage = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "PONG",
    };
    this.sendTo(client, pong);
  }

  private handleFullSync(client: ClientHandle, message: FullSyncMessage): void {
    if (client.clientType !== "PLUGIN") {
      this.log.warn("ignoring FULL_SYNC from non-plugin client", { clientId: client.id });
      return;
    }
    this.latestFullSync = message;
    this.emit("fullSyncReceived", message.document.documentId, message);
    this.broadcastToEngines(message);
  }

  private handlePatch(client: ClientHandle, message: PatchMessage): void {
    if (client.clientType !== "PLUGIN") {
      this.log.warn("ignoring PATCH from non-plugin client", { clientId: client.id });
      return;
    }
    this.emit("patchReceived", message);
    this.broadcastToEngines(message);
  }

  private async handleAsset(client: ClientHandle, message: AssetMessage): Promise<void> {
    if (client.clientType !== "PLUGIN") {
      this.log.warn("ignoring ASSET from non-plugin client", { clientId: client.id });
      return;
    }

    try {
      let data: Buffer;
      if (message.dataBase64) {
        data = Buffer.from(message.dataBase64, "base64");
      } else if (message.asset.url) {
        data = await this.assetCache.download(message.asset.url);
      } else {
        throw new Error("ASSET message has neither dataBase64 nor url");
      }

      if (message.asset.type === "PNG") {
        data = await this.assetCache.convertToWebP(data);
      }

      const record = await this.assetCache.store(message.asset.hash, data, message.asset.type);

      const outgoing: AssetMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "ASSET",
        asset: {
          ...message.asset,
          localPath: path.resolve(record.filePath),
          mimeType: record.mimeType,
        },
      };

      this.emit("assetStored", outgoing);
      this.broadcastToEngines(outgoing);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.log.error("failed to process ASSET message", {
        clientId: client.id,
        hash: message.asset.hash,
        error: error.message,
      });
      this.emit("error", error, { clientId: client.id, hash: message.asset.hash });

      const ack: AckMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "ACK",
        messageId: message.id,
        ok: false,
        error: error.message,
      };
      this.sendTo(client, ack);
    }
  }

  broadcastToEngines(message: BridgeMessage): void {
    for (const client of this.listEngineClients()) {
      this.sendTo(client, message);
    }
  }

  /**
   * Sends `message` to `client`, enforcing backpressure: if the socket
   * already has more than 8MB buffered, the client is considered
   * unresponsive and is dropped (closed with code 1008) rather than
   * allowing the send queue to grow unbounded.
   */
  sendTo(client: ClientHandle, message: BridgeMessage): void {
    if (client.socket.bufferedAmount > BACKPRESSURE_LIMIT_BYTES) {
      const error = new Error(
        `client '${client.id}' exceeded backpressure limit (${client.socket.bufferedAmount} bytes buffered); dropping connection`
      );
      this.log.error(error.message, { clientId: client.id });
      this.emit("error", error, { clientId: client.id });
      try {
        client.socket.close(1008, "backpressure limit exceeded");
      } catch (closeErr) {
        this.log.warn("error while closing backpressured client", {
          clientId: client.id,
          error: String(closeErr),
        });
      }
      this.removeClient(client.id);
      return;
    }

    try {
      client.socket.send(serializeMessage(message));
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.log.error("failed to send message to client", { clientId: client.id, error: error.message });
      this.emit("error", error, { clientId: client.id });
    }
  }
}
