using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using FigmaBridge.Assets;
using FigmaBridge.IR;
using UnityEngine;
using UnityEngine.UIElements;

namespace FigmaBridge.UI
{
    /// <summary>
    /// Shared context threaded through a Build() pass: caches, parent
    /// direction (for FILL_CONTAINER resolution), and depth for diagnostics.
    /// </summary>
    public class BuildContext
    {
        /// <summary>Layout mode of the direct parent, used to decide whether
        /// FILL_CONTAINER should stretch width or height (100% along the
        /// parent's cross axis, flexGrow along the main axis).</summary>
        public string ParentLayoutMode = IRLayoutMode.None;

        /// <summary>Current recursion depth, purely for diagnostics.</summary>
        public int Depth;

        /// <summary>Optional map the caller can supply to receive id -> VisualElement mappings as they are built.</summary>
        public Dictionary<string, VisualElement> BuiltElements;

        public BuildContext Child(string parentLayoutMode)
        {
            return new BuildContext
            {
                ParentLayoutMode = parentLayoutMode,
                Depth = Depth + 1,
                BuiltElements = BuiltElements
            };
        }
    }

    /// <summary>
    /// Converts an <see cref="IRNode"/> tree into a UI Toolkit VisualElement
    /// tree, applying layout, style, text, vector, and image mapping rules.
    /// This is the single authoritative place where IR -> UIElements style
    /// mapping happens; <see cref="HotReloadDiffer"/> reuses
    /// <see cref="ApplyStyleAndLayout"/> to update elements in place.
    /// </summary>
    public static class IRToUIElementsParser
    {
        private const string ShadowElementNameSuffix = "__shadow";

        // ------------------------------------------------------------
        // Entry point
        // ------------------------------------------------------------

        public static VisualElement Build(IRNode node, BuildContext ctx)
        {
            if (node == null)
            {
                Debug.LogWarning("[FigmaBridge] Build() called with a null IRNode; returning empty VisualElement");
                return new VisualElement();
            }

            ctx = ctx ?? new BuildContext();

            VisualElement element = CreateElementForType(node);
            element.name = node.id;
            element.userData = node.id;

            ApplyCommon(element, node);
            ApplyStyleAndLayout(element, node, ctx);

            switch (node.type)
            {
                case IRNodeType.Text:
                    ApplyText(element as Label, node);
                    break;
                case IRNodeType.Vector:
                    ApplyVector(element, node);
                    break;
                case IRNodeType.Image:
                    ApplyImage(element, node);
                    break;
                case IRNodeType.Rectangle:
                    // Style already applied above (fills/strokes/corner radius).
                    break;
                case IRNodeType.Frame:
                case IRNodeType.Group:
                case IRNodeType.Component:
                case IRNodeType.Instance:
                    BuildChildren(element, node, ctx);
                    break;
                default:
                    Debug.LogWarning("[FigmaBridge] Unknown IRNode type '" + node.type + "' for node '" + node.id + "'; rendering as empty container");
                    BuildChildren(element, node, ctx);
                    break;
            }

            ApplyDropShadowIfNeeded(element, node);

            if (ctx.BuiltElements != null)
            {
                ctx.BuiltElements[node.id] = element;
            }

            return element;
        }

        private static VisualElement CreateElementForType(IRNode node)
        {
            switch (node.type)
            {
                case IRNodeType.Text:
                    return new Label();
                case IRNodeType.Rectangle:
                case IRNodeType.Vector:
                case IRNodeType.Image:
                case IRNodeType.Frame:
                case IRNodeType.Group:
                case IRNodeType.Component:
                case IRNodeType.Instance:
                default:
                    return new VisualElement();
            }
        }

        private static void BuildChildren(VisualElement parent, IRNode node, BuildContext ctx)
        {
            if (node.children == null || node.children.Count == 0)
            {
                return;
            }

            BuildContext childCtx = ctx.Child(node.layout != null ? node.layout.mode : IRLayoutMode.None);

            var childElements = new List<VisualElement>(node.children.Count);
            foreach (IRNode child in node.children)
            {
                VisualElement childElement = Build(child, childCtx);
                parent.Add(childElement);
                childElements.Add(childElement);
            }

            ApplyItemSpacing(childElements, node.layout);
        }

        // ------------------------------------------------------------
        // Common properties: visibility, opacity, name/userData already set
        // ------------------------------------------------------------

        private static void ApplyCommon(VisualElement element, IRNode node)
        {
            element.visible = node.visible;
            if (!node.visible)
            {
                element.style.display = DisplayStyle.None;
            }
            element.pickingMode = node.locked ? PickingMode.Ignore : PickingMode.Position;
        }

