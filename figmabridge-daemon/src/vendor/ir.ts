/**
 * Vendored FigmaBridge IR / protocol types.
 * ------------------------------------------------------------------------
 * This is a minimal, independently-buildable copy of the shape defined by
 * `figmabridge-core/src/ir.ts`. It is vendored (rather than imported) so
 * that `figmabridge-daemon` can be built and typechecked without a
 * workspace/monorepo dependency on the core package.
 *
 * Keep this file's shapes in sync with figmabridge-core's IR when the
 * schema changes upstream.
 */

// ---------------------------------------------------------------------------
// Primitive / shared types
// ---------------------------------------------------------------------------

export interface IRColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type IRDimensionMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";

export interface IRDimension {
  mode: IRDimensionMode;
  value: number;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export type IRLayoutMode = "NONE" | "HORIZONTAL" | "VERTICAL";
export type IRPrimaryAxisAlign = "START" | "CENTER" | "END" | "SPACE_BETWEEN";
export type IRCounterAxisAlign = "START" | "CENTER" | "END" | "STRETCH";
export type IRAxisSizingMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";
export type IRLayoutWrap = "NO_WRAP" | "WRAP";

export interface IRPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** A 2D offset in pixels. */
export interface IRPosition {
  x: number;
  y: number;
}

export interface IRLayout {
  mode: IRLayoutMode;
  primaryAxisAlign: IRPrimaryAxisAlign;
  counterAxisAlign: IRCounterAxisAlign;
  primaryAxisSizing: IRAxisSizingMode;
  counterAxisSizing: IRAxisSizingMode;
  width: IRDimension;
  height: IRDimension;
  padding: IRPadding;
  itemSpacing: number;
  counterAxisSpacing?: number;
  layoutWrap: IRLayoutWrap;
  /**
   * Offset of the node's top-left corner from its parent's top-left corner,
   * in pixels. Receivers use it to place children of a parent whose layout
   * mode is "NONE"; it is ignored inside auto-layout parents.
   */
  position?: IRPosition;
}

// ---------------------------------------------------------------------------
// Paint / fills / strokes
// ---------------------------------------------------------------------------

export type IRPaintType = "SOLID" | "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "IMAGE";

export interface IRGradientStop {
  position: number;
  color: IRColor;
}

export interface IRSolidPaint {
  type: "SOLID";
  color: IRColor;
  opacity?: number;
  visible?: boolean;
}

export type IRGradientTransform = [number, number, number, number, number, number];

export interface IRGradientLinearPaint {
  type: "GRADIENT_LINEAR";
  gradientStops: IRGradientStop[];
  gradientTransform: IRGradientTransform;
  opacity?: number;
  visible?: boolean;
}

export interface IRGradientRadialPaint {
  type: "GRADIENT_RADIAL";
  gradientStops: IRGradientStop[];
  gradientTransform: IRGradientTransform;
  opacity?: number;
  visible?: boolean;
}

export type IRImageScaleMode = "FILL" | "FIT" | "TILE" | "STRETCH";

export interface IRImagePaint {
  type: "IMAGE";
  imageHash: string;
  scaleMode: IRImageScaleMode;
  opacity?: number;
  visible?: boolean;
}

export type IRPaint = IRSolidPaint | IRGradientLinearPaint | IRGradientRadialPaint | IRImagePaint;

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

export type IREffectType = "DROP_SHADOW" | "INNER_SHADOW" | "LAYER_BLUR" | "BACKGROUND_BLUR";

export interface IREffectOffset {
  x: number;
  y: number;
}

export interface IRDropShadowEffect {
  type: "DROP_SHADOW";
  color: IRColor;
  offset: IREffectOffset;
  radius: number;
  spread: number;
  visible: boolean;
}

export interface IRInnerShadowEffect {
  type: "INNER_SHADOW";
  color: IRColor;
  offset: IREffectOffset;
  radius: number;
  spread: number;
  visible: boolean;
}

export interface IRLayerBlurEffect {
  type: "LAYER_BLUR";
  radius: number;
  visible: boolean;
}

export interface IRBackgroundBlurEffect {
  type: "BACKGROUND_BLUR";
  radius: number;
  visible: boolean;
}

export type IREffect = IRDropShadowEffect | IRInnerShadowEffect | IRLayerBlurEffect | IRBackgroundBlurEffect;

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

export type IRStrokeAlign = "INSIDE" | "CENTER" | "OUTSIDE";

export type IRBlendMode =
  | "NORMAL"
  | "DARKEN"
  | "MULTIPLY"
  | "COLOR_BURN"
  | "LIGHTEN"
  | "SCREEN"
  | "COLOR_DODGE"
  | "OVERLAY"
  | "SOFT_LIGHT"
  | "HARD_LIGHT"
  | "DIFFERENCE"
  | "EXCLUSION"
  | "HUE"
  | "SATURATION"
  | "COLOR"
  | "LUMINOSITY";

export interface IRCornerRadiusPerCorner {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export interface IRStyle {
  fills: IRPaint[];
  strokes: IRPaint[];
  strokeWeight: number;
  strokeAlign: IRStrokeAlign;
  cornerRadius: number | IRCornerRadiusPerCorner;
  effects: IREffect[];
  blendMode: IRBlendMode;
  opacity: number;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export type IRLineHeightUnit = "PIXELS" | "PERCENT" | "AUTO";

export interface IRLineHeight {
  unit: IRLineHeightUnit;
  value?: number;
}

export type IRLetterSpacingUnit = "PIXELS" | "PERCENT";

export interface IRLetterSpacing {
  unit: IRLetterSpacingUnit;
  value: number;
}

export type IRTextAlignHorizontal = "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
export type IRTextAlignVertical = "TOP" | "CENTER" | "BOTTOM";
export type IRTextAutoResize = "NONE" | "WIDTH_AND_HEIGHT" | "HEIGHT" | "TRUNCATE";
export type IRTextDecoration = "NONE" | "UNDERLINE" | "STRIKETHROUGH";
export type IRTextCase = "ORIGINAL" | "UPPER" | "LOWER" | "TITLE";

export interface IRText {
  characters: string;
  fontFamily: string;
  fontWeight: number;
  fontStyle: string;
  fontSize: number;
  lineHeight: IRLineHeight;
  letterSpacing: IRLetterSpacing;
  textAlignHorizontal: IRTextAlignHorizontal;
  textAlignVertical: IRTextAlignVertical;
  textAutoResize: IRTextAutoResize;
  textDecoration: IRTextDecoration;
  textCase: IRTextCase;
  fills: IRPaint[];
}

export interface IRTextStyleToken {
  fontFamily: string;
  fontWeight: number;
  fontStyle: string;
  fontSize: number;
  lineHeight: IRLineHeight;
  letterSpacing: IRLetterSpacing;
  textCase: IRTextCase;
  textDecoration: IRTextDecoration;
}

// ---------------------------------------------------------------------------
// Vector
// ---------------------------------------------------------------------------

export type IRVectorWindingRule = "NONZERO" | "EVENODD";

export interface IRVectorPath {
  windingRule: IRVectorWindingRule;
  data: string;
}

export interface IRVector {
  svgPath: string;
  fillGeometry: IRVectorPath[];
  strokeGeometry: IRVectorPath[];
}

// ---------------------------------------------------------------------------
// Image
// ---------------------------------------------------------------------------

export interface IRImageRef {
  imageHash: string;
  url?: string;
  bytes?: string;
  scaleMode: IRImageScaleMode;
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export type IRAssetType = "PNG" | "JPEG" | "SVG" | "WEBP" | "KTX2" | "FONT";

export interface IRAsset {
  hash: string;
  type: IRAssetType;
  url?: string;
  localPath?: string;
  width?: number;
  height?: number;
  mimeType: string;
}

// ---------------------------------------------------------------------------
// Constraints
// ---------------------------------------------------------------------------

export type IRConstraintValue = "MIN" | "CENTER" | "MAX" | "STRETCH" | "SCALE";

export interface IRConstraints {
  horizontal: IRConstraintValue;
  vertical: IRConstraintValue;
}

// ---------------------------------------------------------------------------
// Node
// ---------------------------------------------------------------------------

export type IRNodeType =
  | "FRAME"
  | "GROUP"
  | "TEXT"
  | "VECTOR"
  | "RECTANGLE"
  | "IMAGE"
  | "COMPONENT"
  | "INSTANCE";

export interface IRNode {
  id: string;
  name: string;
  type: IRNodeType;
  visible: boolean;
  locked: boolean;
  opacity: number;
  children: IRNode[];
  layout: IRLayout;
  style: IRStyle;
  text?: IRText;
  vector?: IRVector;
  image?: IRImageRef;
  componentKey?: string;
  variantProperties?: Record<string, string>;
  /** "BUTTON" when the node was recognised as something the user clicks. */
  role?: "BUTTON";
  /** True when the node clips its children to its bounds and corner radius. */
  clipsContent?: boolean;
  /** Prototype links (clicks only). */
  interactions?: Array<{
    trigger: "ON_CLICK";
    action: "NAVIGATE" | "OVERLAY" | "BACK" | "CLOSE_OVERLAY" | "OPEN_URL" | "EVENT" | "SET_VISIBILITY" | "OPEN_LEVEL" | "QUIT";
    destinationId?: string;
    destinationName?: string;
    url?: string;
    eventName?: string;
    targetId?: string;
    targetName?: string;
    visibility?: "SHOW" | "HIDE" | "TOGGLE";
    levelName?: string;
  }>;
  /** Events, actions and flow wired together (see figmabridge-core/src/ir.ts). */
  logic?: {
    nodes: Array<{
      id: string;
      x: number;
      y: number;
      event?: "CLICKED" | "PRESSED" | "RELEASED" | "HOVERED" | "UNHOVERED";
      action?: NonNullable<IRNode["interactions"]>[number];
      delay?: number;
      sequence?: number;
      print?: string;
    }>;
    links: Array<{ from: string; fromPin: string; to: string }>;
  };
  /** Looks for other interaction states, from the component's variants. */
  stateStyles?: { hovered?: IRStyle; pressed?: IRStyle; disabled?: IRStyle };
  constraints: IRConstraints;
}

// ---------------------------------------------------------------------------
// Design tokens
// ---------------------------------------------------------------------------

export interface IRDesignTokens {
  colors: Record<string, IRColor>;
  typography: Record<string, IRTextStyleToken>;
  spacing: Record<string, number>;
  radii: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export interface IRDocument {
  schemaVersion: "1.0.0";
  documentId: string;
  name: string;
  lastModified: number;
  root: IRNode;
  tokens: IRDesignTokens;
  assets: IRAsset[];
}

// ---------------------------------------------------------------------------
// JSON Patch (RFC 6902)
// ---------------------------------------------------------------------------

export type JsonPatchOp = "add" | "remove" | "replace" | "move" | "copy" | "test";

export interface JsonPatchOperation {
  op: JsonPatchOp;
  path: string;
  from?: string;
  value?: unknown;
}

// ---------------------------------------------------------------------------
// WebSocket protocol message envelope
// ---------------------------------------------------------------------------

export type BridgeClientType = "PLUGIN" | "ENGINE";

interface IRBridgeMessageBase {
  /** UUID v4 string uniquely identifying this message. */
  id: string;
  /** Epoch milliseconds when the message was created. */
  timestamp: number;
}

export interface FullSyncMessage extends IRBridgeMessageBase {
  type: "FULL_SYNC";
  document: IRDocument;
}

export interface PatchMessage extends IRBridgeMessageBase {
  type: "PATCH";
  documentId: string;
  /** Monotonically increasing version number the patch set is based on. */
  baseVersion: number;
  patches: JsonPatchOperation[];
}

export interface AssetMessage extends IRBridgeMessageBase {
  type: "ASSET";
  asset: IRAsset;
  /** Base64-encoded binary payload of the asset, when transported inline. */
  dataBase64?: string;
}

export interface HelloMessage extends IRBridgeMessageBase {
  type: "HELLO";
  clientType: BridgeClientType;
  clientName: string;
  protocolVersion: string;
}

export interface AckMessage extends IRBridgeMessageBase {
  type: "ACK";
  messageId: string;
  ok: boolean;
  error?: string;
}

export interface PingMessage extends IRBridgeMessageBase {
  type: "PING";
}

export interface PongMessage extends IRBridgeMessageBase {
  type: "PONG";
}

/** Discriminated union of every message that may cross the FigmaBridge WebSocket wire. */
export type BridgeMessage =
  | FullSyncMessage
  | PatchMessage
  | AssetMessage
  | HelloMessage
  | AckMessage
  | PingMessage
  | PongMessage;

export type BridgeMessageType = BridgeMessage["type"];

// ---------------------------------------------------------------------------
// Protocol helpers (vendored equivalents of figmabridge-core's protocol.ts)
// ---------------------------------------------------------------------------

/** FigmaBridge wire protocol version. Bump on breaking message-shape changes. */
export const PROTOCOL_VERSION = "1.0.0";

/** Default TCP port the daemon listens on. */
export const DEFAULT_PORT = 4300;

/**
 * Generates a RFC-4122 v4 UUID for use as a BridgeMessage id.
 * Uses Node's crypto.randomUUID when available, falling back to a
 * Math.random-based generator otherwise (keeps this file dependency-free).
 */
export function createMessageId(): string {
  const g = globalThis as unknown as { crypto?: { randomUUID?: () => string } };
  if (g.crypto && typeof g.crypto.randomUUID === "function") {
    return g.crypto.randomUUID();
  }
  let uuid = "";
  for (let i = 0; i < 32; i++) {
    const r = (Math.random() * 16) | 0;
    let v: number;
    if (i === 12) {
      v = 4;
    } else if (i === 16) {
      v = (r & 0x3) | 0x8;
    } else {
      v = r;
    }
    uuid += v.toString(16);
    if (i === 7 || i === 11 || i === 15 || i === 19) uuid += "-";
  }
  return uuid;
}

/** Serializes a BridgeMessage to a JSON string for transport over the wire. */
export function serializeMessage(message: BridgeMessage): string {
  return JSON.stringify(message);
}

/**
 * Deserializes and validates a raw wire payload into a BridgeMessage.
 * Throws a descriptive Error if the payload is not valid JSON or does not
 * look like a well-formed BridgeMessage envelope.
 */
export function deserializeMessage(raw: string): BridgeMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`deserializeMessage: invalid JSON payload: ${(err as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("deserializeMessage: payload is not an object");
  }
  const candidate = parsed as Partial<BridgeMessage>;
  if (typeof candidate.type !== "string") {
    throw new Error("deserializeMessage: missing 'type' field");
  }
  if (typeof candidate.id !== "string") {
    throw new Error("deserializeMessage: missing 'id' field");
  }
  if (typeof candidate.timestamp !== "number") {
    throw new Error("deserializeMessage: missing 'timestamp' field");
  }
  const validTypes: BridgeMessageType[] = [
    "FULL_SYNC",
    "PATCH",
    "ASSET",
    "HELLO",
    "ACK",
    "PING",
    "PONG",
  ];
  if (!validTypes.includes(candidate.type as BridgeMessageType)) {
    throw new Error(`deserializeMessage: unknown message type '${candidate.type}'`);
  }
  return candidate as BridgeMessage;
}
