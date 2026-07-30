/**
 * extractor.ts
 *
 * Core Figma -> IR converter. Runs in the Figma plugin main thread (has
 * access to the `figma` global and the document API, but NOT to
 * WebSocket/DOM). All Figma async APIs (font loading, geometry, image
 * export) are properly awaited. Every per-node conversion is isolated in a
 * try/catch so a single malformed/unsupported node cannot abort extraction
 * of the rest of the document.
 */

import {
  IRAlignment,
  IRAsset,
  IRColor,
  IRCornerRadii,
  IRDesignTokens,
  IRDimension,
  IRDocument,
  IREffect,
  IREffectType,
  IRFontStyle,
  IRImageScaleMode,
  IRLayout,
  IRLayoutMode,
  IRNode,
  IRNodeType,
  IRPaint,
  IRPaintType,
  IRSizingMode,
  IRStyle,
  IRText,
  IRTextAutoResize,
  IRTextCase,
  IRTextDecoration,
  IRVector,
  IRVectorGeometry,
} from "./ir-types";

// ---------------------------------------------------------------------------
// Module-level state (reset per extraction run)
// ---------------------------------------------------------------------------

/** Collected during a single extractDocument() run; reset at the start of each run. */
let seenImageHashes: Set<string> = new Set();

/** Collected named styles referenced by extracted nodes, keyed by style id. */
let seenColorStyles: Map<string, IRColor> = new Map();

function resetCollectors(): void {
  seenImageHashes = new Set();
  seenColorStyles = new Map();
}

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
// figma.mixed helpers
// ---------------------------------------------------------------------------

/** Type guard for the figma.mixed sentinel, which has type `symbol`. */
function isMixed(value: unknown): value is typeof figma.mixed {
  return value === figma.mixed;
}

// ---------------------------------------------------------------------------
// Color / paint conversion
// ---------------------------------------------------------------------------

function rgbToIRColor(rgb: RGB, opacity?: number): IRColor {
  return {
    r: rgb.r,
    g: rgb.g,
    b: rgb.b,
    a: opacity === undefined ? 1 : clamp01(opacity),
  };
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 1;
  return Math.min(1, Math.max(0, n));
}

function mapImageScaleMode(mode: ImagePaint["scaleMode"]): IRImageScaleMode {
  // Figma's CROP has no engine-side equivalent in the IR schema; STRETCH is
  // the closest semantic (image fills the frame, aspect not preserved).
  switch (mode) {
    case "FILL":
      return "FILL";
    case "FIT":
      return "FIT";
    case "CROP":
      return "STRETCH";
    case "TILE":
      return "TILE";
    default:
      return "FILL";
  }
}

function gradientTransformToArray(transform: Transform): number[] {
  // Figma gradientTransform is a 2x3 matrix: [[a, c, e], [b, d, f]]
  // Flatten to [a, b, c, d, e, f] (standard 2D affine order).
  const a = transform[0][0];
  const c = transform[0][1];
  const e = transform[0][2];
  const b = transform[1][0];
  const d = transform[1][1];
  const f = transform[1][2];
  return [a, b, c, d, e, f];
}

function convertPaint(paint: Paint): IRPaint | null {
  try {
    if (!paint) return null;
    const visible = paint.visible !== false;
    const opacity = paint.opacity === undefined ? 1 : clamp01(paint.opacity);
    const blendMode = paint.blendMode ?? "NORMAL";

    if (paint.type === "SOLID") {
      const solid = paint as SolidPaint;
      // Compose paint opacity into alpha channel per spec.
      const color = rgbToIRColor(solid.color, opacity);
      const result: IRPaint = {
        type: "SOLID" as IRPaintType,
        visible,
        opacity,
        blendMode,
        color,
      };
      return result;
    }

    if (paint.type === "GRADIENT_LINEAR" || paint.type === "GRADIENT_RADIAL") {
      const gradient = paint as GradientPaint;
      const stops = gradient.gradientStops.map((stop) => ({
        color: rgbToIRColor(
          { r: stop.color.r, g: stop.color.g, b: stop.color.b },
          stop.color.a
        ),
        position: stop.position,
      }));
      const result: IRPaint = {
        type: (paint.type === "GRADIENT_LINEAR"
          ? "GRADIENT_LINEAR"
          : "GRADIENT_RADIAL") as IRPaintType,
        visible,
        opacity,
        blendMode,
        gradientStops: stops,
        gradientTransform: gradientTransformToArray(gradient.gradientTransform),
      };
      return result;
    }

    if (paint.type === "IMAGE") {
      const image = paint as ImagePaint;
      if (image.imageHash) {
        seenImageHashes.add(image.imageHash);
      }
      const result: IRPaint = {
        type: "IMAGE" as IRPaintType,
        visible,
        opacity,
        blendMode,
        imageHash: image.imageHash ?? undefined,
        scaleMode: mapImageScaleMode(image.scaleMode),
      };
      return result;
    }

    // GRADIENT_ANGULAR / GRADIENT_DIAMOND and any future paint types are not
    // part of IR v1's paint union; approximate as a radial gradient so
    // downstream consumers still get color data instead of nothing.
    if (paint.type === "GRADIENT_ANGULAR" || paint.type === "GRADIENT_DIAMOND") {
      const gradient = paint as GradientPaint;
      const stops = gradient.gradientStops.map((stop) => ({
        color: rgbToIRColor(
          { r: stop.color.r, g: stop.color.g, b: stop.color.b },
          stop.color.a
        ),
        position: stop.position,
      }));
      logWarn(`Approximating unsupported paint type ${paint.type} as GRADIENT_RADIAL`);
      const result: IRPaint = {
        type: "GRADIENT_RADIAL" as IRPaintType,
        visible,
        opacity,
        blendMode,
        gradientStops: stops,
        gradientTransform: gradientTransformToArray(gradient.gradientTransform),
      };
      return result;
    }

    logWarn(`Unknown paint type encountered: ${(paint as Paint).type}`);
    return null;
  } catch (err) {
    logError("Failed to convert paint", err);
    return null;
  }
}

