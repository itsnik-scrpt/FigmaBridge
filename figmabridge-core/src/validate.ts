/**
 * Zod runtime validation schemas mirroring every interface declared in
 * `ir.ts`. These schemas are the single runtime source of truth for
 * validating IR documents and bridge protocol messages received over the
 * wire (from the Figma plugin, from engine clients, or from disk).
 */

import { z } from "zod";
import type {
  AckMessage,
  AssetMessage,
  BridgeMessage,
  FullSyncMessage,
  HelloMessage,
  IRAsset,
  IRColor,
  IRConstraints,
  IRDesignTokens,
  IRDimension,
  IRDocument,
  IREffect,
  IRImageRef,
  IRLayout,
  IRNode,
  IRPaint,
  IRStyle,
  IRText,
  IRTextStyleToken,
  IRVector,
  IRVectorPath,
  JsonPatchOperation,
  PatchMessage,
  PingMessage,
  PongMessage,
} from "./ir";

// ---------------------------------------------------------------------------
// Type-level equality assertion helper
// ---------------------------------------------------------------------------

/**
 * Resolves to `true` when types `A` and `B` are mutually assignable
 * (structurally equivalent), and `false` otherwise. Used purely at the type
 * level to assert that a zod schema's inferred output type exactly matches
 * its corresponding hand-written TS interface.
 */
type AssertEqual<A, B> = A extends B ? (B extends A ? true : false) : false;

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

/**
 * Thrown by `validateIRDocument` / `validateBridgeMessage` whenever the
 * supplied data does not conform to the expected schema. Carries the full
 * list of zod issues (including JSON-pointer-like `path` arrays) so callers
 * can surface precise, actionable error messages.
 */
export class BridgeValidationError extends Error {
  public readonly issues: z.ZodIssue[];

  constructor(message: string, issues: z.ZodIssue[]) {
    super(message);
    this.name = "BridgeValidationError";
    this.issues = issues;
    // Maintain proper prototype chain when compiling down to ES2020 targets.
    Object.setPrototypeOf(this, BridgeValidationError.prototype);
  }

  /** Renders each issue as a single-line "path: message" string. */
  public formatIssues(): string {
    return this.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
        return `${path}: ${issue.message}`;
      })
      .join("; ");
  }
}

function issuesToError(prefix: string, error: z.ZodError): BridgeValidationError {
  const detail = error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
  return new BridgeValidationError(`${prefix}: ${detail}`, error.issues);
}

// ---------------------------------------------------------------------------
// Primitive / shared schemas
// ---------------------------------------------------------------------------

export const IRColorSchema: z.ZodType<IRColor> = z.object({
  r: z.number().min(0).max(1),
  g: z.number().min(0).max(1),
  b: z.number().min(0).max(1),
  a: z.number().min(0).max(1),
});

const IRDimensionModeSchema = z.union([
  z.literal("FIXED"),
  z.literal("HUG_CONTENT"),
  z.literal("FILL_CONTAINER"),
]);

export const IRDimensionSchema: z.ZodType<IRDimension> = z.object({
  mode: IRDimensionModeSchema,
  value: z.number(),
});

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

const IRLayoutModeSchema = z.union([
  z.literal("NONE"),
  z.literal("HORIZONTAL"),
  z.literal("VERTICAL"),
]);

const IRPrimaryAxisAlignSchema = z.union([
  z.literal("START"),
  z.literal("CENTER"),
  z.literal("END"),
  z.literal("SPACE_BETWEEN"),
]);

const IRCounterAxisAlignSchema = z.union([
  z.literal("START"),
  z.literal("CENTER"),
  z.literal("END"),
  z.literal("STRETCH"),
]);

const IRAxisSizingModeSchema = z.union([
  z.literal("FIXED"),
  z.literal("HUG_CONTENT"),
  z.literal("FILL_CONTAINER"),
]);

const IRLayoutWrapSchema = z.union([z.literal("NO_WRAP"), z.literal("WRAP")]);

const IRPaddingSchema = z.object({
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
  left: z.number(),
});

