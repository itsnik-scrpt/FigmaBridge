# FigmaBridge IR v1 — Schema Reference

The FigmaBridge Intermediate Representation (IR) is the single data format that
travels from the Figma plugin, through the daemon, to every engine receiver.
It is defined in exactly one place —
[`figmabridge-core/src/ir.ts`](../figmabridge-core/src/ir.ts) — and mirrored by:

- [`figmabridge-core/src/validate.ts`](../figmabridge-core/src/validate.ts) — zod
  runtime validators, used by the daemon to reject malformed messages.
- [`figmabridge-core/FigmaBridgeIR.v1.json`](../figmabridge-core/FigmaBridgeIR.v1.json) —
  a JSON Schema (draft 2020-12) rendition, for non-TypeScript tooling and
  non-JS engine implementations.
- [`figmabridge-engine-unity/FigmaBridge/Runtime/IR/IRModels.cs`](../figmabridge-engine-unity/FigmaBridge/Runtime/IR/IRModels.cs) —
  hand-written C# POCOs consumed by `IRJsonParser.cs`.

Every type below lists its TypeScript shape, field table, and how the Unity UI
Toolkit receiver (`IRToUIElementsParser.cs`) interprets it, so engine authors
targeting a new backend know exactly what semantics to reproduce.

`schemaVersion` for this document is **`"1.0.0"`** (see §12, Versioning policy).

---

## 1. IRDocument

The root envelope of a full sync. One `IRDocument` represents one extracted
Figma page or selection subtree, plus every design token and asset it
references.

```ts
interface IRDocument {
  schemaVersion: "1.0.0";
  documentId: string;
  name: string;
  lastModified: number; // epoch ms
  root: IRNode;
  tokens: IRDesignTokens;
  assets: IRAsset[];
}
```

| Field | Type | Required | Default | Notes / engine mapping |
|---|---|---|---|---|
| `schemaVersion` | literal `"1.0.0"` | yes | — | Must match exactly; see §12 for compatibility rules. |
| `documentId` | `string` | yes | — | Stable identifier for the extracted document; used as the key for `PatchEngine`'s per-document baseline (`figmabridge-daemon/src/patch-engine.ts`) and for `PatchMessage.documentId` correlation. |
| `name` | `string` | yes | — | Human-readable name (e.g. Figma page/frame name). Display-only; not rendered. |
| `lastModified` | `number` (epoch ms) | yes | — | Set by the extractor at extraction time. Useful for staleness diagnostics; not used for ordering (patch `baseVersion` handles ordering — see `protocol.md`). |
| `root` | `IRNode` | yes | — | The extracted subtree's root node (typically a `FRAME`). Unity's `IRToUIElementsParser.Build()` is invoked with this node as the top of the `VisualElement` tree. |
| `tokens` | `IRDesignTokens` | yes | — | Flattened design-token maps (colors, typography, spacing, radii) collected during extraction. Currently informational/reusable by engine-side styling tools; the reference Unity mapper renders directly from each node's resolved `IRStyle`/`IRText`, not from token lookups. |
| `assets` | `IRAsset[]` | yes | `[]` | Every unique binary/vector asset referenced anywhere in `root`, deduplicated by hash. |

---

## 2. IRNode

The recursive tree node. Every visual element in the document — frames, text,
vectors, images, components — is one `IRNode`.

```ts
type IRNodeType =
  | "FRAME" | "GROUP" | "TEXT" | "VECTOR"
  | "RECTANGLE" | "IMAGE" | "COMPONENT" | "INSTANCE";

interface IRNode {
  id: string;
  name: string;
  type: IRNodeType;
  visible: boolean;
  locked: boolean;
  opacity: number;
  children: IRNode[];
  layout: IRLayout;
  style: IRStyle;
  text?: IRText;              // present when type === "TEXT"
  vector?: IRVector;          // present when type === "VECTOR"
  image?: IRImageRef;         // present when type === "IMAGE"
  componentKey?: string;      // present when type === "COMPONENT" | "INSTANCE"
  variantProperties?: Record<string, string>; // present when type === "INSTANCE"
  constraints: IRConstraints;
}
```

