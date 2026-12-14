import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import {
  BridgeMessageSchema,
  BridgeValidationError,
  IRAssetSchema,
  IRColorSchema,
  IRDocumentSchema,
  IRNodeSchema,
  IRPaintSchema,
  JsonPatchOperationSchema,
  safeValidateBridgeMessage,
  safeValidateIRDocument,
  validateBridgeMessage,
  validateIRDocument,
} from "../src";
import jsonSchema from "../FigmaBridgeIR.v1.json";
import {
  clone,
  makeAck,
  makeAllMessages,
  makeAssetMessage,
  makeFullSync,
  makeHello,
  makeMinimalDocument,
  makePatch,
  makePing,
  makeRichDocument,
  withPath,
} from "./fixtures";

// The published JSON Schema is the cross-language contract; compile it once so
// every fixture below can be checked against both it and the zod validators.
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(jsonSchema);
const schemaAcceptsDocument = ajv.getSchema(`${jsonSchema.$id}#/definitions/IRDocument`)!;
const schemaAcceptsMessage = ajv.getSchema(`${jsonSchema.$id}#/definitions/BridgeMessage`)!;

/** [description, dotted path into the rich document, invalid replacement (undefined deletes)] */
const INVALID_DOCUMENT_MUTATIONS: Array<[string, string, unknown]> = [
  ["wrong schemaVersion", "schemaVersion", "2.0.0"],
  ["missing documentId", "documentId", undefined],
  ["non-string name", "name", 42],
  ["non-numeric lastModified", "lastModified", "yesterday"],
  ["missing root", "root", undefined],
  ["missing tokens", "tokens", undefined],
  ["assets not an array", "assets", {}],
  ["unknown node type", "root.type", "ELLIPSE"],
  ["non-boolean visible", "root.visible", "yes"],
  ["node opacity above 1", "root.opacity", 1.5],
  ["node opacity below 0", "root.opacity", -0.1],
  ["children not an array", "root.children", null],
  ["missing node id in nested child", "root.children.3.children.0.id", undefined],
  ["missing constraints", "root.constraints", undefined],
  ["unknown constraint", "root.constraints.horizontal", "LEFT"],
  ["unknown layout mode", "root.layout.mode", "GRID"],
  ["unknown primary axis align", "root.layout.primaryAxisAlign", "STRETCH"],
  ["unknown counter axis align", "root.layout.counterAxisAlign", "SPACE_BETWEEN"],
  ["unknown sizing mode", "root.layout.primaryAxisSizing", "AUTO"],
  ["unknown dimension mode", "root.layout.width.mode", "PERCENT"],
  ["non-numeric dimension value", "root.layout.height.value", "100"],
  ["missing padding side", "root.layout.padding.left", undefined],
  ["non-numeric itemSpacing", "root.layout.itemSpacing", null],
  ["non-numeric counterAxisSpacing", "root.children.3.layout.counterAxisSpacing", "4"],
  ["unknown layoutWrap", "root.layout.layoutWrap", "WRAP_REVERSE"],
  ["unknown paint type", "root.style.fills.0.type", "GRADIENT_ANGULAR"],
  ["color channel above 1", "root.style.fills.0.color.r", 255],
  ["missing color alpha", "root.style.fills.0.color.a", undefined],
  ["paint opacity above 1", "root.children.0.text.fills.0.opacity", 2],
  ["gradient stop position above 1", "root.children.3.style.fills.0.gradientStops.0.position", 1.1],
  ["gradient transform with 5 entries", "root.children.3.style.fills.0.gradientTransform", [1, 0, 0, 0, 1]],
  ["unknown image scale mode on paint", "root.children.2.style.fills.0.scaleMode", "CROP"],
  ["image paint without hash", "root.children.2.style.fills.0.imageHash", undefined],
  ["unknown stroke align", "root.style.strokeAlign", "MIDDLE"],
  ["non-numeric strokeWeight", "root.style.strokeWeight", "2"],
  ["string corner radius", "root.style.cornerRadius", "4px"],
  ["per-corner radius missing a corner", "root.children.2.style.cornerRadius.bottomLeft", undefined],
  ["unknown blend mode", "root.style.blendMode", "PASS_THROUGH"],
  ["style opacity above 1", "root.style.opacity", 100],
  ["unknown effect type", "root.children.3.style.effects.0.type", "GLOW"],
  ["shadow without offset", "root.children.3.style.effects.0.offset", undefined],
  ["shadow without spread", "root.children.3.style.effects.1.spread", undefined],
  ["blur without visible flag", "root.children.3.style.effects.2.visible", undefined],
  ["font weight below 100", "root.children.0.text.fontWeight", 50],
  ["font weight above 900", "root.children.0.text.fontWeight", 950],
  ["zero font size", "root.children.0.text.fontSize", 0],
  ["unknown line height unit", "root.children.0.text.lineHeight.unit", "EM"],
  ["unknown letter spacing unit", "root.children.0.text.letterSpacing.unit", "AUTO"],
  ["letter spacing without value", "root.children.0.text.letterSpacing.value", undefined],
  ["unknown horizontal text align", "root.children.0.text.textAlignHorizontal", "START"],
  ["unknown vertical text align", "root.children.0.text.textAlignVertical", "MIDDLE"],
  ["unknown text auto resize", "root.children.0.text.textAutoResize", "WIDTH"],
  ["unknown text decoration", "root.children.0.text.textDecoration", "OVERLINE"],
  ["unknown text case", "root.children.0.text.textCase", "SMALL_CAPS"],
  ["missing characters", "root.children.0.text.characters", undefined],
  ["unknown winding rule", "root.children.1.vector.fillGeometry.0.windingRule", "ODD"],
  ["vector without svgPath", "root.children.1.vector.svgPath", undefined],
  ["unknown image scale mode on image ref", "root.children.2.image.scaleMode", "COVER"],
  ["image ref without hash", "root.children.2.image.imageHash", undefined],
  ["non-string variant property", "root.children.3.variantProperties.State", true],
  ["non-string componentKey", "root.children.3.componentKey", 7],
  ["unknown node role", "root.children.3.role", "LINK"],
  ["non-boolean clipsContent", "root.children.3.clipsContent", "yes"],
  ["hover trigger on a link", "root.children.3.interactions.0.trigger", "ON_HOVER"],
  ["unknown link action", "root.children.3.interactions.0.action", "SWAP"],
  ["navigation without a destination", "root.children.3.interactions.0.destinationId", undefined],
  ["URL link without a url", "root.children.3.interactions.1.url", undefined],
  ["state style without fills", "root.children.3.stateStyles.hovered.fills", undefined],
  ["event without a name", "root.children.3.interactions.2.eventName", undefined],
  ["event name with spaces", "root.children.3.interactions.2.eventName", "Start Game"],
  ["visibility change without a target", "root.children.3.interactions.3.targetId", undefined],
  ["unknown visibility change", "root.children.3.interactions.3.visibility", "FADE"],
  ["level change without a level", "root.children.3.interactions.4.levelName", undefined],
  ["logic node that is nothing", "root.children.3.logic.nodes.6.print", undefined],
  ["logic node that is two things", "root.children.3.logic.nodes.0.delay", 1],
  ["unknown logic event", "root.children.3.logic.nodes.0.event", "TICK"],
  ["sequence with one output", "root.children.3.logic.nodes.1.sequence", 1],
  ["negative delay", "root.children.3.logic.nodes.3.delay", -1],
  ["logic without links", "root.children.3.logic.links", undefined],
  ["token color out of range", "tokens.colors.brand/primary.b", 9],
  ["token typography weight out of range", "tokens.typography.heading/l.fontWeight", 1000],
  ["token spacing not a number", "tokens.spacing.sm", "4"],
  ["missing radii tokens", "tokens.radii", undefined],
  ["asset hash too short", "assets.0.hash", "abc123"],
  ["asset hash uppercase", "assets.0.hash", "A".repeat(64)],
  ["unknown asset type", "assets.0.type", "GIF"],
  ["position missing y", "root.children.3.layout.position.y", undefined],
  ["non-numeric position", "root.children.3.layout.position.x", "12"],
  ["asset without mimeType", "assets.0.mimeType", undefined],
  ["negative asset width", "assets.0.width", -1],
];

