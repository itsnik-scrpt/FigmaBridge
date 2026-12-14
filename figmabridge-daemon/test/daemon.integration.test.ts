/**
 * End-to-end tests: a real BridgeDaemonServer on an ephemeral port, driven
 * by mock plugin and engine WebSocket clients over the actual wire protocol.
 */

import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import type { AddressInfo } from "net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyJsonPatch } from "../src/vendor/diff";
import { createMessageId } from "../src/vendor/ir";
import type { AssetMessage, IRDocument } from "../src/vendor/ir";
import {
  clone,
  flush,
  fullSync,
  inlineAsset,
  makeDocument,
  makeNode,
  patch,
  sha256Hex,
  sleep,
  startTestDaemon,
} from "./helpers";
import type { TestDaemon } from "./helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// A valid 1x1 opaque red PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');

let harness: TestDaemon | null = null;
const cleanups: Array<() => Promise<void> | void> = [];

async function start(...args: Parameters<typeof startTestDaemon>): Promise<TestDaemon> {
  harness = await startTestDaemon(...args);
  return harness;
}

afterEach(async () => {
  await harness?.stop();
  harness = null;
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

describe("server lifecycle", () => {
  it("binds an ephemeral port and answers /health with an identifying banner", async () => {
    const { port, daemon } = await start();
    expect(port).toBeGreaterThan(0);
    expect(daemon.server.getPort()).toBe(port);

    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("figmabridge-daemon\n");
  });

  it("refuses to start twice", async () => {
    const { daemon } = await start();
    await expect(daemon.server.start()).rejects.toThrow(/already running/);
  });

  it("closes every client with 1001 on stop and releases the port", async () => {
    const { daemon, connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    expect(daemon.server.getActiveConnectionCount()).toBe(2);

    await daemon.stop();

    expect(await plugin.closed).toEqual({ code: 1001, reason: "server shutting down" });
    expect((await engine.closed).code).toBe(1001);
    expect(daemon.server.getPort()).toBeNull();
    expect(daemon.server.getActiveConnectionCount()).toBe(0);
    await expect(daemon.stop()).resolves.toBeUndefined();
  });
});

describe("HTTP endpoints", () => {
  it("serves the browser preview at /", async () => {
    const { port } = await start();
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toContain("<title>FigmaBridge Preview</title>");
  });

  it("serves cached assets by hash with their content type", async () => {
    const { port, connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    plugin.send(inlineAsset(SVG, "SVG", "image/svg+xml"));
    await engine.next("ASSET");

    const response = await fetch(`http://127.0.0.1:${port}/assets/${sha256Hex(SVG)}?v=2`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer()).equals(SVG)).toBe(true);
  });

  it.each([
    ["an unknown asset hash", `/assets/${"0".repeat(64)}`, 404],
    ["a malformed asset hash", "/assets/abc", 404],
    ["a path traversal attempt", "/assets/..%2F..%2Fetc%2Fpasswd", 404],
    ["an unknown path", "/nope", 404],
  ])("answers %s with %s", async (_name, path, status) => {
    const { port } = await start();
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    expect(response.status).toBe(status);
  });

  it("rejects methods other than GET and HEAD", async () => {
    const { port } = await start();
    const post = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "x" });
    expect(post.status).toBe(405);
    const head = await fetch(`http://127.0.0.1:${port}/health`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});

describe("HELLO handshake", () => {
  it("ACKs HELLO with the original message id and classifies the client", async () => {
    const { daemon, connectRaw } = await start();
    const client = await connectRaw();
    expect(daemon.router.listClients()).toHaveLength(1);
    expect(daemon.router.listPluginClients()).toHaveLength(0);

    const ack = await client.hello("PLUGIN", "Figma Desktop");

    expect(ack).toMatchObject({ type: "ACK", ok: true });
    expect(ack.id).toMatch(UUID);
    expect(ack.error).toBeUndefined();
    const [registered] = daemon.router.listPluginClients();
    expect(registered).toMatchObject({ clientType: "PLUGIN", clientName: "Figma Desktop" });
    expect(daemon.router.listEngineClients()).toHaveLength(0);
  });

  it("closes with 4001 when HELLO does not arrive within the handshake window", async () => {
    const { connectRaw, daemon } = await start({}, { handshakeTimeoutMs: 80 });
    const client = await connectRaw();

    const closed = await client.closed;

    expect(closed.code).toBe(4001);
    expect(closed.reason).toBe("handshake timeout: HELLO not received within 0.08s");
    // The server observes the close a moment after the client does.
    await vi.waitFor(() => expect(daemon.server.getActiveConnectionCount()).toBe(0));
    expect(daemon.router.listClients()).toHaveLength(0);
  });

  it("keeps a client that completed the handshake past the handshake window", async () => {
    const { connect } = await start({}, { handshakeTimeoutMs: 80 });
    const client = await connect("ENGINE");
    await sleep(200);
    expect(client.isOpen).toBe(true);
    await client.roundtrip();
  });

  it.each(["PING", "FULL_SYNC"] as const)(
    "closes with 4001 when %s is sent before HELLO",
    async (type) => {
      const { connectRaw } = await start();
      const plugin = await connectRaw();
      const base = { id: createMessageId(), timestamp: Date.now() };
      plugin.send(type === "PING" ? { ...base, type } : { ...base, type, document: makeDocument() });

      const closed = await plugin.closed;
      expect(closed).toEqual({ code: 4001, reason: "HELLO required before any other message" });
    }
  );

  it("lets a client re-send HELLO, which re-ACKs and resends the latest FULL_SYNC to an engine", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const sync = fullSync(makeDocument());
    plugin.send(sync);
    expect(await engine.next("FULL_SYNC")).toEqual(sync);

    // Documented resync mechanism (protocol.md §5.1): HELLO again.
    await engine.hello("ENGINE");
    const resent = await engine.next("FULL_SYNC");
    expect(resent.document).toEqual(sync.document);
    expect(resent.id).not.toBe(sync.id);
  });
});

describe("malformed input", () => {
  it.each([
    ["invalid JSON", "{not json", /invalid JSON/],
    ["a JSON array", "[]", /missing 'type'/],
    ["JSON null", "null", /not an object/],
    ["a missing id", '{"type":"PING","timestamp":1}', /missing 'id'/],
    ["a missing timestamp", '{"type":"PING","id":"x"}', /missing 'timestamp'/],
    ["an unknown type", '{"type":"NOPE","id":"x","timestamp":1}', /unknown message type 'NOPE'/],
  ])("answers %s with ACK ok:false and keeps the socket open", async (_name, payload, error) => {
    const { connect } = await start();
    const client = await connect("PLUGIN");

    client.sendRaw(payload);

    const ack = await client.next("ACK");
    expect(ack.ok).toBe(false);
    expect(ack.error).toMatch(error);
    await client.roundtrip();
    expect(client.isOpen).toBe(true);
  });

  it("accepts binary frames carrying UTF-8 JSON", async () => {
    const { connectRaw } = await start();
    const client = await connectRaw();
    const hello = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "HELLO",
      clientType: "ENGINE",
      clientName: "binary-sender",
      protocolVersion: "1.0.0",
    };
    client.sendRaw(Buffer.from(JSON.stringify(hello), "utf8"));
    expect(await client.next("ACK")).toMatchObject({ ok: true, messageId: hello.id });
  });

  it("closes with 1009 when a frame exceeds maxPayloadBytes", async () => {
    const { connect, daemon } = await start({ maxPayloadBytes: 16 * 1024 });
    const plugin = await connect("PLUGIN");
    const other = await connect("ENGINE");

    plugin.sendRaw(JSON.stringify({ id: "x", timestamp: 1, type: "PING", pad: "x".repeat(32 * 1024) }));

    expect((await plugin.closed).code).toBe(1009);
    await other.roundtrip();
    expect(daemon.router.listPluginClients()).toHaveLength(0);
  });
});

describe("PING", () => {
  it("answers with PONG to the sender only", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    plugin.send({ id: createMessageId(), timestamp: Date.now(), type: "PING" });

    const pong = await plugin.next("PONG");
    expect(pong.id).toMatch(UUID);
    expect(pong.timestamp).toBeGreaterThan(0);
    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
  });
});

describe("FULL_SYNC routing", () => {
  it("broadcasts a plugin's FULL_SYNC verbatim to every engine, and not back to plugins", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const otherPlugin = await connect("PLUGIN", "second-plugin");
    const unity = await connect("ENGINE", "unity");
    const godot = await connect("ENGINE", "godot");

    const sync = fullSync(makeDocument());
    plugin.send(sync);

    expect(await unity.next("FULL_SYNC")).toEqual(sync);
    expect(await godot.next("FULL_SYNC")).toEqual(sync);
    await flush(plugin, otherPlugin);
    expect(plugin.unread()).toEqual([]);
    expect(otherPlugin.unread()).toEqual([]);
    expect(daemon.router.getLatestFullSync()?.document).toEqual(sync.document);
    expect(daemon.patchEngine.getVersion("doc-1")).toBe(1);
  });

  it("replays the latest FULL_SYNC to an engine that connects later, right after its ACK", async () => {
    const { connect, connectRaw } = await start();
    const plugin = await connect("PLUGIN");
    plugin.send(fullSync(makeDocument("doc-1", "first")));
    const latest = fullSync(makeDocument("doc-1", "second"));
    plugin.send(latest);
    await plugin.roundtrip();

    const lateEngine = await connectRaw();
    await lateEngine.hello("ENGINE");

    const replayed = await lateEngine.nextAny();
    expect(replayed).toMatchObject({ type: "FULL_SYNC", document: latest.document });
  });

  it("does not replay anything to a late engine when no FULL_SYNC has been seen", async () => {
    const { connect } = await start();
    const engine = await connect("ENGINE");
    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
  });

  it("stops delivering to an engine once it disconnects", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const staying = await connect("ENGINE", "staying");
    const leaving = await connect("ENGINE", "leaving");

    await leaving.close();
    await staying.roundtrip();
    expect(daemon.router.listEngineClients().map((client) => client.clientName)).toEqual(["staying"]);

    const sync = fullSync(makeDocument());
    plugin.send(sync);
    expect(await staying.next("FULL_SYNC")).toEqual(sync);
  });
});

