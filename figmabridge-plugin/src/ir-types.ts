/**
 * ir-types.ts
 *
 * Vendored copy of the FigmaBridge Intermediate Representation (IR) v1 type
 * definitions, normally provided by the sibling `figmabridge-core` package.
 *
 * This copy exists so that `figmabridge-plugin` can be built and type-checked
 * standalone (Figma plugins are bundled independently and cannot depend on a
 * workspace-linked package at runtime). Keep this file in sync with
 * `figmabridge-core`'s IR definitions whenever the schema changes.
 *
 * IR v1 shape:
 *  - Layout mode: NONE | HORIZONTAL | VERTICAL
 *  - Alignment:   START | CENTER | END | SPACE_BETWEEN | STRETCH
 *  - Sizing:      FIXED | HUG_CONTENT | FILL_CONTAINER
 *  - Paints:      SOLID | GRADIENT_LINEAR | GRADIENT_RADIAL | IMAGE
 *  - Effects:     DROP_SHADOW | INNER_SHADOW | LAYER_BLUR | BACKGROUND_BLUR
 */

// ---------------------------------------------------------------------------
// Enums / literal unions
// ---------------------------------------------------------------------------

export type IRLayoutMode = "NONE" | "HORIZONTAL" | "VERTICAL";

export type IRAlignment =
  | "START"
  | "CENTER"
  | "END"
  | "SPACE_BETWEEN"
  | "STRETCH";

export type IRSizingMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";

export type IRPaintType = "SOLID" | "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "IMAGE";

export type IREffectType =
  | "DROP_SHADOW"
  | "INNER_SHADOW"
  | "LAYER_BLUR"
  | "BACKGROUND_BLUR";

export type IRNodeType =
  | "DOCUMENT"
  | "PAGE"
  | "FRAME"
  | "GROUP"
  | "TEXT"
  | "RECTANGLE"
  | "ELLIPSE"
  | "VECTOR"
  | "LINE"
  | "COMPONENT"
  | "COMPONENT_SET"
  | "INSTANCE"
  | "BOOLEAN_OPERATION"
  | "UNKNOWN";

export type IRImageScaleMode = "FILL" | "FIT" | "TILE" | "STRETCH";

export type IRAssetType = "PNG" | "JPEG" | "SVG" | "PDF";

export type IRTextAutoResize = "NONE" | "WIDTH_AND_HEIGHT" | "HEIGHT" | "TRUNCATE";

export type IRTextDecoration = "NONE" | "UNDERLINE" | "STRIKETHROUGH";

export type IRTextCase = "ORIGINAL" | "UPPER" | "LOWER" | "TITLE" | "SMALL_CAPS" | "SMALL_CAPS_FORCED";

export type IRFontStyle = "normal" | "italic";

// ---------------------------------------------------------------------------
// Primitive value types
// ---------------------------------------------------------------------------

/** A dimension value: either an absolute pixel size or auto (hug/fill controlled by sizing mode). */
export interface IRDimension {
  /** Absolute value in pixels. Undefined when sizing mode is not FIXED. */
  value?: number;
  unit: "PX" | "PERCENT" | "AUTO";
}

/** RGBA color, all channels normalized 0..1 (alpha included / pre-composed with node opacity where noted). */
export interface IRColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface IRLayout {
  mode: IRLayoutMode;
  primaryAxisAlign: IRAlignment;
  counterAxisAlign: IRAlignment;
  primaryAxisSizing: IRSizingMode;
  counterAxisSizing: IRSizingMode;
  paddingLeft: number;
  paddingRight: number;
  paddingTop: number;
  paddingBottom: number;
  itemSpacing: number;
  counterAxisSpacing: number;
  wrap: boolean;
  /** True when this layout was inferred (Figma "inferredAutoLayout") rather than explicit. */
  inferred: boolean;
  /** How this node should size itself within its parent's layout, if applicable. */
  layoutGrow?: number;
  layoutAlign?: IRAlignment;
  width: IRDimension;
  height: IRDimension;
  x: number;
  y: number;
}

export interface IRConstraints {
  horizontal: "MIN" | "MAX" | "CENTER" | "STRETCH" | "SCALE";
  vertical: "MIN" | "MAX" | "CENTER" | "STRETCH" | "SCALE";
}

// ---------------------------------------------------------------------------
// Paint / fill / stroke
// ---------------------------------------------------------------------------

export interface IRGradientStop {
  color: IRColor;
  position: number;
}

