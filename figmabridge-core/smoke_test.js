const {
  diffJson,
  applyJsonPatch,
  createMessageId,
  serializeMessage,
  deserializeMessage,
  isBridgeMessage,
  validateIRDocument,
  safeValidateIRDocument,
  PROTOCOL_VERSION,
  DEFAULT_PORT,
  PROTOCOL_CONSTANTS,
} = require("./dist/index.js");

function assert(cond, msg) {
  if (!cond) {
    throw new Error("ASSERTION FAILED: " + msg);
  }
}

// --- diff/patch roundtrip ---
const oldDoc = { a: 1, b: [1, 2, 3], c: { x: "hello" } };
const newDoc = { a: 1, b: [1, 5, 3, 4], c: { x: "world" }, d: true };
const patch = diffJson(oldDoc, newDoc);
assert(Array.isArray(patch), "patch should be an array");
const applied = applyJsonPatch(oldDoc, patch);
assert(JSON.stringify(applied) === JSON.stringify(newDoc), "applied patch should equal newDoc: " + JSON.stringify(applied));
// purity check
assert(JSON.stringify(oldDoc) === JSON.stringify({ a: 1, b: [1, 2, 3], c: { x: "hello" } }), "oldDoc must not be mutated");

// --- removal case ---
const oldArr = { list: [1, 2, 3, 4, 5] };
const newArr = { list: [1, 5] };
const p2 = diffJson(oldArr, newArr);
const applied2 = applyJsonPatch(oldArr, p2);
assert(JSON.stringify(applied2) === JSON.stringify(newArr), "array shrink patch failed: " + JSON.stringify(applied2));

// --- test ops ---
const p3 = diffJson({ x: 1 }, { x: 2 }, { emitTestOps: true });
assert(p3.some(op => op.op === "test"), "expected a test op when emitTestOps true");
const applied3 = applyJsonPatch({ x: 1 }, p3);
assert(applied3.x === 2, "test+replace patch should still apply");

// --- protocol ---
assert(PROTOCOL_VERSION === "1.0.0", "protocol version mismatch");
assert(DEFAULT_PORT === 4300, "default port mismatch");
assert(PROTOCOL_CONSTANTS.maxPayloadBytes === 32 * 1024 * 1024, "max payload mismatch");
const id1 = createMessageId();
const id2 = createMessageId();
assert(id1 !== id2, "message ids should be unique");
assert(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id1), "id1 not a valid uuid v4: " + id1);

const ping = { type: "PING", id: createMessageId(), timestamp: Date.now() };
const json = serializeMessage(ping);
const back = deserializeMessage(json);
assert(back.type === "PING", "roundtrip ping failed");
assert(isBridgeMessage(ping), "isBridgeMessage should accept a valid ping");
assert(!isBridgeMessage({ foo: "bar" }), "isBridgeMessage should reject garbage");

let threw = false;
try {
  deserializeMessage("{not valid json");
} catch (e) {
  threw = true;
  assert(e.name === "BridgeValidationError", "expected BridgeValidationError for malformed json");
}
assert(threw, "deserializeMessage should throw on malformed JSON");

// --- IRDocument validation ---
const minimalDoc = {
  schemaVersion: "1.0.0",
  documentId: "doc1",
  name: "Test",
  lastModified: Date.now(),
  root: {
    id: "root",
    name: "Root",
    type: "FRAME",
    visible: true,
    locked: false,
    opacity: 1,
    children: [],
    layout: {
      mode: "NONE",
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
  },
  tokens: { colors: {}, typography: {}, spacing: {}, radii: {} },
  assets: [],
};
const validated = validateIRDocument(minimalDoc);
assert(validated.documentId === "doc1", "validated doc id mismatch");

const badResult = safeValidateIRDocument({ nope: true });
assert(badResult.success === false, "safeValidateIRDocument should fail on garbage");
assert(badResult.error.issues.length > 0, "error should have issues");

console.log("ALL SMOKE TESTS PASSED");
