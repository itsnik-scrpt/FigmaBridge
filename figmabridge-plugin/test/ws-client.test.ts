import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { createDaemon } from "../../figmabridge-daemon/src/daemon";
import type { Daemon } from "../../figmabridge-daemon/src/daemon";
import { Logger } from "../../figmabridge-daemon/src/logger";
import { validateBridgeMessage } from "../../figmabridge-core/src";
import type { BridgeMessage, IRDocument } from "../src/ir-types";
import { BridgeSocketClient } from "../src/ws-client";
import type { WebSocketLike } from "../src/ws-client";
import { makeDocument } from "./fixtures";

class FakeSocket implements WebSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: BridgeMessage[] = [];

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as BridgeMessage);
  }

  close(): void {
    this.serverClose();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  serverClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: typeof message === "string" ? message : JSON.stringify(message) });
  }

  types(): string[] {
    return this.sent.map((message) => message.type);
  }
}

function makeClient(): BridgeSocketClient {
  return new BridgeSocketClient({
    clientName: "test",
    createSocket: (url) => new FakeSocket(url),
    reconnectDelaysMs: [100, 200],
    heartbeatIntervalMs: 1000,
  });
}

function fullSync(document: IRDocument): { type: "FULL_SYNC"; document: IRDocument } {
  return { type: "FULL_SYNC", document };
}

beforeEach(() => {
  FakeSocket.instances = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("BridgeSocketClient handshake", () => {
  it("sends HELLO as the first frame, before anything queued while connecting", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    client.send(fullSync(makeDocument()));
    expect(client.getQueueLength()).toBe(1);

    const socket = FakeSocket.instances[0];
    socket.open();

    expect(socket.types()).toEqual(["HELLO", "FULL_SYNC"]);
    expect(socket.sent[0]).toMatchObject({
      type: "HELLO",
      clientType: "PLUGIN",
      clientName: "test",
      protocolVersion: "1.0.0",
    });
    expect(client.getQueueLength()).toBe(0);
    expect(client.getState()).toBe("CONNECTED");
  });

  it("produces envelopes the core validator accepts (string id, numeric timestamp)", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    const socket = FakeSocket.instances[0];
    socket.open();
    const id = client.send(fullSync(makeDocument()));
    vi.advanceTimersByTime(1000); // one heartbeat PING

    expect(socket.types()).toEqual(["HELLO", "FULL_SYNC", "PING"]);
    for (const message of socket.sent) {
      expect(() => validateBridgeMessage(message)).not.toThrow();
      expect(typeof message.timestamp).toBe("number");
    }
    expect(socket.sent[1].id).toBe(id);
  });
});

describe("BridgeSocketClient queue", () => {
  it("keeps only the newest FULL_SYNC per document while disconnected", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    client.send(fullSync(makeDocument("doc-a", "a1")));
    client.send(fullSync(makeDocument("doc-b", "b1")));
    client.send({ type: "PATCH", documentId: "doc-a", baseVersion: 1, patches: [] });
    client.send(fullSync(makeDocument("doc-a", "a2")));

    const socket = FakeSocket.instances[0];
    socket.open();

    const names = socket.sent
      .filter((message) => message.type === "FULL_SYNC")
      .map((message) => (message.type === "FULL_SYNC" ? message.document.name : ""));
    expect(names).toEqual(["b1", "a2"]);
    expect(socket.types()).toEqual(["HELLO", "FULL_SYNC", "FULL_SYNC"]);
  });

  it("clearQueue() drops everything waiting", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    client.send(fullSync(makeDocument()));
    client.clearQueue();
    FakeSocket.instances[0].open();
    expect(FakeSocket.instances[0].types()).toEqual(["HELLO"]);
  });

  it("does not queue heartbeats", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    client.send({ type: "PING" });
    client.send({ type: "PONG" });
    expect(client.getQueueLength()).toBe(0);
  });
});

