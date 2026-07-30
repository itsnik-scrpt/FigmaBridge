/**
 * ws-client.ts
 *
 * WebSocket client intended to run in the Figma plugin UI thread (the
 * sandboxed iframe created by figma.showUI), which has access to the
 * standard browser `WebSocket` global — unlike the plugin main thread.
 *
 * NOTE: This file is compiled with `tsc` for type-checking / potential reuse
 * as a module, but `ui.html` itself embeds an equivalent plain-JS
 * reimplementation inline (Figma's iframe does not support loading separate
 * bundled scripts referenced by <script src>, and no build step touches
 * ui.html's inline script). Keep the two implementations in behavioral sync
 * whenever this file changes.
 */

import { BridgeMessage, BridgeMessageType } from "./ir-types";

export type BridgeSocketState = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING";

export type BridgeMessageHandler = (message: BridgeMessage) => void;

export type BridgeStateHandler = (state: BridgeSocketState) => void;

const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000, 10000];
const HEARTBEAT_INTERVAL_MS = 10000;
const MAX_QUEUE_SIZE = 100;

function jitter(ms: number): number {
  const spread = ms * 0.2;
  const offset = Math.random() * spread * 2 - spread;
  return Math.max(0, Math.round(ms + offset));
}

function generateId(): string {
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Manages a resilient WebSocket connection to the local FigmaBridge server,
 * including automatic reconnection with exponential backoff + jitter,
 * heartbeat pings, and an outbound message queue used while disconnected.
 */
export class BridgeSocketClient {
  private url: string | null = null;
  private socket: WebSocket | null = null;
  private state: BridgeSocketState = "DISCONNECTED";
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private outboundQueue: BridgeMessage[] = [];
  private messageHandlers: Set<BridgeMessageHandler> = new Set();
  private stateHandlers: Set<BridgeStateHandler> = new Set();
  private shouldReconnect = true;
  private manuallyClosed = false;

  /** Connect (or reconnect) to the given WebSocket URL. */
  connect(url: string): void {
    this.url = url;
    this.manuallyClosed = false;
    this.shouldReconnect = true;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  private openSocket(): void {
    if (!this.url) {
      return;
    }

    this.clearReconnectTimer();
    this.setState(this.reconnectAttempt > 0 ? "RECONNECTING" : "CONNECTING");

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (err) {
      this.handleError(`Failed to construct WebSocket: ${this.describeError(err)}`);
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.setState("CONNECTED");
      this.startHeartbeat();
      this.flushQueue();
    };

    socket.onmessage = (event: MessageEvent) => {
      this.handleRawMessage(event.data);
    };

    socket.onerror = () => {
      this.handleError("WebSocket error event received");
    };

    socket.onclose = () => {
      this.stopHeartbeat();
      this.socket = null;
      if (this.manuallyClosed) {
        this.setState("DISCONNECTED");
        return;
      }
      this.setState("DISCONNECTED");
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    };
  }

  private handleRawMessage(data: unknown): void {
    try {
      const text = typeof data === "string" ? data : String(data);
      const parsed = JSON.parse(text) as BridgeMessage;
      if (parsed.type === "PING") {
        this.sendRaw({ type: "PONG", id: generateId(), timestamp: new Date().toISOString() });
        return;
      }
      for (const handler of this.messageHandlers) {
        try {
          handler(parsed);
        } catch (err) {
          this.handleError(`Message handler threw: ${this.describeError(err)}`);
        }
      }
    } catch (err) {
      this.handleError(`Failed to parse incoming message: ${this.describeError(err)}`);
    }
  }

  private handleError(message: string): void {
    for (const handler of this.messageHandlers) {
      try {
        handler({
          type: "ERROR",
          id: generateId(),
          timestamp: new Date().toISOString(),
          message,
        });
      } catch {
        // Swallow secondary handler errors to avoid crashing the socket lifecycle.
      }
    }
  }

  private describeError(err: unknown): string {
    if (err instanceof Error) return err.message;
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || this.manuallyClosed) {
      return;
    }
    this.clearReconnectTimer();
    const baseDelay =
      RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    const delay = jitter(baseDelay);
    this.reconnectAttempt += 1;
    this.setState("RECONNECTING");
    this.reconnectTimer = setTimeout(() => {
      this.openSocket();
    }, delay);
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
      this.sendRaw({ type: "PING", id: generateId(), timestamp: new Date().toISOString() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private flushQueue(): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const pending = this.outboundQueue.splice(0, this.outboundQueue.length);
    for (const message of pending) {
      this.sendRaw(message);
    }
  }

  private enqueue(message: BridgeMessage): void {
    this.outboundQueue.push(message);
    while (this.outboundQueue.length > MAX_QUEUE_SIZE) {
      // Drop-oldest policy.
      this.outboundQueue.shift();
    }
  }

  private sendRaw(message: BridgeMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.enqueue(message);
      return;
    }
    try {
      this.socket.send(JSON.stringify(message));
    } catch (err) {
      this.handleError(`Failed to send message: ${this.describeError(err)}`);
      this.enqueue(message);
    }
  }

  /** Build a BridgeMessage envelope and send it (or queue it if disconnected). */
  send(type: BridgeMessageType, payload: Partial<Omit<BridgeMessage, "type" | "id" | "timestamp">> = {}): string {
    const id = generateId();
    const message: BridgeMessage = {
      type,
      id,
      timestamp: new Date().toISOString(),
      ...payload,
    };

    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.enqueue(message);
    } else {
      this.sendRaw(message);
    }

    return id;
  }

  /** Register a handler invoked for every parsed inbound BridgeMessage (including PONG/ACK/ERROR). */
  onMessage(handler: BridgeMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  /** Register a handler invoked whenever the connection state machine transitions. */
  onStateChange(handler: BridgeStateHandler): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  private setState(state: BridgeSocketState): void {
    if (this.state === state) return;
    this.state = state;
    for (const handler of this.stateHandlers) {
      try {
        handler(state);
      } catch {
        // Ignore handler errors so state transitions never throw.
      }
    }
  }

  getState(): BridgeSocketState {
    return this.state;
  }

  getQueueLength(): number {
    return this.outboundQueue.length;
  }

  /** Gracefully close the connection and stop all reconnect/heartbeat timers. */
  close(): void {
    this.shouldReconnect = false;
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    if (this.socket) {
      try {
        this.socket.close(1000, "client closing");
      } catch {
        // Socket may already be closed/closing; ignore.
      }
      this.socket = null;
    }
    this.setState("DISCONNECTED");
  }
}