export interface IRPaint {
  type: IRPaintType;
  visible: boolean;
  opacity: number;
  blendMode: string;
  /** Present when type === SOLID */
  color?: IRColor;
  /** Present when type is GRADIENT_LINEAR or GRADIENT_RADIAL */
  gradientStops?: IRGradientStop[];
  /** 2x3 affine transform matrix flattened to 6 numbers: [a, b, c, d, e, f] */
  gradientTransform?: number[];
  /** Present when type === IMAGE */
  imageHash?: string;
  scaleMode?: IRImageScaleMode;
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

export interface IREffect {
  type: IREffectType;
  visible: boolean;
  radius: number;
  /** Present for DROP_SHADOW / INNER_SHADOW */
  color?: IRColor;
  offsetX?: number;
  offsetY?: number;
  spread?: number;
  blendMode?: string;
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

export interface IRCornerRadii {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export interface IRStyle {
  fills: IRPaint[];
  strokes: IRPaint[];
  strokeWeight: number;
  strokeAlign: "INSIDE" | "OUTSIDE" | "CENTER";
  /** Uniform radius when all corners match; undefined when corners differ (see cornerRadii). */
  cornerRadius?: number;
  cornerRadii?: IRCornerRadii;
  effects: IREffect[];
  blendMode: string;
  opacity: number;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export interface IRText {
  characters: string;
  fontFamily: string;
  fontWeight: number;
  fontStyle: IRFontStyle;
  fontSize: number;
  lineHeightPx?: number;
  lineHeightPercent?: number;
  lineHeightUnit: "PX" | "PERCENT" | "AUTO";
  letterSpacing: number;
  letterSpacingUnit: "PX" | "PERCENT";
  textAlignHorizontal: "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
  textAlignVertical: "TOP" | "CENTER" | "BOTTOM";
  textAutoResize: IRTextAutoResize;
  textDecoration: IRTextDecoration;
  textCase: IRTextCase;
  /** True if the text node contained mixed fonts/styles and a dominant one was chosen. */
  mixedStyles: boolean;
}

// ---------------------------------------------------------------------------
// Vector
// ---------------------------------------------------------------------------

export interface IRVectorGeometry {
  path: string;
  windingRule: "NONZERO" | "EVENODD";
}

export interface IRVector {
  svgPath: string;
  fillGeometry: IRVectorGeometry[];
  strokeGeometry: IRVectorGeometry[];
}

// ---------------------------------------------------------------------------
// Images / assets
// ---------------------------------------------------------------------------

export interface IRImageRef {
  imageHash: string;
  scaleMode: IRImageScaleMode;
}

export interface IRAsset {
  imageHash: string;
  type: IRAssetType;
  /** Populated by downstream export step; empty at extraction time. */
  bytesBase64?: string;
  width?: number;
  height?: number;
}

// ---------------------------------------------------------------------------
// Design tokens
// ---------------------------------------------------------------------------

export interface IRDesignTokens {
  colors: Record<string, IRColor>;
  textStyles: Record<string, Partial<IRText>>;
  effectStyles: Record<string, IREffect[]>;
}

// ---------------------------------------------------------------------------
// Node / Document
// ---------------------------------------------------------------------------

export interface IRNode {
  id: string;
  name: string;
  type: IRNodeType;
  visible: boolean;
  locked: boolean;
  layout: IRLayout;
  style: IRStyle;
  constraints?: IRConstraints;
  text?: IRText;
  vector?: IRVector;
  image?: IRImageRef;
  /** For COMPONENT_SET nodes: the variant property definitions. */
  variantProperties?: Record<string, string>;
  /** For INSTANCE nodes: the id of the main component, if resolvable. */
  mainComponentId?: string;
  children: IRNode[];
}

export interface IRDocument {
  id: string;
  name: string;
  version: "1.0.0";
  root: IRNode;
  assets: IRAsset[];
  designTokens: IRDesignTokens;
  extractedAt: string;
}

// ---------------------------------------------------------------------------
// Bridge protocol
// ---------------------------------------------------------------------------

export type BridgeMessageType =
  | "FULL_SYNC"
  | "PATCH_SYNC"
  | "ACK"
  | "ERROR"
  | "PING"
  | "PONG"
  | "HELLO";

export interface JsonPatchOperation {
  op: "add" | "remove" | "replace" | "move" | "copy" | "test";
  path: string;
  value?: unknown;
  from?: string;
}

export interface BridgeMessage {
  type: BridgeMessageType;
  id: string;
  timestamp: string;
  /** Full IR document, present when type === FULL_SYNC */
  document?: IRDocument;
  /** JSON Patch operations against the last synced document, present when type === PATCH_SYNC */
  patch?: JsonPatchOperation[];
  /** Present when type === ACK, references the id of the message being acknowledged. */
  ackId?: string;
  /** Present when type === ERROR */
  message?: string;
}
