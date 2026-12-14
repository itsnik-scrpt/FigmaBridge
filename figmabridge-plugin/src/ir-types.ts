// GENERATED FILE - DO NOT EDIT.
// Copied from figmabridge-core/src/ir.ts by scripts/sync-vendored.js.
// Edit the core file, then run `npm run sync:vendored`.

/**
 * FigmaBridge Intermediate Representation (IR) v1
 * ------------------------------------------------
 * Complete TypeScript interface definitions describing the FigmaBridge IR
 * schema used to transport Figma document structure to game-engine UI
 * runtimes (Unity, Unreal, Godot, custom engines) over the FigmaBridge
 * WebSocket protocol.
 *
 * This file is the single source of truth for the shape of the IR. The
 * zod schemas in `validate.ts` and the JSON Schema in
 * `FigmaBridgeIR.v1.json` must mirror these types exactly.
 */

// ---------------------------------------------------------------------------
// Primitive / shared types
// ---------------------------------------------------------------------------

/** RGBA color with each channel expressed as a float in the range [0, 1]. */
export interface IRColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Sizing mode for a single axis (width or height) of a node's layout box. */
export type IRDimensionMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";

/** A single-axis dimension: how it is sized, and its resolved value. */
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
  /** Spacing between wrapped lines on the counter axis. Only relevant when layoutWrap is "WRAP". */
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

export type IRPaintType =
  | "SOLID"
  | "GRADIENT_LINEAR"
  | "GRADIENT_RADIAL"
  | "IMAGE";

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

/**
 * A 2x3 affine transform matrix flattened row-major as a 6-tuple:
 * [a, b, c, d, tx, ty], matching Figma's gradient transform representation.
 */
export type IRGradientTransform = [
  number,
  number,
  number,
  number,
  number,
  number
];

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

/** Discriminated union of all supported paint (fill/stroke) types. */
export type IRPaint =
  | IRSolidPaint
  | IRGradientLinearPaint
  | IRGradientRadialPaint
  | IRImagePaint;

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

export type IREffectType =
  | "DROP_SHADOW"
  | "INNER_SHADOW"
  | "LAYER_BLUR"
  | "BACKGROUND_BLUR";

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

/** Discriminated union of all supported visual effect types. */
export type IREffect =
  | IRDropShadowEffect
  | IRInnerShadowEffect
  | IRLayerBlurEffect
  | IRBackgroundBlurEffect;

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

export type IRStrokeAlign = "INSIDE" | "CENTER" | "OUTSIDE";

/** Figma blend modes, expressed as a string union. */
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
  /** Required for PIXELS and PERCENT units; omitted (or ignored) for AUTO. */
  value?: number;
}

export type IRLetterSpacingUnit = "PIXELS" | "PERCENT";

export interface IRLetterSpacing {
  unit: IRLetterSpacingUnit;
  value: number;
}

export type IRTextAlignHorizontal = "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";

export type IRTextAlignVertical = "TOP" | "CENTER" | "BOTTOM";

export type IRTextAutoResize =
  | "NONE"
  | "WIDTH_AND_HEIGHT"
  | "HEIGHT"
  | "TRUNCATE";

export type IRTextDecoration = "NONE" | "UNDERLINE" | "STRIKETHROUGH";

export type IRTextCase = "ORIGINAL" | "UPPER" | "LOWER" | "TITLE";

export interface IRText {
  characters: string;
  fontFamily: string;
  /** Numeric font weight, e.g. 100 (Thin) through 900 (Black). */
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

/** Reduced text-style token subset used inside IRDesignTokens.typography. */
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
  /** SVG-style path data string, e.g. "M0 0L10 0L10 10Z". */
  data: string;
}