describe("validateIRDocument", () => {
  it("accepts the minimal document and returns it unchanged", () => {
    const doc = makeMinimalDocument();
    expect(validateIRDocument(clone(doc))).toEqual(doc);
    expect(schemaAcceptsDocument(doc)).toBe(true);
  });

  it("accepts a document using every optional field and union branch", () => {
    const doc = makeRichDocument();
    expect(validateIRDocument(clone(doc))).toEqual(doc);
    expect(schemaAcceptsDocument(doc)).toBe(true);
  });

  it("accepts boundary values", () => {
    let doc = makeRichDocument();
    doc = withPath(doc, "root.opacity", 0);
    doc = withPath(doc, "root.children.0.text.fontWeight", 100);
    doc = withPath(doc, "root.children.0.text.fontSize", 0.001);
    doc = withPath(doc, "assets.0.width", 0);
    doc = withPath(doc, "root.layout.itemSpacing", -8);
    expect(() => validateIRDocument(doc)).not.toThrow();
    expect(schemaAcceptsDocument(doc)).toBe(true);
  });

  it("accepts deeply nested trees", () => {
    const doc = makeMinimalDocument();
    let cursor = doc.root;
    for (let depth = 0; depth < 50; depth++) {
      const child = clone(makeMinimalDocument().root);
      child.id = `d:${depth}`;
      cursor.children.push(child);
      cursor = child;
    }
    expect(validateIRDocument(doc).root.children).toHaveLength(1);
  });

  it.each(INVALID_DOCUMENT_MUTATIONS)("rejects %s", (_name, path, value) => {
    const doc = withPath(makeRichDocument(), path, value);

    const result = safeValidateIRDocument(doc);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(BridgeValidationError);
      expect(result.error.issues.length).toBeGreaterThan(0);
      // The first reported issue must point at, or at an ancestor of, the mutated field.
      const issuePath = result.error.issues[0].path.join(".");
      expect(path.startsWith(issuePath)).toBe(true);
    }
    expect(() => validateIRDocument(doc)).toThrow(BridgeValidationError);

    // The JSON Schema consumed by non-TS receivers must agree with zod.
    expect(schemaAcceptsDocument(doc)).toBe(false);
  });

  // JSON Schema cannot express these, so only the zod validators check them.
  it.each([
    ["duplicate logic node id", "root.children.3.logic.nodes.1.id", "e1"],
    ["link to a missing node", "root.children.3.logic.links.0.to", "nowhere"],
    ["link from a missing node", "root.children.3.logic.links.0.from", "nowhere"],
  ] as const)("rejects %s (validators only)", (_name, path, value) => {
    const doc = withPath(makeRichDocument(), path, value);
    expect(safeValidateIRDocument(doc).success).toBe(false);
  });

  it.each([null, undefined, 42, "doc", [], {}])("rejects non-document value %j", (value) => {
    expect(safeValidateIRDocument(value).success).toBe(false);
  });

  it("reports every problem, not just the first", () => {
    let doc = makeMinimalDocument();
    doc = withPath(doc, "name", 1);
    doc = withPath(doc, "root.opacity", 2);
    doc = withPath(doc, "tokens.radii", undefined);
    const result = safeValidateIRDocument(doc);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join("."))).toEqual(
        expect.arrayContaining(["name", "root.opacity", "tokens.radii"])
      );
    }
  });

  it("strips unknown properties (zod is lenient where the JSON Schema is strict)", () => {
    const doc = withPath(makeMinimalDocument(), "root.futureField", { anything: true });
    const validated = validateIRDocument(doc);
    expect(validated.root).not.toHaveProperty("futureField");
    expect(schemaAcceptsDocument(doc)).toBe(false);
  });
});