export const IRLayoutSchema: z.ZodType<IRLayout> = z.object({
  mode: IRLayoutModeSchema,
  primaryAxisAlign: IRPrimaryAxisAlignSchema,
  counterAxisAlign: IRCounterAxisAlignSchema,
  primaryAxisSizing: IRAxisSizingModeSchema,
  counterAxisSizing: IRAxisSizingModeSchema,
  width: IRDimensionSchema,
  height: IRDimensionSchema,
  padding: IRPaddingSchema,
  itemSpacing: z.number(),
  counterAxisSpacing: z.number().optional(),
  layoutWrap: IRLayoutWrapSchema,
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});

// ---------------------------------------------------------------------------
// Paint
// ---------------------------------------------------------------------------

const IRGradientStopSchema = z.object({
  position: z.number().min(0).max(1),
  color: IRColorSchema,
});

const IRGradientTransformSchema = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
]);

const IRImageScaleModeSchema = z.union([
  z.literal("FILL"),
  z.literal("FIT"),
  z.literal("TILE"),
  z.literal("STRETCH"),
]);

const IRSolidPaintSchema = z.object({
  type: z.literal("SOLID"),
  color: IRColorSchema,
  opacity: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(),
});

const IRGradientLinearPaintSchema = z.object({
  type: z.literal("GRADIENT_LINEAR"),
  gradientStops: z.array(IRGradientStopSchema),
  gradientTransform: IRGradientTransformSchema,
  opacity: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(),
});

const IRGradientRadialPaintSchema = z.object({
  type: z.literal("GRADIENT_RADIAL"),
  gradientStops: z.array(IRGradientStopSchema),
  gradientTransform: IRGradientTransformSchema,
  opacity: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(),
});

const IRImagePaintSchema = z.object({
  type: z.literal("IMAGE"),
  imageHash: z.string(),
  scaleMode: IRImageScaleModeSchema,
  opacity: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(),
});

export const IRPaintSchema: z.ZodType<IRPaint> = z.discriminatedUnion("type", [
  IRSolidPaintSchema,
  IRGradientLinearPaintSchema,
  IRGradientRadialPaintSchema,
  IRImagePaintSchema,
]);

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

const IREffectOffsetSchema = z.object({
  x: z.number(),
  y: z.number(),
});

const IRDropShadowEffectSchema = z.object({
  type: z.literal("DROP_SHADOW"),
  color: IRColorSchema,
  offset: IREffectOffsetSchema,
  radius: z.number(),
  spread: z.number(),
  visible: z.boolean(),
});

const IRInnerShadowEffectSchema = z.object({
  type: z.literal("INNER_SHADOW"),
  color: IRColorSchema,
  offset: IREffectOffsetSchema,
  radius: z.number(),
  spread: z.number(),
  visible: z.boolean(),
});

const IRLayerBlurEffectSchema = z.object({
  type: z.literal("LAYER_BLUR"),
  radius: z.number(),
  visible: z.boolean(),
});

const IRBackgroundBlurEffectSchema = z.object({
  type: z.literal("BACKGROUND_BLUR"),
  radius: z.number(),
  visible: z.boolean(),
});

export const IREffectSchema: z.ZodType<IREffect> = z.discriminatedUnion(
  "type",
  [
    IRDropShadowEffectSchema,
    IRInnerShadowEffectSchema,
    IRLayerBlurEffectSchema,
    IRBackgroundBlurEffectSchema,
  ]
);

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

const IRStrokeAlignSchema = z.union([
  z.literal("INSIDE"),
  z.literal("CENTER"),
  z.literal("OUTSIDE"),
]);

const IRBlendModeSchema = z.union([
  z.literal("NORMAL"),
  z.literal("DARKEN"),
  z.literal("MULTIPLY"),
  z.literal("COLOR_BURN"),
  z.literal("LIGHTEN"),
  z.literal("SCREEN"),
  z.literal("COLOR_DODGE"),
  z.literal("OVERLAY"),
  z.literal("SOFT_LIGHT"),
  z.literal("HARD_LIGHT"),
  z.literal("DIFFERENCE"),
  z.literal("EXCLUSION"),
  z.literal("HUE"),
  z.literal("SATURATION"),
  z.literal("COLOR"),
  z.literal("LUMINOSITY"),
]);