describe("BridgeSocketClient lifecycle", () => {
  it("reconnects with backoff and says HELLO again on the new socket", () => {
    const client = makeClient();
    const states: string[] = [];
    client.onStateChange((state) => states.push(state));
    client.connect("ws://localhost:4300");
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].serverClose();

    client.send(fullSync(makeDocument()));
    vi.advanceTimersByTime(150);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1].open();

    expect(FakeSocket.instances[1].types()).toEqual(["HELLO", "FULL_SYNC"]);
    expect(states).toEqual(["CONNECTING", "CONNECTED", "DISCONNECTED", "RECONNECTING", "CONNECTED"]);
  });

  it("stops reconnecting after close()", () => {
    const client = makeClient();
    client.connect("ws://localhost:4300");
    FakeSocket.instances[0].open();
    client.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(client.getState()).toBe("DISCONNECTED");
  });

  it("answers a PING with a PONG and delivers other messages to handlers", () => {
    const client = makeClient();
    const received: BridgeMessage[] = [];
    client.onMessage((message) => received.push(message));
    client.connect("ws://localhost:4300");
    const socket = FakeSocket.instances[0];
    socket.open();

    socket.receive({ id: "p", timestamp: 1, type: "PING" });
    socket.receive({ id: "a", timestamp: 1, type: "ACK", messageId: "m", ok: true });

    expect(socket.types()).toEqual(["HELLO", "PONG"]);
    expect(received.map((message) => message.type)).toEqual(["ACK"]);
  });

  it("reports unparseable frames through onError instead of inventing a wire message", () => {
    const client = makeClient();
    const errors: string[] = [];
    const received: BridgeMessage[] = [];
    client.onError((message) => errors.push(message));
    client.onMessage((message) => received.push(message));
    client.connect("ws://localhost:4300");
    FakeSocket.instances[0].open();

    FakeSocket.instances[0].receive("{not json");

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/Failed to parse incoming message/);
    expect(received).toEqual([]);
  });
});

describe("BridgeSocketClient against the real daemon", () => {
  class SilentLogger extends Logger {
    override child(): Logger {
      return this;
    }
    override debug(): void {}
    override info(): void {}
    override warn(): void {}
    override error(): void {}
  }

  let daemon: Daemon;

  beforeEach(async () => {
    vi.useRealTimers();
    const os = await import("os");
    const fs = await import("fs/promises");
    const path = await import("path");
    daemon = createDaemon(
      {
        port: 0,
        host: "127.0.0.1",
        cacheDir: await fs.mkdtemp(path.join(os.tmpdir(), "figmabridge-plugin-test-")),
        maxPayloadBytes: 32 * 1024 * 1024,
        heartbeatIntervalMs: 10_000,
        enableWebpConversion: false,
        webpQuality: 85,
      },
      new SilentLogger(),
      { installSignalHandlers: false }
    );
    await daemon.start();
  });

  afterEach(async () => {
    await daemon.stop();
  });

  it("is accepted as a plugin and its FULL_SYNC reaches a connected engine", async () => {
    const url = `ws://127.0.0.1:${daemon.server.getPort()}`;

    const engine = new WebSocket(url);
    const engineMessages: BridgeMessage[] = [];
    engine.on("message", (data) => engineMessages.push(JSON.parse(data.toString()) as BridgeMessage));
    await new Promise((resolve) => engine.once("open", resolve));
    engine.send(
      JSON.stringify({
        id: "hello-engine",
        timestamp: Date.now(),
        type: "HELLO",
        clientType: "ENGINE",
        clientName: "test-engine",
        protocolVersion: "1.0.0",
      })
    );

    const client = new BridgeSocketClient({
      createSocket: (target) => new WebSocket(target) as unknown as WebSocketLike,
    });
    const acks: BridgeMessage[] = [];
    client.onMessage((message) => acks.push(message));
    // Queued before the socket even exists: must still arrive after HELLO.
    client.send(fullSync(makeDocument("doc-1", "From the plugin")));
    client.connect(url);

    await vi.waitFor(() =>
      expect(engineMessages.some((message) => message.type === "FULL_SYNC")).toBe(true)
    );
    const sync = engineMessages.find((message) => message.type === "FULL_SYNC");
    expect(sync).toMatchObject({ document: { documentId: "doc-1", name: "From the plugin" } });
    expect(acks).toMatchObject([{ type: "ACK", ok: true }]);
    expect(daemon.router.listPluginClients()).toHaveLength(1);

    client.close();
    engine.close();
  });
});