        // ------------------------------------------------------------
        // Layout + style application (also used by HotReloadDiffer to
        // update an existing element in place without rebuilding it).
        // ------------------------------------------------------------

        public static void ApplyStyleAndLayout(VisualElement element, IRNode node, BuildContext ctx)
        {
            ApplyLayout(element, node.layout, ctx);
            ApplyStyle(element, node.style);
            if (node.visible)
            {
                element.style.display = DisplayStyle.Flex;
            }
            element.style.opacity = Mathf.Clamp01(node.opacity);
            // "Clip content": hide whatever of the children falls outside.
            element.style.overflow = node.clipsContent ? Overflow.Hidden : Overflow.Visible;
        }

        private static void ApplyLayout(VisualElement element, IRLayout layout, BuildContext ctx)
        {
            layout = layout ?? new IRLayout();

            element.style.flexDirection = layout.mode == IRLayoutMode.Horizontal
                ? FlexDirection.Row
                : FlexDirection.Column;

            element.style.justifyContent = MapPrimaryAxisAlign(layout.primaryAxisAlign);
            element.style.alignItems = MapCounterAxisAlign(layout.counterAxisAlign);

            element.style.paddingTop = layout.padding.top;
            element.style.paddingRight = layout.padding.right;
            element.style.paddingBottom = layout.padding.bottom;
            element.style.paddingLeft = layout.padding.left;

            element.style.flexWrap = layout.layoutWrap == IRLayoutWrap.Wrap ? Wrap.Wrap : Wrap.NoWrap;

            ApplyPosition(element, layout, ctx);

            // Reset the flex-item properties the axis passes may set, so an
            // element updated in place does not keep a previous sizing mode.
            element.style.flexGrow = 0;
            element.style.flexShrink = 0;
            element.style.flexBasis = StyleKeyword.Auto;
            element.style.alignSelf = Align.Auto;

            ApplyAxisSizing(element, layout, isWidth: true, ctx);
            ApplyAxisSizing(element, layout, isWidth: false, ctx);
        }

        /// <summary>
        /// Places the element within its parent. Children of a parent without
        /// auto-layout (mode NONE) are absolutely positioned at
        /// layout.position; everything else takes part in the flex flow.
        /// </summary>
        private static void ApplyPosition(VisualElement element, IRLayout layout, BuildContext ctx)
        {
            bool parentIsAutoLayout = ctx.ParentLayoutMode == IRLayoutMode.Horizontal ||
                                      ctx.ParentLayoutMode == IRLayoutMode.Vertical;

            if (!parentIsAutoLayout && layout.hasPosition)
            {
                element.style.position = Position.Absolute;
                element.style.left = layout.position.x;
                element.style.top = layout.position.y;
            }
            else
            {
                element.style.position = Position.Relative;
                element.style.left = StyleKeyword.Auto;
                element.style.top = StyleKeyword.Auto;
            }
        }

        /// <summary>
        /// Sizes one axis from its IRDimension. FILL_CONTAINER is resolved
        /// against the *parent's* layout direction: along the parent's main
        /// axis the element grows, across it the element stretches.
        /// </summary>
        private static void ApplyAxisSizing(VisualElement element, IRLayout layout, bool isWidth, BuildContext ctx)
        {
            IRDimension dim = isWidth ? layout.width : layout.height;
            string mode = dim != null ? dim.mode : IRDimensionMode.Fixed;
            float px = dim != null ? dim.value : 0f;

            bool parentIsAutoLayout = ctx.ParentLayoutMode == IRLayoutMode.Horizontal ||
                                      ctx.ParentLayoutMode == IRLayoutMode.Vertical;
            bool alongParentMainAxis = (ctx.ParentLayoutMode == IRLayoutMode.Horizontal && isWidth) ||
                                       (ctx.ParentLayoutMode == IRLayoutMode.Vertical && !isWidth);

            StyleLength size;
            if (mode == IRDimensionMode.FillContainer && parentIsAutoLayout)
            {
                size = StyleKeyword.Auto;
                if (alongParentMainAxis)
                {
                    element.style.flexGrow = 1;
                    element.style.flexShrink = 1;
                    element.style.flexBasis = 0;
                }
                else
                {
                    element.style.alignSelf = Align.Stretch;
                }
            }
            else if (mode == IRDimensionMode.HugContent)
            {
                size = StyleKeyword.Auto;
            }
            else
            {
                // FIXED, or FILL_CONTAINER with no auto-layout parent to fill:
                // use the measured size from the design.
                size = new StyleLength(new Length(px, LengthUnit.Pixel));
            }

            if (isWidth)
            {
                element.style.width = size;
            }
            else
            {
                element.style.height = size;
            }
        }