export interface IRVector {
  /** Flattened single SVG path string representing the full vector outline. */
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
  /** Base64-encoded raw image bytes, used for inline/offline transport. */
  bytes?: string;
  scaleMode: IRImageScaleMode;
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export type IRAssetType = "PNG" | "JPEG" | "SVG" | "WEBP" | "KTX2" | "FONT";

export interface IRAsset {
  /** Lowercase hex-encoded SHA-256 digest of the asset's binary content. */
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

/**
 * What a node is for, when it is more than its looks. "BUTTON": something
 * the user clicks or taps (a button, chip, tab or pill). Receivers can map
 * it to their own button widget; others draw it like any other frame.
 */
export type IRNodeRole = "BUTTON";

/**
 * What a click does.
 *
 * From prototype links or from the plugin's action editor:
 * - NAVIGATE, OVERLAY: go to another top-level frame (destinationId).
 * - BACK, CLOSE_OVERLAY: return to the previous frame.
 * - OPEN_URL: open `url`.
 *
 * From the plugin's action editor only (game actions):
 * - EVENT: run the engine-side event called `eventName` (a Blueprint
 *   custom event in Unreal).
 * - SET_VISIBILITY: show, hide or toggle the layer `targetId`.
 * - OPEN_LEVEL: load the level `levelName`.
 * - QUIT: quit the game.
 */
export type IRInteractionAction =
  | "NAVIGATE"
  | "OVERLAY"
  | "BACK"
  | "CLOSE_OVERLAY"
  | "OPEN_URL"
  | "EVENT"
  | "SET_VISIBILITY"
  | "OPEN_LEVEL"
  | "QUIT";

export type IRVisibilityChange = "SHOW" | "HIDE" | "TOGGLE";

/** Something that happens when a node is clicked. Runs in list order. */
export interface IRInteraction {
  trigger: "ON_CLICK";
  action: IRInteractionAction;
  /** Node id of the destination frame, for NAVIGATE and OVERLAY. */
  destinationId?: string;
  /** Name of the destination frame, for display. */
  destinationName?: string;
  /** For OPEN_URL. */
  url?: string;
  /** For EVENT: a name made of letters, digits and underscores, starting with a letter. */
  eventName?: string;
  /** Node id of the layer to change, for SET_VISIBILITY. */
  targetId?: string;
  /** Name of that layer, for display. */
  targetName?: string;
  /** For SET_VISIBILITY. */
  visibility?: IRVisibilityChange;
  /** For OPEN_LEVEL. */
  levelName?: string;
}

/** Events a logic graph can start from. */
export type IRLogicEvent = "CLICKED" | "PRESSED" | "RELEASED" | "HOVERED" | "UNHOVERED";

/**
 * One node of a logic graph. Exactly one of `event`, `action`, `delay`,
 * `sequence` and `print` is set:
 * - event: where execution starts. Output pin "then".
 * - action: does something (see IRInteraction; its `trigger` is ignored).
 *   Input pin "exec", output pin "then".
 * - delay: waits this many seconds. Input "exec", output "then".
 * - sequence: runs its outputs in order. Input "exec", outputs "then_0" to
 *   "then_<sequence - 1>".
 * - print: shows this text on screen, for debugging. Input "exec", output "then".
 */
export interface IRLogicNode {
  id: string;
  /** Position in the editor, in graph units. */
  x: number;
  y: number;
  event?: IRLogicEvent;
  action?: IRInteraction;
  delay?: number;
  sequence?: number;
  print?: string;
}

/** An execution wire from an output pin of one node to the input of another. */
export interface IRLogicLink {
  from: string;
  fromPin: string;
  to: string;
}

/**
 * What happens when the user interacts with a node, drawn as a graph of
 * events, actions and flow control (like an Unreal Blueprint event graph).
 */
export interface IRLogicGraph {
  nodes: IRLogicNode[];
  links: IRLogicLink[];
}

/**
 * How a node looks in its other interaction states, taken from the matching
 * variants of its component ("State=Hover", "State=Pressed", ...). Only the
 * node's own surface is carried, not its children.
 */
export interface IRStateStyles {
  hovered?: IRStyle;
  pressed?: IRStyle;
  disabled?: IRStyle;
}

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
  /** Present when type === "TEXT". */
  text?: IRText;
  /** Present when type === "VECTOR". */
  vector?: IRVector;
  /**
   * Present when type === "IMAGE". May also be present on a "VECTOR" node,
   * or on a "TEXT" node containing emoji: there it is a transparent picture
   * of the node as the design tool renders it, for receivers that cannot
   * draw the shape or the glyphs themselves. Receivers that can should
   * ignore it on those nodes.
   */
  image?: IRImageRef;
  /** Present when type === "COMPONENT" or "INSTANCE"; identifies the source component. */
  componentKey?: string;
  /** Present when type === "INSTANCE"; the resolved variant property map. */
  variantProperties?: Record<string, string>;
  /** Present when the node was recognised as interactive; see IRNodeRole. */
  role?: IRNodeRole;
  /**
   * True when the node hides whatever of its children falls outside it,
   * following its corner radius (Figma's "Clip content"). Absent means false.
   */
  clipsContent?: boolean;
  /**
   * What a click does, as a flat list in run order: the node's prototype
   * links, then the "On click" chain of its logic graph. For receivers that
   * only need simple navigation; absent when there is nothing.
   */
  interactions?: IRInteraction[];
  /** The node's full logic graph, including its prototype links; absent when it has none. */
  logic?: IRLogicGraph;
  /** Looks for other interaction states, from the component's variants. */
  stateStyles?: IRStateStyles;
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
  /** Epoch milliseconds of the last modification. */
  lastModified: number;
  root: IRNode;
  tokens: IRDesignTokens;
  assets: IRAsset[];
}

// ---------------------------------------------------------------------------
// JSON Patch (RFC 6902)
// ---------------------------------------------------------------------------

export type JsonPatchOp =
  | "add"
  | "remove"
  | "replace"
  | "move"
  | "copy"
  | "test";

export interface JsonPatchOperation {
  op: JsonPatchOp;
  path: string;
  /** Required for "move" and "copy" operations. */
  from?: string;
  /** Required for "add", "replace", and "test" operations. */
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