const IRCornerRadiusPerCornerSchema = z.object({
  topLeft: z.number(),
  topRight: z.number(),
  bottomRight: z.number(),
  bottomLeft: z.number(),
});

const IRCornerRadiusSchema = z.union([
  z.number(),
  IRCornerRadiusPerCornerSchema,
]);

export const IRStyleSchema: z.ZodType<IRStyle> = z.object({
  fills: z.array(IRPaintSchema),
  strokes: z.array(IRPaintSchema),
  strokeWeight: z.number(),
  strokeAlign: IRStrokeAlignSchema,
  cornerRadius: IRCornerRadiusSchema,
  effects: z.array(IREffectSchema),
  blendMode: IRBlendModeSchema,
  opacity: z.number().min(0).max(1),
});

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const IRLineHeightUnitSchema = z.union([
  z.literal("PIXELS"),
  z.literal("PERCENT"),
  z.literal("AUTO"),
]);

const IRLineHeightSchema = z.object({
  unit: IRLineHeightUnitSchema,
  value: z.number().optional(),
});

const IRLetterSpacingUnitSchema = z.union([
  z.literal("PIXELS"),
  z.literal("PERCENT"),
]);

const IRLetterSpacingSchema = z.object({
  unit: IRLetterSpacingUnitSchema,
  value: z.number(),
});

const IRTextAlignHorizontalSchema = z.union([
  z.literal("LEFT"),
  z.literal("CENTER"),
  z.literal("RIGHT"),
  z.literal("JUSTIFIED"),
]);

const IRTextAlignVerticalSchema = z.union([
  z.literal("TOP"),
  z.literal("CENTER"),
  z.literal("BOTTOM"),
]);

const IRTextAutoResizeSchema = z.union([
  z.literal("NONE"),
  z.literal("WIDTH_AND_HEIGHT"),
  z.literal("HEIGHT"),
  z.literal("TRUNCATE"),
]);

const IRTextDecorationSchema = z.union([
  z.literal("NONE"),
  z.literal("UNDERLINE"),
  z.literal("STRIKETHROUGH"),
]);

const IRTextCaseSchema = z.union([
  z.literal("ORIGINAL"),
  z.literal("UPPER"),
  z.literal("LOWER"),
  z.literal("TITLE"),
]);

export const IRTextSchema: z.ZodType<IRText> = z.object({
  characters: z.string(),
  fontFamily: z.string(),
  fontWeight: z.number().min(100).max(900),
  fontStyle: z.string(),
  fontSize: z.number().positive(),
  lineHeight: IRLineHeightSchema,
  letterSpacing: IRLetterSpacingSchema,
  textAlignHorizontal: IRTextAlignHorizontalSchema,
  textAlignVertical: IRTextAlignVerticalSchema,
  textAutoResize: IRTextAutoResizeSchema,
  textDecoration: IRTextDecorationSchema,
  textCase: IRTextCaseSchema,
  fills: z.array(IRPaintSchema),
});

export const IRTextStyleTokenSchema: z.ZodType<IRTextStyleToken> = z.object({
  fontFamily: z.string(),
  fontWeight: z.number().min(100).max(900),
  fontStyle: z.string(),
  fontSize: z.number().positive(),
  lineHeight: IRLineHeightSchema,
  letterSpacing: IRLetterSpacingSchema,
  textCase: IRTextCaseSchema,
  textDecoration: IRTextDecorationSchema,
});

// ---------------------------------------------------------------------------
// Vector
// ---------------------------------------------------------------------------

const IRVectorWindingRuleSchema = z.union([
  z.literal("NONZERO"),
  z.literal("EVENODD"),
]);

const IRVectorPathSchema: z.ZodType<IRVectorPath> = z.object({
  windingRule: IRVectorWindingRuleSchema,
  data: z.string(),
});

export const IRVectorSchema: z.ZodType<IRVector> = z.object({
  svgPath: z.string(),
  fillGeometry: z.array(IRVectorPathSchema),
  strokeGeometry: z.array(IRVectorPathSchema),
});