describe("FULL_SYNC to PATCH conversion", () => {
  function edited(document: IRDocument, edit: (draft: IRDocument) => void): IRDocument {
    const draft = clone(document);
    edit(draft);
    return draft;
  }

  it("derives a PATCH against the previous FULL_SYNC that reproduces the new document", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    const v1 = makeDocument();
    plugin.send(fullSync(v1));
    expect((await engine.nextAny()).type).toBe("FULL_SYNC");

    const v2 = edited(v1, (draft) => {
      draft.name = "Renamed";
      draft.root.children[0].opacity = 0.5;
      draft.root.children.push(makeNode("1:3", "Footer"));
    });
    const secondSync = fullSync(v2);
    plugin.send(secondSync);

    const derived = await engine.nextAny();
    expect(derived.type).toBe("PATCH");
    if (derived.type !== "PATCH") return;
    expect(derived.documentId).toBe("doc-1");
    expect(derived.baseVersion).toBe(1);
    expect(derived.id).toMatch(UUID);
    expect(derived.id).not.toBe(secondSync.id);
    // A nested edit is expressed as one small op, not a re-send of its parent.
    expect(derived.patches).toEqual([
      { op: "replace", path: "/name", value: "Renamed" },
      { op: "replace", path: "/root/children/0/opacity", value: 0.5 },
      { op: "add", path: "/root/children/2", value: makeNode("1:3", "Footer") },
    ]);
    // The patch must be smaller than the document it replaces, and exact.
    expect(JSON.stringify(derived.patches).length).toBeLessThan(JSON.stringify(v2).length);
    expect(applyJsonPatch(v1, derived.patches)).toEqual(v2);

    // The PATCH replaces the FULL_SYNC for this engine: nothing else follows.
    await flush(plugin, engine);
    expect(engine.unread()).toEqual([]);
    expect(daemon.patchEngine.getState("doc-1")).toEqual(v2);
    expect(daemon.patchEngine.getVersion("doc-1")).toBe(2);
  });

  it("advances baseVersion by one per FULL_SYNC, each PATCH chaining from the last", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    let current = makeDocument();
    plugin.send(fullSync(current));
    await engine.next("FULL_SYNC");

    let engineCopy: IRDocument = clone(current);
    for (let version = 1; version <= 4; version++) {
      current = edited(current, (draft) => {
        draft.root.children.push(makeNode(`2:${version}`, `Added ${version}`));
        draft.root.children[0].name = `Header v${version}`;
      });
      plugin.send(fullSync(current));

      const derived = await engine.next("PATCH");
      expect(derived.baseVersion).toBe(version);
      engineCopy = applyJsonPatch(engineCopy, derived.patches) as IRDocument;
      expect(engineCopy).toEqual(current);
    }
    await flush(plugin, engine);
    expect(engine.unread()).toEqual([]);
  });

  it("sends the full document to engines that lack the baseline and a PATCH to those that have it", async () => {
    const { connect, connectRaw } = await start();
    const plugin = await connect("PLUGIN");
    const veteran = await connect("ENGINE", "veteran");
    plugin.send(fullSync(makeDocument("doc-1", "v1")));
    await veteran.next("FULL_SYNC");

    // Joins before identifying itself as an engine, so it has no baseline yet.
    const newcomer = await connectRaw();
    plugin.send(fullSync(makeDocument("doc-1", "v2")));
    expect(await veteran.next("PATCH")).toMatchObject({ baseVersion: 1 });
    await newcomer.hello("ENGINE", "newcomer");
    expect(await newcomer.nextAny()).toMatchObject({ type: "FULL_SYNC", document: { name: "v2" } });

    plugin.send(fullSync(makeDocument("doc-1", "v3")));
    for (const engine of [veteran, newcomer]) {
      expect(await engine.nextAny()).toMatchObject({
        type: "PATCH",
        baseVersion: 2,
        patches: [{ op: "replace", path: "/name", value: "v3" }],
      });
    }
  });

  it("sends nothing when the document did not change", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    plugin.send(fullSync(makeDocument()));
    plugin.send(fullSync(makeDocument()));
    await flush(plugin, engine);

    expect(engine.unread().map((message) => message.type)).toEqual(["FULL_SYNC"]);
  });

  it("tracks each documentId independently", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    plugin.send(fullSync(makeDocument("doc-a")));
    plugin.send(fullSync(makeDocument("doc-b")));
    await flush(plugin, engine);
    expect(engine.unread().map((message) => message.type)).toEqual(["FULL_SYNC", "FULL_SYNC"]);

    plugin.send(fullSync(makeDocument("doc-b", "B renamed")));
    const derived = await engine.next("PATCH");
    expect(derived).toMatchObject({
      documentId: "doc-b",
      baseVersion: 1,
      patches: [{ op: "replace", path: "/name", value: "B renamed" }],
    });
    expect(daemon.patchEngine.listDocumentIds().sort()).toEqual(["doc-a", "doc-b"]);
    expect(daemon.patchEngine.getVersion("doc-a")).toBe(1);
  });

  it("keeps advancing the baseline while no engine is connected", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    plugin.send(fullSync(makeDocument("doc-1", "v1")));
    plugin.send(fullSync(makeDocument("doc-1", "v2")));
    await plugin.roundtrip();

    const engine = await connect("ENGINE");
    expect(await engine.next("FULL_SYNC")).toMatchObject({ document: { name: "v2" } });

    plugin.send(fullSync(makeDocument("doc-1", "v3")));
    expect(await engine.next("PATCH")).toMatchObject({
      baseVersion: 2,
      patches: [{ op: "replace", path: "/name", value: "v3" }],
    });
  });
});