describe("BridgeValidationError", () => {
  it("carries a readable message, the zod issues, and a proper prototype chain", () => {
    const result = safeValidateIRDocument(withPath(makeMinimalDocument(), "root.layout.mode", "GRID"));
    expect(result.success).toBe(false);
    if (result.success) return;
    const { error } = result;
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(BridgeValidationError);
    expect(error.name).toBe("BridgeValidationError");
    expect(error.message).toMatch(/^Invalid IRDocument: root\.layout\.mode: /);
    expect(error.formatIssues()).toMatch(/^root\.layout\.mode: /);
  });

  it("labels root-level issues as (root)", () => {
    const result = safeValidateIRDocument("nope");
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toContain("(root): ");
    expect(result.error.formatIssues()).toMatch(/^\(root\): /);
  });

  it("joins multiple issues with '; '", () => {
    const result = safeValidateIRDocument({});
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.formatIssues().split("; ").length).toBe(result.error.issues.length);
  });
});

describe("validateBridgeMessage", () => {
  it.each(makeAllMessages().map((message) => [message.type, message] as const))(
    "accepts a valid %s message",
    (_type, message) => {
      const wire = clone(message);
      expect(validateBridgeMessage(wire)).toEqual(wire);
      expect(safeValidateBridgeMessage(wire)).toEqual({ success: true, data: wire });
      expect(schemaAcceptsMessage(wire)).toBe(true);
    }
  );

  const INVALID_MESSAGES: Array<[string, unknown]> = [
    ["unknown type", { ...makePing(), type: "SUBSCRIBE" }],
    ["missing type", { id: "x", timestamp: 1 }],
    ["missing id", withPath(makePing(), "id", undefined)],
    ["non-string id", withPath(makePing(), "id", 7)],
    ["missing timestamp", withPath(makePing(), "timestamp", undefined)],
    ["string timestamp", withPath(makePing(), "timestamp", "now")],
    ["HELLO with unknown clientType", withPath(makeHello(), "clientType", "VIEWER")],
    ["HELLO without clientName", withPath(makeHello(), "clientName", undefined)],
    ["HELLO without protocolVersion", withPath(makeHello(), "protocolVersion", undefined)],
    ["FULL_SYNC without document", withPath(makeFullSync(), "document", undefined)],
    ["FULL_SYNC with invalid document", withPath(makeFullSync(), "document.root.type", "NOPE")],
    ["PATCH without documentId", withPath(makePatch(), "documentId", undefined)],
    ["PATCH without baseVersion", withPath(makePatch(), "baseVersion", undefined)],
    ["PATCH with non-array patches", withPath(makePatch(), "patches", {})],
    ["PATCH with unknown op", withPath(makePatch(), "patches.0.op", "merge")],
    ["PATCH op without path", withPath(makePatch(), "patches.0.path", undefined)],
    ["PATCH op with non-string from", withPath(makePatch(), "patches.1.from", 3)],
    ["ASSET without asset", withPath(makeAssetMessage(), "asset", undefined)],
    ["ASSET with malformed hash", withPath(makeAssetMessage(), "asset.hash", "zz")],
    ["ASSET with non-string dataBase64", withPath(makeAssetMessage(), "dataBase64", 123)],
    ["ACK without messageId", withPath(makeAck(), "messageId", undefined)],
    ["ACK with non-boolean ok", withPath(makeAck(), "ok", "true")],
    ["ACK with non-string error", withPath(makeAck(), "error", { code: 1 })],
  ];

  it.each(INVALID_MESSAGES)("rejects %s", (_name, message) => {
    const result = safeValidateBridgeMessage(message);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(BridgeValidationError);
      expect(result.error.message).toMatch(/^Invalid BridgeMessage: /);
    }
    expect(() => validateBridgeMessage(message)).toThrow(BridgeValidationError);
    expect(schemaAcceptsMessage(message)).toBe(false);
  });

  it.each([null, undefined, "PING", 0, []])("rejects non-object value %j", (value) => {
    expect(safeValidateBridgeMessage(value).success).toBe(false);
  });

  it("does not let fields from one message type satisfy another", () => {
    const helloShapedPatch = { ...makeHello(), type: "PATCH" };
    expect(safeValidateBridgeMessage(helloShapedPatch).success).toBe(false);
  });
});

