/**
 * BridgeDaemonServer: WebSocket server wrapper implementing the
 * FigmaBridge connection lifecycle.
 * ------------------------------------------------------------------------
 * - Handshake: a freshly connected client must send a HELLO message
 *   within 5 seconds, or the connection is closed with code 4001
 *   (application-defined: "handshake timeout").
 * - Heartbeat: the server sends a WebSocket ping every
 *   `heartbeatIntervalMs`; if a client misses 2 consecutive pongs, the
 *   connection is terminated as stale.
 * - Message size guard: any inbound frame larger than
 *   `config.maxPayloadBytes` causes the connection to be closed with code
 *   1009 (message too big).
 * - Malformed JSON payloads do not crash or close the connection; instead
 *   the server replies with an ACK {ok:false, error} and keeps the socket
 *   open.
 * - Graceful shutdown: on SIGINT/SIGTERM, all client sockets are closed
 *   with code 1001 ("going away"), the asset cache watcher is stopped, and
 *   pending log output is flushed before the process exits.
 */

import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";

import type { DaemonConfig } from "./config";
import { Logger, logger as defaultLogger } from "./logger";
import { MessageRouter } from "./message-router";
import type { AssetCache } from "./asset-cache";
import type { BridgeMessage } from "./vendor/ir";
import { createMessageId, deserializeMessage, serializeMessage } from "./vendor/ir";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;
const HANDSHAKE_TIMEOUT_CLOSE_CODE = 4001;
const MAX_MISSED_PONGS = 2;

/** The browser preview receiver, served at "/". Resolves from both src/ and dist/. */
const PREVIEW_HTML_PATH = path.join(__dirname, "..", "preview", "index.html");
const ASSET_ROUTE = /^\/assets\/([0-9a-f]{64})$/;

/** Optional behavior overrides, primarily for embedding the server in tests or other hosts. */
export interface BridgeDaemonServerOptions {
  /** How long a new connection may stay silent before it must have sent HELLO. Defaults to 5000ms. */
  handshakeTimeoutMs?: number;
  /**
   * Whether start() registers SIGINT/SIGTERM handlers that stop the server
   * and exit the process. Defaults to true; embedders that manage their own
   * lifecycle should pass false.
   */
  installSignalHandlers?: boolean;
}

interface ConnectionState {
  id: string;
  socket: WebSocket;
  isAlive: boolean;
  missedPongs: number;
  helloReceived: boolean;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  remoteAddress: string;
}

let connectionCounter = 0;
function nextConnectionId(): string {
  connectionCounter += 1;
  return `conn-${Date.now().toString(36)}-${connectionCounter}`;
}

/**
 * Normalizes a ws RawData payload (Buffer | ArrayBuffer | Buffer[]) into a
 * UTF-8 string, regardless of whether the frame was flagged binary.
 */
function rawDataToUtf8String(data: RawData, _isBinary: boolean): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  // ArrayBuffer
  return Buffer.from(new Uint8Array(data)).toString("utf8");
}

export class BridgeDaemonServer {
  private wss: WebSocketServer | null = null;
  private httpServer: http.Server | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly connections: Map<string, ConnectionState> = new Map();
  private readonly log: Logger;
  private shuttingDown = false;
  private readonly handshakeTimeoutMs: number;
  private readonly installSignalHandlers: boolean;

  constructor(
    private readonly config: DaemonConfig,
    private readonly router: MessageRouter,
    private readonly assetCache: AssetCache,
    log: Logger = defaultLogger,
    options: BridgeDaemonServerOptions = {}
  ) {
    this.log = log.child("server");
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.installSignalHandlers = options.installSignalHandlers ?? true;
  }

  /** Starts the HTTP + WebSocket server and begins accepting connections. */
  async start(): Promise<void> {
    if (this.wss) {
      throw new Error("BridgeDaemonServer.start: server is already running");
    }

    await new Promise<void>((resolve, reject) => {
      const httpServer = http.createServer((req, res) => this.handleHttpRequest(req, res));

      httpServer.once("error", (err) => reject(err));

      const wss = new WebSocketServer({ server: httpServer, maxPayload: this.config.maxPayloadBytes });

      wss.on("connection", (socket, req) => this.handleConnection(socket, req));
      wss.on("error", (err) => {
        this.log.error("WebSocketServer error", { error: err.message });
      });

      httpServer.listen(this.config.port, this.config.host, () => {
        this.httpServer = httpServer;
        this.wss = wss;
        resolve();
      });
    });

    this.startHeartbeat();
    if (this.installSignalHandlers) {
      this.installShutdownHandlers();
    }
  }

