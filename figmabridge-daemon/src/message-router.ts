/**
 * MessageRouter: tracks connected plugin/engine clients and routes
 * BridgeMessages between them per the FigmaBridge protocol.
 * ------------------------------------------------------------------------
 * Routing rules:
 *  - HELLO            -> reply ACK to the sender; classify client as
 *                        PLUGIN or ENGINE based on clientType. An engine
 *                        then receives the current document as a FULL_SYNC,
 *                        followed by an ASSET for each of its cached assets
 *                        (re-sending HELLO is how an engine asks to resync).
 *  - PING             -> reply PONG to the sender.
 *  - FULL_SYNC (plugin) -> becomes the new baseline for its documentId.
 *                          Engines that already hold the previous baseline
 *                          receive only a PATCH with the difference (nothing
 *                          at all if the document is unchanged); engines
 *                          that do not receive the FULL_SYNC itself.
 *  - PATCH (plugin)     -> applied to the baseline, then relayed to engines
 *                          holding that baseline. A PATCH that does not
 *                          apply is rejected with ACK {ok:false}.
 *  - ASSET (plugin)     -> verified against its SHA-256, stored in the
 *                          AssetCache (optionally re-encoded as WebP), then
 *                          forwarded to all engines with localPath set and
 *                          dataBase64 stripped.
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
import { PatchEngine } from "./patch-engine";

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
  /**
   * documentIds for which this client holds the daemon's current baseline
   * (it was sent a FULL_SYNC and every PATCH since). Only meaningful for
   * engines.
   */
  syncedDocuments: Set<string>;
}

export interface MessageRouterOptions {
  /** Baseline store shared with the rest of the daemon. A private one is created when omitted. */
  patchEngine?: PatchEngine;
  /** Re-encode PNG/JPEG assets as WebP before caching and forwarding. Defaults to false. */
  enableWebpConversion?: boolean;
  /** WebP quality (1-100) used when conversion is enabled. Defaults to 85. */
  webpQuality?: number;
}

export interface MessageRouterEvents {
  /** Emitted whenever a plugin FULL_SYNC has been accepted as the new baseline, before engines are updated. */
  fullSyncReceived: (documentId: string, message: FullSyncMessage) => void;
  /** Emitted whenever a plugin PATCH has been applied to the baseline, before it is relayed. */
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
  private readonly patchEngine: PatchEngine;
  private readonly enableWebpConversion: boolean;
  private readonly webpQuality: number;
  /** documentId of the most recent FULL_SYNC; the document new engines are given. */
  private currentDocumentId: string | null = null;

  constructor(
    private readonly assetCache: AssetCache,
    log: Logger = defaultLogger,
    options: MessageRouterOptions = {}
  ) {
    super();
    this.log = log.child("router");
    this.patchEngine = options.patchEngine ?? new PatchEngine(log);
    this.enableWebpConversion = options.enableWebpConversion ?? false;
    this.webpQuality = options.webpQuality ?? 85;
  }