// ---------------------------------------------------------------------------
// Image
// ---------------------------------------------------------------------------

export const IRImageRefSchema: z.ZodType<IRImageRef> = z.object({
  imageHash: z.string(),
  url: z.string().optional(),
  bytes: z.string().optional(),
  scaleMode: IRImageScaleModeSchema,
});

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

const IRAssetTypeSchema = z.union([
  z.literal("PNG"),
  z.literal("JPEG"),
  z.literal("SVG"),
  z.literal("WEBP"),
  z.literal("KTX2"),
  z.literal("FONT"),
]);

export const IRAssetSchema: z.ZodType<IRAsset> = z.object({
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "hash must be a lowercase hex-encoded SHA-256 digest"),
  type: IRAssetTypeSchema,
  url: z.string().optional(),
  localPath: z.string().optional(),
  width: z.number().nonnegative().optional(),
  height: z.number().nonnegative().optional(),
  mimeType: z.string(),
});

// ---------------------------------------------------------------------------
// Constraints
// ---------------------------------------------------------------------------

const IRConstraintValueSchema = z.union([
  z.literal("MIN"),
  z.literal("CENTER"),
  z.literal("MAX"),
  z.literal("STRETCH"),
  z.literal("SCALE"),
]);

export const IRConstraintsSchema: z.ZodType<IRConstraints> = z.object({
  horizontal: IRConstraintValueSchema,
  vertical: IRConstraintValueSchema,
});

// ---------------------------------------------------------------------------
// Node (recursive)
// ---------------------------------------------------------------------------

const IRNodeTypeSchema = z.union([
  z.literal("FRAME"),
  z.literal("GROUP"),
  z.literal("TEXT"),
  z.literal("VECTOR"),
  z.literal("RECTANGLE"),
  z.literal("IMAGE"),
  z.literal("COMPONENT"),
  z.literal("INSTANCE"),
]);

const IRInteractionSchema = z
  .object({
    trigger: z.literal("ON_CLICK"),
    action: z.union([
      z.literal("NAVIGATE"),
      z.literal("OVERLAY"),
      z.literal("BACK"),
      z.literal("CLOSE_OVERLAY"),
      z.literal("OPEN_URL"),
      z.literal("EVENT"),
      z.literal("SET_VISIBILITY"),
      z.literal("OPEN_LEVEL"),
      z.literal("QUIT"),
    ]),
    destinationId: z.string().optional(),
    destinationName: z.string().optional(),
    url: z.string().optional(),
    eventName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
    targetId: z.string().optional(),
    targetName: z.string().optional(),
    visibility: z.union([z.literal("SHOW"), z.literal("HIDE"), z.literal("TOGGLE")]).optional(),
    levelName: z.string().optional(),
  })
  .refine((interaction) => (interaction.action !== "NAVIGATE" && interaction.action !== "OVERLAY") || !!interaction.destinationId, {
    message: "NAVIGATE and OVERLAY need a destinationId",
  })
  .refine((interaction) => interaction.action !== "OPEN_URL" || !!interaction.url, {
    message: "OPEN_URL needs a url",
  })
  .refine((interaction) => interaction.action !== "EVENT" || !!interaction.eventName, {
    message: "EVENT needs an eventName",
  })
  .refine((interaction) => interaction.action !== "SET_VISIBILITY" || (!!interaction.targetId && !!interaction.visibility), {
    message: "SET_VISIBILITY needs a targetId and a visibility",
  })
  .refine((interaction) => interaction.action !== "OPEN_LEVEL" || !!interaction.levelName, {
    message: "OPEN_LEVEL needs a levelName",
  });

const IRLogicNodeSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    y: z.number(),
    event: z
      .union([z.literal("CLICKED"), z.literal("PRESSED"), z.literal("RELEASED"), z.literal("HOVERED"), z.literal("UNHOVERED")])
      .optional(),
    action: IRInteractionSchema.optional(),
    delay: z.number().min(0).max(3600).optional(),
    sequence: z.number().int().min(2).max(8).optional(),
    print: z.string().optional(),
  })
  .refine(
    (node) =>
      [node.event, node.action, node.delay, node.sequence, node.print].filter((value) => value !== undefined).length === 1,
    { message: "a logic node is exactly one of event, action, delay, sequence or print" }
  );

