/**
 * ws-client.ts
 *
 * WebSocket client for the plugin UI thread (the iframe created by
 * figma.showUI), which has the browser `WebSocket` global that the plugin
 * main thread lacks. Bundled into dist/ui.html by build.js.
 *
 * Speaks the FigmaBridge wire protocol (docs/protocol.md):
 *  - identifies itself with HELLO as soon as the socket opens, before any
 *    queued message, because the daemon closes connections whose first
 *    message is anything else;
 *  - stamps every envelope with a string id and an epoch-millisecond
 *    numeric timestamp;
 *  - reconnects with exponential backoff + jitter and keeps an outbound
 *    queue while disconnected.
 */

import type { BridgeMessage } from "./ir-types";

export type BridgeSocketState = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING";

export type BridgeMessageHandler = (message: BridgeMessage) => void;
export type BridgeStateHandler = (state: BridgeSocketState) => void;
export type BridgeErrorHandler = (message: string) => void;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A message body without the envelope fields the client fills in. */
export type OutboundBody = DistributiveOmit<BridgeMessage, "id" | "timestamp">;

/** The subset of the browser WebSocket API this client uses. */
export interface WebSocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface BridgeSocketClientOptions {
  /** Name reported to the daemon in HELLO. */
  clientName?: string;
  /** Socket factory; defaults to the global WebSocket. Injected by tests. */
  createSocket?: (url: string) => WebSocketLike;
  reconnectDelaysMs?: number[];
  heartbeatIntervalMs?: number;
}

export const PROTOCOL_VERSION = "1.0.0";
const SOCKET_OPEN = 1;
const DEFAULT_RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000, 10000];
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10000;
const MAX_QUEUE_SIZE = 100;

function jitter(ms: number): number {
  const spread = ms * 0.2;
  return Math.max(0, Math.round(ms + Math.random() * spread * 2 - spread));
}

