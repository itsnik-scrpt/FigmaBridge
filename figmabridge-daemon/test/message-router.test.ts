/**
 * MessageRouter unit tests using fake sockets, covering the paths that are
 * impractical to trigger over a real loopback connection (backpressure,
 * failing sends).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssetCache } from "../src/asset-cache";
import { MessageRouter } from "../src/message-router";
import type { RoutableSocket } from "../src/message-router";
import type { BridgeClientType, BridgeMessage } from "../src/vendor/ir";
import { fullSync, makeDocument, makeTempDir, patch, SilentLogger } from "./helpers";

const MB = 1024 * 1024;

class FakeSocket implements RoutableSocket {
  bufferedAmount = 0;
  readonly sent: BridgeMessage[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];
  failSend = false;

  send(data: string): void {
    if (this.failSend) {
      throw new Error("socket is not open");
    }
    this.sent.push(JSON.parse(data) as BridgeMessage);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
  }
}

let router: MessageRouter;
let errors: Array<{ error: Error; context?: Record<string, unknown> }>;
let nextId = 0;

async function join(clientType: BridgeClientType): Promise<{ id: string; socket: FakeSocket }> {
  const id = `client-${++nextId}`;
  const socket = new FakeSocket();
  router.registerClient(id, socket);
  await router.handleMessage(id, {
    id: `hello-${id}`,
    timestamp: 1,
    type: "HELLO",
    clientType,
    clientName: id,
    protocolVersion: "1.0.0",
  });
  socket.sent.length = 0; // discard the handshake ACK
  return { id, socket };
}

beforeEach(async () => {
  router = new MessageRouter(new AssetCache(await makeTempDir(), new SilentLogger()), new SilentLogger());
  errors = [];
  router.on("error", (error, context) => errors.push({ error, context }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("backpressure", () => {
  it("drops an engine whose socket has more than 8MB buffered, with close code 1008", async () => {
    const plugin = await join("PLUGIN");
    const slow = await join("ENGINE");
    const fast = await join("ENGINE");
    const removed: string[] = [];
    router.on("clientRemoved", (id) => removed.push(id));
    slow.socket.bufferedAmount = 8 * MB + 1;

    const sync = fullSync(makeDocument());
    await router.handleMessage(plugin.id, sync);

    expect(slow.socket.sent).toEqual([]);
    expect(slow.socket.closes).toEqual([{ code: 1008, reason: "backpressure limit exceeded" }]);
    expect(router.getClient(slow.id)).toBeUndefined();
    expect(removed).toEqual([slow.id]);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toMatch(/exceeded backpressure limit \(8388609 bytes buffered\)/);
    expect(errors[0].context).toEqual({ clientId: slow.id });

    // The healthy engine is unaffected, and later broadcasts skip the dropped one.
    expect(fast.socket.sent).toEqual([sync]);
    await router.handleMessage(plugin.id, patch("doc-1", 1, []));
    expect(fast.socket.sent).toHaveLength(2);
    expect(slow.socket.sent).toEqual([]);
    expect(slow.socket.closes).toHaveLength(1);
  });

  it("still sends at exactly the 8MB limit", async () => {
    const plugin = await join("PLUGIN");
    const engine = await join("ENGINE");
    engine.socket.bufferedAmount = 8 * MB;

    await router.handleMessage(plugin.id, fullSync(makeDocument()));

    expect(engine.socket.sent).toHaveLength(1);
    expect(engine.socket.closes).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("applies to direct replies too, dropping a backpressured client that pings", async () => {
    const engine = await join("ENGINE");
    engine.socket.bufferedAmount = 9 * MB;

    await router.handleMessage(engine.id, { id: "p", timestamp: 1, type: "PING" });

    expect(engine.socket.sent).toEqual([]);
    expect(engine.socket.closes[0].code).toBe(1008);
    expect(router.listClients()).toEqual([]);
  });

  it("removes the client even when closing its socket throws", async () => {
    const engine = await join("ENGINE");
    engine.socket.bufferedAmount = 9 * MB;
    vi.spyOn(engine.socket, "close").mockImplementation(() => {
      throw new Error("already closed");
    });

    expect(() => router.broadcastToEngines({ id: "p", timestamp: 1, type: "PONG" })).not.toThrow();
    expect(router.getClient(engine.id)).toBeUndefined();
  });
});

describe("send failures", () => {
  it("reports a throwing socket through the error event and keeps broadcasting", async () => {
    const plugin = await join("PLUGIN");
    const broken = await join("ENGINE");
    const healthy = await join("ENGINE");
    broken.socket.failSend = true;

    const sync = fullSync(makeDocument());
    await expect(router.handleMessage(plugin.id, sync)).resolves.toBeUndefined();

    expect(healthy.socket.sent).toEqual([sync]);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toBe("socket is not open");
    expect(errors[0].context).toEqual({ clientId: broken.id });
    // A failed send alone does not unregister the client; the socket close does.
    expect(router.getClient(broken.id)).toBeDefined();
  });
});

describe("client registry", () => {
  it("treats a client as unclassified until HELLO", async () => {
    const socket = new FakeSocket();
    const registered: string[] = [];
    router.on("clientRegistered", (client) => registered.push(client.id));

    const handle = router.registerClient("pending", socket);

    expect(handle).toMatchObject({ id: "pending", clientType: null, clientName: null });
    expect(registered).toEqual(["pending"]);
    expect(router.listEngineClients()).toEqual([]);
    expect(router.listPluginClients()).toEqual([]);

    // Unclassified clients receive no broadcasts and cannot originate any.
    await router.handleMessage("pending", fullSync(makeDocument()));
    router.broadcastToEngines({ id: "p", timestamp: 1, type: "PONG" });
    expect(socket.sent).toEqual([]);
    expect(router.getLatestFullSync()).toBeNull();
  });

  it("emits clientRemoved once and ignores unknown ids", async () => {
    const engine = await join("ENGINE");
    const removed: string[] = [];
    router.on("clientRemoved", (id) => removed.push(id));

    router.removeClient(engine.id);
    router.removeClient(engine.id);
    router.removeClient("never-existed");

    expect(removed).toEqual([engine.id]);
  });

  it("ignores messages for clients it does not know", async () => {
    const engine = await join("ENGINE");
    await expect(router.handleMessage("ghost", fullSync(makeDocument()))).resolves.toBeUndefined();
    expect(engine.socket.sent).toEqual([]);
  });

  it("treats ACK and PONG from clients as informational", async () => {
    const plugin = await join("PLUGIN");
    const engine = await join("ENGINE");
    await router.handleMessage(engine.id, { id: "a", timestamp: 1, type: "ACK", messageId: "m", ok: true });
    await router.handleMessage(engine.id, { id: "b", timestamp: 1, type: "PONG" });
    expect(plugin.socket.sent).toEqual([]);
    expect(engine.socket.sent).toEqual([]);
  });

  it("lets a client change role by re-sending HELLO", async () => {
    const client = await join("PLUGIN");
    await router.handleMessage(client.id, {
      id: "again",
      timestamp: 1,
      type: "HELLO",
      clientType: "ENGINE",
      clientName: "now-an-engine",
      protocolVersion: "1.0.0",
    });
    expect(router.listPluginClients()).toEqual([]);
    expect(router.listEngineClients()).toHaveLength(1);
    expect(client.socket.sent).toMatchObject([{ type: "ACK", messageId: "again", ok: true }]);
  });
});

describe("events", () => {
  it("emits fullSyncReceived before broadcasting, so listeners can send first", async () => {
    const plugin = await join("PLUGIN");
    const engine = await join("ENGINE");
    const seen: string[] = [];
    router.on("fullSyncReceived", (documentId) => {
      seen.push(documentId);
      router.broadcastToEngines({ id: "from-listener", timestamp: 1, type: "PONG" });
    });

    await router.handleMessage(plugin.id, fullSync(makeDocument("doc-x")));

    expect(seen).toEqual(["doc-x"]);
    expect(engine.socket.sent.map((message) => message.type)).toEqual(["PONG", "FULL_SYNC"]);
  });

  it("emits patchReceived for plugin patches only", async () => {
    const plugin = await join("PLUGIN");
    const engine = await join("ENGINE");
    const seen: number[] = [];
    router.on("patchReceived", (message) => seen.push(message.baseVersion));

    await router.handleMessage(plugin.id, fullSync(makeDocument()));
    await router.handleMessage(plugin.id, patch("doc-1", 3, []));
    await router.handleMessage(engine.id, patch("doc-1", 4, []));

    expect(seen).toEqual([3]);
  });
});
