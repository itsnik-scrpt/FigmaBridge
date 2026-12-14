/**
 * extractor.ts
 *
 * Figma -> FigmaBridge IR converter. Runs in the Figma plugin main thread
 * (has access to the `figma` global and the document API, but NOT to
 * WebSocket/DOM).
 *
 * Everything this file returns conforms to the canonical IR in
 * `ir-types.ts` (a generated copy of figmabridge-core/src/ir.ts): every
 * required field is always present and every enum is mapped onto the IR's
 * own values, so the output validates against FigmaBridgeIR.v1.json.
 *
 * Each per-node conversion is isolated in a try/catch so one malformed or
 * unsupported node cannot abort extraction of the rest of the document.
 */

import type {
  IRBlendMode,
  IRColor,
  IRConstraints,
  IRConstraintValue,
  IRCounterAxisAlign,
  IRDesignTokens,
  IRDimensionMode,
  IRDocument,
  IREffect,
  IRGradientStop,
  IRGradientTransform,
  IRImageRef,
  IRImageScaleMode,
  IRInteraction,
  IRLayout,
  IRLogicGraph,
  IRLayoutMode,
  IRLetterSpacing,
  IRLineHeight,
  IRNode,
  IRNodeType,
  IRPaint,
  IRPrimaryAxisAlign,
  IRStateStyles,
  IRStrokeAlign,
  IRStyle,
  IRText,
  IRTextAutoResize,
  IRTextCase,
  IRTextDecoration,
  IRTextStyleToken,
  IRVector,
  IRVectorPath,
} from "./ir-types";
import { findStateVariants, reactionsToInteractions } from "./actions";
import type { ReactionLike, StateName } from "./actions";
import { LOGIC_PLUGIN_DATA_KEY, flattenEvent, mergePrototypeLinks, nameGraphActions, parseStoredGraph } from "./logic";

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ExtractionResult {
  /**
   * The extracted document. `assets` is empty and every `imageHash` is
   * still Figma's own image hash: the UI thread, which has the image bytes
   * and can hash them, rewrites both before the document goes on the wire.
   */
  document: IRDocument;
  /** Figma image hashes referenced anywhere in `document`. */
  imageHashes: string[];
  /**
   * Pictures rendered during this extraction (icons, emoji text), by the key
   * that stands in for an image hash in `document`. Only newly rendered
   * pictures are listed; an unchanged node keeps the key it had before.
   */
  rasters: Map<string, Uint8Array>;
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function logWarn(message: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[FigmaBridge/extractor] ${message}`);
}

function logError(message: string, err: unknown): void {
  const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
  // eslint-disable-next-line no-console
  console.error(`[FigmaBridge/extractor] ${message}: ${detail}`);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** True for the figma.mixed sentinel (a property whose value differs across a selection/range). */
function isMixed(value: unknown): value is typeof figma.mixed {
  return value === figma.mixed;
}

/** Returns `value` if it is a finite number, else `fallback`. Guards against NaN/mixed/undefined. */
function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: unknown, fallback = 1): number {
  return Math.min(1, Math.max(0, num(value, fallback)));
}

/** Reads a property that may not exist on this node type, without `any`. */
function prop<T>(node: object, key: string): T | undefined {
  return (node as Record<string, unknown>)[key] as T | undefined;
}

// ---------------------------------------------------------------------------
// Paints
// ---------------------------------------------------------------------------

function toColor(rgb: { r: number; g: number; b: number }, alpha: unknown = 1): IRColor {
  return { r: clamp01(rgb.r, 0), g: clamp01(rgb.g, 0), b: clamp01(rgb.b, 0), a: clamp01(alpha) };
}

function mapImageScaleMode(mode: string | undefined): IRImageScaleMode {
  switch (mode) {
    case "FIT":
      return "FIT";
    case "TILE":
      return "TILE";
    // CROP is a FILL with an extra transform the IR does not carry.
    case "CROP":
    case "FILL":
    default:
      return "FILL";
  }
}

/**
 * Flattens Figma's 2x3 gradientTransform [[a, c, tx], [b, d, ty]] into the
 * IR's [a, b, c, d, tx, ty] tuple (see docs/ir-schema.md §4.2.1).
 */
function toGradientTransform(transform: unknown): IRGradientTransform {
  const rows = transform as number[][] | undefined;
  if (!rows || rows.length < 2) {
    return [1, 0, 0, 1, 0, 0];
  }
  return [
    num(rows[0][0], 1),
    num(rows[1][0], 0),
    num(rows[0][1], 0),
    num(rows[1][1], 1),
    num(rows[0][2], 0),
    num(rows[1][2], 0),
  ];
}

/** Optional paint fields are only emitted when they differ from the IR defaults (opaque, visible). */
function paintExtras(paint: Paint): { opacity?: number; visible?: boolean } {
  const extras: { opacity?: number; visible?: boolean } = {};
  const opacity = clamp01(paint.opacity);
  if (opacity !== 1) extras.opacity = opacity;
  if (paint.visible === false) extras.visible = false;
  return extras;
}

function convertPaint(paint: Paint, imageHashes: Set<string>): IRPaint | null {
  switch (paint.type) {
    case "SOLID":
      return { type: "SOLID", color: toColor(paint.color), ...paintExtras(paint) };
    case "GRADIENT_LINEAR":
    case "GRADIENT_RADIAL":
    case "GRADIENT_ANGULAR":
    case "GRADIENT_DIAMOND": {
      const gradient = paint as GradientPaint;
      const gradientStops: IRGradientStop[] = gradient.gradientStops.map((stop) => ({
        position: clamp01(stop.position, 0),
        color: toColor(stop.color, stop.color.a),
      }));
      return {
        // The IR has linear and radial gradients; angular and diamond
        // gradients are approximated by a radial one with the same stops.
        type: paint.type === "GRADIENT_LINEAR" ? "GRADIENT_LINEAR" : "GRADIENT_RADIAL",
        gradientStops,
        gradientTransform: toGradientTransform(gradient.gradientTransform),
        ...paintExtras(paint),
      };
    }
    case "IMAGE": {
      const image = paint as ImagePaint;
      if (!image.imageHash) return null;
      imageHashes.add(image.imageHash);
      return {
        type: "IMAGE",
        imageHash: image.imageHash,
        scaleMode: mapImageScaleMode(image.scaleMode),
        ...paintExtras(paint),
      };
    }
    default:
      // VIDEO, PATTERN and future paint types have no IR equivalent.
      return null;
  }
}

function convertPaints(paints: unknown, imageHashes: Set<string>): IRPaint[] {
  if (!Array.isArray(paints)) {
    // undefined, or figma.mixed (e.g. text with several fill colors).
    return [];
  }
  const result: IRPaint[] = [];
  for (const paint of paints as Paint[]) {
    try {
      const converted = convertPaint(paint, imageHashes);
      if (converted) result.push(converted);
    } catch (err) {
      logError("Failed to convert paint", err);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

function convertEffects(effects: unknown): IREffect[] {
  if (!Array.isArray(effects)) return [];
  const result: IREffect[] = [];
  for (const effect of effects as Effect[]) {
    try {
      const visible = effect.visible !== false;
      if (effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW") {
        result.push({
          type: effect.type,
          color: toColor(effect.color, effect.color.a),
          offset: { x: num(effect.offset.x), y: num(effect.offset.y) },
          radius: num(effect.radius),
          spread: num(effect.spread),
          visible,
        });
      } else if (effect.type === "LAYER_BLUR" || effect.type === "BACKGROUND_BLUR") {
        result.push({ type: effect.type, radius: num(effect.radius), visible });
      }
      // NOISE, TEXTURE, GLASS and future effect types have no IR equivalent.
    } catch (err) {
      logError("Failed to convert effect", err);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

const IR_BLEND_MODES: ReadonlySet<string> = new Set([
  "NORMAL",
  "DARKEN",
  "MULTIPLY",
  "COLOR_BURN",
  "LIGHTEN",
  "SCREEN",
  "COLOR_DODGE",
  "OVERLAY",
  "SOFT_LIGHT",
  "HARD_LIGHT",
  "DIFFERENCE",
  "EXCLUSION",
  "HUE",
  "SATURATION",
  "COLOR",
  "LUMINOSITY",
]);

function mapBlendMode(mode: unknown): IRBlendMode {
  if (typeof mode === "string" && IR_BLEND_MODES.has(mode)) {
    return mode as IRBlendMode;
  }
  // The IR has no linear burn/dodge; use the nearest non-linear mode.
  if (mode === "LINEAR_BURN") return "COLOR_BURN";
  if (mode === "LINEAR_DODGE") return "COLOR_DODGE";
  // PASS_THROUGH (the default for groups/frames) composites like NORMAL.
  return "NORMAL";
}

function mapStrokeAlign(align: unknown): IRStrokeAlign {
  return align === "CENTER" || align === "OUTSIDE" ? align : "INSIDE";
}

function extractCornerRadius(node: SceneNode): IRStyle["cornerRadius"] {
  const uniform = prop<number | symbol>(node, "cornerRadius");
  if (typeof uniform === "number") {
    return num(uniform);
  }
  const topLeft = prop<number>(node, "topLeftRadius");
  if (typeof topLeft === "number") {
    return {
      topLeft: num(topLeft),
      topRight: num(prop<number>(node, "topRightRadius")),
      bottomRight: num(prop<number>(node, "bottomRightRadius")),
      bottomLeft: num(prop<number>(node, "bottomLeftRadius")),
    };
  }
  return 0;
}

function extractStrokeWeight(node: SceneNode): number {
  const weight = prop<number | symbol>(node, "strokeWeight");
  if (typeof weight === "number") {
    return num(weight);
  }
  // Mixed per-side weights: the IR carries one weight, so use the heaviest.
  return Math.max(
    num(prop<number>(node, "strokeTopWeight")),
    num(prop<number>(node, "strokeRightWeight")),
    num(prop<number>(node, "strokeBottomWeight")),
    num(prop<number>(node, "strokeLeftWeight"))
  );
}

/**
 * Extracts the box style of a node. Text nodes return no fills here: a text
 * node's fills color its glyphs and are reported in `IRText.fills` instead.
 */
function extractStyle(node: SceneNode, imageHashes: Set<string>): IRStyle {
  const strokes = convertPaints(prop(node, "strokes"), imageHashes);
  return {
    fills: node.type === "TEXT" ? [] : convertPaints(prop(node, "fills"), imageHashes),
    strokes,
    strokeWeight: strokes.length > 0 ? extractStrokeWeight(node) : 0,
    strokeAlign: mapStrokeAlign(prop(node, "strokeAlign")),
    cornerRadius: extractCornerRadius(node),
    effects: convertEffects(prop(node, "effects")),
    blendMode: mapBlendMode(prop(node, "blendMode")),
    opacity: clamp01(prop(node, "opacity")),
  };
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

function mapLayoutMode(mode: unknown): IRLayoutMode {
  return mode === "HORIZONTAL" || mode === "VERTICAL" ? mode : "NONE";
}

function mapPrimaryAxisAlign(align: unknown): IRPrimaryAxisAlign {
  switch (align) {
    case "CENTER":
      return "CENTER";
    case "MAX":
      return "END";
    case "SPACE_BETWEEN":
      return "SPACE_BETWEEN";
    default:
      return "START";
  }
}

function mapCounterAxisAlign(align: unknown): IRCounterAxisAlign {
  switch (align) {
    case "CENTER":
      return "CENTER";
    case "MAX":
      return "END";
    default:
      // MIN and BASELINE.
      return "START";
  }
}

/**
 * How the node sizes itself along one axis. Prefers Figma's
 * layoutSizingHorizontal/Vertical; falls back to the older
 * layoutGrow/layoutAlign and *AxisSizingMode properties.
 */
function resolveSizing(node: SceneNode, axis: "HORIZONTAL" | "VERTICAL"): IRDimensionMode {
  const modern = prop<string>(node, axis === "HORIZONTAL" ? "layoutSizingHorizontal" : "layoutSizingVertical");
  if (modern === "HUG") return "HUG_CONTENT";
  if (modern === "FILL") return "FILL_CONTAINER";
  if (modern === "FIXED") return "FIXED";

  const parentMode = node.parent ? mapLayoutMode(prop(node.parent, "layoutMode")) : "NONE";
  if (parentMode !== "NONE") {
    const alongParentPrimary = parentMode === axis;
    if (alongParentPrimary && prop<number>(node, "layoutGrow") === 1) return "FILL_CONTAINER";
    if (!alongParentPrimary && prop<string>(node, "layoutAlign") === "STRETCH") return "FILL_CONTAINER";
  }

  const ownMode = mapLayoutMode(prop(node, "layoutMode"));
  if (ownMode !== "NONE") {
    const sizingMode = prop<string>(node, ownMode === axis ? "primaryAxisSizingMode" : "counterAxisSizingMode");
    if (sizingMode === "AUTO") return "HUG_CONTENT";
  }

  if (node.type === "TEXT") {
    const autoResize = prop<string>(node, "textAutoResize");
    if (autoResize === "WIDTH_AND_HEIGHT") return "HUG_CONTENT";
    if (autoResize === "HEIGHT" && axis === "VERTICAL") return "HUG_CONTENT";
  }
  return "FIXED";
}

/**
 * Position of `node` relative to its parent's top-left corner. Figma
 * reports the children of groups and boolean operations relative to the
 * nearest enclosing frame instead, so those are rebased onto the parent.
 */
function resolvePosition(node: SceneNode): { x: number; y: number } {
  let x = num(prop<number>(node, "x"));
  let y = num(prop<number>(node, "y"));
  const parent = node.parent;
  if (parent && (parent.type === "GROUP" || parent.type === "BOOLEAN_OPERATION")) {
    x -= num(prop<number>(parent, "x"));
    y -= num(prop<number>(parent, "y"));
  }
  return { x, y };
}

function extractLayout(node: SceneNode): IRLayout {
  const mode = mapLayoutMode(prop(node, "layoutMode"));
  const horizontal = resolveSizing(node, "HORIZONTAL");
  const vertical = resolveSizing(node, "VERTICAL");
  const wraps = mode !== "NONE" && prop<string>(node, "layoutWrap") === "WRAP";

  const layout: IRLayout = {
    mode,
    primaryAxisAlign: mode === "NONE" ? "START" : mapPrimaryAxisAlign(prop(node, "primaryAxisAlignItems")),
    counterAxisAlign: mode === "NONE" ? "START" : mapCounterAxisAlign(prop(node, "counterAxisAlignItems")),
    // Primary axis is horizontal unless this node lays its children out vertically.
    primaryAxisSizing: mode === "VERTICAL" ? vertical : horizontal,
    counterAxisSizing: mode === "VERTICAL" ? horizontal : vertical,
    width: { mode: horizontal, value: num(prop<number>(node, "width")) },
    height: { mode: vertical, value: num(prop<number>(node, "height")) },
    padding:
      mode === "NONE"
        ? { top: 0, right: 0, bottom: 0, left: 0 }
        : {
            top: num(prop<number>(node, "paddingTop")),
            right: num(prop<number>(node, "paddingRight")),
            bottom: num(prop<number>(node, "paddingBottom")),
            left: num(prop<number>(node, "paddingLeft")),
          },
    itemSpacing: mode === "NONE" ? 0 : num(prop<number>(node, "itemSpacing")),
    layoutWrap: wraps ? "WRAP" : "NO_WRAP",
    position: resolvePosition(node),
  };
  if (wraps) {
    layout.counterAxisSpacing = num(prop<number>(node, "counterAxisSpacing"), layout.itemSpacing);
  }
  return layout;
}

function mapConstraint(value: unknown): IRConstraintValue {
  switch (value) {
    case "CENTER":
    case "MAX":
    case "STRETCH":
    case "SCALE":
      return value;
    default:
      return "MIN";
  }
}

function extractConstraints(node: SceneNode): IRConstraints {
  const constraints = prop<{ horizontal: string; vertical: string }>(node, "constraints");
  return {
    horizontal: mapConstraint(constraints?.horizontal),
    vertical: mapConstraint(constraints?.vertical),
  };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const FONT_WEIGHT_BY_NAME: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

/** Derives a numeric CSS-style weight from a font style name such as "Semi Bold Italic". */
export function fontWeightFromStyleName(styleName: string): number {
  const normalized = styleName
    .replace(/italic|oblique/gi, "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (normalized.length === 0) return 400;
  if (FONT_WEIGHT_BY_NAME[normalized] !== undefined) return FONT_WEIGHT_BY_NAME[normalized];

  // Longest token first so "extrabold" is not mistaken for "bold".
  const tokens = Object.keys(FONT_WEIGHT_BY_NAME).sort((a, b) => b.length - a.length);
  for (const token of tokens) {
    if (normalized.includes(token)) return FONT_WEIGHT_BY_NAME[token];
  }

  const numeric = Number.parseInt(normalized, 10);
  if (numeric >= 100 && numeric <= 900) return numeric;
  return 400;
}

function mapLineHeight(lineHeight: unknown): IRLineHeight {
  const lh = lineHeight as { unit?: string; value?: number } | undefined;
  if (lh && lh.unit === "PIXELS") return { unit: "PIXELS", value: num(lh.value) };
  if (lh && lh.unit === "PERCENT") return { unit: "PERCENT", value: num(lh.value, 100) };
  return { unit: "AUTO" };
}

function mapLetterSpacing(letterSpacing: unknown): IRLetterSpacing {
  const ls = letterSpacing as { unit?: string; value?: number } | undefined;
  return { unit: ls && ls.unit === "PERCENT" ? "PERCENT" : "PIXELS", value: num(ls?.value) };
}

function mapTextAutoResize(mode: unknown): IRTextAutoResize {
  switch (mode) {
    case "WIDTH_AND_HEIGHT":
    case "HEIGHT":
    case "TRUNCATE":
      return mode;
    default:
      return "NONE";
  }
}

function mapTextCase(value: unknown): IRTextCase {
  switch (value) {
    case "UPPER":
    case "LOWER":
    case "TITLE":
      return value;
    default:
      // ORIGINAL, plus SMALL_CAPS variants the IR does not model.
      return "ORIGINAL";
  }
}

function mapTextDecoration(value: unknown): IRTextDecoration {
  return value === "UNDERLINE" || value === "STRIKETHROUGH" ? value : "NONE";
}

function mapTextAlignHorizontal(value: unknown): IRText["textAlignHorizontal"] {
  return value === "CENTER" || value === "RIGHT" || value === "JUSTIFIED" ? value : "LEFT";
}

function mapTextAlignVertical(value: unknown): IRText["textAlignVertical"] {
  return value === "CENTER" || value === "BOTTOM" ? value : "TOP";
}

/**
 * Extracts a text node. The IR carries one style per text node, so when a
 * property is mixed across the text, the style of its first character wins.
 */
function extractText(node: TextNode, imageHashes: Set<string>): IRText {
  type Segment = {
    fontName: FontName;
    fontSize: number;
    fontWeight: number;
    lineHeight: LineHeight;
    letterSpacing: LetterSpacing;
    textDecoration: TextDecoration;
    textCase: TextCase;
    fills: Paint[];
  };

  let first: Partial<Segment> = {};
  const anyMixed =
    isMixed(node.fontName) ||
    isMixed(node.fontSize) ||
    isMixed(node.lineHeight) ||
    isMixed(node.letterSpacing) ||
    isMixed(node.textDecoration) ||
    isMixed(node.textCase) ||
    isMixed(node.fills) ||
    isMixed(prop(node, "fontWeight"));
  if (anyMixed && node.characters.length > 0) {
    try {
      const segments = node.getStyledTextSegments(
        ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textDecoration", "textCase", "fills"],
        0,
        1
      ) as unknown as Segment[];
      first = segments[0] ?? {};
    } catch (err) {
      logError(`Failed to read styled segments for text node ${node.id}`, err);
    }
  }

  const pick = <T>(direct: unknown, fromSegment: T | undefined, fallback: T): T =>
    isMixed(direct) || direct === undefined ? fromSegment ?? fallback : (direct as T);

  const fontName = pick<FontName>(node.fontName, first.fontName, { family: "Inter", style: "Regular" });
  const declaredWeight = pick<number>(prop(node, "fontWeight"), first.fontWeight, 0);
  const fontWeight =
    declaredWeight >= 100 && declaredWeight <= 900 ? declaredWeight : fontWeightFromStyleName(fontName.style);
  const fontSize = num(pick<number>(node.fontSize, first.fontSize, 16), 16);

  return {
    characters: node.characters,
    fontFamily: fontName.family,
    fontWeight,
    fontStyle: fontName.style,
    fontSize: fontSize > 0 ? fontSize : 16,
    lineHeight: mapLineHeight(pick<LineHeight>(node.lineHeight, first.lineHeight, { unit: "AUTO" })),
    letterSpacing: mapLetterSpacing(
      pick<LetterSpacing>(node.letterSpacing, first.letterSpacing, { unit: "PIXELS", value: 0 })
    ),
    textAlignHorizontal: mapTextAlignHorizontal(node.textAlignHorizontal),
    textAlignVertical: mapTextAlignVertical(node.textAlignVertical),
    textAutoResize: mapTextAutoResize(node.textAutoResize),
    textDecoration: mapTextDecoration(pick<TextDecoration>(node.textDecoration, first.textDecoration, "NONE")),
    textCase: mapTextCase(pick<TextCase>(node.textCase, first.textCase, "ORIGINAL")),
    fills: convertPaints(pick<readonly Paint[]>(node.fills, first.fills, []), imageHashes),
  };
}

// ---------------------------------------------------------------------------
// Vector
// ---------------------------------------------------------------------------

function convertGeometry(node: SceneNode, key: "fillGeometry" | "strokeGeometry"): IRVectorPath[] {
  try {
    const paths = prop<ReadonlyArray<{ data: string; windingRule: string }>>(node, key);
    if (!paths) return [];
    return paths.map((path) => ({
      windingRule: path.windingRule === "EVENODD" ? "EVENODD" : "NONZERO",
      data: path.data,
    }));
  } catch (err) {
    logError(`Failed to read ${key} for node ${node.id}`, err);
    return [];
  }
}

function extractVector(node: SceneNode): IRVector {
  const fillGeometry = convertGeometry(node, "fillGeometry");
  const strokeGeometry = convertGeometry(node, "strokeGeometry");
  const outline = fillGeometry.length > 0 ? fillGeometry : strokeGeometry;
  return {
    svgPath: outline.map((path) => path.data).join(" "),
    fillGeometry,
    strokeGeometry,
  };
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const VECTOR_LIKE: ReadonlySet<string> = new Set([
  "VECTOR",
  "LINE",
  "ELLIPSE",
  "POLYGON",
  "STAR",
  "BOOLEAN_OPERATION",
]);

function mapNodeType(node: SceneNode, hasImageFill: boolean): IRNodeType | null {
  switch (node.type) {
    case "FRAME":
    case "COMPONENT_SET":
    case "SECTION":
      return "FRAME";
    case "GROUP":
      return "GROUP";
    case "TEXT":
      return "TEXT";
    case "RECTANGLE":
      return hasImageFill ? "IMAGE" : "RECTANGLE";
    case "COMPONENT":
      return "COMPONENT";
    case "INSTANCE":
      return "INSTANCE";
    default:
      return VECTOR_LIKE.has(node.type) ? "VECTOR" : null;
  }
}

function findImageRef(style: IRStyle): IRImageRef | undefined {
  for (const fill of style.fills) {
    if (fill.type === "IMAGE" && fill.visible !== false) {
      return { imageHash: fill.imageHash, scaleMode: fill.scaleMode };
    }
  }
  return undefined;
}

function readVariantProperties(node: SceneNode): Record<string, string> | undefined {
  try {
    // Throws for a component that is not part of a component set.
    const variants = prop<Record<string, string> | null>(node, "variantProperties");
    if (!variants) return undefined;
    const result: Record<string, string> = {};
    for (const key of Object.keys(variants)) {
      result[key] = String(variants[key]);
    }
    return Object.keys(result).length > 0 ? result : undefined;
  } catch {
    return undefined;
  }
}

async function readComponentKey(node: SceneNode): Promise<string | undefined> {
  try {
    if (node.type === "COMPONENT") {
      return node.key || undefined;
    }
    if (node.type === "INSTANCE") {
      const main = await node.getMainComponentAsync();
      return main && main.key ? main.key : undefined;
    }
  } catch (err) {
    logError(`Failed to resolve component key for node ${node.id}`, err);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Pre-rendered pictures (icons, emoji)
// ---------------------------------------------------------------------------

/** Pictures are rendered at twice the node's size so they stay sharp when scaled up. */
const RASTER_SCALE = 2;

/**
 * Emoji and pictographs: characters that game-engine text renderers
 * typically cannot draw (no colour glyph support, or no glyph at all).
 * Written as explicit ranges because the bundle targets ES2017, which has no
 * Unicode property escapes.
 */
const EMOJI_PATTERN =
  /[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{20E3}\u{E0020}-\u{E007F}]/u;

/** True if `text` contains an emoji or pictograph. */
export function containsEmoji(text: string): boolean {
  return EMOJI_PATTERN.test(text);
}

/** Node id -> what was last rendered for it, so an unchanged node is not rendered again. */
const rasterCache = new Map<string, { signature: string; key: string }>();
let rasterCounter = 0;
/** Pictures rendered during the extraction in progress, by image key. */
let pendingRasters = new Map<string, Uint8Array>();

/**
 * Renders `node` to a transparent PNG and returns the key the picture is
 * filed under, or null if the node cannot be rendered. The key stands in for
 * a Figma image hash until the UI thread replaces it with the SHA-256.
 */
async function rasterize(node: SceneNode, irNode: IRNode): Promise<string | null> {
  const width = irNode.layout.width.value;
  const height = irNode.layout.height.value;
  if (typeof node.exportAsync !== "function" || width < 1 || height < 1) {
    return null;
  }
  // Everything that changes how the node looks; its position does not.
  const signature = JSON.stringify([irNode.style, irNode.text, irNode.vector, width, height]);
  const cached = rasterCache.get(node.id);
  if (cached && cached.signature === signature) {
    return cached.key;
  }
  try {
    const bytes = await node.exportAsync({
      format: "PNG",
      constraint: { type: "SCALE", value: RASTER_SCALE },
      // Keep a text node's own box, so the picture lines up with the layout.
      useAbsoluteBounds: node.type === "TEXT",
    });
    rasterCounter += 1;
    const key = `raster:${node.id}:${rasterCounter}`;
    rasterCache.set(node.id, { signature, key });
    pendingRasters.set(key, bytes);
    return key;
  } catch (err) {
    logError(`Failed to render node ${node.id} ("${node.name}") as a picture`, err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

/** Layer names that say "this is clicked", as whole words: "Cart button", "btn-primary", "Filter chip". */
const BUTTON_NAME_PATTERN = /(^|[^a-z])(button|btn|cta|chip|pill|toggle|tab)([^a-z]|$)/i;

/** Names that look like a button word but describe something else. */
const NOT_BUTTON_NAME_PATTERN = /(^|[^a-z])(tab ?bar|tabs|table|toolbar|button ?group|buttons)([^a-z]|$)/i;

function hasVisiblePaint(paints: readonly IRPaint[]): boolean {
  return paints.some((paint) => paint.visible !== false && (paint.opacity === undefined || paint.opacity > 0));
}

/**
 * Whether a converted node looks like a button: a frame, component or
 * instance holding one short text label (plus, at most, icons), drawn as a
 * filled or outlined shape of button size. A layer named like a button
 * ("Cart button", "Filter chip") also counts when it holds a label or an icon.
 */
export function isButtonLike(node: IRNode): boolean {
  if (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "INSTANCE") {
    return false;
  }
  if (NOT_BUTTON_NAME_PATTERN.test(node.name)) {
    return false;
  }

  const visible = node.children.filter((child) => child.visible);
  const labels = visible.filter((child) => child.type === "TEXT");
  const icons = visible.filter((child) => child.type === "VECTOR" || child.type === "IMAGE" || (child.type !== "TEXT" && child.children.length === 0));
  const onlyLabelAndIcons = labels.length + icons.length === visible.length && icons.length <= 2;
  if (!onlyLabelAndIcons || labels.length > 1 || (labels.length === 0 && icons.length === 0)) {
    return false;
  }

  if (BUTTON_NAME_PATTERN.test(node.name)) {
    return true;
  }

  const label = labels[0];
  const shortLabel = label !== undefined && label.text !== undefined && label.text.characters.trim().length > 0 && label.text.characters.length <= 40;
  const width = node.layout.width.value;
  const height = node.layout.height.value;
  const buttonSized = height >= 16 && height <= 96 && width >= height * 0.75 && width <= 480;
  const drawn = hasVisiblePaint(node.style.fills) || (node.style.strokeWeight > 0 && hasVisiblePaint(node.style.strokes));
  return shortLabel && buttonSized && drawn;
}

// ---------------------------------------------------------------------------
// Click actions and interaction states
// ---------------------------------------------------------------------------

/** Name of a node by id, or undefined if it cannot be found. */
async function nodeName(id: string): Promise<string | undefined> {
  try {
    const found = typeof figma.getNodeByIdAsync === "function" ? await figma.getNodeByIdAsync(id) : null;
    return found ? found.name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The layer's logic graph (from the FigmaBridge logic editor) with its
 * Figma prototype links added, plus the flat list of what a click does.
 */
async function readLogic(node: SceneNode): Promise<{ logic: IRLogicGraph | null; interactions: IRInteraction[] }> {
  let links: IRInteraction[] = [];
  try {
    const reactions = "reactions" in node ? (node.reactions as unknown as ReactionLike[]) : [];
    links = reactionsToInteractions(reactions);
  } catch (err) {
    logError(`Failed to read prototype links of node ${node.id}`, err);
  }
  let stored: IRLogicGraph | null = null;
  try {
    if (typeof node.getPluginData === "function") {
      stored = parseStoredGraph(node.getPluginData(LOGIC_PLUGIN_DATA_KEY));
    }
  } catch (err) {
    logError(`Failed to read the logic graph of node ${node.id}`, err);
  }
  const logic = mergePrototypeLinks(stored, links);
  if (!logic) return { logic: null, interactions: [] };
  await nameGraphActions(logic, nodeName);
  return { logic, interactions: flattenEvent(logic, "CLICKED") };
}

/**
 * The surface style of this node's Hover / Pressed / Disabled variants, when
 * it is a variant (or an instance of one) in a component set that has them.
 */
async function readStateStyles(node: SceneNode, imageHashes: Set<string>): Promise<IRStateStyles | undefined> {
  try {
    let variant: ComponentNode | null = null;
    if (node.type === "COMPONENT") {
      variant = node;
    } else if (node.type === "INSTANCE") {
      variant = await node.getMainComponentAsync();
    }
    const set = variant && variant.parent && variant.parent.type === "COMPONENT_SET" ? (variant.parent as ComponentSetNode) : null;
    if (!variant || !set || !variant.variantProperties) return undefined;

    const siblings = set.children.filter((child): child is ComponentNode => child.type === "COMPONENT");
    const found = findStateVariants(variant.variantProperties, siblings);
    const styles: IRStateStyles = {};
    for (const state of Object.keys(found) as StateName[]) {
      styles[state] = extractStyle(found[state] as SceneNode, imageHashes);
    }
    return Object.keys(styles).length > 0 ? styles : undefined;
  } catch (err) {
    logError(`Failed to read the variants of node ${node.id}`, err);
    return undefined;
  }
}

async function convertNode(node: SceneNode, imageHashes: Set<string>): Promise<IRNode | null> {
  const style = extractStyle(node, imageHashes);
  const image = findImageRef(style);
  const type = mapNodeType(node, image !== undefined);
  if (!type) {
    logWarn(`Skipping unsupported node type "${node.type}" (id=${node.id}, name="${node.name}")`);
    return null;
  }

  const children: IRNode[] = [];
  // A boolean operation is exported as its resulting outline, not its operands.
  if ("children" in node && node.type !== "BOOLEAN_OPERATION") {
    for (const child of node.children) {
      try {
        const converted = await convertNode(child, imageHashes);
        if (converted) children.push(converted);
      } catch (err) {
        logError(`Failed to convert node ${child.id} ("${child.name}")`, err);
      }
    }
  }

  const irNode: IRNode = {
    id: node.id,
    name: node.name,
    type,
    visible: node.visible !== false,
    locked: node.locked === true,
    opacity: style.opacity,
    children,
    layout: extractLayout(node),
    style,
    constraints: extractConstraints(node),
  };

  if (node.type === "TEXT") {
    irNode.text = extractText(node, imageHashes);
  }
  if (type === "VECTOR") {
    irNode.vector = extractVector(node);
  }
  if (image) {
    irNode.image = image;
  } else if (type === "VECTOR" || (irNode.text && containsEmoji(irNode.text.characters))) {
    // Shapes and colour emoji are beyond what most engine UI toolkits can
    // draw, so they also travel as a picture rendered by Figma.
    const key = await rasterize(node, irNode);
    if (key) {
      irNode.image = { imageHash: key, scaleMode: "STRETCH" };
    }
  }
  const { logic, interactions } = await readLogic(node);
  if (interactions.length > 0) {
    irNode.interactions = interactions;
  }
  if (logic) {
    irNode.logic = logic;
  }
  const stateStyles = await readStateStyles(node, imageHashes);
  if (stateStyles) {
    irNode.stateStyles = stateStyles;
  }
  // Anything with logic or hover/pressed variants is clickable.
  if (logic || (stateStyles && (stateStyles.hovered || stateStyles.pressed)) || isButtonLike(irNode)) {
    irNode.role = "BUTTON";
  }
  if ("clipsContent" in node && node.clipsContent === true && children.length > 0) {
    irNode.clipsContent = true;
  }
  const componentKey = await readComponentKey(node);
  if (componentKey) {
    irNode.componentKey = componentKey;
  }
  if (node.type === "COMPONENT" || node.type === "INSTANCE") {
    const variantProperties = readVariantProperties(node);
    if (variantProperties) irNode.variantProperties = variantProperties;
  }
  return irNode;
}

// ---------------------------------------------------------------------------
// Design tokens (local styles)
// ---------------------------------------------------------------------------

async function extractDesignTokens(): Promise<IRDesignTokens> {
  const tokens: IRDesignTokens = { colors: {}, typography: {}, spacing: {}, radii: {} };

  try {
    for (const style of await figma.getLocalPaintStylesAsync()) {
      const solid = style.paints.find((paint) => paint.type === "SOLID") as SolidPaint | undefined;
      if (solid) {
        tokens.colors[style.name] = toColor(solid.color, solid.opacity);
      }
    }
  } catch (err) {
    logError("Failed to read local paint styles", err);
  }

  try {
    for (const style of await figma.getLocalTextStylesAsync()) {
      const fontSize = num(style.fontSize, 16);
      const token: IRTextStyleToken = {
        fontFamily: style.fontName.family,
        fontWeight: fontWeightFromStyleName(style.fontName.style),
        fontStyle: style.fontName.style,
        fontSize: fontSize > 0 ? fontSize : 16,
        lineHeight: mapLineHeight(style.lineHeight),
        letterSpacing: mapLetterSpacing(style.letterSpacing),
        textCase: mapTextCase(style.textCase),
        textDecoration: mapTextDecoration(style.textDecoration),
      };
      tokens.typography[style.name] = token;
    }
  } catch (err) {
    logError("Failed to read local text styles", err);
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

function emptyStyle(): IRStyle {
  return {
    fills: [],
    strokes: [],
    strokeWeight: 0,
    strokeAlign: "INSIDE",
    cornerRadius: 0,
    effects: [],
    blendMode: "NORMAL",
    opacity: 1,
  };
}

/**
 * Wraps a page's top-level nodes in one root frame sized to their bounding
 * box, shifting them so the box's top-left corner is the origin.
 */
function buildPageRoot(page: BaseNode, children: IRNode[]): IRNode {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const child of children) {
    const position = child.layout.position ?? { x: 0, y: 0 };
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
    maxX = Math.max(maxX, position.x + child.layout.width.value);
    maxY = Math.max(maxY, position.y + child.layout.height.value);
  }
  if (children.length === 0) {
    minX = minY = maxX = maxY = 0;
  }
  for (const child of children) {
    const position = child.layout.position ?? { x: 0, y: 0 };
    child.layout.position = { x: position.x - minX, y: position.y - minY };
  }

  return {
    id: page.id,
    name: page.name,
    type: "FRAME",
    visible: true,
    locked: false,
    opacity: 1,
    children,
    layout: {
      mode: "NONE",
      primaryAxisAlign: "START",
      counterAxisAlign: "START",
      primaryAxisSizing: "FIXED",
      counterAxisSizing: "FIXED",
      width: { mode: "FIXED", value: maxX - minX },
      height: { mode: "FIXED", value: maxY - minY },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      itemSpacing: 0,
      layoutWrap: "NO_WRAP",
    },
    style: emptyStyle(),
    constraints: { horizontal: "MIN", vertical: "MIN" },
  };
}

/**
 * Extracts an IR document rooted at `root`: a single scene node (typically
 * the selected frame), or a page, whose top-level nodes are wrapped in a
 * synthetic root frame.
 */
export async function extractDocument(root: BaseNode): Promise<ExtractionResult> {
  const imageHashes = new Set<string>();
  pendingRasters = new Map();
  let irRoot: IRNode | null = null;

  if (root.type !== "PAGE" && root.type !== "DOCUMENT") {
    irRoot = await convertNode(root as SceneNode, imageHashes);
    if (irRoot) {
      // The document root sits at the origin wherever it is on the canvas.
      delete irRoot.layout.position;
    }
  }

  if (!irRoot) {
    const page = root.type === "PAGE" ? (root as PageNode) : figma.currentPage;
    // Under documentAccess "dynamic-page", a page's children are only
    // available once the page has been loaded.
    if (typeof page.loadAsync === "function") {
      await page.loadAsync();
    }
    const children: IRNode[] = [];
    for (const child of page.children) {
      try {
        const converted = await convertNode(child, imageHashes);
        if (converted) children.push(converted);
      } catch (err) {
        logError(`Failed to convert top-level node ${child.id} ("${child.name}")`, err);
      }
    }
    irRoot = buildPageRoot(page, children);
  }

  const document: IRDocument = {
    schemaVersion: "1.0.0",
    documentId: irRoot.id,
    name: irRoot.name,
    lastModified: Date.now(),
    root: irRoot,
    tokens: await extractDesignTokens(),
    assets: [],
  };

  const rasters = pendingRasters;
  pendingRasters = new Map();
  return { document, imageHashes: Array.from(imageHashes), rasters };
}