describe("PATCH routing", () => {
  it("relays a plugin's PATCH verbatim and applies it to the daemon's baseline", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const document = makeDocument();
    plugin.send(fullSync(document));
    await engine.next("FULL_SYNC");

    const message = patch("doc-1", 1, [
      { op: "replace", path: "/root/children/1/visible", value: false },
      { op: "remove", path: "/root/children/0" },
    ]);
    plugin.send(message);

    expect(await engine.next("PATCH")).toEqual(message);
    const baseline = daemon.patchEngine.getState("doc-1");
    expect(baseline?.root.children).toHaveLength(1);
    expect(baseline?.root.children[0]).toMatchObject({ id: "1:2", visible: false });
    expect(daemon.patchEngine.getVersion("doc-1")).toBe(2);

    // A following FULL_SYNC is diffed against the patched baseline, not the original.
    const next = clone(baseline as IRDocument);
    next.name = "After patch";
    plugin.send(fullSync(next));
    expect(await engine.next("PATCH")).toMatchObject({
      baseVersion: 2,
      patches: [{ op: "replace", path: "/name", value: "After patch" }],
    });
  });

  it("gives a late engine the document with plugin PATCHes already applied", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    plugin.send(fullSync(makeDocument("doc-1", "original")));
    plugin.send(patch("doc-1", 1, [{ op: "replace", path: "/name", value: "patched" }]));
    await plugin.roundtrip();

    const engine = await connect("ENGINE");

    expect(await engine.next("FULL_SYNC")).toMatchObject({ document: { name: "patched" } });
  });

  it("rejects a PATCH it cannot apply, tells the plugin, and resets the baseline", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    plugin.send(fullSync(makeDocument()));
    await engine.next("FULL_SYNC");

    const broken = patch("doc-1", 1, [{ op: "remove", path: "/root/children/99" }]);
    plugin.send(broken);

    const ack = await plugin.next("ACK");
    expect(ack).toMatchObject({ ok: false, messageId: broken.id });
    expect(ack.error).toMatch(/failed to apply patch .* send a FULL_SYNC to resynchronize/);
    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
    expect(daemon.patchEngine.getState("doc-1")).toBeNull();
    expect(daemon.router.getLatestFullSync()).toBeNull();

    // With no baseline, the next FULL_SYNC is forwarded without a derived PATCH.
    const resync = fullSync(makeDocument("doc-1", "resynced"));
    plugin.send(resync);
    await flush(plugin, engine);
    expect(engine.unread()).toEqual([resync]);
  });
});