        /// <summary>
        /// Applies the "itemSpacing" gap as margins on every child except the
        /// last along the primary axis (plus counterAxisSpacing between
        /// wrapped lines). Runs after all children exist, and again whenever
        /// HotReloadDiffer reconciles a child list, so it always sets both
        /// margins explicitly: an element that moved, or whose parent's
        /// spacing changed, must not keep a stale margin.
        /// </summary>
        internal static void ApplyItemSpacing(List<VisualElement> children, IRLayout layout)
        {
            if (layout == null || children == null)
            {
                return;
            }

            bool autoLayout = layout.mode == IRLayoutMode.Horizontal || layout.mode == IRLayoutMode.Vertical;
            bool horizontal = layout.mode == IRLayoutMode.Horizontal;
            bool wraps = autoLayout && layout.layoutWrap == IRLayoutWrap.Wrap;

            for (int i = 0; i < children.Count; i++)
            {
                bool isLast = i == children.Count - 1;
                float mainGap = autoLayout && !isLast ? layout.itemSpacing : 0f;
                float crossGap = wraps ? layout.counterAxisSpacing : 0f;

                children[i].style.marginRight = horizontal ? mainGap : crossGap;
                children[i].style.marginBottom = horizontal ? crossGap : mainGap;
            }
        }

        private static Justify MapPrimaryAxisAlign(string align)
        {
            switch (align)
            {
                case IRAxisAlign.Center: return Justify.Center;
                case IRAxisAlign.End: return Justify.FlexEnd;
                case IRAxisAlign.SpaceBetween: return Justify.SpaceBetween;
                case IRAxisAlign.Start:
                default:
                    return Justify.FlexStart;
            }
        }

        private static Align MapCounterAxisAlign(string align)
        {
            switch (align)
            {
                case IRAxisAlign.Center: return Align.Center;
                case IRAxisAlign.End: return Align.FlexEnd;
                case IRAxisAlign.Stretch: return Align.Stretch;
                case IRAxisAlign.Start:
                default:
                    return Align.FlexStart;
            }
        }

        // ------------------------------------------------------------
        // Style: fills, strokes, corner radius, effects, opacity
        // ------------------------------------------------------------

        private static void ApplyStyle(VisualElement element, IRStyle style)
        {
            style = style ?? new IRStyle();

            IRPaint firstSolidFill = FindFirstVisibleSolid(style.fills);
            if (firstSolidFill != null && firstSolidFill.color != null)
            {
                element.style.backgroundColor = PremultiplyOpacity(firstSolidFill.color, firstSolidFill.opacity * style.opacity);
            }
            else
            {
                element.style.backgroundColor = StyleKeyword.Null;
            }

            IRPaint firstSolidStroke = FindFirstVisibleSolid(style.strokes);
            if (firstSolidStroke != null && firstSolidStroke.color != null && style.strokeWeight > 0f)
            {
                Color strokeColor = PremultiplyOpacity(firstSolidStroke.color, firstSolidStroke.opacity);
                element.style.borderTopColor = strokeColor;
                element.style.borderRightColor = strokeColor;
                element.style.borderBottomColor = strokeColor;
                element.style.borderLeftColor = strokeColor;

                element.style.borderTopWidth = style.strokeWeight;
                element.style.borderRightWidth = style.strokeWeight;
                element.style.borderBottomWidth = style.strokeWeight;
                element.style.borderLeftWidth = style.strokeWeight;
            }
            else
            {
                element.style.borderTopWidth = 0;
                element.style.borderRightWidth = 0;
                element.style.borderBottomWidth = 0;
                element.style.borderLeftWidth = 0;
            }

            if (style.perCornerRadius != null)
            {
                // Note: IR topLeft/topRight/bottomRight/bottomLeft map
                // directly onto Unity's borderTopLeftRadius etc.
                element.style.borderTopLeftRadius = style.perCornerRadius.topLeft;
                element.style.borderTopRightRadius = style.perCornerRadius.topRight;
                element.style.borderBottomRightRadius = style.perCornerRadius.bottomRight;
                element.style.borderBottomLeftRadius = style.perCornerRadius.bottomLeft;
            }
            else
            {
                element.style.borderTopLeftRadius = style.uniformCornerRadius;
                element.style.borderTopRightRadius = style.uniformCornerRadius;
                element.style.borderBottomRightRadius = style.uniformCornerRadius;
                element.style.borderBottomLeftRadius = style.uniformCornerRadius;
            }
        }

        private static IRPaint FindFirstVisibleSolid(List<IRPaint> paints)
        {
            if (paints == null)
            {
                return null;
            }

            foreach (IRPaint p in paints)
            {
                if (p != null && p.visible && p.type == IRPaintType.Solid)
                {
                    return p;
                }
            }
            return null;
        }