describe("exported component schemas", () => {
  it("IRColorSchema enforces the [0, 1] channel range", () => {
    expect(IRColorSchema.safeParse({ r: 0, g: 0.5, b: 1, a: 1 }).success).toBe(true);
    expect(IRColorSchema.safeParse({ r: 0, g: 0.5, b: 1.01, a: 1 }).success).toBe(false);
  });

  it("IRPaintSchema discriminates on type", () => {
    expect(IRPaintSchema.safeParse({ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }).success).toBe(true);
    expect(IRPaintSchema.safeParse({ type: "IMAGE", color: { r: 0, g: 0, b: 0, a: 1 } }).success).toBe(false);
  });

  it("IRNodeSchema validates recursively", () => {
    const root = makeRichDocument().root;
    expect(IRNodeSchema.safeParse(root).success).toBe(true);
    expect(IRNodeSchema.safeParse(withPath(root, "children.3.children.0.visible", 1)).success).toBe(false);
  });

  it("IRAssetSchema requires a lowercase 64-char hex SHA-256", () => {
    const asset = makeRichDocument().assets[0];
    expect(IRAssetSchema.safeParse(asset).success).toBe(true);
    expect(IRAssetSchema.safeParse({ ...asset, hash: `${asset.hash}0` }).success).toBe(false);
    expect(IRAssetSchema.safeParse({ ...asset, hash: asset.hash.replace(/.$/, "g") }).success).toBe(false);
  });

  it("JsonPatchOperationSchema accepts any JSON value, including null", () => {
    expect(JsonPatchOperationSchema.safeParse({ op: "add", path: "/a", value: null }).success).toBe(true);
    expect(JsonPatchOperationSchema.safeParse({ op: "remove", path: "/a" }).success).toBe(true);
    expect(JsonPatchOperationSchema.safeParse({ op: "remove" }).success).toBe(false);
  });

  it("IRDocumentSchema and BridgeMessageSchema back the validate* helpers", () => {
    expect(IRDocumentSchema.safeParse(makeMinimalDocument()).success).toBe(true);
    expect(BridgeMessageSchema.safeParse(makePing()).success).toBe(true);
  });
});