  /** Gracefully shuts down: closes all clients (code 1001), stops timers/watchers, and closes the server. */
  async stop(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    this.log.info("shutting down bridge daemon server", { activeConnections: this.connections.size });

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const conn of this.connections.values()) {
      this.clearHandshakeTimer(conn);
      try {
        conn.socket.close(1001, "server shutting down");
      } catch (err) {
        this.log.warn("error closing client during shutdown", { clientId: conn.id, error: String(err) });
      }
    }
    this.connections.clear();

    await this.assetCache.close();

    await new Promise<void>((resolve) => {
      if (!this.wss) {
        resolve();
        return;
      }
      this.wss.close(() => resolve());
    });

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer?.close(() => resolve());
      });
    }

    this.wss = null;
    this.httpServer = null;
  }

  /**
   * The TCP port the server is actually bound to, or null when not running.
   * Differs from `config.port` when that is 0 (OS-assigned ephemeral port).
   */
  getPort(): number | null {
    const address = this.httpServer?.address();
    return address && typeof address === "object" ? address.port : null;
  }

  getActiveConnectionCount(): number {
    return this.connections.size;
  }

  /**
   * Plain HTTP on the WebSocket port, read-only:
   *   GET /                the browser preview receiver
   *   GET /assets/<hash>   a cached asset's bytes, by SHA-256
   *   GET /health          liveness banner
   */
  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const send = (status: number, contentType: string, body: string | Buffer): void => {
      res.writeHead(status, {
        "content-type": contentType,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };

    if (req.method !== "GET" && req.method !== "HEAD") {
      send(405, "text/plain", "method not allowed\n");
      return;
    }

    const pathname = (req.url ?? "/").split("?")[0];

    if (pathname === "/health") {
      send(200, "text/plain", "figmabridge-daemon\n");
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      fs.readFile(PREVIEW_HTML_PATH, (err, html) => {
        if (err) {
          this.log.error("failed to read preview page", { error: err.message });
          send(500, "text/plain", "preview page is unavailable\n");
          return;
        }
        send(200, "text/html; charset=utf-8", html);
      });
      return;
    }

    const assetMatch = ASSET_ROUTE.exec(pathname);
    if (assetMatch) {
      // Only hashes present in the cache index are served, so the request
      // path never reaches the filesystem directly.
      const record = this.assetCache.get(assetMatch[1]);
      if (!record) {
        send(404, "text/plain", "asset not found\n");
        return;
      }
      fs.readFile(record.filePath, (err, data) => {
        if (err) {
          send(404, "text/plain", "asset not found\n");
          return;
        }
        send(200, record.mimeType, data);
      });
      return;
    }

    send(404, "text/plain", "not found\n");
  }

  private handleConnection(socket: WebSocket, req: http.IncomingMessage): void {
    const id = nextConnectionId();
    const remoteAddress = req.socket.remoteAddress || "unknown";

    const state: ConnectionState = {
      id,
      socket,
      isAlive: true,
      missedPongs: 0,
      helloReceived: false,
      handshakeTimer: null,
      remoteAddress,
    };
    this.connections.set(id, state);
    this.router.registerClient(id, {
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      send: (data: string) => socket.send(data),
      close: (code?: number, reason?: string) => socket.close(code, reason),
    });

    this.log.info("client connected", { clientId: id, remoteAddress });

    state.handshakeTimer = setTimeout(() => {
      if (!state.helloReceived) {
        this.log.warn("handshake timeout; closing connection", { clientId: id });
        try {
          socket.close(
            HANDSHAKE_TIMEOUT_CLOSE_CODE,
            `handshake timeout: HELLO not received within ${this.handshakeTimeoutMs / 1000}s`
          );
        } catch {
          socket.terminate();
        }
      }
    }, this.handshakeTimeoutMs);

    socket.on("pong", () => {
      state.isAlive = true;
      state.missedPongs = 0;
    });

    socket.on("message", (data, isBinary) => {
      void this.handleRawMessage(state, data, isBinary);
    });

    socket.on("close", (code, reasonBuf) => {
      this.clearHandshakeTimer(state);
      this.connections.delete(id);
      this.router.removeClient(id);
      this.log.info("client disconnected", {
        clientId: id,
        code,
        reason: reasonBuf?.toString() || undefined,
      });
    });

    socket.on("error", (err) => {
      this.log.error("client socket error", { clientId: id, error: err.message });
    });
  }

  private async handleRawMessage(
    state: ConnectionState,
    data: RawData,
    isBinary: boolean
  ): Promise<void> {
    const raw = rawDataToUtf8String(data, isBinary);

    const byteLength = Buffer.byteLength(raw, "utf8");
    if (byteLength > this.config.maxPayloadBytes) {
      this.log.warn("message exceeds max payload size; closing connection", {
        clientId: state.id,
        byteLength,
        maxPayloadBytes: this.config.maxPayloadBytes,
      });
      try {
        state.socket.close(1009, "message too big");
      } catch {
        state.socket.terminate();
      }
      return;
    }

    let message: BridgeMessage;
    try {
      message = deserializeMessage(raw);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.log.warn("received malformed message; sending ACK failure", { clientId: state.id, error });
      this.sendAckFailure(state, error);
      return;
    }

    if (message.type === "HELLO") {
      state.helloReceived = true;
      this.clearHandshakeTimer(state);
    } else if (!state.helloReceived) {
      this.log.warn("received message before handshake completed; closing connection", {
        clientId: state.id,
        type: message.type,
      });
      try {
        state.socket.close(HANDSHAKE_TIMEOUT_CLOSE_CODE, "HELLO required before any other message");
      } catch {
        state.socket.terminate();
      }
      return;
    }

    try {
      await this.router.handleMessage(state.id, message);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.log.error("router failed to handle message", { clientId: state.id, type: message.type, error });
      this.sendAckFailure(state, error);
    }
  }

  private sendAckFailure(state: ConnectionState, error: string): void {
    const ack = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "ACK" as const,
      messageId: createMessageId(),
      ok: false,
      error,
    };
    try {
      state.socket.send(serializeMessage(ack));
    } catch (sendErr) {
      this.log.error("failed to send ACK failure to client", {
        clientId: state.id,
        error: String(sendErr),
      });
    }
  }

  private startHeartbeat(): void {
    const timer = setInterval(() => {
      for (const state of this.connections.values()) {
        if (!state.isAlive) {
          state.missedPongs += 1;
          if (state.missedPongs >= MAX_MISSED_PONGS) {
            this.log.warn("terminating stale connection (missed pongs)", {
              clientId: state.id,
              missedPongs: state.missedPongs,
            });
            state.socket.terminate();
            this.connections.delete(state.id);
            this.router.removeClient(state.id);
            continue;
          }
        }
        state.isAlive = false;
        try {
          state.socket.ping();
        } catch (err) {
          this.log.warn("failed to ping client", { clientId: state.id, error: String(err) });
        }
      }
    }, this.config.heartbeatIntervalMs);

    this.heartbeatTimer = timer;
    // The heartbeat alone should not keep the process alive.
    (timer as { unref?: () => void }).unref?.();
  }

  private clearHandshakeTimer(state: ConnectionState): void {
    if (state.handshakeTimer) {
      clearTimeout(state.handshakeTimer);
      state.handshakeTimer = null;
    }
  }

  private shutdownHandlersInstalled = false;
  private installShutdownHandlers(): void {
    if (this.shutdownHandlersInstalled) return;
    this.shutdownHandlersInstalled = true;

    const handleSignal = (signal: NodeJS.Signals) => {
      this.log.info(`received ${signal}; starting graceful shutdown`);
      this.stop()
        .then(() => {
          this.log.info("graceful shutdown complete");
          process.exit(0);
        })
        .catch((err) => {
          this.log.error("error during graceful shutdown", { error: String(err) });
          process.exit(1);
        });
    };

    process.on("SIGINT", () => handleSignal("SIGINT"));
    process.on("SIGTERM", () => handleSignal("SIGTERM"));
  }
}