        private static Color PremultiplyOpacity(IRColor color, float extraOpacity)
        {
            Color c = color.ToUnityColor();
            c.a = Mathf.Clamp01(c.a * Mathf.Clamp01(extraOpacity));
            return c;
        }

        // ------------------------------------------------------------
        // Drop shadow approximation via a sibling "shadow" VisualElement
        // inserted just behind the target element in its parent.
        // ------------------------------------------------------------

        private static void ApplyDropShadowIfNeeded(VisualElement element, IRNode node)
        {
            IREffect shadow = FindFirstVisibleDropShadow(node.style != null ? node.style.effects : null);

            // Remove any previously created shadow sibling if no longer needed;
            // the shadow element is looked up by a deterministic name so
            // HotReloadDiffer / rebuilds can find and manage it.
            string shadowName = node.id + ShadowElementNameSuffix;

            if (shadow == null)
            {
                return;
            }

            var shadowElement = new VisualElement { name = shadowName, pickingMode = PickingMode.Ignore };
            shadowElement.style.position = Position.Absolute;

            Color shadowColor = shadow.color != null ? shadow.color.ToUnityColor() : new Color(0, 0, 0, 0.35f);
            shadowElement.style.backgroundColor = shadowColor;

            float offsetX = shadow.offset != null ? shadow.offset.x : 0f;
            float offsetY = shadow.offset != null ? shadow.offset.y : 0f;
            float spread = shadow.spread;

            shadowElement.style.left = -spread + offsetX;
            shadowElement.style.top = -spread + offsetY;
            shadowElement.style.right = -spread - offsetX;
            shadowElement.style.bottom = -spread - offsetY;

            // Approximate blur radius by additionally fading opacity — Unity
            // UIElements has no native blur, so a flat translucent rect
            // behind the element is the closest cheap approximation.
            float blurFactor = Mathf.Clamp01(1f - (shadow.radius / 64f));
            shadowElement.style.opacity = Mathf.Lerp(0.25f, 1f, blurFactor) * (shadow.color != null ? shadow.color.a : 0.35f);

            shadowElement.style.borderTopLeftRadius = element.resolvedStyle.borderTopLeftRadius;
            shadowElement.style.borderTopRightRadius = element.resolvedStyle.borderTopRightRadius;
            shadowElement.style.borderBottomLeftRadius = element.resolvedStyle.borderBottomLeftRadius;
            shadowElement.style.borderBottomRightRadius = element.resolvedStyle.borderBottomRightRadius;

            // Insert the shadow directly before the target element within
            // its parent so it renders behind it. If the element has not
            // yet been added to a parent (still under construction), defer
            // via a geometry-changed callback so hierarchy is guaranteed.
            element.RegisterCallback<AttachToPanelEvent>(evt =>
            {
                VisualElement parent = element.parent;
                if (parent == null)
                {
                    return;
                }
                int idx = parent.IndexOf(element);
                VisualElement existingShadow = parent.Q<VisualElement>(shadowName);
                if (existingShadow != null)
                {
                    existingShadow.RemoveFromHierarchy();
                }
                if (idx >= 0)
                {
                    parent.Insert(idx, shadowElement);
                }
                else
                {
                    parent.Add(shadowElement);
                }
            });
        }

        private static IREffect FindFirstVisibleDropShadow(List<IREffect> effects)
        {
            if (effects == null)
            {
                return null;
            }

            foreach (IREffect e in effects)
            {
                if (e != null && e.visible && e.type == IREffectType.DropShadow)
                {
                    return e;
                }
            }
            return null;
        }

        // ------------------------------------------------------------
        // Text mapping
        // ------------------------------------------------------------

