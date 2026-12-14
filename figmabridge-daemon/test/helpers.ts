/**
 * Test harness for figmabridge-daemon: a silent logger, IR fixtures, a
 * daemon started on an ephemeral port with a throwaway cache directory, and
 * a mock WebSocket client that plays the plugin or an engine.
 */

import * as crypto from "crypto";
import * as fsp from "fs/promises";
import * as os from "os";
import * as path from "path";
import { WebSocket } from "ws";

import type { DaemonConfig } from "../src/config";
import { createDaemon } from "../src/daemon";
import type { Daemon } from "../src/daemon";
import { Logger } from "../src/logger";
import type { BridgeDaemonServerOptions } from "../src/server";
import type {
  AckMessage,
  AssetMessage,
  BridgeClientType,
  BridgeMessage,
  BridgeMessageType,
  FullSyncMessage,
  IRDocument,
  IRNode,
  JsonPatchOperation,
  PatchMessage,
} from "../src/vendor/ir";
import { createMessageId } from "../src/vendor/ir";

/** Logger that records nothing to stdout, keeping test output readable. */
export class SilentLogger extends Logger {
  override child(): Logger {
    return this;
  }
  override debug(): void {}
  override info(): void {}
  override warn(): void {}
  override error(): void {}
}

export function sha256Hex(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deterministic barrier: once it resolves, every synchronously-routed
 * message `sender` sent has been delivered to `receiver`.
 */
export async function flush(sender: TestClient, receiver: TestClient): Promise<void> {
  await sender.roundtrip();
  await receiver.roundtrip();
}

export async function makeTempDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), "figmabridge-daemon-test-"));
}

// ---------------------------------------------------------------------------
// IR fixtures
// ---------------------------------------------------------------------------