describe("plugin-only messages from an engine", () => {
  it("ignores FULL_SYNC, PATCH and ASSET sent by an engine", async () => {
    const { connect, daemon, cacheDir } = await start();
    const rogue = await connect("ENGINE", "rogue");
    const engine = await connect("ENGINE");
    const plugin = await connect("PLUGIN");

    rogue.send(fullSync(makeDocument()));
    rogue.send(patch("doc-1", 1, [{ op: "replace", path: "/name", value: "hacked" }]));
    rogue.send(inlineAsset(SVG, "SVG", "image/svg+xml"));
    await flush(rogue, engine);
    await plugin.roundtrip();

    expect(engine.unread()).toEqual([]);
    expect(plugin.unread()).toEqual([]);
    expect(rogue.unread()).toEqual([]);
    expect(daemon.router.getLatestFullSync()).toBeNull();
    expect(daemon.patchEngine.listDocumentIds()).toEqual([]);
    expect(daemon.assetCache.list()).toEqual([]);
    expect(fs.readdirSync(`${cacheDir}/objects`)).toEqual([]);
  });
});

describe("ASSET forwarding", () => {
  it("stores inline bytes under their SHA-256 and forwards a stripped ASSET with localPath", async () => {
    const { connect, daemon, cacheDir } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const hash = sha256Hex(SVG);

    const sent = inlineAsset(SVG, "SVG", "application/octet-stream");
    sent.asset.width = 1;
    sent.asset.height = 1;
    plugin.send(sent);

    const forwarded = await engine.next("ASSET");
    expect(forwarded.id).not.toBe(sent.id);
    expect(forwarded).not.toHaveProperty("dataBase64");
    expect(forwarded.asset).toEqual({
      hash,
      type: "SVG",
      width: 1,
      height: 1,
      mimeType: "image/svg+xml", // normalized by the daemon from the asset type
      localPath: path.join(cacheDir, "objects", hash.slice(0, 2), `${hash}.svg`),
    });

    // Hash verification: what is on disk is exactly what was declared.
    const onDisk = fs.readFileSync(forwarded.asset.localPath as string);
    expect(sha256Hex(onDisk)).toBe(hash);
    expect(onDisk.equals(SVG)).toBe(true);
    expect(daemon.assetCache.get(hash)).toMatchObject({ hash, type: "SVG", byteLength: SVG.length });

    // Success is silent for the plugin: no ACK is sent for a stored asset.
    await plugin.roundtrip();
    expect(plugin.unread()).toEqual([]);
  });

  it("keeps PNG bytes untouched when WebP conversion is off (the default)", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    plugin.send(inlineAsset(PNG, "PNG", "image/png"));

    const forwarded = await engine.next("ASSET");
    expect(forwarded.asset).toMatchObject({ hash: sha256Hex(PNG), type: "PNG", mimeType: "image/png" });
    expect(fs.readFileSync(forwarded.asset.localPath as string).equals(PNG)).toBe(true);
  });

  it("re-encodes PNG as WebP when enabled, keeping the plugin's hash as the asset identity", async () => {
    const { connect, daemon } = await start({ enableWebpConversion: true });
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const hash = sha256Hex(PNG);

    plugin.send(inlineAsset(PNG, "PNG", "image/png"));

    const forwarded = await engine.next("ASSET");
    expect(forwarded.asset).toMatchObject({ hash, type: "WEBP", mimeType: "image/webp" });
    expect(forwarded.asset.localPath).toMatch(new RegExp(`${hash}\\.webp$`));
    const onDisk = fs.readFileSync(forwarded.asset.localPath as string);
    expect(onDisk.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(onDisk.subarray(8, 12).toString("latin1")).toBe("WEBP");
    expect(daemon.assetCache.get(hash)).toMatchObject({ type: "WEBP" });
    await plugin.roundtrip();
    expect(plugin.unread()).toEqual([]);
  });

  it("still rejects a PNG whose bytes do not match its hash when WebP conversion is on", async () => {
    const { connect } = await start({ enableWebpConversion: true });
    const plugin = await connect("PLUGIN");
    const sent = inlineAsset(PNG, "PNG", "image/png", sha256Hex(SVG));
    plugin.send(sent);
    expect(await plugin.next("ACK")).toMatchObject({ ok: false, messageId: sent.id });
  });

  it("rejects bytes that do not match the declared hash and forwards nothing", async () => {
    const { connect, daemon, cacheDir } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const wrongHash = sha256Hex(Buffer.from("something else"));

    const sent = inlineAsset(SVG, "SVG", "image/svg+xml", wrongHash);
    plugin.send(sent);

    const ack = await plugin.next("ACK");
    expect(ack).toMatchObject({ ok: false, messageId: sent.id });
    expect(ack.error).toContain("SHA-256 mismatch");
    expect(ack.error).toContain(wrongHash);
    expect(ack.error).toContain(sha256Hex(SVG));

    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
    expect(daemon.assetCache.has(wrongHash)).toBe(false);
    expect(fs.readdirSync(`${cacheDir}/objects`)).toEqual([]);
    expect(plugin.isOpen).toBe(true);
  });

  it("rejects an ASSET that carries neither inline bytes nor a URL", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const sent: AssetMessage = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "ASSET",
      asset: { hash: sha256Hex(SVG), type: "SVG", mimeType: "image/svg+xml" },
    };
    plugin.send(sent);

    expect(await plugin.next("ACK")).toMatchObject({
      ok: false,
      messageId: sent.id,
      error: "ASSET message has neither dataBase64 nor url",
    });
  });

  it("downloads URL-referenced assets, verifies them, and forwards to every engine", async () => {
    const fontBytes = Buffer.from("not really a font, but bytes are bytes");
    const origin = http.createServer((req, res) => {
      if (req.url === "/font.ttf") {
        res.writeHead(200, { "content-type": "font/ttf" });
        res.end(fontBytes);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => origin.close(() => resolve())));
    const url = `http://127.0.0.1:${(origin.address() as AddressInfo).port}/font.ttf`;

    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const unity = await connect("ENGINE", "unity");
    const godot = await connect("ENGINE", "godot");
    const hash = sha256Hex(fontBytes);

    plugin.send({
      id: createMessageId(),
      timestamp: Date.now(),
      type: "ASSET",
      asset: { hash, type: "FONT", mimeType: "font/ttf", url },
    });

    for (const engine of [unity, godot]) {
      const forwarded = await engine.next("ASSET");
      expect(forwarded.asset).toMatchObject({ hash, type: "FONT", url, mimeType: "font/ttf" });
      expect(forwarded.asset.localPath).toMatch(new RegExp(`${hash}\\.bin$`));
      expect(fs.readFileSync(forwarded.asset.localPath as string).equals(fontBytes)).toBe(true);
    }
  });

  it("reports a failed download to the plugin without forwarding", async () => {
    const origin = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => origin.close(() => resolve())));
    const url = `http://127.0.0.1:${(origin.address() as AddressInfo).port}/missing.svg`;

    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");
    const sent: AssetMessage = {
      id: createMessageId(),
      timestamp: Date.now(),
      type: "ASSET",
      asset: { hash: sha256Hex(SVG), type: "SVG", mimeType: "image/svg+xml", url },
    };
    plugin.send(sent);

    // Three attempts with 300ms + 600ms backoff before the daemon gives up.
    const ack = await plugin.next("ACK", 5000);
    expect(ack).toMatchObject({ ok: false, messageId: sent.id });
    expect(ack.error).toMatch(/after 3 attempts: .*HTTP 404/);
    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
  });

  it("replays a document's cached assets to an engine that connects later", async () => {
    const { connect } = await start();
    const plugin = await connect("PLUGIN");
    const hash = sha256Hex(SVG);
    const document = makeDocument();
    document.assets = [
      { hash, type: "SVG", mimeType: "image/svg+xml" },
      { hash: sha256Hex(PNG), type: "PNG", mimeType: "image/png" }, // listed, never uploaded
    ];
    plugin.send(fullSync(document));
    plugin.send(inlineAsset(SVG, "SVG", "image/svg+xml"));
    await plugin.roundtrip();
    // The asset is stored asynchronously; wait until it is in the cache.
    await vi.waitFor(() => expect(harness?.daemon.assetCache.has(hash)).toBe(true));

    const engine = await connect("ENGINE");

    expect((await engine.nextAny()).type).toBe("FULL_SYNC");
    const replayed = await engine.next("ASSET");
    expect(replayed.asset).toMatchObject({ hash, type: "SVG", mimeType: "image/svg+xml" });
    expect(fs.readFileSync(replayed.asset.localPath as string).equals(SVG)).toBe(true);
    await engine.roundtrip();
    expect(engine.unread()).toEqual([]);
  });

  it("serves an asset re-sent with identical bytes from the same cache entry", async () => {
    const { connect, daemon } = await start();
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    plugin.send(inlineAsset(SVG, "SVG", "image/svg+xml"));
    const first = await engine.next("ASSET");
    plugin.send(inlineAsset(SVG, "SVG", "image/svg+xml"));
    const second = await engine.next("ASSET");

    expect(second.asset.localPath).toBe(first.asset.localPath);
    expect(daemon.assetCache.list()).toHaveLength(1);
  });
});

