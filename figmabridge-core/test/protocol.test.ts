import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BridgeValidationError,
  DEFAULT_PORT,
  PROTOCOL_CONSTANTS,
  PROTOCOL_VERSION,
  createMessageId,
  deserializeMessage,
  isBridgeMessage,
  serializeMessage,
} from "../src";
import type { BridgeMessage } from "../src";
import { clone, makeAllMessages, makeFullSync, makePing, makeRichDocument } from "./fixtures";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("protocol constants", () => {
  it("pins the wire-level values other implementations hard-code", () => {
    expect(PROTOCOL_VERSION).toBe("1.0.0");
    expect(DEFAULT_PORT).toBe(4300);
    expect(PROTOCOL_CONSTANTS).toEqual({
      port: 4300,
      maxPayloadBytes: 32 * 1024 * 1024,
      heartbeatIntervalMs: 10_000,
      reconnectBackoffMs: [500, 1000, 2000, 5000, 10000],
    });
  });

  it("keeps the IR schemaVersion in step with the protocol version", () => {
    expect(makeRichDocument().schemaVersion).toBe(PROTOCOL_VERSION);
  });
});

describe("createMessageId", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock("crypto");
  });

  it("returns RFC 4122 v4 UUIDs", () => {
    for (let i = 0; i < 50; i++) {
      expect(createMessageId()).toMatch(UUID_V4);
    }
  });

  it("does not repeat ids", () => {
    const ids = new Set(Array.from({ length: 2000 }, () => createMessageId()));
    expect(ids.size).toBe(2000);
  });

  it("prefers the platform crypto.randomUUID when present", () => {
    const randomUUID = vi.fn(() => "11111111-1111-4111-8111-111111111111");
    vi.stubGlobal("crypto", { getRandomValues: () => new Uint8Array(16), randomUUID });
    expect(createMessageId()).toBe("11111111-1111-4111-8111-111111111111");
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("falls back to Node's crypto.randomUUID without a usable Web Crypto", () => {
    vi.stubGlobal("crypto", undefined);
    expect(createMessageId()).toMatch(UUID_V4);
  });

  it("builds a v4 UUID from Web Crypto bytes when no randomUUID exists anywhere", async () => {
    // Emulates the Figma plugin sandbox: getRandomValues only.
    vi.doMock("crypto", () => ({ randomBytes: undefined, randomUUID: undefined }));
    const getRandomValues = vi.fn(<T extends ArrayBufferView>(array: T): T => {
      new Uint8Array(array.buffer).fill(0xff);
      return array;
    });
    vi.stubGlobal("crypto", { getRandomValues });
    const fresh = await import("../src/protocol");
    expect(fresh.createMessageId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(getRandomValues).toHaveBeenCalledOnce();
  });

  it("builds a v4 UUID from Node random bytes when there is no Web Crypto at all", async () => {
    vi.doMock("crypto", () => ({
      randomUUID: undefined,
      randomBytes: (length: number) => Buffer.alloc(length, 0x00),
    }));
    vi.stubGlobal("crypto", undefined);
    const fresh = await import("../src/protocol");
    expect(fresh.createMessageId()).toBe("00000000-0000-4000-8000-000000000000");
  });
});

describe("serializeMessage / deserializeMessage", () => {
  it.each(makeAllMessages().map((message) => [message.type, message] as const))(
    "roundtrips a %s envelope",
    (_type, message) => {
      const wire = serializeMessage(message);
      expect(typeof wire).toBe("string");
      expect(deserializeMessage(wire)).toEqual(clone(message));
    }
  );

  it("serializes to plain JSON that keeps id, timestamp and type", () => {
    const ping = makePing();
    expect(JSON.parse(serializeMessage(ping))).toEqual({
      id: ping.id,
      timestamp: ping.timestamp,
      type: "PING",
    });
  });

  it("preserves a large document through a roundtrip", () => {
    const doc = makeRichDocument();
    const base = clone(doc.root.children[0]);
    for (let i = 0; i < 500; i++) {
      doc.root.children.push({ ...clone(base), id: `bulk:${i}` });
    }
    const message = makeFullSync(doc);
    const wire = serializeMessage(message);
    expect(wire.length).toBeGreaterThan(400_000);
    // Validation may reorder keys, so compare structurally rather than byte-for-byte.
    expect(deserializeMessage(wire)).toEqual(message);
  });

  it("throws BridgeValidationError with no issues for malformed JSON", () => {
    expect.assertions(4);
    try {
      deserializeMessage("{not valid json");
    } catch (error) {
      expect(error).toBeInstanceOf(BridgeValidationError);
      const validationError = error as BridgeValidationError;
      expect(validationError.message).toMatch(/^Malformed JSON while deserializing BridgeMessage: /);
      expect(validationError.issues).toEqual([]);
      expect(validationError.formatIssues()).toBe("");
    }
  });

  it.each([
    ["empty string", ""],
    ["JSON null", "null"],
    ["JSON array", "[]"],
    ["JSON string", '"PING"'],
    ["unknown type", '{"id":"1","timestamp":1,"type":"NOPE"}'],
    ["missing envelope fields", '{"type":"PING"}'],
  ])("rejects %s", (_name, wire) => {
    expect(() => deserializeMessage(wire)).toThrow(BridgeValidationError);
  });
});

describe("isBridgeMessage", () => {
  it("accepts every valid message type", () => {
    for (const message of makeAllMessages()) {
      expect(isBridgeMessage(clone(message))).toBe(true);
    }
  });

  it("rejects everything else without throwing", () => {
    const invalid: unknown[] = [
      null,
      undefined,
      "PING",
      42,
      [],
      {},
      { foo: "bar" },
      { type: "PING" },
      { ...makePing(), type: "ping" },
    ];
    for (const value of invalid) {
      expect(isBridgeMessage(value)).toBe(false);
    }
  });

  it("narrows the type for callers", () => {
    const value: unknown = clone(makePing());
    if (isBridgeMessage(value)) {
      const narrowed: BridgeMessage = value;
      expect(narrowed.type).toBe("PING");
    } else {
      throw new Error("expected a valid PING to pass the guard");
    }
  });
});