export function makeNode(id: string, name: string, children: IRNode[] = []): IRNode {
  return {
    id,
    name,
    type: "FRAME",
    visible: true,
    locked: false,
    opacity: 1,
    children,
    layout: {
      mode: "VERTICAL",
      primaryAxisAlign: "START",
      counterAxisAlign: "START",
      primaryAxisSizing: "FIXED",
      counterAxisSizing: "FIXED",
      width: { mode: "FIXED", value: 100 },
      height: { mode: "FIXED", value: 100 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      itemSpacing: 0,
      layoutWrap: "NO_WRAP",
    },
    style: {
      fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
      strokes: [],
      strokeWeight: 0,
      strokeAlign: "INSIDE",
      cornerRadius: 0,
      effects: [],
      blendMode: "NORMAL",
      opacity: 1,
    },
    constraints: { horizontal: "MIN", vertical: "MIN" },
  };
}

export function makeDocument(documentId = "doc-1", name = "Document"): IRDocument {
  return {
    schemaVersion: "1.0.0",
    documentId,
    name,
    lastModified: 1_700_000_000_000,
    root: makeNode("0:1", "Root", [makeNode("1:1", "Header"), makeNode("1:2", "Body")]),
    tokens: { colors: {}, typography: {}, spacing: {}, radii: {} },
    assets: [],
  };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ---------------------------------------------------------------------------
// Message builders
// ---------------------------------------------------------------------------

function envelope(): { id: string; timestamp: number } {
  return { id: createMessageId(), timestamp: Date.now() };
}

export function fullSync(document: IRDocument): FullSyncMessage {
  return { ...envelope(), type: "FULL_SYNC", document };
}

export function patch(
  documentId: string,
  baseVersion: number,
  patches: JsonPatchOperation[]
): PatchMessage {
  return { ...envelope(), type: "PATCH", documentId, baseVersion, patches };
}

export function inlineAsset(
  data: Buffer,
  type: AssetMessage["asset"]["type"],
  mimeType: string,
  hash: string = sha256Hex(data)
): AssetMessage {
  return {
    ...envelope(),
    type: "ASSET",
    asset: { hash, type, mimeType },
    dataBase64: data.toString("base64"),
  };
}

// ---------------------------------------------------------------------------
// Daemon under test
// ---------------------------------------------------------------------------

export interface TestDaemon {
  daemon: Daemon;
  port: number;
  cacheDir: string;
  /** Opens a socket and completes the HELLO/ACK handshake as the given role. */
  connect(clientType: BridgeClientType, name?: string): Promise<TestClient>;
  /** Opens a socket without sending HELLO. */
  connectRaw(options?: { autoPong?: boolean }): Promise<TestClient>;
  stop(): Promise<void>;
}

export async function startTestDaemon(
  configOverrides: Partial<DaemonConfig> = {},
  serverOptions: BridgeDaemonServerOptions = {}
): Promise<TestDaemon> {
  const cacheDir = await makeTempDir();
  const config: DaemonConfig = {
    port: 0, // OS-assigned ephemeral port
    host: "127.0.0.1",
    cacheDir,
    maxPayloadBytes: 32 * 1024 * 1024,
    heartbeatIntervalMs: 10_000,
    enableWebpConversion: false,
    webpQuality: 85,
    ...configOverrides,
  };

  const daemon = createDaemon(config, new SilentLogger(), {
    installSignalHandlers: false,
    ...serverOptions,
  });
  await daemon.start();

  const port = daemon.server.getPort();
  if (port === null) {
    throw new Error("daemon did not report a bound port after start()");
  }

  const clients: TestClient[] = [];
  const connectRaw = async (options: { autoPong?: boolean } = {}): Promise<TestClient> => {
    const client = await TestClient.open(port, options);
    clients.push(client);
    return client;
  };

  return {
    daemon,
    port,
    cacheDir,
    connectRaw,
    async connect(clientType, name = `test-${clientType.toLowerCase()}`) {
      const client = await connectRaw();
      await client.hello(clientType, name);
      return client;
    },
    async stop() {
      for (const client of clients) {
        client.terminate();
      }
      await daemon.stop();
      await fsp.rm(cacheDir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// Mock WebSocket client
// ---------------------------------------------------------------------------

export interface CloseInfo {
  code: number;
  reason: string;
}

type MessageOfType<T extends BridgeMessageType> = Extract<BridgeMessage, { type: T }>;

interface Waiter {
  accepts: (message: BridgeMessage) => boolean;
  resolve: (message: BridgeMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * A plugin or engine stand-in. Every inbound message lands in an inbox;
 * `next()` consumes messages in arrival order so tests can assert exactly
 * what the daemon sent and in which sequence.
 */
export class TestClient {
  private readonly inbox: BridgeMessage[] = [];
  private readonly waiters: Waiter[] = [];
  /** Resolves when the socket closes, with the close code and reason. */
  readonly closed: Promise<CloseInfo>;

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as BridgeMessage;
      const index = this.waiters.findIndex((waiter) => waiter.accepts(message));
      if (index === -1) {
        this.inbox.push(message);
        return;
      }
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    });
    socket.on("error", () => {
      // Surfaced through `closed`; an unhandled 'error' event would crash the test run.
    });
    this.closed = new Promise((resolve) => {
      socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });
  }

  static open(port: number, options: { autoPong?: boolean } = {}): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: options.autoPong ?? true });
      const client = new TestClient(socket);
      socket.once("open", () => resolve(client));
      socket.once("error", reject);
    });
  }

  get isOpen(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  send(message: BridgeMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  sendRaw(data: string | Buffer): void {
    this.socket.send(data);
  }

  /** Sends HELLO and waits for the daemon's ACK of that exact message. */
  async hello(clientType: BridgeClientType, clientName = "test-client"): Promise<AckMessage> {
    const hello = {
      ...envelope(),
      type: "HELLO" as const,
      clientType,
      clientName,
      protocolVersion: "1.0.0",
    };
    this.send(hello);
    const ack = await this.next("ACK");
    if (ack.messageId !== hello.id || !ack.ok) {
      throw new Error(`unexpected handshake ACK: ${JSON.stringify(ack)}`);
    }
    return ack;
  }

  /** Consumes the oldest unread message of `type`, waiting up to `timeoutMs` for one to arrive. */
  next<T extends BridgeMessageType>(type: T, timeoutMs = 2000): Promise<MessageOfType<T>> {
    const accepts = (message: BridgeMessage): boolean => message.type === type;
    const index = this.inbox.findIndex(accepts);
    if (index !== -1) {
      return Promise.resolve(this.inbox.splice(index, 1)[0] as MessageOfType<T>);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        accepts,
        resolve: (message) => resolve(message as MessageOfType<T>),
        reject,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          reject(new Error(`timed out after ${timeoutMs}ms waiting for a ${type} message`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Consumes the oldest unread message of any type. */
  async nextAny(timeoutMs = 2000): Promise<BridgeMessage> {
    if (this.inbox.length > 0) {
      return this.inbox.shift() as BridgeMessage;
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        accepts: () => true,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          reject(new Error(`timed out after ${timeoutMs}ms waiting for any message`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /**
   * Sends PING and waits for the PONG. Because the daemon handles one
   * socket's synchronous messages in order, everything this client sent
   * earlier has been routed, and everything the daemon queued for this
   * client earlier has arrived, by the time this resolves.
   */
  async roundtrip(): Promise<void> {
    this.send({ ...envelope(), type: "PING" });
    await this.next("PONG");
  }

  /** Returns (and clears) every message that arrived but was not consumed. */
  unread(): BridgeMessage[] {
    return this.inbox.splice(0, this.inbox.length);
  }

  close(code = 1000): Promise<CloseInfo> {
    this.socket.close(code);
    return this.closed;
  }

  terminate(): void {
    this.socket.terminate();
  }
}