        private static void ApplyText(Label label, IRNode node)
        {
            if (label == null)
            {
                Debug.LogWarning("[FigmaBridge] ApplyText called with a non-Label element for node '" + node.id + "'");
                return;
            }

            IRText text = node.text ?? new IRText();

            label.text = ApplyTextCase(text.characters ?? string.Empty, text.textCase);
            label.style.fontSize = text.fontSize;

            FontStyle fontStyle = text.fontWeight >= 600 ? FontStyle.Bold : FontStyle.Normal;
            if (string.Equals(text.fontStyle, "italic", StringComparison.OrdinalIgnoreCase))
            {
                fontStyle = fontStyle == FontStyle.Bold ? FontStyle.BoldAndItalic : FontStyle.Italic;
            }
            label.style.unityFontStyleAndWeight = fontStyle;

            FontResolver.Apply(label.style, text.fontFamily);

            if (text.letterSpacing != null)
            {
                float letterSpacingPx = text.letterSpacing.unit == IRUnit.Percent
                    ? text.fontSize * (text.letterSpacing.value / 100f)
                    : text.letterSpacing.value;
                label.style.letterSpacing = letterSpacingPx;
            }

            label.style.unityTextAlign = MapTextAlign(text.textAlignHorizontal, text.textAlignVertical);

            if (text.textAutoResize == IRTextAutoResize.Truncate)
            {
                label.style.overflow = Overflow.Hidden;
                label.style.textOverflow = TextOverflow.Ellipsis;
                label.style.whiteSpace = WhiteSpace.NoWrap;
            }
            else if (text.textAutoResize == IRTextAutoResize.None)
            {
                label.style.overflow = Overflow.Hidden;
                label.style.whiteSpace = WhiteSpace.Normal;
            }
            else
            {
                label.style.overflow = Overflow.Visible;
                label.style.whiteSpace = WhiteSpace.Normal;
            }

            IRPaint firstSolidFill = FindFirstVisibleSolid(text.fills);
            if (firstSolidFill != null && firstSolidFill.color != null)
            {
                label.style.color = PremultiplyOpacity(firstSolidFill.color, firstSolidFill.opacity);
            }

            if (text.lineHeight != null && text.lineHeight.unit != IRUnit.Auto)
            {
                // UI Toolkit (2022.3) has no direct line-height style; the
                // closest supported approximation is to pad the label
                // vertically so multi-line text visually approximates the
                // requested leading, while keeping unityTextAlign for
                // single-line vertical centering.
                float lineHeightPx = text.lineHeight.unit == IRUnit.Percent
                    ? text.fontSize * (text.lineHeight.value / 100f)
                    : text.lineHeight.value;
                float extra = Mathf.Max(0f, (lineHeightPx - text.fontSize) / 2f);
                label.style.paddingTop = extra;
                label.style.paddingBottom = extra;
            }

            if (text.textDecoration == IRTextDecoration.Underline)
            {
                label.style.textOverflow = label.style.textOverflow; // no native underline; documented limitation.
                Debug.LogWarning("[FigmaBridge] Text underline decoration is not natively supported by UI Toolkit in 2022.3; ignoring for node '" + node.id + "'");
            }
        }

        private static string ApplyTextCase(string characters, string textCase)
        {
            switch (textCase)
            {
                case IRTextCase.Upper:
                    return characters.ToUpperInvariant();
                case IRTextCase.Lower:
                    return characters.ToLowerInvariant();
                case IRTextCase.Title:
                    return ToTitleCase(characters);
                case IRTextCase.Original:
                default:
                    return characters;
            }
        }

        private static string ToTitleCase(string s)
        {
            if (string.IsNullOrEmpty(s))
            {
                return s;
            }

            var sb = new StringBuilder(s.Length);
            bool startOfWord = true;
            foreach (char c in s)
            {
                if (char.IsWhiteSpace(c))
                {
                    startOfWord = true;
                    sb.Append(c);
                }
                else if (startOfWord)
                {
                    sb.Append(char.ToUpperInvariant(c));
                    startOfWord = false;
                }
                else
                {
                    sb.Append(char.ToLowerInvariant(c));
                }
            }
            return sb.ToString();
        }

        private static TextAnchor MapTextAlign(string horizontal, string vertical)
        {
            if (horizontal == IRTextAlignHorizontal.Justified)
            {
                Debug.LogWarning("[FigmaBridge] JUSTIFIED horizontal text alignment is not supported by UI Toolkit; falling back to MiddleLeft-family alignment");
                horizontal = IRTextAlignHorizontal.Left;
            }

            if (vertical == IRTextAlignVertical.Top)
            {
                switch (horizontal)
                {
                    case IRTextAlignHorizontal.Left: return TextAnchor.UpperLeft;
                    case IRTextAlignHorizontal.Center: return TextAnchor.UpperCenter;
                    case IRTextAlignHorizontal.Right: return TextAnchor.UpperRight;
                }
            }
            else if (vertical == IRTextAlignVertical.Center)
            {
                switch (horizontal)
                {
                    case IRTextAlignHorizontal.Left: return TextAnchor.MiddleLeft;
                    case IRTextAlignHorizontal.Center: return TextAnchor.MiddleCenter;
                    case IRTextAlignHorizontal.Right: return TextAnchor.MiddleRight;
                }
            }
            else if (vertical == IRTextAlignVertical.Bottom)
            {
                switch (horizontal)
                {
                    case IRTextAlignHorizontal.Left: return TextAnchor.LowerLeft;
                    case IRTextAlignHorizontal.Center: return TextAnchor.LowerCenter;
                    case IRTextAlignHorizontal.Right: return TextAnchor.LowerRight;
                }
            }

            // Any combination not explicitly enumerated above (should not
            // normally happen given the enums involved) falls back safely.
            return TextAnchor.MiddleLeft;
        }