describe("heartbeat", () => {
  it("terminates a client that stops answering pings and unregisters it", async () => {
    const { connectRaw, connect, daemon } = await start({ heartbeatIntervalMs: 40 });
    const healthy = await connect("ENGINE", "healthy");
    const stale = await connectRaw({ autoPong: false });
    await stale.hello("ENGINE", "stale");
    expect(daemon.router.listEngineClients()).toHaveLength(2);

    const closed = await stale.closed;

    // terminate() drops the TCP connection without a close frame.
    expect(closed.code).toBe(1006);
    expect(daemon.server.getActiveConnectionCount()).toBe(1);
    expect(daemon.router.listEngineClients().map((client) => client.clientName)).toEqual(["healthy"]);
    expect(healthy.isOpen).toBe(true);
  });

  it("keeps responsive clients connected across many heartbeat intervals", async () => {
    const { connect, daemon } = await start({ heartbeatIntervalMs: 25 });
    const plugin = await connect("PLUGIN");
    const engine = await connect("ENGINE");

    await sleep(300);

    expect(daemon.server.getActiveConnectionCount()).toBe(2);
    const sync = fullSync(makeDocument());
    plugin.send(sync);
    expect(await engine.next("FULL_SYNC")).toEqual(sync);
  });

  it("does not broadcast to a client it has terminated", async () => {
    const { connectRaw, connect } = await start({ heartbeatIntervalMs: 40 });
    const plugin = await connect("PLUGIN");
    const stale = await connectRaw({ autoPong: false });
    await stale.hello("ENGINE", "stale");
    await stale.closed;

    plugin.send(fullSync(makeDocument()));
    await plugin.roundtrip();
    expect(stale.unread()).toEqual([]);
  });
});