const IRLogicGraphSchema = z
  .object({
    nodes: z.array(IRLogicNodeSchema),
    links: z.array(z.object({ from: z.string(), fromPin: z.string(), to: z.string() })),
  })
  .refine((graph) => new Set(graph.nodes.map((node) => node.id)).size === graph.nodes.length, {
    message: "logic node ids must be unique",
  })
  .refine(
    (graph) => {
      const ids = new Set(graph.nodes.map((node) => node.id));
      return graph.links.every((link) => ids.has(link.from) && ids.has(link.to));
    },
    { message: "every link must connect two nodes of the graph" }
  );

const IRStateStylesSchema = z.object({
  hovered: IRStyleSchema.optional(),
  pressed: IRStyleSchema.optional(),
  disabled: IRStyleSchema.optional(),
});

// `z.lazy` is required because IRNode is recursive via `children`.
export const IRNodeSchema: z.ZodType<IRNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    type: IRNodeTypeSchema,
    visible: z.boolean(),
    locked: z.boolean(),
    opacity: z.number().min(0).max(1),
    children: z.array(IRNodeSchema),
    layout: IRLayoutSchema,
    style: IRStyleSchema,
    text: IRTextSchema.optional(),
    vector: IRVectorSchema.optional(),
    image: IRImageRefSchema.optional(),
    componentKey: z.string().optional(),
    variantProperties: z.record(z.string(), z.string()).optional(),
    role: z.literal("BUTTON").optional(),
    clipsContent: z.boolean().optional(),
    interactions: z.array(IRInteractionSchema).optional(),
    logic: IRLogicGraphSchema.optional(),
    stateStyles: IRStateStylesSchema.optional(),
    constraints: IRConstraintsSchema,
  })
);

// ---------------------------------------------------------------------------
// Design tokens
// ---------------------------------------------------------------------------

export const IRDesignTokensSchema: z.ZodType<IRDesignTokens> = z.object({
  colors: z.record(z.string(), IRColorSchema),
  typography: z.record(z.string(), IRTextStyleTokenSchema),
  spacing: z.record(z.string(), z.number()),
  radii: z.record(z.string(), z.number()),
});

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export const IRDocumentSchema: z.ZodType<IRDocument> = z.object({
  schemaVersion: z.literal("1.0.0"),
  documentId: z.string(),
  name: z.string(),
  lastModified: z.number(),
  root: IRNodeSchema,
  tokens: IRDesignTokensSchema,
  assets: z.array(IRAssetSchema),
});

// ---------------------------------------------------------------------------
// JSON Patch (RFC 6902)
// ---------------------------------------------------------------------------

const JsonPatchOpSchema = z.union([
  z.literal("add"),
  z.literal("remove"),
  z.literal("replace"),
  z.literal("move"),
  z.literal("copy"),
  z.literal("test"),
]);

export const JsonPatchOperationSchema: z.ZodType<JsonPatchOperation> = z.object(
  {
    op: JsonPatchOpSchema,
    path: z.string(),
    from: z.string().optional(),
    value: z.unknown().optional(),
  }
);

// ---------------------------------------------------------------------------
// Bridge protocol messages
// ---------------------------------------------------------------------------

const BridgeMessageBaseShape = {
  id: z.string(),
  timestamp: z.number(),
};

const FullSyncMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("FULL_SYNC"),
  document: IRDocumentSchema,
});

const PatchMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("PATCH"),
  documentId: z.string(),
  baseVersion: z.number(),
  patches: z.array(JsonPatchOperationSchema),
});

const AssetMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("ASSET"),
  asset: IRAssetSchema,
  dataBase64: z.string().optional(),
});

const BridgeClientTypeSchema = z.union([
  z.literal("PLUGIN"),
  z.literal("ENGINE"),
]);

const HelloMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("HELLO"),
  clientType: BridgeClientTypeSchema,
  clientName: z.string(),
  protocolVersion: z.string(),
});

const AckMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("ACK"),
  messageId: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
});

const PingMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("PING"),
});

const PongMessageSchema = z.object({
  ...BridgeMessageBaseShape,
  type: z.literal("PONG"),
});

// Compile-time assertions ensuring each concrete zod object schema's static
// output type matches the corresponding hand-written TS interface exactly.
/* eslint-disable @typescript-eslint/no-unused-vars */
type AssertFullSync = AssertEqual<z.infer<typeof FullSyncMessageSchema>, FullSyncMessage>;
type AssertPatch = AssertEqual<z.infer<typeof PatchMessageSchema>, PatchMessage>;
type AssertAsset = AssertEqual<z.infer<typeof AssetMessageSchema>, AssetMessage>;
type AssertHello = AssertEqual<z.infer<typeof HelloMessageSchema>, HelloMessage>;
type AssertAck = AssertEqual<z.infer<typeof AckMessageSchema>, AckMessage>;
type AssertPing = AssertEqual<z.infer<typeof PingMessageSchema>, PingMessage>;
type AssertPong = AssertEqual<z.infer<typeof PongMessageSchema>, PongMessage>;
const _assertFullSync: AssertFullSync = true;
const _assertPatch: AssertPatch = true;
const _assertAsset: AssertAsset = true;
const _assertHello: AssertHello = true;
const _assertAck: AssertAck = true;
const _assertPing: AssertPing = true;
const _assertPong: AssertPong = true;
void _assertFullSync;
void _assertPatch;
void _assertAsset;
void _assertHello;
void _assertAck;
void _assertPing;
void _assertPong;
/* eslint-enable @typescript-eslint/no-unused-vars */

export const BridgeMessageSchema: z.ZodType<BridgeMessage> = z.discriminatedUnion(
  "type",
  [
    FullSyncMessageSchema,
    PatchMessageSchema,
    AssetMessageSchema,
    HelloMessageSchema,
    AckMessageSchema,
    PingMessageSchema,
    PongMessageSchema,
  ]
);

// ---------------------------------------------------------------------------
// Public validation API
// ---------------------------------------------------------------------------

/**
 * Validates `data` against the IRDocument schema, returning the strongly
 * typed document on success.
 *
 * @throws {BridgeValidationError} when `data` does not conform to the schema.
 */
export function validateIRDocument(data: unknown): IRDocument {
  const result = IRDocumentSchema.safeParse(data);
  if (!result.success) {
    throw issuesToError("Invalid IRDocument", result.error);
  }
  return result.data;
}

/**
 * Validates `data` against the IRDocument schema without throwing. Returns a
 * discriminated result object indicating success or failure.
 */
export function safeValidateIRDocument(
  data: unknown
):
  | { success: true; data: IRDocument }
  | { success: false; error: BridgeValidationError } {
  const result = IRDocumentSchema.safeParse(data);
  if (!result.success) {
    return { success: false, error: issuesToError("Invalid IRDocument", result.error) };
  }
  return { success: true, data: result.data };
}

/**
 * Validates `data` against the BridgeMessage discriminated union schema,
 * returning the strongly typed message on success.
 *
 * @throws {BridgeValidationError} when `data` does not conform to any known
 * bridge message shape.
 */
export function validateBridgeMessage(data: unknown): BridgeMessage {
  const result = BridgeMessageSchema.safeParse(data);
  if (!result.success) {
    throw issuesToError("Invalid BridgeMessage", result.error);
  }
  return result.data;
}

/**
 * Validates `data` against the BridgeMessage schema without throwing.
 * Returns a discriminated result object indicating success or failure.
 */
export function safeValidateBridgeMessage(
  data: unknown
):
  | { success: true; data: BridgeMessage }
  | { success: false; error: BridgeValidationError } {
  const result = BridgeMessageSchema.safeParse(data);
  if (!result.success) {
    return {
      success: false,
      error: issuesToError("Invalid BridgeMessage", result.error),
    };
  }
  return { success: true, data: result.data };
}