        // ------------------------------------------------------------
        // Vector mapping: SVG path -> Painter2D (2022.2+) or solid-rect
        // fallback for older API surfaces.
        // ------------------------------------------------------------

        /// <summary>
        /// The path data to draw for a vector: its fill geometry, falling
        /// back to the flattened svgPath, then to its stroke geometry.
        /// </summary>
        private static string VectorOutline(IRVector vector)
        {
            string joined = JoinPathData(vector.fillGeometry);
            if (!string.IsNullOrEmpty(joined))
            {
                return joined;
            }
            if (!string.IsNullOrEmpty(vector.svgPath))
            {
                return vector.svgPath;
            }
            return JoinPathData(vector.strokeGeometry);
        }

        private static string JoinPathData(List<IRVectorPath> paths)
        {
            if (paths == null || paths.Count == 0)
            {
                return string.Empty;
            }
            var parts = new List<string>(paths.Count);
            foreach (IRVectorPath p in paths)
            {
                if (p != null && !string.IsNullOrEmpty(p.data))
                {
                    parts.Add(p.data);
                }
            }
            return string.Join(" ", parts.ToArray());
        }

        private static void ApplyVector(VisualElement element, IRNode node)
        {
            IRVector vector = node.vector;
            string path = vector != null ? VectorOutline(vector) : null;

            if (string.IsNullOrEmpty(path))
            {
                Debug.LogWarning("[FigmaBridge] VECTOR node '" + node.id + "' has no svgPath/fillGeometry; rendering as empty element");
                return;
            }

            List<SvgPathParser.SubPath> subPaths;
            try
            {
                subPaths = SvgPathParser.Parse(path);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Failed to parse SVG path for node '" + node.id + "': " + ex.Message);
                return;
            }

            Color fillColor = Color.white;
            IRPaint firstSolidFill = node.style != null ? FindFirstVisibleSolid(node.style.fills) : null;
            if (firstSolidFill != null && firstSolidFill.color != null)
            {
                fillColor = PremultiplyOpacity(firstSolidFill.color, firstSolidFill.opacity);
            }

#if UNITY_2022_2_OR_NEWER
            element.generateVisualContent += ctx =>
            {
                try
                {
                    Painter2D painter = ctx.painter2D;
                    painter.fillColor = fillColor;
                    painter.strokeColor = fillColor;
                    painter.lineWidth = node.style != null ? node.style.strokeWeight : 0f;

                    painter.BeginPath();
                    foreach (SvgPathParser.SubPath sub in subPaths)
                    {
                        if (sub.Points.Count == 0)
                        {
                            continue;
                        }
                        painter.MoveTo(sub.Points[0]);
                        for (int i = 1; i < sub.Points.Count; i++)
                        {
                            painter.LineTo(sub.Points[i]);
                        }
                        if (sub.Closed)
                        {
                            painter.ClosePath();
                        }
                    }
                    painter.Fill();
                    if (painter.lineWidth > 0f)
                    {
                        painter.Stroke();
                    }
                }
                catch (Exception ex)
                {
                    Debug.LogWarning("[FigmaBridge] Painter2D rendering failed for node '" + node.id + "': " + ex.Message);
                }
            };
#else
            // Fallback for editor/runtime API surfaces without Painter2D:
            // render a flat, solid-colored rectangle so the layout slot is
            // still visually represented.
            element.style.backgroundColor = fillColor;
#endif
        }

        // ------------------------------------------------------------
        // Image mapping
        // ------------------------------------------------------------

        private static void ApplyImage(VisualElement element, IRNode node)
        {
            IRImageRef imageRef = node.image;
            if (imageRef == null || string.IsNullOrEmpty(imageRef.imageHash))
            {
                Debug.LogWarning("[FigmaBridge] IMAGE node '" + node.id + "' has no imageHash; rendering as empty element");
                return;
            }

            Texture2D texture = AssetRegistry.Instance.GetTexture(imageRef.imageHash);
            element.style.backgroundImage = new StyleBackground(texture);

            switch (imageRef.scaleMode)
            {
                case IRScaleMode.Fit:
                    element.style.unityBackgroundScaleMode = ScaleMode.ScaleToFit;
                    break;
                case IRScaleMode.Stretch:
                    element.style.unityBackgroundScaleMode = ScaleMode.StretchToFill;
                    break;
                case IRScaleMode.Tile:
                    // UI Toolkit's legacy scale modes cannot repeat an
                    // image; cover the element instead.
                    element.style.unityBackgroundScaleMode = ScaleMode.ScaleAndCrop;
                    break;
                case IRScaleMode.Fill:
                default:
                    // FILL covers the element, cropping the overflow.
                    element.style.unityBackgroundScaleMode = ScaleMode.ScaleAndCrop;
                    break;
            }

            // If the asset was not yet available, subscribe for the ready
            // event so the placeholder is swapped out transparently once
            // the ASSET message arrives.
            string hash = imageRef.imageHash;
            Action<string, Texture2D> onReady = null;
            onReady = (readyHash, tex) =>
            {
                if (readyHash == hash && element != null)
                {
                    element.style.backgroundImage = new StyleBackground(tex);
                }
            };
            AssetRegistry.Instance.OnAssetReady += onReady;
            element.RegisterCallback<DetachFromPanelEvent>(evt =>
            {
                AssetRegistry.Instance.OnAssetReady -= onReady;
            });
        }
    }