function convertPaints(paints: Paint[] | PluginAPI["mixed"]): IRPaint[] {
  if (isMixed(paints)) {
    logWarn("Mixed paints encountered on a single property lookup; treating as empty list");
    return [];
  }
  const list = paints as Paint[];
  const result: IRPaint[] = [];
  for (const p of list) {
    const converted = convertPaint(p);
    if (converted) result.push(converted);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

function mapEffectType(type: Effect["type"]): IREffectType | null {
  switch (type) {
    case "DROP_SHADOW":
      return "DROP_SHADOW";
    case "INNER_SHADOW":
      return "INNER_SHADOW";
    case "LAYER_BLUR":
      return "LAYER_BLUR";
    case "BACKGROUND_BLUR":
      return "BACKGROUND_BLUR";
    default:
      return null;
  }
}

function convertEffects(effects: readonly Effect[] | PluginAPI["mixed"]): IREffect[] {
  if (isMixed(effects)) {
    logWarn("Mixed effects encountered; treating as empty list");
    return [];
  }
  const list = effects as readonly Effect[];
  const result: IREffect[] = [];
  for (const effect of list) {
    try {
      const mapped = mapEffectType(effect.type);
      if (!mapped) {
        logWarn(`Skipping unsupported effect type: ${effect.type}`);
        continue;
      }
      if (mapped === "DROP_SHADOW" || mapped === "INNER_SHADOW") {
        const shadow = effect as DropShadowEffect | InnerShadowEffect;
        result.push({
          type: mapped,
          visible: shadow.visible,
          radius: shadow.radius,
          color: rgbToIRColor(
            { r: shadow.color.r, g: shadow.color.g, b: shadow.color.b },
            shadow.color.a
          ),
          offsetX: shadow.offset.x,
          offsetY: shadow.offset.y,
          spread: shadow.spread ?? 0,
          blendMode: shadow.blendMode ?? "NORMAL",
        });
      } else {
        const blur = effect as BlurEffect;
        result.push({
          type: mapped,
          visible: blur.visible,
          radius: blur.radius,
        });
      }
    } catch (err) {
      logError("Failed to convert effect", err);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Corner radii
// ---------------------------------------------------------------------------

interface CornerRadiusCapableNode {
  cornerRadius?: number | typeof figma.mixed;
  topLeftRadius?: number;
  topRightRadius?: number;
  bottomRightRadius?: number;
  bottomLeftRadius?: number;
}

function extractCornerRadius(node: SceneNode): { cornerRadius?: number; cornerRadii?: IRCornerRadii } {
  const n = node as unknown as CornerRadiusCapableNode;
  if (n.cornerRadius === undefined) {
    return {};
  }
  if (!isMixed(n.cornerRadius)) {
    return { cornerRadius: n.cornerRadius as number };
  }
  // Mixed corner radii: use per-corner values when available.
  if (
    typeof n.topLeftRadius === "number" &&
    typeof n.topRightRadius === "number" &&
    typeof n.bottomRightRadius === "number" &&
    typeof n.bottomLeftRadius === "number"
  ) {
    return {
      cornerRadii: {
        topLeft: n.topLeftRadius,
        topRight: n.topRightRadius,
        bottomRight: n.bottomRightRadius,
        bottomLeft: n.bottomLeftRadius,
      },
    };
  }
  logWarn(`Node ${node.id} has mixed cornerRadius but no per-corner values available`);
  return {};
}

// ---------------------------------------------------------------------------
// Layout mapping
// ---------------------------------------------------------------------------

function mapLayoutMode(mode: BaseFrameMixin["layoutMode"]): IRLayoutMode {
  switch (mode) {
    case "HORIZONTAL":
      return "HORIZONTAL";
    case "VERTICAL":
      return "VERTICAL";
    default:
      return "NONE";
  }
}

function mapPrimaryAxisAlign(
  align: BaseFrameMixin["primaryAxisAlignItems"] | undefined
): IRAlignment {
  switch (align) {
    case "MIN":
      return "START";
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

function mapCounterAxisAlign(
  align: BaseFrameMixin["counterAxisAlignItems"] | undefined
): IRAlignment {
  switch (align) {
    case "MIN":
      return "START";
    case "CENTER":
      return "CENTER";
    case "MAX":
      return "END";
    case "BASELINE":
      return "START";
    default:
      return "STRETCH";
  }
}

function mapSizingMode(
  mode: BaseFrameMixin["primaryAxisSizingMode"] | BaseFrameMixin["counterAxisSizingMode"] | undefined
): IRSizingMode {
  switch (mode) {
    case "FIXED":
      return "FIXED";
    case "AUTO":
      return "HUG_CONTENT";
    default:
      return "FIXED";
  }
}

function mapLayoutAlignToIR(layoutAlign: string | undefined): IRAlignment | undefined {
  switch (layoutAlign) {
    case "MIN":
      return "START";
    case "CENTER":
      return "CENTER";
    case "MAX":
      return "END";
    case "STRETCH":
      return "STRETCH";
    case "INHERIT":
      return undefined;
    default:
      return undefined;
  }
}

function toDimension(value: number, sizing: IRSizingMode): IRDimension {
  if (sizing === "FIXED") {
    return { value, unit: "PX" };
  }
  return { value, unit: "AUTO" };
}

function hasAutoLayoutProps(node: SceneNode): node is FrameNode | ComponentNode | ComponentSetNode | InstanceNode {
  return (
    "layoutMode" in node &&
    "primaryAxisAlignItems" in node &&
    "counterAxisAlignItems" in node
  );
}

function extractLayout(node: SceneNode): IRLayout {
  const width = "width" in node ? node.width : 0;
  const height = "height" in node ? node.height : 0;
  const x = "x" in node ? node.x : 0;
  const y = "y" in node ? node.y : 0;

  const layoutGrow = "layoutGrow" in node ? (node as LayoutMixin).layoutGrow : undefined;
  const layoutAlign =
    "layoutAlign" in node ? mapLayoutAlignToIR((node as LayoutMixin).layoutAlign) : undefined;

  let mode: IRLayoutMode = "NONE";
  let primaryAxisAlign: IRAlignment = "START";
  let counterAxisAlign: IRAlignment = "STRETCH";
  let primaryAxisSizing: IRSizingMode = "FIXED";
  let counterAxisSizing: IRSizingMode = "FIXED";
  let paddingLeft = 0;
  let paddingRight = 0;
  let paddingTop = 0;
  let paddingBottom = 0;
  let itemSpacing = 0;
  let counterAxisSpacing = 0;
  let wrap = false;
  let inferred = false;

  if (hasAutoLayoutProps(node)) {
    const frame = node;
    mode = mapLayoutMode(frame.layoutMode);

    if (mode === "NONE") {
      // Try inferredAutoLayout (read-only heuristic layout Figma computes
      // for non-auto-layout frames whose children happen to look aligned).
      const inferredLayout = (frame as FrameNode).inferredAutoLayout;
      if (inferredLayout) {
        inferred = true;
        mode = mapLayoutMode(inferredLayout.layoutMode);
        primaryAxisAlign = mapPrimaryAxisAlign(inferredLayout.primaryAxisAlignItems);
        counterAxisAlign = mapCounterAxisAlign(inferredLayout.counterAxisAlignItems);
        primaryAxisSizing = mapSizingMode(inferredLayout.primaryAxisSizingMode);
        counterAxisSizing = mapSizingMode(inferredLayout.counterAxisSizingMode);
        paddingLeft = inferredLayout.paddingLeft ?? 0;
        paddingRight = inferredLayout.paddingRight ?? 0;
        paddingTop = inferredLayout.paddingTop ?? 0;
        paddingBottom = inferredLayout.paddingBottom ?? 0;
        itemSpacing = inferredLayout.itemSpacing ?? 0;
        counterAxisSpacing =
          (inferredLayout as { counterAxisSpacing?: number }).counterAxisSpacing ?? 0;
      }
    } else {
      primaryAxisAlign = mapPrimaryAxisAlign(frame.primaryAxisAlignItems);
      counterAxisAlign = mapCounterAxisAlign(frame.counterAxisAlignItems);
      primaryAxisSizing = mapSizingMode(frame.primaryAxisSizingMode);
      counterAxisSizing = mapSizingMode(frame.counterAxisSizingMode);
      paddingLeft = frame.paddingLeft ?? 0;
      paddingRight = frame.paddingRight ?? 0;
      paddingTop = frame.paddingTop ?? 0;
      paddingBottom = frame.paddingBottom ?? 0;
      itemSpacing = frame.itemSpacing ?? 0;
      counterAxisSpacing = (frame as { counterAxisSpacing?: number }).counterAxisSpacing ?? 0;
      wrap = (frame as { layoutWrap?: string }).layoutWrap === "WRAP";
    }
  }

  return {
    mode,
    primaryAxisAlign,
    counterAxisAlign,
    primaryAxisSizing,
    counterAxisSizing,
    paddingLeft,
    paddingRight,
    paddingTop,
    paddingBottom,
    itemSpacing,
    counterAxisSpacing,
    wrap,
    inferred,
    layoutGrow,
    layoutAlign,
    width: toDimension(width, primaryAxisSizing === "FIXED" ? "FIXED" : primaryAxisSizing),
    height: toDimension(height, counterAxisSizing === "FIXED" ? "FIXED" : counterAxisSizing),
    x,
    y,
  };
}

// ---------------------------------------------------------------------------
// Style extraction
// ---------------------------------------------------------------------------

function extractStyle(node: SceneNode): IRStyle {
  const fills: IRPaint[] =
    "fills" in node && node.fills !== undefined ? convertPaints(node.fills as Paint[] | typeof figma.mixed) : [];
  const strokes: IRPaint[] =
    "strokes" in node && node.strokes !== undefined ? convertPaints(node.strokes as Paint[]) : [];

  let strokeWeight = 0;
  if ("strokeWeight" in node) {
    const sw = (node as MinimalStrokesMixin).strokeWeight;
    strokeWeight = isMixed(sw) ? 0 : (sw as number);
  }

  let strokeAlign: "INSIDE" | "OUTSIDE" | "CENTER" = "INSIDE";
  if ("strokeAlign" in node) {
    strokeAlign = (node as MinimalStrokesMixin).strokeAlign as "INSIDE" | "OUTSIDE" | "CENTER";
  }

  const { cornerRadius, cornerRadii } = extractCornerRadius(node);

  const effects: IREffect[] =
    "effects" in node && node.effects !== undefined
      ? convertEffects(node.effects as readonly Effect[] | typeof figma.mixed)
      : [];

  const blendMode = "blendMode" in node ? (node as BlendMixin).blendMode ?? "NORMAL" : "NORMAL";
  const opacity = "opacity" in node ? (node as MinimalBlendMixin).opacity ?? 1 : 1;

  return {
    fills,
    strokes,
    strokeWeight,
    strokeAlign,
    cornerRadius,
    cornerRadii,
    effects,
    blendMode,
    opacity,
  };
}

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

const FONT_WEIGHT_MAP: Record<string, number> = {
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

function mapFontWeightFromStyleName(styleName: string): { weight: number; fontStyle: IRFontStyle } {
  const isItalic = /italic|oblique/i.test(styleName);
  // Strip italic/oblique tokens and whitespace to isolate the weight token(s).
  const cleaned = styleName
    .replace(/italic/gi, "")
    .replace(/oblique/gi, "")
    .trim();

  const normalized = cleaned.toLowerCase().replace(/[\s-]+/g, "");

  if (normalized.length === 0) {
    return { weight: 400, fontStyle: isItalic ? "italic" : "normal" };
  }

  if (FONT_WEIGHT_MAP[normalized] !== undefined) {
    return { weight: FONT_WEIGHT_MAP[normalized], fontStyle: isItalic ? "italic" : "normal" };
  }

  // Try to match known tokens as substrings (e.g. "SemiBold Condensed").
  for (const key of Object.keys(FONT_WEIGHT_MAP)) {
    if (normalized.includes(key)) {
      return { weight: FONT_WEIGHT_MAP[key], fontStyle: isItalic ? "italic" : "normal" };
    }
  }

  // Numeric style names, e.g. "700".
  const numeric = Number.parseInt(normalized, 10);
  if (!Number.isNaN(numeric) && numeric >= 100 && numeric <= 900) {
    return { weight: numeric, fontStyle: isItalic ? "italic" : "normal" };
  }

  logWarn(`Unrecognized font style name "${styleName}"; defaulting to weight 400`);
  return { weight: 400, fontStyle: isItalic ? "italic" : "normal" };
}

function mapTextAutoResize(mode: TextNode["textAutoResize"]): IRTextAutoResize {
  switch (mode) {
    case "WIDTH_AND_HEIGHT":
      return "WIDTH_AND_HEIGHT";
    case "HEIGHT":
      return "HEIGHT";
    case "TRUNCATE":
      return "TRUNCATE";
    default:
      return "NONE";
  }
}

function mapTextCase(value: TextCase | typeof figma.mixed): IRTextCase {
  if (isMixed(value)) return "ORIGINAL";
  switch (value) {
    case "UPPER":
      return "UPPER";
    case "LOWER":
      return "LOWER";
    case "TITLE":
      return "TITLE";
    case "SMALL_CAPS":
      return "SMALL_CAPS";
    case "SMALL_CAPS_FORCED":
      return "SMALL_CAPS_FORCED";
    default:
      return "ORIGINAL";
  }
}

function mapTextDecoration(value: TextDecoration | typeof figma.mixed): IRTextDecoration {
  if (isMixed(value)) return "NONE";
  switch (value) {
    case "UNDERLINE":
      return "UNDERLINE";
    case "STRIKETHROUGH":
      return "STRIKETHROUGH";
    default:
      return "NONE";
  }
}

async function extractText(node: TextNode): Promise<IRText> {
  let mixedStyles = false;
  let dominantFont: FontName = { family: "Inter", style: "Regular" };

  try {
    const allFonts = await node.getRangeAllFontNames(0, node.characters.length);
    if (allFonts.length > 0) {
      dominantFont = allFonts[0];
      if (allFonts.length > 1) {
        mixedStyles = true;
        logWarn(
          `Text node ${node.id} ("${node.name}") has mixed fonts; using dominant font ${dominantFont.family} ${dominantFont.style}`
        );
      }
    }
  } catch (err) {
    logError(`Failed to read font names for text node ${node.id}`, err);
  }

  const { weight, fontStyle } = mapFontWeightFromStyleName(dominantFont.style);

  let fontSize = 16;
  if (!isMixed(node.fontSize)) {
    fontSize = node.fontSize as number;
  } else {
    mixedStyles = true;
    try {
      const segments = node.getStyledTextSegments(["fontSize"]);
      if (segments.length > 0) {
        fontSize = segments[0].fontSize;
      }
    } catch (err) {
      logError(`Failed to resolve mixed fontSize for text node ${node.id}`, err);
    }
  }

  let lineHeightPx: number | undefined;
  let lineHeightPercent: number | undefined;
  let lineHeightUnit: "PX" | "PERCENT" | "AUTO" = "AUTO";

  const resolveLineHeight = (lh: LineHeight): void => {
    if (lh.unit === "PIXELS") {
      lineHeightPx = lh.value;
      lineHeightUnit = "PX";
    } else if (lh.unit === "PERCENT") {
      lineHeightPercent = lh.value;
      lineHeightUnit = "PERCENT";
    } else {
      lineHeightUnit = "AUTO";
    }
  };

  if (!isMixed(node.lineHeight)) {
    resolveLineHeight(node.lineHeight as LineHeight);
  } else {
    mixedStyles = true;
    try {
      const segments = node.getStyledTextSegments(["lineHeight"]);
      if (segments.length > 0) {
        resolveLineHeight(segments[0].lineHeight);
      }
    } catch (err) {
      logError(`Failed to resolve mixed lineHeight for text node ${node.id}`, err);
    }
  }

  let letterSpacing = 0;
  let letterSpacingUnit: "PX" | "PERCENT" = "PX";
  if (!isMixed(node.letterSpacing)) {
    const ls = node.letterSpacing as LetterSpacing;
    letterSpacing = ls.value;
    letterSpacingUnit = ls.unit === "PERCENT" ? "PERCENT" : "PX";
  } else {
    mixedStyles = true;
    try {
      const segments = node.getStyledTextSegments(["letterSpacing"]);
      if (segments.length > 0) {
        letterSpacing = segments[0].letterSpacing.value;
        letterSpacingUnit = segments[0].letterSpacing.unit === "PERCENT" ? "PERCENT" : "PX";
      }
    } catch (err) {
      logError(`Failed to resolve mixed letterSpacing for text node ${node.id}`, err);
    }
  }

  let textDecoration: IRTextDecoration = "NONE";
  if (!isMixed(node.textDecoration)) {
    textDecoration = mapTextDecoration(node.textDecoration);
  } else {
    mixedStyles = true;
    try {
      const segments = node.getStyledTextSegments(["textDecoration"]);
      if (segments.length > 0) {
        textDecoration = mapTextDecoration(segments[0].textDecoration);
      }
    } catch (err) {
      logError(`Failed to resolve mixed textDecoration for text node ${node.id}`, err);
    }
  }

  let textCase: IRTextCase = "ORIGINAL";
  if (!isMixed(node.textCase)) {
    textCase = mapTextCase(node.textCase);
  } else {
    mixedStyles = true;
    try {
      const segments = node.getStyledTextSegments(["textCase"]);
      if (segments.length > 0) {
        textCase = mapTextCase(segments[0].textCase);
      }
    } catch (err) {
      logError(`Failed to resolve mixed textCase for text node ${node.id}`, err);
    }
  }

  const textAlignHorizontal = node.textAlignHorizontal as "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
  const textAlignVertical = node.textAlignVertical as "TOP" | "CENTER" | "BOTTOM";

  return {
    characters: node.characters,
    fontFamily: dominantFont.family,
    fontWeight: weight,
    fontStyle,
    fontSize,
    lineHeightPx,
    lineHeightPercent,
    lineHeightUnit,
    letterSpacing,
    letterSpacingUnit,
    textAlignHorizontal,
    textAlignVertical,
    textAutoResize: mapTextAutoResize(node.textAutoResize),
    textDecoration,
    textCase,
    mixedStyles,
  };
}

// ---------------------------------------------------------------------------
// Vector extraction
// ---------------------------------------------------------------------------

function mapWindingRule(rule: VectorPath["windingRule"]): "NONZERO" | "EVENODD" {
  return rule === "EVENODD" ? "EVENODD" : "NONZERO";
}

function extractVector(node: VectorNode): IRVector {
  const fillGeometry: IRVectorGeometry[] = [];
  const strokeGeometry: IRVectorGeometry[] = [];

  try {
    if (node.fillGeometry) {
      for (const path of node.fillGeometry) {
        fillGeometry.push({ path: path.data, windingRule: mapWindingRule(path.windingRule) });
      }
    }
  } catch (err) {
    logError(`Failed to read fillGeometry for vector node ${node.id}`, err);
  }

  try {
    if (node.strokeGeometry) {
      for (const path of node.strokeGeometry) {
        strokeGeometry.push({ path: path.data, windingRule: mapWindingRule(path.windingRule) });
      }
    }
  } catch (err) {
    logError(`Failed to read strokeGeometry for vector node ${node.id}`, err);
  }

  const svgPath = fillGeometry.map((g) => g.path).join(" ");

  return { svgPath, fillGeometry, strokeGeometry };
}

/** Builds a synthetic IRVector for primitive shapes (RECTANGLE/ELLIPSE/LINE) that expose fillGeometry too. */
function extractVectorFromGeometryNode(
  node: RectangleNode | EllipseNode | LineNode | PolygonNode | StarNode
): IRVector {
  const fillGeometry: IRVectorGeometry[] = [];
  const strokeGeometry: IRVectorGeometry[] = [];

  try {
    const fg = (node as unknown as { fillGeometry?: readonly VectorPath[] }).fillGeometry;
    if (fg) {
      for (const path of fg) {
        fillGeometry.push({ path: path.data, windingRule: mapWindingRule(path.windingRule) });
      }
    }
  } catch (err) {
    logError(`Failed to read fillGeometry for node ${node.id}`, err);
  }

  try {
    const sg = (node as unknown as { strokeGeometry?: readonly VectorPath[] }).strokeGeometry;
    if (sg) {
      for (const path of sg) {
        strokeGeometry.push({ path: path.data, windingRule: mapWindingRule(path.windingRule) });
      }
    }
  } catch (err) {
    logError(`Failed to read strokeGeometry for node ${node.id}`, err);
  }

  const svgPath = fillGeometry.map((g) => g.path).join(" ");
  return { svgPath, fillGeometry, strokeGeometry };
}

// ---------------------------------------------------------------------------
// Node type mapping
// ---------------------------------------------------------------------------

function mapNodeType(type: SceneNode["type"]): IRNodeType | null {
  switch (type) {
    case "FRAME":
      return "FRAME";
    case "GROUP":
      return "GROUP";
    case "TEXT":
      return "TEXT";
    case "RECTANGLE":
      return "RECTANGLE";
    case "VECTOR":
    case "LINE":
    case "ELLIPSE":
    case "POLYGON":
    case "STAR":
      return type === "LINE" ? "LINE" : type === "ELLIPSE" ? "ELLIPSE" : "VECTOR";
    case "COMPONENT":
      return "COMPONENT";
    case "COMPONENT_SET":
      return "COMPONENT_SET";
    case "INSTANCE":
      return "INSTANCE";
    case "BOOLEAN_OPERATION":
      return "BOOLEAN_OPERATION";
    default:
      return null;
  }
}

/** Node types this extractor knows how to convert. Everything else is skipped gracefully. */
const SUPPORTED_TYPES = new Set<SceneNode["type"]>([
  "FRAME",
  "GROUP",
  "TEXT",
  "RECTANGLE",
  "VECTOR",
  "LINE",
  "ELLIPSE",
  "POLYGON",
  "STAR",
  "COMPONENT",
  "COMPONENT_SET",
  "INSTANCE",
  "BOOLEAN_OPERATION",
]);

function hasChildren(node: SceneNode): node is SceneNode & ChildrenMixin {
  return "children" in node;
}

/** Parses Figma's variant property string ("Size=Large, State=Hover") into a record. */
function parseVariantProperties(variantProperties: { [property: string]: string } | null): Record<string, string> | undefined {
  if (!variantProperties) return undefined;
  const result: Record<string, string> = {};
  for (const key of Object.keys(variantProperties)) {
    result[key] = variantProperties[key];
  }
  return result;
}

// ---------------------------------------------------------------------------
// Node conversion
// ---------------------------------------------------------------------------

async function convertNode(node: SceneNode): Promise<IRNode | null> {
  try {
    if (!SUPPORTED_TYPES.has(node.type)) {
      logWarn(`Skipping unsupported node type "${node.type}" (id=${node.id}, name="${node.name}")`);
      return null;
    }

    const irType = mapNodeType(node.type);
    if (!irType) {
      logWarn(`No IR mapping for node type "${node.type}" (id=${node.id}); skipping`);
      return null;
    }

    const layout = extractLayout(node);
    const style = extractStyle(node);

    let constraints: IRNode["constraints"];
    if ("constraints" in node) {
      const c = (node as ConstraintMixin).constraints;
      constraints = { horizontal: c.horizontal, vertical: c.vertical };
    }

    let text: IRText | undefined;
    let vector: IRVector | undefined;
    let variantProperties: Record<string, string> | undefined;
    let mainComponentId: string | undefined;

    switch (node.type) {
      case "TEXT":
        text = await extractText(node as TextNode);
        break;
      case "VECTOR":
        vector = extractVector(node as VectorNode);
        break;
      case "LINE":
      case "ELLIPSE":
      case "POLYGON":
      case "STAR":
        vector = extractVectorFromGeometryNode(
          node as RectangleNode | EllipseNode | LineNode | PolygonNode | StarNode
        );
        break;
      case "COMPONENT_SET": {
        // COMPONENT_SET nodes don't carry variantProperties themselves; each
        // child COMPONENT does. We surface the union of property keys here
        // for convenience, and each child still carries its own values.
        const set = node as ComponentSetNode;
        const propDefs = set.componentPropertyDefinitions;
        if (propDefs) {
          variantProperties = {};
          for (const key of Object.keys(propDefs)) {
            const def = propDefs[key];
            if (def.type === "VARIANT") {
              variantProperties[key] = def.defaultValue as string;
            }
          }
        }
        break;
      }
      case "COMPONENT": {
        const comp = node as ComponentNode;
        variantProperties = parseVariantProperties(comp.variantProperties);
        break;
      }
      case "INSTANCE": {
        const inst = node as InstanceNode;
        try {
          const mainComponent = await inst.getMainComponentAsync();
          mainComponentId = mainComponent ? mainComponent.id : undefined;
        } catch (err) {
          logError(`Failed to resolve main component for instance ${node.id}`, err);
        }
        break;
      }
      default:
        break;
    }

    let image: IRNode["image"];
    if ("fills" in node) {
      const fills = (node as GeometryMixin).fills;
      if (!isMixed(fills)) {
        const imagePaint = (fills as Paint[]).find((p) => p.type === "IMAGE" && p.visible !== false) as
          | ImagePaint
          | undefined;
        if (imagePaint && imagePaint.imageHash) {
          seenImageHashes.add(imagePaint.imageHash);
          image = { imageHash: imagePaint.imageHash, scaleMode: mapImageScaleMode(imagePaint.scaleMode) };
        }
      }
    }

    const children: IRNode[] = [];
    if (hasChildren(node)) {
      for (const child of node.children) {
        try {
          const convertedChild = await convertNode(child);
          if (convertedChild) {
            children.push(convertedChild);
          }
        } catch (err) {
          logError(`Failed to convert child node ${child.id} ("${child.name}")`, err);
        }
      }
    }

    const irNode: IRNode = {
      id: node.id,
      name: node.name,
      type: irType,
      visible: node.visible,
      locked: "locked" in node ? (node as SceneNode).locked : false,
      layout,
      style,
      constraints,
      text,
      vector,
      image,
      variantProperties,
      mainComponentId,
      children,
    };

    return irNode;
  } catch (err) {
    logError(`Failed to convert node ${node.id} ("${node.name}")`, err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Design tokens (best-effort local/team styles)
// ---------------------------------------------------------------------------

async function extractDesignTokens(): Promise<IRDesignTokens> {
  const colors: Record<string, IRColor> = {};
  const textStyles: IRDesignTokens["textStyles"] = {};
  const effectStyles: IRDesignTokens["effectStyles"] = {};

  try {
    const paintStyles = await figma.getLocalPaintStylesAsync();
    for (const style of paintStyles) {
      try {
        const solid = style.paints.find((p) => p.type === "SOLID") as SolidPaint | undefined;
        if (solid) {
          colors[style.name] = rgbToIRColor(solid.color, solid.opacity ?? 1);
        }
      } catch (err) {
        logError(`Failed to convert paint style "${style.name}"`, err);
      }
    }
  } catch (err) {
    logError("Failed to enumerate local paint styles", err);
  }

  try {
    const textStylesList = await figma.getLocalTextStylesAsync();
    for (const style of textStylesList) {
      try {
        const { weight, fontStyle } = mapFontWeightFromStyleName(style.fontName.style);
        textStyles[style.name] = {
          fontFamily: style.fontName.family,
          fontWeight: weight,
          fontStyle,
          fontSize: style.fontSize,
        };
      } catch (err) {
        logError(`Failed to convert text style "${style.name}"`, err);
      }
    }
  } catch (err) {
    logError("Failed to enumerate local text styles", err);
  }

  try {
    const effectStylesList = await figma.getLocalEffectStylesAsync();
    for (const style of effectStylesList) {
      try {
        effectStyles[style.name] = convertEffects(style.effects);
      } catch (err) {
        logError(`Failed to convert effect style "${style.name}"`, err);
      }
    }
  } catch (err) {
    logError("Failed to enumerate local effect styles", err);
  }

  return { colors, textStyles, effectStyles };
}

// ---------------------------------------------------------------------------
// Asset collection
// ---------------------------------------------------------------------------

function collectAssets(): IRAsset[] {
  const assets: IRAsset[] = [];
  for (const hash of seenImageHashes) {
    assets.push({ imageHash: hash, type: "PNG" });
  }
  return assets;
}

// ---------------------------------------------------------------------------
// Document extraction entry point
// ---------------------------------------------------------------------------

function resolveRootSceneNodes(root: BaseNode): SceneNode[] {
  if (root.type === "PAGE") {
    return [...(root as PageNode).children];
  }
  if (root.type === "DOCUMENT") {
    const doc = root as DocumentNode;
    const current = figma.currentPage;
    return [...current.children];
  }
  if ("children" in root || (root as SceneNode).visible !== undefined) {
    return [root as SceneNode];
  }
  return [];
}

async function buildSyntheticRoot(root: BaseNode, children: IRNode[]): Promise<IRNode> {
  const layout: IRLayout = {
    mode: "NONE",
    primaryAxisAlign: "START",
    counterAxisAlign: "STRETCH",
    primaryAxisSizing: "HUG_CONTENT",
    counterAxisSizing: "HUG_CONTENT",
    paddingLeft: 0,
    paddingRight: 0,
    paddingTop: 0,
    paddingBottom: 0,
    itemSpacing: 0,
    counterAxisSpacing: 0,
    wrap: false,
    inferred: false,
    width: { unit: "AUTO" },
    height: { unit: "AUTO" },
    x: 0,
    y: 0,
  };
  const style: IRStyle = {
    fills: [],
    strokes: [],
    strokeWeight: 0,
    strokeAlign: "INSIDE",
    effects: [],
    blendMode: "NORMAL",
    opacity: 1,
  };

  return {
    id: root.id,
    name: root.name,
    type: root.type === "PAGE" ? "PAGE" : "DOCUMENT",
    visible: true,
    locked: false,
    layout,
    style,
    children,
  };
}

/**
 * Extracts a full IRDocument from the given root node (a PageNode,
 * DocumentNode, or a single SceneNode subtree such as the current selection).
 */
export async function extractDocument(root: BaseNode): Promise<IRDocument> {
  resetCollectors();

  const rootChildren = resolveRootSceneNodes(root);
  const convertedChildren: IRNode[] = [];

  for (const child of rootChildren) {
    try {
      const converted = await convertNode(child);
      if (converted) {
        convertedChildren.push(converted);
      }
    } catch (err) {
      logError(`Failed to convert top-level node ${child.id} ("${child.name}")`, err);
    }
  }

  let irRoot: IRNode;
  if (root.type !== "PAGE" && root.type !== "DOCUMENT" && convertedChildren.length === 1) {
    // Extracting a single selected node: use it directly as the root.
    irRoot = convertedChildren[0];
  } else {
    irRoot = await buildSyntheticRoot(root, convertedChildren);
  }

  let designTokens: IRDesignTokens;
  try {
    designTokens = await extractDesignTokens();
  } catch (err) {
    logError("Failed to extract design tokens; using empty token set", err);
    designTokens = { colors: {}, textStyles: {}, effectStyles: {} };
  }

  const assets = collectAssets();

  const document: IRDocument = {
    id: root.id,
    name: root.name,
    version: "1.0.0",
    root: irRoot,
    assets,
    designTokens,
    extractedAt: new Date().toISOString(),
  };

  return document;
}

// Exported for targeted unit testing / reuse from main.ts.
export {
  convertNode,
  extractLayout,
  extractStyle,
  extractText,
  extractVector,
  collectAssets,
};