  /** Registers a newly connected socket before its HELLO handshake completes. */
  registerClient(id: string, socket: RoutableSocket): ClientHandle {
    const handle: ClientHandle = {
      id,
      socket,
      clientType: null,
      clientName: null,
      syncedDocuments: new Set(),
    };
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

  /**
   * A FULL_SYNC carrying the current document as the daemon knows it: the
   * most recent plugin FULL_SYNC with every later PATCH applied. Null until
   * a plugin has synced, or after a failed PATCH invalidated the baseline.
   */
  getLatestFullSync(): FullSyncMessage | null {
    if (this.currentDocumentId === null) {
      return null;
    }
    const document = this.patchEngine.getState(this.currentDocumentId);
    if (document === null) {
      return null;
    }
    return { id: createMessageId(), timestamp: Date.now(), type: "FULL_SYNC", document };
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

    // An engine that says HELLO (for the first time, or again to request a
    // resync) starts from scratch: it immediately receives the current
    // document, if any, so it doesn't have to wait for the next change.
    client.syncedDocuments.clear();
    if (message.clientType === "ENGINE") {
      const current = this.getLatestFullSync();
      if (current) {
        this.sendTo(client, current);
        client.syncedDocuments.add(current.document.documentId);
        this.replayAssets(client, current);
      }
    }
  }

  /**
   * Sends `client` an ASSET message for every asset `sync`'s document
   * lists that is already in the cache, so an engine that connects after
   * the plugin uploaded the images still learns where they are.
   */
  private replayAssets(client: ClientHandle, sync: FullSyncMessage): void {
    for (const asset of sync.document.assets) {
      const record = this.assetCache.get(asset.hash);
      if (!record) continue;
      const message: AssetMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "ASSET",
        asset: {
          ...asset,
          type: record.type as AssetMessage["asset"]["type"],
          mimeType: record.mimeType,
          localPath: path.resolve(record.filePath),
        },
      };
      this.sendTo(client, message);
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

    const documentId = message.document.documentId;
    const hadBaseline = this.patchEngine.getState(documentId) !== null;
    const delta = this.patchEngine.computeDelta(documentId, message.document);
    this.currentDocumentId = documentId;
    this.emit("fullSyncReceived", documentId, message);

    for (const engine of this.listEngineClients()) {
      if (hadBaseline && engine.syncedDocuments.has(documentId)) {
        // This engine already holds the previous baseline: the difference
        // is all it needs, and an unchanged document needs nothing.
        if (delta.patches.length > 0) {
          const patch: PatchMessage = {
            id: createMessageId(),
            timestamp: Date.now(),
            type: "PATCH",
            documentId,
            baseVersion: delta.baseVersion,
            patches: delta.patches,
          };
          this.sendTo(engine, patch);
        }
      } else {
        this.sendTo(engine, message);
        engine.syncedDocuments.add(documentId);
      }
    }
  }

  private handlePatch(client: ClientHandle, message: PatchMessage): void {
    if (client.clientType !== "PLUGIN") {
      this.log.warn("ignoring PATCH from non-plugin client", { clientId: client.id });
      return;
    }

    try {
      this.patchEngine.apply(message.documentId, message.patches);
    } catch (err) {
      // The daemon's baseline and the plugin's have diverged (or there never
      // was one). Engines share the daemon's baseline, so the patch would
      // fail for them too: drop it, forget the baseline, and tell the plugin
      // so it can send a fresh FULL_SYNC.
      const error = err instanceof Error ? err.message : String(err);
      this.log.warn("rejecting PATCH that does not apply; resetting document state", {
        clientId: client.id,
        documentId: message.documentId,
        error,
      });
      this.patchEngine.reset(message.documentId);
      for (const other of this.clients.values()) {
        other.syncedDocuments.delete(message.documentId);
      }
      const ack: AckMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "ACK",
        messageId: message.id,
        ok: false,
        error: `${error}; send a FULL_SYNC to resynchronize`,
      };
      this.sendTo(client, ack);
      return;
    }

    this.emit("patchReceived", message);
    for (const engine of this.listEngineClients()) {
      if (engine.syncedDocuments.has(message.documentId)) {
        this.sendTo(engine, message);
      }
    }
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

      // The declared hash always describes the bytes the plugin sent, so it
      // is checked before any re-encoding and stays the asset's identity.
      this.assetCache.verify(message.asset.hash, data);

      let storedType: string = message.asset.type;
      let derived = false;
      if (this.enableWebpConversion && (storedType === "PNG" || storedType === "JPEG")) {
        const converted = await this.assetCache.convertToWebP(data, this.webpQuality);
        if (converted !== data) {
          data = converted;
          storedType = "WEBP";
          derived = true;
        }
      }

      const record = await this.assetCache.store(message.asset.hash, data, storedType, { derived });

      const outgoing: AssetMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "ASSET",
        asset: {
          ...message.asset,
          type: storedType as AssetMessage["asset"]["type"],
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