    /// <summary>
    /// A complete minimal SVG path parser supporting the M/L/H/V/C/Q/Z
    /// commands and their relative (lowercase) variants. Curves are
    /// flattened into line segments for rendering via Painter2D's
    /// MoveTo/LineTo, which is sufficient for typical Figma vector icon
    /// exports at UI sizes.
    /// </summary>
    public static class SvgPathParser
    {
        public class SubPath
        {
            public readonly List<Vector2> Points = new List<Vector2>();
            public bool Closed;
        }

        private const int CurveSegments = 12;

        public static List<SubPath> Parse(string path)
        {
            var result = new List<SubPath>();
            if (string.IsNullOrEmpty(path))
            {
                return result;
            }

            var tokens = Tokenize(path);
            int idx = 0;

            Vector2 current = Vector2.zero;
            Vector2 subPathStart = Vector2.zero;
            char lastCommand = '\0';
            SubPath activeSubPath = null;

            while (idx < tokens.Count)
            {
                string tok = tokens[idx];
                char command;
                if (IsCommandToken(tok))
                {
                    command = tok[0];
                    idx++;
                }
                else
                {
                    // Implicit repetition of the previous command.
                    command = lastCommand;
                    if (command == '\0')
                    {
                        throw new FormatException("SVG path data does not start with a command letter");
                    }
                    if (command == 'M') command = 'L';
                    if (command == 'm') command = 'l';
                }

                bool relative = char.IsLower(command);
                char upperCommand = char.ToUpperInvariant(command);

                switch (upperCommand)
                {
                    case 'M':
                        {
                            float x = ParseFloatToken(tokens, ref idx);
                            float y = ParseFloatToken(tokens, ref idx);
                            Vector2 pt = relative ? current + new Vector2(x, y) : new Vector2(x, y);
                            activeSubPath = new SubPath();
                            activeSubPath.Points.Add(pt);
                            result.Add(activeSubPath);
                            current = pt;
                            subPathStart = pt;
                            break;
                        }
                    case 'L':
                        {
                            float x = ParseFloatToken(tokens, ref idx);
                            float y = ParseFloatToken(tokens, ref idx);
                            Vector2 pt = relative ? current + new Vector2(x, y) : new Vector2(x, y);
                            EnsureActive(ref activeSubPath, result, current);
                            activeSubPath.Points.Add(pt);
                            current = pt;
                            break;
                        }
                    case 'H':
                        {
                            float x = ParseFloatToken(tokens, ref idx);
                            Vector2 pt = relative ? new Vector2(current.x + x, current.y) : new Vector2(x, current.y);
                            EnsureActive(ref activeSubPath, result, current);
                            activeSubPath.Points.Add(pt);
                            current = pt;
                            break;
                        }
                    case 'V':
                        {
                            float y = ParseFloatToken(tokens, ref idx);
                            Vector2 pt = relative ? new Vector2(current.x, current.y + y) : new Vector2(current.x, y);
                            EnsureActive(ref activeSubPath, result, current);
                            activeSubPath.Points.Add(pt);
                            current = pt;
                            break;
                        }
                    case 'C':
                        {
                            float x1 = ParseFloatToken(tokens, ref idx);
                            float y1 = ParseFloatToken(tokens, ref idx);
                            float x2 = ParseFloatToken(tokens, ref idx);
                            float y2 = ParseFloatToken(tokens, ref idx);
                            float x = ParseFloatToken(tokens, ref idx);
                            float y = ParseFloatToken(tokens, ref idx);

                            Vector2 c1 = relative ? current + new Vector2(x1, y1) : new Vector2(x1, y1);
                            Vector2 c2 = relative ? current + new Vector2(x2, y2) : new Vector2(x2, y2);
                            Vector2 end = relative ? current + new Vector2(x, y) : new Vector2(x, y);

                            EnsureActive(ref activeSubPath, result, current);
                            FlattenCubicBezier(activeSubPath, current, c1, c2, end);
                            current = end;
                            break;
                        }
                    case 'Q':
                        {
                            float x1 = ParseFloatToken(tokens, ref idx);
                            float y1 = ParseFloatToken(tokens, ref idx);
                            float x = ParseFloatToken(tokens, ref idx);
                            float y = ParseFloatToken(tokens, ref idx);

                            Vector2 c1 = relative ? current + new Vector2(x1, y1) : new Vector2(x1, y1);
                            Vector2 end = relative ? current + new Vector2(x, y) : new Vector2(x, y);

                            EnsureActive(ref activeSubPath, result, current);
                            FlattenQuadraticBezier(activeSubPath, current, c1, end);
                            current = end;
                            break;
                        }
                    case 'Z':
                        {
                            if (activeSubPath != null)
                            {
                                activeSubPath.Closed = true;
                                activeSubPath.Points.Add(subPathStart);
                            }
                            current = subPathStart;
                            break;
                        }
                    default:
                        throw new FormatException("Unsupported SVG path command '" + command + "'");
                }

                lastCommand = command;
            }

            return result;
        }