| Field | Type | Required | Default | Notes / engine mapping |
|---|---|---|---|---|
| `id` | `string` | yes | — | Stable per-node identifier, unique within a document. **Used by Unity as `VisualElement.name` and `VisualElement.userData`** (`IRToUIElementsParser.Build()`), which is exactly what `HotReloadDiffer` uses to match old vs. new trees across a hot reload. |
| `name` | `string` | yes | — | Display/debug name only (Figma layer name). |
| `type` | `IRNodeType` | yes | — | Discriminates which optional payload field (`text`/`vector`/`image`) is populated and which `VisualElement` subtype is created (`Label` for `TEXT`, `VisualElement` for everything else — see `CreateElementForType`). |
| `visible` | `boolean` | yes | — | Maps to `element.visible` **and** `style.display = DisplayStyle.None` when false (Unity hides both interactively and from layout). |
| `locked` | `boolean` | yes | — | Maps to `element.pickingMode = PickingMode.Ignore` (locked nodes don't receive pointer events in the rendered UI). |
| `opacity` | `number` (0–1) | yes | `1` | Maps to `element.style.opacity`, clamped 0–1. |
| `children` | `IRNode[]` | yes | `[]` | Recursively built in document order; order determines `VisualElement` child order (and thus visual stacking/flow order). |
| `layout` | `IRLayout` | yes | — | See §3. |
| `style` | `IRStyle` | yes | — | See §4. |
| `text` | `IRText \| undefined` | conditional | — | Required and meaningful only when `type === "TEXT"`. |
| `vector` | `IRVector \| undefined` | conditional | — | Required and meaningful only when `type === "VECTOR"`. |
| `image` | `IRImageRef \| undefined` | conditional | — | Required and meaningful only when `type === "IMAGE"`. |
| `componentKey` | `string \| undefined` | optional | — | Identifies the source Figma component for `COMPONENT`/`INSTANCE` nodes. Not currently consumed by the reference Unity mapper; available for downstream tooling (e.g. component-aware prefab swapping). |
| `variantProperties` | `Record<string,string> \| undefined` | optional | — | Resolved Figma variant property map (e.g. `{ "State": "Hover", "Size": "Large" }`) for `INSTANCE` nodes. Not consumed by the reference mapper; intended for custom per-variant engine-side logic. |
| `constraints` | `IRConstraints` | yes | — | See §9. Not directly consumed by `IRToUIElementsParser` today (UI Toolkit layout is fully driven by `IRLayout`); present for engines whose layout system is constraint-based rather than flex-based. |

### Node types and their Unity element mapping

| `IRNodeType` | Unity `VisualElement` | Behavior |
|---|---|---|
| `FRAME` | `VisualElement` | Recurses into children (`BuildChildren`). |
| `GROUP` | `VisualElement` | Recurses into children. |
| `COMPONENT` | `VisualElement` | Recurses into children. |
| `INSTANCE` | `VisualElement` | Recurses into children. |
| `TEXT` | `Label` | Populated via `ApplyText()`; see §5. |
| `VECTOR` | `VisualElement` | Populated via `ApplyVector()` (renders `svgPath`/geometry). |
| `IMAGE` | `VisualElement` | Populated via `ApplyImage()` (background image from `imageHash`). |
| `RECTANGLE` | `VisualElement` | Style only (fills/strokes/corner radius); no children expected. |
| *(unknown/future type)* | `VisualElement` | Falls back to rendering as an empty container with children, logging a warning — forward-compatible with new node types added in a minor schema revision (see §12). |

---

## 3. IRLayout — the flexbox-equivalent model

Every node carries a full `IRLayout`, even non-container nodes (in which case
most fields are inert). This is FigmaBridge's normalized version of Figma's
Auto-Layout, deliberately shaped to map cleanly onto flexbox-style engine
layout systems (Unity UI Toolkit's Yoga-based layout, CSS flexbox, etc.).

```ts
type IRLayoutMode = "NONE" | "HORIZONTAL" | "VERTICAL";
type IRPrimaryAxisAlign = "START" | "CENTER" | "END" | "SPACE_BETWEEN";
type IRCounterAxisAlign = "START" | "CENTER" | "END" | "STRETCH";
type IRAxisSizingMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";
type IRLayoutWrap = "NO_WRAP" | "WRAP";

interface IRPadding {
  top: number; right: number; bottom: number; left: number;
}

interface IRLayout {
  mode: IRLayoutMode;
  primaryAxisAlign: IRPrimaryAxisAlign;
  counterAxisAlign: IRCounterAxisAlign;
  primaryAxisSizing: IRAxisSizingMode;
  counterAxisSizing: IRAxisSizingMode;
  width: IRDimension;
  height: IRDimension;
  padding: IRPadding;
  itemSpacing: number;
  counterAxisSpacing?: number; // only relevant when layoutWrap === "WRAP"
  layoutWrap: IRLayoutWrap;
  position?: { x: number; y: number }; // offset from the parent's top-left corner
}
```

| Field | Type | Required | Default | Notes / engine mapping |
|---|---|---|---|---|
| `mode` | `IRLayoutMode` | yes | `"NONE"` | `"NONE"` = no auto-layout (children are freely positioned / not flex-managed); `"HORIZONTAL"`/`"VERTICAL"` = flex row/column. Maps directly to `element.style.flexDirection` (`Row` / `Column`). `"NONE"` is passed straight through to Yoga, which then treats children as absolutely/manually positioned. |
| `primaryAxisAlign` | `IRPrimaryAxisAlign` | yes | `"START"` | Alignment along the layout's main axis (matches Figma's "Distribute" setting). Maps to `justify-content`-equivalent flex properties: `START`→flex-start, `CENTER`→center, `END`→flex-end, `SPACE_BETWEEN`→space-between. |
| `counterAxisAlign` | `IRCounterAxisAlign` | yes | `"START"` | Alignment across the cross axis. Maps to `align-items`-equivalent: `START`/`CENTER`/`END`/`STRETCH` (stretch fills the cross-axis size). |
| `primaryAxisSizing` | `IRAxisSizingMode` | yes | `"FIXED"` | Sizing behavior along the main axis — see HUG/FILL semantics below. |
| `counterAxisSizing` | `IRAxisSizingMode` | yes | `"FIXED"` | Sizing behavior along the cross axis. |
| `width` | `IRDimension` | yes | — | Resolved width; see §3.2. |
| `height` | `IRDimension` | yes | — | Resolved height; see §3.2. |
| `padding` | `IRPadding` | yes | all `0` | Inner padding in logical pixels; maps 1:1 to `style.paddingTop/Right/Bottom/Left`. |
| `itemSpacing` | `number` | yes | `0` | Gap between children along the main axis (Figma's "Spacing between items"). Applied by `ApplyItemSpacing()` in `IRToUIElementsParser.cs` as margin between successive children. |
| `counterAxisSpacing` | `number \| undefined` | optional | — | Gap between wrapped lines on the cross axis; **only meaningful when `layoutWrap === "WRAP"`**. |
| `layoutWrap` | `IRLayoutWrap` | yes | `"NO_WRAP"` | `"WRAP"` allows children to flow onto multiple lines; maps to `flex-wrap: wrap`. |
| `position` | `{ x, y } \| undefined` | optional | — | Offset of the node's top-left corner from its parent's, in pixels. Receivers use it to place the children of a parent whose `mode` is `"NONE"` (absolute positioning) and ignore it inside auto-layout parents. Omitted on the document root. |

### 3.1 HUG_CONTENT / FILL_CONTAINER semantics

`IRAxisSizingMode` has three values, matching Figma's Auto-Layout resizing
options exactly:

| Mode | Meaning | Engine mapping |
|---|---|---|
| `FIXED` | The axis has an explicit, author-set size (`IRDimension.value` is authoritative). | Maps to an explicit `Length` in pixels on the corresponding `style.width`/`style.height`. |
| `HUG_CONTENT` | The container sizes itself to exactly fit its children's content (shrink-to-fit). | Maps to `StyleKeyword.Auto` (or leaving the dimension unset so Yoga computes intrinsic size) rather than a fixed pixel value. |
| `FILL_CONTAINER` | The node stretches to fill the available space of its parent along that axis. | Maps to `flexGrow: 1` along the parent's main axis, or `align-self: stretch` (100% of parent) along the parent's cross axis — which one depends on the **parent's** `layout.mode`, which is why `BuildContext.ParentLayoutMode` is threaded through the Unity builder (`IRToUIElementsParser.BuildContext`). |

`primaryAxisSizing` / `counterAxisSizing` describe how **this node's own
box** is sized; a `FRAME` with `primaryAxisSizing: "HUG_CONTENT"` will shrink to
its children's total extent along its own main axis, regardless of what its
children request. A child inside that frame can independently request
`FILL_CONTAINER` for its own width/height, which is resolved relative to
whatever size the parent ends up computing.

### 3.2 IRDimension

```ts
type IRDimensionMode = "FIXED" | "HUG_CONTENT" | "FILL_CONTAINER";

interface IRDimension {
  mode: IRDimensionMode;
  value: number;
}
```

| Field | Type | Notes |
|---|---|---|
| `mode` | `IRDimensionMode` | Same three-value enum as axis sizing; describes how `value` should be interpreted. |
| `value` | `number` | The **resolved** pixel value computed by the extractor at extraction time, regardless of `mode`. For `HUG_CONTENT`/`FILL_CONTAINER` nodes this is the size Figma actually rendered the node at when extracted — engines that don't want to re-run intrinsic sizing can use it directly as a fallback/initial value, while engines with their own flex layout engine (like Unity/Yoga) should prefer re-deriving the size from `mode` + the flex tree so it responds correctly to runtime content changes (e.g. localized text that's longer than the original). |

---

## 4. IRStyle — paints, strokes, corners, effects, blend modes

```ts
interface IRStyle {
  fills: IRPaint[];
  strokes: IRPaint[];
  strokeWeight: number;
  strokeAlign: "INSIDE" | "CENTER" | "OUTSIDE";
  cornerRadius: number | IRCornerRadiusPerCorner;
  effects: IREffect[];
  blendMode: IRBlendMode;
  opacity: number;
}
```

| Field | Type | Required | Default | Notes / engine mapping |
|---|---|---|---|---|
| `fills` | `IRPaint[]` | yes | `[]` | Ordered bottom-to-top (Figma paint order). Only the **topmost visible solid/gradient** fill is applied by the reference Unity mapper's `backgroundColor`/background-image path — UI Toolkit does not natively support layered multi-paint backgrounds, so multi-fill stacks degrade to "last visible wins" unless a custom shader is used. |
| `strokes` | `IRPaint[]` | yes | `[]` | Same `IRPaint` union as fills. |
| `strokeWeight` | `number` | yes | `0` | Uniform stroke thickness in pixels. Maps to UI Toolkit `border-width` (all sides equal; FigmaBridge v1 does not carry per-side stroke weights). |
| `strokeAlign` | `IRStrokeAlign` | yes | `"CENTER"` | Whether the stroke is drawn inside, centered on, or outside the node's bounding box. UI Toolkit borders are effectively inside-aligned; `CENTER`/`OUTSIDE` strokes are visually approximated rather than pixel-exact. |
| `cornerRadius` | `number \| IRCornerRadiusPerCorner` | yes | `0` | Uniform radius (single number) or per-corner (`IRCornerRadiusPerCorner`) — see below. Maps to `style.borderTopLeftRadius` etc. |
| `effects` | `IREffect[]` | yes | `[]` | See §4.3. |
| `blendMode` | `IRBlendMode` | yes | `"NORMAL"` | See §4.4. |
| `opacity` | `number` (0–1) | yes | `1` | Node-level opacity; distinct from `IRNode.opacity` in the type but extracted from the same Figma property and generally kept equal by the extractor — `IRToUIElementsParser.ApplyStyleAndLayout` applies `IRNode.opacity` to `element.style.opacity`. |

### 4.1 IRCornerRadiusPerCorner

```ts
interface IRCornerRadiusPerCorner {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}
```

Used instead of a single `number` whenever Figma's four corner radii are not
all equal. Consumers must check `typeof cornerRadius === "number"` to
discriminate the two shapes.

### 4.2 IRPaint (fills & strokes)

Discriminated union on `type`:

```ts
type IRPaintType = "SOLID" | "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "IMAGE";

interface IRColor { r: number; g: number; b: number; a: number; } // each in [0,1]

interface IRSolidPaint {
  type: "SOLID";
  color: IRColor;
  opacity?: number;
  visible?: boolean;
}

type IRGradientTransform = [number, number, number, number, number, number];

interface IRGradientStop { position: number; color: IRColor; }

interface IRGradientLinearPaint {
  type: "GRADIENT_LINEAR";
  gradientStops: IRGradientStop[];
  gradientTransform: IRGradientTransform;
  opacity?: number;
  visible?: boolean;
}

interface IRGradientRadialPaint {
  type: "GRADIENT_RADIAL";
  gradientStops: IRGradientStop[];
  gradientTransform: IRGradientTransform;
  opacity?: number;
  visible?: boolean;
}

type IRImageScaleMode = "FILL" | "FIT" | "TILE" | "STRETCH";

interface IRImagePaint {
  type: "IMAGE";
  imageHash: string;
  scaleMode: IRImageScaleMode;
  opacity?: number;
  visible?: boolean;
}

type IRPaint = IRSolidPaint | IRGradientLinearPaint | IRGradientRadialPaint | IRImagePaint;
```

| Field | Type | Notes |
|---|---|---|
| `type` | `"SOLID" \| "GRADIENT_LINEAR" \| "GRADIENT_RADIAL" \| "IMAGE"` | Discriminant. |
| `color` (SOLID) | `IRColor` | RGBA, each channel `[0,1]`. |
| `gradientStops` (gradients) | `IRGradientStop[]` | Ordered list of `{ position: [0,1], color: IRColor }`. |
| `gradientTransform` (gradients) | `IRGradientTransform` (6-tuple) | See §4.2.1 below. |
| `imageHash` (IMAGE) | `string` | SHA-256 hex digest referencing an entry in `IRDocument.assets`. |
| `scaleMode` (IMAGE) | `IRImageScaleMode` | `FILL` (cover), `FIT` (contain), `TILE` (repeat), `STRETCH` (non-uniform scale to exact bounds). |
| `opacity` | `number \| undefined` (0–1) | Paint-level opacity, composed with the color's own alpha; omitted implies `1`. |
| `visible` | `boolean \| undefined` | Omitted implies `true`; hidden paints should be skipped by consumers entirely. |

#### 4.2.1 `gradientTransform` — a 2×3 affine matrix

`IRGradientTransform` is a flattened **2×3 affine transform matrix**, stored
row-major as the 6-tuple `[a, b, c, d, tx, ty]`, mirroring Figma's own
`gradientTransform` representation:

```
┌         ┐   ┌ a  c  tx ┐   ┌ x ┐
│ x' , y' │ = │ b  d  ty │ · │ y │
└         ┘   └ 0  0  1  ┘   │ 1 │
                              └   ┘
```

- `a`, `d` — scale along the transformed X/Y axes.
- `b`, `c` — shear/rotation components.
- `tx`, `ty` — translation, in the paint's local `[0,1] × [0,1]` gradient
  space (not pixels) — the gradient's start/end/handle positions are defined
  in this normalized space and then mapped into the node's bounding box by
  this matrix.

Engines whose native gradient primitive expects two or three explicit control
points (start/end for linear, center/radius handles for radial) must derive
those points by applying this matrix to the canonical unit-space handle
positions Figma uses internally (`(0,0)`, `(1,0)`, `(0,1)`) rather than storing
raw pixel coordinates — this is why the IR carries the matrix form instead of
a pre-resolved pair of points, so consumers can decide their own handle
convention.

### 4.3 IREffect

Discriminated union on `type`:

```ts
type IREffectType = "DROP_SHADOW" | "INNER_SHADOW" | "LAYER_BLUR" | "BACKGROUND_BLUR";

interface IREffectOffset { x: number; y: number; }

interface IRDropShadowEffect {
  type: "DROP_SHADOW";
  color: IRColor;
  offset: IREffectOffset;
  radius: number;
  spread: number;
  visible: boolean;
}

interface IRInnerShadowEffect {
  type: "INNER_SHADOW";
  color: IRColor;
  offset: IREffectOffset;
  radius: number;
  spread: number;
  visible: boolean;
}

interface IRLayerBlurEffect {
  type: "LAYER_BLUR";
  radius: number;
  visible: boolean;
}

interface IRBackgroundBlurEffect {
  type: "BACKGROUND_BLUR";
  radius: number;
  visible: boolean;
}
```

| Effect type | Fields | Engine mapping notes |
|---|---|---|
| `DROP_SHADOW` | `color`, `offset {x,y}`, `radius`, `spread`, `visible` | Reference Unity mapper applies this via `ApplyDropShadowIfNeeded()`, which synthesizes a secondary "shadow" `VisualElement` behind the node (UI Toolkit has no native box-shadow), offset by `offset` and blurred approximately by `radius`. `spread` (Figma's shadow spread) is applied as an additional uniform outset before blur. |
| `INNER_SHADOW` | Same shape as `DROP_SHADOW` | Not rendered by the reference Unity mapper (no direct UI Toolkit primitive); consumers targeting engines with shader-based UI can implement this via a custom material. |
| `LAYER_BLUR` | `radius`, `visible` | Blurs the node and its children as a unit. Not applied by the reference Unity mapper (UI Toolkit lacks a built-in Gaussian blur filter for `VisualElement`); listed for forward-compatibility with engines that do support it. |
| `BACKGROUND_BLUR` | `radius`, `visible` | Blurs whatever renders behind the node (a frosted-glass effect). Same non-support caveat as `LAYER_BLUR`. |

Multiple effects of the same type may appear in the array (e.g. two stacked
drop shadows); consumers should apply them in array order.

### 4.4 IRBlendMode

```ts
type IRBlendMode =
  | "NORMAL" | "DARKEN" | "MULTIPLY" | "COLOR_BURN" | "LIGHTEN" | "SCREEN"
  | "COLOR_DODGE" | "OVERLAY" | "SOFT_LIGHT" | "HARD_LIGHT" | "DIFFERENCE"
  | "EXCLUSION" | "HUE" | "SATURATION" | "COLOR" | "LUMINOSITY";
```

Direct mirror of Figma's blend mode list (which itself follows the CSS/SVG
`mix-blend-mode` vocabulary). The reference Unity UI Toolkit mapper does not
currently implement non-`NORMAL` blend modes (UI Toolkit's default shader is
simple alpha-over); the field is carried through the IR for engines with
custom-shader UI pipelines that can honor it.

---

## 5. IRText

```ts
type IRLineHeightUnit = "PIXELS" | "PERCENT" | "AUTO";
interface IRLineHeight { unit: IRLineHeightUnit; value?: number; }

type IRLetterSpacingUnit = "PIXELS" | "PERCENT";
interface IRLetterSpacing { unit: IRLetterSpacingUnit; value: number; }

type IRTextAlignHorizontal = "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
type IRTextAlignVertical = "TOP" | "CENTER" | "BOTTOM";
type IRTextAutoResize = "NONE" | "WIDTH_AND_HEIGHT" | "HEIGHT" | "TRUNCATE";
type IRTextDecoration = "NONE" | "UNDERLINE" | "STRIKETHROUGH";
type IRTextCase = "ORIGINAL" | "UPPER" | "LOWER" | "TITLE";

interface IRText {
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
```

| Field | Type | Required | Default | Notes / engine mapping |
|---|---|---|---|---|
| `characters` | `string` | yes | — | The literal text content, already case/decoration-neutral (case transforms are applied by the *renderer*, not baked into `characters` — see `textCase`). Maps to `Label.text`. |
| `fontFamily` | `string` | yes | — | Font family name as authored in Figma. Resolved to an actual engine font asset via `FontResolver.cs`'s fallback chain (family → style variant → system default) rather than assumed to exist verbatim in the engine project. |
| `fontWeight` | `number` | yes | — | **Numeric weight**, following the standard OpenType/CSS scale: `100` Thin … `400` Regular … `700` Bold … `900` Black. Not a string like `"bold"` — this lets `FontResolver` pick the closest available weight in a variable/multi-weight font family numerically. |
| `fontStyle` | `string` | yes | — | Font style string as reported by Figma (e.g. `"Regular"`, `"Italic"`, `"Bold Italic"`); used alongside `fontWeight` for font-face resolution. |
| `fontSize` | `number` | yes | — | Pixels. Maps to `Label.style.fontSize`. |
| `lineHeight` | `IRLineHeight` | yes | `{unit:"AUTO"}` | See below. |
| `letterSpacing` | `IRLetterSpacing` | yes | `{unit:"PIXELS", value:0}` | See below. |
| `textAlignHorizontal` | `IRTextAlignHorizontal` | yes | `"LEFT"` | Maps to `unity-text-align`'s horizontal component. `JUSTIFIED` has no direct UI Toolkit equivalent and is approximated as `LEFT` by the reference mapper. |
| `textAlignVertical` | `IRTextAlignVertical` | yes | `"TOP"` | Maps to `unity-text-align`'s vertical component. |
| `textAutoResize` | `IRTextAutoResize` | yes | `"NONE"` | Describes how the *Figma* text box was configured to resize around its content; engines with their own intrinsic-size text layout (like UI Toolkit) generally re-derive sizing live rather than trusting a frozen extracted size — see `IRDimension.value` note in §3.2. `TRUNCATE` in particular should be cross-referenced with `textDecoration`/ellipsis rendering behavior. |
| `textDecoration` | `IRTextDecoration` | yes | `"NONE"` | Maps to underline/strikethrough. UI Toolkit `Label` has no first-class decoration property in the reference mapper's target version; treated as a best-effort/pass-through field for custom text engines (e.g. TextMeshPro-based receivers). |
| `textCase` | `IRTextCase` | yes | `"ORIGINAL"` | Case transform applied **at render time**, not baked into `characters`: `UPPER`/`LOWER`/`TITLE` transform the displayed string; `ORIGINAL` displays `characters` verbatim. |
| `fills` | `IRPaint[]` | yes | `[]` | Text color/gradient, same `IRPaint` union as `IRStyle.fills`. Reference mapper applies the topmost visible solid fill as `Label.style.color`; gradient text fills are not rendered by the reference mapper. |

### 5.1 IRLineHeight units

| `unit` | `value` required? | Meaning |
|---|---|---|
| `"PIXELS"` | yes | Absolute line height in pixels. |
| `"PERCENT"` | yes | Line height as a percentage of `fontSize` (Figma's "% of font size" mode). |
| `"AUTO"` | no (ignored if present) | Use the font's natural/default line height. |

### 5.2 IRLetterSpacing units

| `unit` | Meaning |
|---|---|
| `"PIXELS"` | Absolute additional spacing between characters, in pixels. |
| `"PERCENT"` | Spacing as a percentage of `fontSize`. |

### 5.3 IRTextStyleToken

A reduced subset of `IRText`'s typography fields, used only inside
`IRDesignTokens.typography` (§10) to describe a reusable named text style
rather than a specific text layer's full state:

```ts
interface IRTextStyleToken {
  fontFamily: string;
  fontWeight: number;
  fontStyle: string;
  fontSize: number;
  lineHeight: IRLineHeight;
  letterSpacing: IRLetterSpacing;
  textCase: IRTextCase;
  textDecoration: IRTextDecoration;
}
```

It intentionally omits `characters`, alignment, `textAutoResize`, and `fills`
— those are per-instance properties, not part of a reusable style definition.

---

## 6. IRVector

```ts
type IRVectorWindingRule = "NONZERO" | "EVENODD";

interface IRVectorPath {
  windingRule: IRVectorWindingRule;
  data: string; // SVG-style path data, e.g. "M0 0L10 0L10 10Z"
}

interface IRVector {
  svgPath: string;
  fillGeometry: IRVectorPath[];
  strokeGeometry: IRVectorPath[];
}
```

| Field | Type | Notes / engine mapping |
|---|---|---|
| `svgPath` | `string` | A single flattened SVG path string representing the node's complete outline — the simplest thing a consumer can render if it doesn't need fill/stroke geometry split out separately. |
| `fillGeometry` | `IRVectorPath[]` | One or more path/winding-rule pairs describing exactly the region(s) that should be filled, honoring Figma's boolean vector operations (union/subtract/intersect already baked in by the time extraction runs). |
| `strokeGeometry` | `IRVectorPath[]` | Separately computed geometry for the *stroked* outline (distinct from simply outlining `fillGeometry`, since stroke width/alignment changes the actual path). |
| `IRVectorPath.windingRule` | `"NONZERO" \| "EVENODD"` | Determines how self-intersecting/nested subpaths are filled — must be passed through to whatever vector rasterizer the engine uses (e.g. Unity's `VectorGraphics` package, or a custom tessellator), or holes/overlaps will render incorrectly. |
| `IRVectorPath.data` | `string` | SVG path mini-language data string (`M`/`L`/`C`/`Z` etc.), coordinates in the node's local space. |

The reference Unity mapper calls `ApplyVector()` for `VECTOR`-type nodes; vector
rendering into UI Toolkit requires either rasterizing to a texture at
extraction/cache time or using a runtime tessellator — the exact strategy is
left to the receiver implementation since UI Toolkit has no native vector
path primitive.

---

## 7. IRImageRef

Used inline on an `IMAGE`-type node (as opposed to `IRAsset`, §8, which is the
document-level asset registry entry).

```ts
interface IRImageRef {
  imageHash: string;
  url?: string;
  bytes?: string; // base64-encoded raw image bytes
  scaleMode: IRImageScaleMode; // "FILL" | "FIT" | "TILE" | "STRETCH"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `imageHash` | `string` | yes | SHA-256 hex digest; the canonical key to look up the actual bytes, either from `IRDocument.assets` or from the engine's local `AssetRegistry`/cache. |
| `url` | `string \| undefined` | optional | If present, the daemon can fetch the asset itself (`AssetCache.download()`) rather than requiring the plugin to inline bytes. |
| `bytes` | `string \| undefined` | optional | Base64-encoded raw bytes, for inline/offline transport when there's no reachable URL (e.g. locally embedded Figma images). |
| `scaleMode` | `IRImageScaleMode` | yes | Same four-value enum as `IRImagePaint.scaleMode` (§4.2): `FILL` (cover), `FIT` (contain), `TILE` (repeat), `STRETCH` (non-uniform fit). |

At least one of `url` or `bytes` should be resolvable for the image to be
renderable — see `protocol.md` §ASSET transfer for how the daemon reconciles
this with the separate `ASSET` wire message.

---

## 8. IRAsset — hash-addressed asset registry

```ts
type IRAssetType = "PNG" | "JPEG" | "SVG" | "WEBP" | "KTX2" | "FONT";

interface IRAsset {
  hash: string;       // lowercase hex SHA-256 of the binary content
  type: IRAssetType;
  url?: string;
  localPath?: string;
  width?: number;
  height?: number;
  mimeType: string;
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `hash` | `string` | yes | **Content address.** Lowercase hex-encoded SHA-256 digest of the asset's exact binary bytes. The daemon's `AssetCache.store()` recomputes this digest on every write and throws on mismatch — this field is a data-integrity guarantee, not just an identifier. Because it's content-derived, byte-identical assets referenced by multiple nodes are automatically deduplicated. |
| `type` | `IRAssetType` | yes | `PNG`, `JPEG`, `SVG`, `WEBP`, `KTX2`, or `FONT`. Determines the file extension and default MIME type the daemon assigns (`EXT_BY_TYPE` / `mimeTypeForType` in `asset-cache.ts`). |
| `url` | `string \| undefined` | optional | Remote or local source URL; when present without inline bytes, the daemon downloads it (15s timeout, 64MB cap, 3 retries with backoff — see `AssetCache.download()`). |
| `localPath` | `string \| undefined` | optional (daemon-populated) | Set by the daemon after it stores the asset on disk (`<cacheDir>/objects/<hash[0:2]>/<hash>.<ext>`); absolute path, safe for an engine to read directly if it shares a filesystem with the daemon. Not set by the extractor. |
| `width` / `height` | `number \| undefined` | optional | Pixel dimensions, when known at extraction/caching time; useful for pre-allocating textures before bytes are fully received. |
| `mimeType` | `string` | yes | Concrete MIME type (`image/png`, `image/svg+xml`, `image/webp`, `image/ktx2`, `font/ttf`), assigned authoritatively by the daemon on storage. |

`hash` is always the SHA-256 of the bytes the plugin sent, and it is what
`imageHash` fields elsewhere in the document refer to. When the daemon is
started with `--webp`, PNG and JPEG assets are re-encoded as WebP
(`AssetCache.convertToWebP()`, quality 85) and forwarded with `type: "WEBP"`
under that same hash; this is off by default, and if the `sharp` native module
is unavailable the original bytes are forwarded unchanged.

---

## 9. IRConstraints

```ts
type IRConstraintValue = "MIN" | "CENTER" | "MAX" | "STRETCH" | "SCALE";

interface IRConstraints {
  horizontal: IRConstraintValue;
  vertical: IRConstraintValue;
}
```

| Field | Type | Notes |
|---|---|---|
| `horizontal` | `IRConstraintValue` | Figma's classic (pre-Auto-Layout) pinning behavior on the horizontal axis: `MIN` (pin left), `MAX` (pin right), `CENTER`, `STRETCH` (pin both edges), `SCALE` (proportional resize). |
| `vertical` | `IRConstraintValue` | Same five values, vertical axis. |

These are carried through primarily for nodes/engines that are **not**
governed by `IRLayout`'s flex model (e.g. absolutely positioned children of a
`mode: "NONE"` parent, or free-form canvases). The reference Unity UI Toolkit
mapper does not currently consume `constraints` directly, since UI Toolkit's
Yoga layout is driven entirely by `IRLayout`; this field exists for
constraint/anchor-based layout engines.

---

## 10. IRDesignTokens

```ts
interface IRDesignTokens {
  colors: Record<string, IRColor>;
  typography: Record<string, IRTextStyleToken>;
  spacing: Record<string, number>;
  radii: Record<string, number>;
}
```

| Field | Type | Notes |
|---|---|---|
| `colors` | `Record<string, IRColor>` | Named color styles collected from the Figma file (style name → resolved RGBA), keyed by the style's name/id. |
| `typography` | `Record<string, IRTextStyleToken>` | Named text styles (see §5.3), keyed by style name/id. |
| `spacing` | `Record<string, number>` | Named spacing values in pixels (e.g. a design system's `space-sm`/`space-md` scale), if defined as Figma variables/styles. |
| `radii` | `Record<string, number>` | Named corner-radius values in pixels. |

Tokens are extracted once per document and travel alongside the tree so an
engine can build a matching design-system asset (e.g. a Unity `ThemeStyleSheet`
or a set of `ScriptableObject` palettes) without re-deriving it by walking
every node. The reference Unity mapper renders directly from each node's
already-resolved `IRStyle`/`IRText` values and does not currently perform
token lookups at render time — tokens are provided for downstream tooling.

---

## 11. Complete annotated example

A minimal document: a `FRAME` ("Card") containing a `TEXT` node ("Title") and
a button-like `FRAME` INSTANCE ("Button") with its own child `TEXT` ("Label").

```json
{
  "schemaVersion": "1.0.0",
  "documentId": "doc-42f1",
  "name": "Card / Default",
  "lastModified": 1753900381000,
  "root": {
    "id": "1:1",
    "name": "Card",
    "type": "FRAME",
    "visible": true,
    "locked": false,
    "opacity": 1,
    "layout": {
      "mode": "VERTICAL",
      "primaryAxisAlign": "START",
      "counterAxisAlign": "STRETCH",
      "primaryAxisSizing": "HUG_CONTENT",
      "counterAxisSizing": "FIXED",
      "width": { "mode": "FIXED", "value": 320 },
      "height": { "mode": "HUG_CONTENT", "value": 176 },
      "padding": { "top": 24, "right": 24, "bottom": 24, "left": 24 },
      "itemSpacing": 16,
      "layoutWrap": "NO_WRAP"
    },
    "style": {
      "fills": [
        { "type": "SOLID", "color": { "r": 1, "g": 1, "b": 1, "a": 1 }, "opacity": 1, "visible": true }
      ],
      "strokes": [],
      "strokeWeight": 0,
      "strokeAlign": "INSIDE",
      "cornerRadius": 12,
      "effects": [
        {
          "type": "DROP_SHADOW",
          "color": { "r": 0, "g": 0, "b": 0, "a": 0.12 },
          "offset": { "x": 0, "y": 2 },
          "radius": 8,
          "spread": 0,
          "visible": true
        }
      ],
      "blendMode": "NORMAL",
      "opacity": 1
    },
    "constraints": { "horizontal": "MIN", "vertical": "MIN" },
    "children": [
      {
        "id": "1:2",
        "name": "Title",
        "type": "TEXT",
        "visible": true,
        "locked": false,
        "opacity": 1,
        "layout": {
          "mode": "NONE",
          "primaryAxisAlign": "START",
          "counterAxisAlign": "START",
          "primaryAxisSizing": "FIXED",
          "counterAxisSizing": "HUG_CONTENT",
          "width": { "mode": "FILL_CONTAINER", "value": 272 },
          "height": { "mode": "HUG_CONTENT", "value": 28 },
          "padding": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
          "itemSpacing": 0,
          "layoutWrap": "NO_WRAP"
        },
        "style": {
          "fills": [],
          "strokes": [],
          "strokeWeight": 0,
          "strokeAlign": "INSIDE",
          "cornerRadius": 0,
          "effects": [],
          "blendMode": "NORMAL",
          "opacity": 1
        },
        "text": {
          "characters": "Upgrade to Pro",
          "fontFamily": "Inter",
          "fontWeight": 700,
          "fontStyle": "Bold",
          "fontSize": 20,
          "lineHeight": { "unit": "PERCENT", "value": 120 },
          "letterSpacing": { "unit": "PIXELS", "value": 0 },
          "textAlignHorizontal": "LEFT",
          "textAlignVertical": "TOP",
          "textAutoResize": "HEIGHT",
          "textDecoration": "NONE",
          "textCase": "ORIGINAL",
          "fills": [
            { "type": "SOLID", "color": { "r": 0.1, "g": 0.1, "b": 0.12, "a": 1 }, "opacity": 1, "visible": true }
          ]
        },
        "constraints": { "horizontal": "STRETCH", "vertical": "MIN" },
        "children": []
      },
      {
        "id": "1:3",
        "name": "Button",
        "type": "INSTANCE",
        "visible": true,
        "locked": false,
        "opacity": 1,
        "componentKey": "component-key-primary-button",
        "variantProperties": { "State": "Default", "Size": "Medium" },
        "layout": {
          "mode": "HORIZONTAL",
          "primaryAxisAlign": "CENTER",
          "counterAxisAlign": "CENTER",
          "primaryAxisSizing": "HUG_CONTENT",
          "counterAxisSizing": "HUG_CONTENT",
          "width": { "mode": "HUG_CONTENT", "value": 128 },
          "height": { "mode": "HUG_CONTENT", "value": 40 },
          "padding": { "top": 10, "right": 20, "bottom": 10, "left": 20 },
          "itemSpacing": 8,
          "layoutWrap": "NO_WRAP"
        },
        "style": {
          "fills": [
            {
              "type": "GRADIENT_LINEAR",
              "gradientStops": [
                { "position": 0, "color": { "r": 0.29, "g": 0.36, "b": 0.98, "a": 1 } },
                { "position": 1, "color": { "r": 0.53, "g": 0.29, "b": 0.98, "a": 1 } }
              ],
              "gradientTransform": [1, 0, 0, 1, 0, 0],
              "opacity": 1,
              "visible": true
            }
          ],
          "strokes": [],
          "strokeWeight": 0,
          "strokeAlign": "INSIDE",
          "cornerRadius": { "topLeft": 8, "topRight": 8, "bottomRight": 8, "bottomLeft": 8 },
          "effects": [],
          "blendMode": "NORMAL",
          "opacity": 1
        },
        "constraints": { "horizontal": "MIN", "vertical": "MAX" },
        "children": [
          {
            "id": "1:4",
            "name": "Label",
            "type": "TEXT",
            "visible": true,
            "locked": false,
            "opacity": 1,
            "layout": {
              "mode": "NONE",
              "primaryAxisAlign": "START",
              "counterAxisAlign": "START",
              "primaryAxisSizing": "HUG_CONTENT",
              "counterAxisSizing": "HUG_CONTENT",
              "width": { "mode": "HUG_CONTENT", "value": 88 },
              "height": { "mode": "HUG_CONTENT", "value": 20 },
              "padding": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
              "itemSpacing": 0,
              "layoutWrap": "NO_WRAP"
            },
            "style": {
              "fills": [],
              "strokes": [],
              "strokeWeight": 0,
              "strokeAlign": "INSIDE",
              "cornerRadius": 0,
              "effects": [],
              "blendMode": "NORMAL",
              "opacity": 1
            },
            "text": {
              "characters": "Upgrade Now",
              "fontFamily": "Inter",
              "fontWeight": 600,
              "fontStyle": "SemiBold",
              "fontSize": 14,
              "lineHeight": { "unit": "AUTO" },
              "letterSpacing": { "unit": "PERCENT", "value": 2 },
              "textAlignHorizontal": "CENTER",
              "textAlignVertical": "CENTER",
              "textAutoResize": "WIDTH_AND_HEIGHT",
              "textDecoration": "NONE",
              "textCase": "UPPER",
              "fills": [
                { "type": "SOLID", "color": { "r": 1, "g": 1, "b": 1, "a": 1 }, "opacity": 1, "visible": true }
              ]
            },
            "constraints": { "horizontal": "CENTER", "vertical": "CENTER" },
            "children": []
          }
        ]
      }
    ]
  },
  "tokens": {
    "colors": {
      "text/primary": { "r": 0.1, "g": 0.1, "b": 0.12, "a": 1 },
      "surface/white": { "r": 1, "g": 1, "b": 1, "a": 1 }
    },
    "typography": {
      "heading/md": {
        "fontFamily": "Inter",
        "fontWeight": 700,
        "fontStyle": "Bold",
        "fontSize": 20,
        "lineHeight": { "unit": "PERCENT", "value": 120 },
        "letterSpacing": { "unit": "PIXELS", "value": 0 },
        "textCase": "ORIGINAL",
        "textDecoration": "NONE"
      }
    },
    "spacing": { "space-md": 16, "space-lg": 24 },
    "radii": { "radius-md": 8, "radius-lg": 12 }
  },
  "assets": []
}
```

Note: this example has no image/vector assets, so `assets: []`; a document
referencing a raster image would add an `IRAsset` entry here (with `hash`,
`type`, `mimeType`, and either `url`/`localPath`) and the corresponding
`IMAGE`-type node would carry a matching `image.imageHash`.

---

## 12. Versioning policy

### 12.1 The `schemaVersion` field

`IRDocument.schemaVersion` is currently the TypeScript literal type `"1.0.0"`
— not a general `string` — meaning the type system itself enforces that only
exactly this value is valid for v1 documents. The daemon's zod validators
(`validate.ts`) enforce the same constraint at runtime: a `FULL_SYNC` message
whose `document.schemaVersion` doesn't match is rejected during
`deserializeMessage()`/`validateBridgeMessage()`, producing an `ACK {ok:false}`
back to the sender (see `protocol.md` §Error handling) rather than being
silently accepted and misinterpreted.

### 12.2 Backward-compatibility rules for v1.x

Because `figmabridge-core` is the single source of truth consumed by three
separately-versioned runtimes (plugin, daemon, and each engine receiver, which
may upgrade independently), the following rules govern any `1.x` change:

1. **Additive only.** New optional fields may be added to any interface. All
   existing consumers (older engine receivers, in particular) must continue to
   function by ignoring fields they don't recognize — this is why the Unity
   `IRJsonParser`/`IRModels` pairing should be written defensively (unknown
   JSON keys skipped, not treated as errors).
2. **No field removal or renaming within `1.x`.** Removing or renaming a field
   is a breaking change and requires a major version bump (`2.0.0`), since it
   would silently break older receivers that expect the old shape.
3. **No narrowing of existing enums.** Values may be *added* to a string union
   (e.g. a new `IRNodeType`, a new `IRPaintType`) within a minor version,
   because `IRToUIElementsParser`'s node-type switch already has a documented
   fallback path (unknown type → render as empty container + warning — see
   §2's node-type table) rather than throwing. Removing an existing enum value
   is breaking.
4. **No changes to field *meaning*.** If `IRDimension.value`'s unit or
   reference frame ever needed to change (e.g. from logical pixels to a
   different unit), that is a breaking change requiring a major version bump,
   even though the field's *type* (`number`) is unchanged.
5. **The JSON Schema, zod schemas, and TypeScript interfaces must be updated
   together, in the same change.** `ir.ts`'s own doc comment states it is "the
   single source of truth" and that `validate.ts`/`FigmaBridgeIR.v1.json`
   "must mirror these types exactly" — a PR that changes one without the other
   two is incomplete by the project's own stated invariant.

### 12.3 Proposing a v1.1 change

To propose an additive `1.1.0` change (e.g. a new `IRNodeType`, a new optional
field on `IRStyle`, a new `IREffect` variant):

1. Add the field/variant to `figmabridge-core/src/ir.ts` as **optional** (`?:`)
   or as an additional union member — never remove or retype an existing
   member.
2. Mirror the change in `figmabridge-core/src/validate.ts`'s zod schema for the
   same interface, keeping the `AssertEqual<...>` type-level check (used
   throughout `validate.ts`) passing, which guarantees the zod schema's
   inferred type exactly matches the hand-written interface.
3. Mirror the change in `FigmaBridgeIR.v1.json` (add the property under
   `additionalProperties: false` object definitions, or extend an `enum`
   array) — note the schema currently uses `additionalProperties: false`
   throughout, so this step is **not optional**; forgetting it will cause the
   JSON Schema to reject documents containing the new field.
4. Update each engine receiver's hand-maintained model (e.g.
   `IRModels.cs`/`IRJsonParser.cs` for Unity) to parse and, where applicable,
   render the new field — but ensure the parser still accepts documents that
   *omit* the new optional field, so older-schema documents keep working
   unchanged.
5. Bump `figmabridge-core`'s `package.json` version and document the addition
   in a changelog entry; `schemaVersion` in `IRDocument` itself only needs to
   change if the literal type is widened (e.g. to `"1.0.0" | "1.1.0"`) so
   consumers can distinguish which optional fields to expect.
6. Do not bump `PROTOCOL_VERSION` in `protocol.ts` for an IR-only change — the
   wire protocol version and the IR schema version are tracked independently;
   only bump `PROTOCOL_VERSION` if the *message envelope* shape itself changes
   (see `protocol.md` §Versioning).