export function generateMessageId(): string {
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export class BridgeSocketClient {
  private url: string | null = null;
  private socket: WebSocketLike | null = null;
  private state: BridgeSocketState = "DISCONNECTED";
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private outboundQueue: BridgeMessage[] = [];
  private readonly messageHandlers: Set<BridgeMessageHandler> = new Set();
  private readonly stateHandlers: Set<BridgeStateHandler> = new Set();
  private readonly errorHandlers: Set<BridgeErrorHandler> = new Set();
  private closedByUser = false;

  private readonly clientName: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly reconnectDelaysMs: number[];
  private readonly heartbeatIntervalMs: number;

  constructor(options: BridgeSocketClientOptions = {}) {
    this.clientName = options.clientName ?? "figmabridge-plugin";
    this.createSocket =
      options.createSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  }

  /** Connects to `url`, reconnecting automatically until close() is called. */
  connect(url: string): void {
    this.url = url;
    this.closedByUser = false;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  /**
   * Sends a message, or queues it while disconnected. Returns the id the
   * envelope was given, which the daemon echoes as `messageId` in any ACK.
   */
  send(body: OutboundBody): string {
    const message = { ...body, id: generateMessageId(), timestamp: Date.now() } as BridgeMessage;
    if (this.isOpen()) {
      this.transmit(message);
    } else {
      this.enqueue(message);
    }
    return message.id;
  }

  onMessage(handler: BridgeMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStateChange(handler: BridgeStateHandler): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  /** Transport-level problems (failed sends, unparseable frames). Never a wire message. */
  onError(handler: BridgeErrorHandler): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  getState(): BridgeSocketState {
    return this.state;
  }

  getQueueLength(): number {
    return this.outboundQueue.length;
  }

  /** Drops every queued message, e.g. because the caller is about to send fresher state. */
  clearQueue(): void {
    this.outboundQueue = [];
  }

  /** Closes the connection and stops reconnecting. Queued messages are kept for a later connect(). */
  close(): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    if (this.socket) {
      try {
        this.socket.close(1000, "client closing");
      } catch {
        // Already closed or closing.
      }
      this.socket = null;
    }
    this.setState("DISCONNECTED");
  }

  // -------------------------------------------------------------------------

  private isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === SOCKET_OPEN;
  }

  private openSocket(): void {
    if (!this.url) return;
    this.clearReconnectTimer();
    this.setState(this.reconnectAttempt > 0 ? "RECONNECTING" : "CONNECTING");

    let socket: WebSocketLike;
    try {
      socket = this.createSocket(this.url);
    } catch (err) {
      this.reportError(`Failed to open WebSocket: ${describeError(err)}`);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.reconnectAttempt = 0;
      // HELLO must be the first frame on every new connection.
      this.transmit({
        id: generateMessageId(),
        timestamp: Date.now(),
        type: "HELLO",
        clientType: "PLUGIN",
        clientName: this.clientName,
        protocolVersion: PROTOCOL_VERSION,
      });
      this.setState("CONNECTED");
      this.startHeartbeat();
      this.flushQueue();
    };

    socket.onmessage = (event) => this.handleRawMessage(event.data);

    socket.onerror = () => {
      // The browser gives no detail here; the close event that follows drives reconnection.
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      this.setState("DISCONNECTED");
      if (!this.closedByUser) {
        this.scheduleReconnect();
      }
    };
  }

  private handleRawMessage(data: unknown): void {
    let message: BridgeMessage;
    try {
      message = JSON.parse(typeof data === "string" ? data : String(data)) as BridgeMessage;
    } catch (err) {
      this.reportError(`Failed to parse incoming message: ${describeError(err)}`);
      return;
    }
    if (message.type === "PING") {
      this.send({ type: "PONG" });
      return;
    }
    for (const handler of this.messageHandlers) {
      try {
        handler(message);
      } catch (err) {
        this.reportError(`Message handler threw: ${describeError(err)}`);
      }
    }
  }

  private transmit(message: BridgeMessage): void {
    if (!this.socket || !this.isOpen()) {
      this.enqueue(message);
      return;
    }
    try {
      this.socket.send(JSON.stringify(message));
    } catch (err) {
      this.reportError(`Failed to send ${message.type}: ${describeError(err)}`);
      this.enqueue(message);
    }
  }

  private enqueue(message: BridgeMessage): void {
    // Heartbeats and handshakes are meaningless once the connection they
    // were meant for is gone.
    if (message.type === "PING" || message.type === "PONG" || message.type === "HELLO") {
      return;
    }
    if (message.type === "FULL_SYNC") {
      // A newer full document supersedes any older one still waiting, and
      // any patches that were computed against it.
      const documentId = message.document.documentId;
      this.outboundQueue = this.outboundQueue.filter(
        (queued) =>
          !(queued.type === "FULL_SYNC" && queued.document.documentId === documentId) &&
          !(queued.type === "PATCH" && queued.documentId === documentId)
      );
    }
    this.outboundQueue.push(message);
    while (this.outboundQueue.length > MAX_QUEUE_SIZE) {
      this.outboundQueue.shift();
    }
  }

  private flushQueue(): void {
    const pending = this.outboundQueue.splice(0, this.outboundQueue.length);
    for (const message of pending) {
      this.transmit(message);
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    this.clearReconnectTimer();
    const index = Math.min(this.reconnectAttempt, this.reconnectDelaysMs.length - 1);
    const delay = jitter(this.reconnectDelaysMs[index]);
    this.reconnectAttempt += 1;
    this.setState("RECONNECTING");
    this.reconnectTimer = setTimeout(() => this.openSocket(), delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.isOpen()) {
        this.send({ type: "PING" });
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private setState(state: BridgeSocketState): void {
    if (this.state === state) return;
    this.state = state;
    for (const handler of this.stateHandlers) {
      try {
        handler(state);
      } catch {
        // A misbehaving listener must not break the connection lifecycle.
      }
    }
  }

  private reportError(message: string): void {
    for (const handler of this.errorHandlers) {
      try {
        handler(message);
      } catch {
        // Ignore secondary failures.
      }
    }
  }
}