        private static void EnsureActive(ref SubPath activeSubPath, List<SubPath> result, Vector2 startPoint)
        {
            if (activeSubPath == null)
            {
                activeSubPath = new SubPath();
                activeSubPath.Points.Add(startPoint);
                result.Add(activeSubPath);
            }
        }

        private static void FlattenCubicBezier(SubPath subPath, Vector2 p0, Vector2 p1, Vector2 p2, Vector2 p3)
        {
            for (int i = 1; i <= CurveSegments; i++)
            {
                float t = i / (float)CurveSegments;
                float mt = 1f - t;
                Vector2 point =
                    mt * mt * mt * p0 +
                    3f * mt * mt * t * p1 +
                    3f * mt * t * t * p2 +
                    t * t * t * p3;
                subPath.Points.Add(point);
            }
        }

        private static void FlattenQuadraticBezier(SubPath subPath, Vector2 p0, Vector2 p1, Vector2 p2)
        {
            for (int i = 1; i <= CurveSegments; i++)
            {
                float t = i / (float)CurveSegments;
                float mt = 1f - t;
                Vector2 point =
                    mt * mt * p0 +
                    2f * mt * t * p1 +
                    t * t * p2;
                subPath.Points.Add(point);
            }
        }

        private static bool IsCommandToken(string tok)
        {
            if (string.IsNullOrEmpty(tok) || tok.Length != 1)
            {
                return false;
            }
            char c = tok[0];
            return "MmLlHhVvCcQqZz".IndexOf(c) >= 0;
        }

        private static float ParseFloatToken(List<string> tokens, ref int idx)
        {
            if (idx >= tokens.Count)
            {
                throw new FormatException("Unexpected end of SVG path data while reading a number");
            }
            string tok = tokens[idx];
            idx++;
            if (!float.TryParse(tok, NumberStyles.Float, CultureInfo.InvariantCulture, out float value))
            {
                throw new FormatException("Invalid numeric token '" + tok + "' in SVG path data");
            }
            return value;
        }

        private static List<string> Tokenize(string path)
        {
            var tokens = new List<string>();
            int i = 0;
            int n = path.Length;

            while (i < n)
            {
                char c = path[i];

                if (char.IsWhiteSpace(c) || c == ',')
                {
                    i++;
                    continue;
                }

                if ("MmLlHhVvCcQqZz".IndexOf(c) >= 0)
                {
                    tokens.Add(c.ToString());
                    i++;
                    continue;
                }

                if (c == '-' || c == '+' || c == '.' || char.IsDigit(c))
                {
                    int start = i;
                    i++;
                    bool seenDot = c == '.';
                    while (i < n)
                    {
                        char cc = path[i];
                        if (char.IsDigit(cc))
                        {
                            i++;
                        }
                        else if (cc == '.' && !seenDot)
                        {
                            seenDot = true;
                            i++;
                        }
                        else if ((cc == 'e' || cc == 'E') && i + 1 < n && (char.IsDigit(path[i + 1]) || path[i + 1] == '-' || path[i + 1] == '+'))
                        {
                            i += 2;
                        }
                        else if ((cc == '-' || cc == '+') && i > start && (path[i - 1] == 'e' || path[i - 1] == 'E'))
                        {
                            i++;
                        }
                        else if (cc == '-' && i > start)
                        {
                            // Start of a new negative number token glued to
                            // the previous one (e.g. "10-5" meaning 10, -5).
                            break;
                        }
                        else
                        {
                            break;
                        }
                    }
                    tokens.Add(path.Substring(start, i - start));
                    continue;
                }

                // Unknown character: skip it defensively rather than throwing,
                // to keep the parser tolerant of minor formatting quirks.
                i++;
            }

            return tokens;
        }
    }
}
