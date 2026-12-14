using System.Collections.Generic;
using FigmaBridge.IR;

namespace FigmaBridge.Conformance
{
    /// <summary>
    /// Writes a parsed IRDocument back out in the canonical wire shape. If the
    /// result equals the JSON the document was parsed from, the Unity model
    /// captured every field of the document: nothing was dropped, defaulted
    /// or misread.
    /// </summary>
    public static class CanonicalWriter
    {
        public static Dictionary<string, object> Document(IRDocument doc)
        {
            var assets = new List<object>();
            foreach (IRAsset asset in doc.assets) assets.Add(Asset(asset));

            return new Dictionary<string, object>
            {
                { "schemaVersion", doc.schemaVersion },
                { "documentId", doc.documentId },
                { "name", doc.name },
                { "lastModified", (double)doc.lastModified },
                { "root", Node(doc.root) },
                { "tokens", Tokens(doc.tokens) },
                { "assets", assets }
            };
        }

        public static Dictionary<string, object> Asset(IRAsset asset)
        {
            var d = new Dictionary<string, object> { { "hash", asset.hash }, { "type", asset.type } };
            if (asset.url != null) d["url"] = asset.url;
            if (asset.localPath != null) d["localPath"] = asset.localPath;
            if (asset.hasWidth) d["width"] = (double)asset.width;
            if (asset.hasHeight) d["height"] = (double)asset.height;
            if (asset.mimeType != null) d["mimeType"] = asset.mimeType;
            return d;
        }

        private static Dictionary<string, object> Node(IRNode node)
        {
            var children = new List<object>();
            foreach (IRNode child in node.children) children.Add(Node(child));

            var d = new Dictionary<string, object>
            {
                { "id", node.id },
                { "name", node.name },
                { "type", node.type },
                { "visible", node.visible },
                { "locked", node.locked },
                { "opacity", (double)node.opacity },
                { "children", children },
                { "layout", Layout(node.layout) },
                { "style", Style(node.style) },
                {
                    "constraints", new Dictionary<string, object>
                    {
                        { "horizontal", node.constraints.horizontal },
                        { "vertical", node.constraints.vertical }
                    }
                }
            };
            if (node.text != null) d["text"] = Text(node.text);
            if (node.vector != null) d["vector"] = Vector(node.vector);
            if (node.image != null) d["image"] = Image(node.image);
            if (node.componentKey != null) d["componentKey"] = node.componentKey;
            if (node.variantProperties.Count > 0)
            {
                var variants = new Dictionary<string, object>();
                foreach (IRVariantProperty v in node.variantProperties) variants[v.key] = v.value;
                d["variantProperties"] = variants;
            }
            if (node.role != null) d["role"] = node.role;
            if (node.hasClipsContent) d["clipsContent"] = node.clipsContent;
            if (node.interactions != null) d["interactions"] = node.interactions;
            if (node.logic != null) d["logic"] = node.logic;
            if (node.stateStyles != null) d["stateStyles"] = node.stateStyles;
            return d;
        }

        private static Dictionary<string, object> Dimension(IRDimension dim)
        {
            return new Dictionary<string, object> { { "mode", dim.mode }, { "value", (double)dim.value } };
        }

        private static Dictionary<string, object> Layout(IRLayout layout)
        {
            var d = new Dictionary<string, object>
            {
                { "mode", layout.mode },
                { "primaryAxisAlign", layout.primaryAxisAlign },
                { "counterAxisAlign", layout.counterAxisAlign },
                { "primaryAxisSizing", layout.primaryAxisSizing },
                { "counterAxisSizing", layout.counterAxisSizing },
                { "width", Dimension(layout.width) },
                { "height", Dimension(layout.height) },
                {
                    "padding", new Dictionary<string, object>
                    {
                        { "top", (double)layout.padding.top },
                        { "right", (double)layout.padding.right },
                        { "bottom", (double)layout.padding.bottom },
                        { "left", (double)layout.padding.left }
                    }
                },
                { "itemSpacing", (double)layout.itemSpacing },
                { "layoutWrap", layout.layoutWrap }
            };
            if (layout.hasCounterAxisSpacing) d["counterAxisSpacing"] = (double)layout.counterAxisSpacing;
            if (layout.hasPosition) d["position"] = Point(layout.position);
            return d;
        }

        private static Dictionary<string, object> Point(IRVector2 p)
        {
            return new Dictionary<string, object> { { "x", (double)p.x }, { "y", (double)p.y } };
        }

        private static Dictionary<string, object> Color(IRColor c)
        {
            return new Dictionary<string, object>
            {
                { "r", (double)c.r }, { "g", (double)c.g }, { "b", (double)c.b }, { "a", (double)c.a }
            };
        }

        private static List<object> Paints(List<IRPaint> paints)
        {
            var list = new List<object>();
            foreach (IRPaint paint in paints)
            {
                var d = new Dictionary<string, object> { { "type", paint.type } };
                if (paint.type == IRPaintType.Solid)
                {
                    d["color"] = Color(paint.color);
                }
                else if (paint.type == IRPaintType.Image)
                {
                    d["imageHash"] = paint.imageHash;
                    d["scaleMode"] = paint.scaleMode;
                }
                else
                {
                    var stops = new List<object>();
                    foreach (IRGradientStop stop in paint.gradientStops)
                    {
                        stops.Add(new Dictionary<string, object>
                        {
                            { "position", (double)stop.position }, { "color", Color(stop.color) }
                        });
                    }
                    d["gradientStops"] = stops;
                    var transform = new List<object>();
                    foreach (float f in paint.gradientTransform) transform.Add((double)f);
                    d["gradientTransform"] = transform;
                }
                if (paint.hasOpacity) d["opacity"] = (double)paint.opacity;
                if (paint.hasVisible) d["visible"] = paint.visible;
                list.Add(d);
            }
            return list;
        }

        private static Dictionary<string, object> Style(IRStyle style)
        {
            var effects = new List<object>();
            foreach (IREffect effect in style.effects)
            {
                var e = new Dictionary<string, object> { { "type", effect.type } };
                bool shadow = effect.type == IREffectType.DropShadow || effect.type == IREffectType.InnerShadow;
                if (shadow)
                {
                    e["color"] = Color(effect.color);
                    e["offset"] = Point(effect.offset);
                }
                e["radius"] = (double)effect.radius;
                if (shadow) e["spread"] = (double)effect.spread;
                e["visible"] = effect.visible;
                effects.Add(e);
            }

            object cornerRadius;
            if (style.perCornerRadius != null)
            {
                cornerRadius = new Dictionary<string, object>
                {
                    { "topLeft", (double)style.perCornerRadius.topLeft },
                    { "topRight", (double)style.perCornerRadius.topRight },
                    { "bottomRight", (double)style.perCornerRadius.bottomRight },
                    { "bottomLeft", (double)style.perCornerRadius.bottomLeft }
                };
            }
            else
            {
                cornerRadius = (double)style.uniformCornerRadius;
            }

            return new Dictionary<string, object>
            {
                { "fills", Paints(style.fills) },
                { "strokes", Paints(style.strokes) },
                { "strokeWeight", (double)style.strokeWeight },
                { "strokeAlign", style.strokeAlign },
                { "cornerRadius", cornerRadius },
                { "effects", effects },
                { "blendMode", style.blendMode },
                { "opacity", (double)style.opacity }
            };
        }

        private static Dictionary<string, object> LineHeight(IRLineHeight lineHeight)
        {
            var d = new Dictionary<string, object> { { "unit", lineHeight.unit } };
            if (lineHeight.hasValue) d["value"] = (double)lineHeight.value;
            return d;
        }

        private static Dictionary<string, object> LetterSpacing(IRLetterSpacing letterSpacing)
        {
            return new Dictionary<string, object>
            {
                { "unit", letterSpacing.unit }, { "value", (double)letterSpacing.value }
            };
        }

        private static Dictionary<string, object> Text(IRText text)
        {
            return new Dictionary<string, object>
            {
                { "characters", text.characters },
                { "fontFamily", text.fontFamily },
                { "fontWeight", (double)text.fontWeight },
                { "fontStyle", text.fontStyle },
                { "fontSize", (double)text.fontSize },
                { "lineHeight", LineHeight(text.lineHeight) },
                { "letterSpacing", LetterSpacing(text.letterSpacing) },
                { "textAlignHorizontal", text.textAlignHorizontal },
                { "textAlignVertical", text.textAlignVertical },
                { "textAutoResize", text.textAutoResize },
                { "textDecoration", text.textDecoration },
                { "textCase", text.textCase },
                { "fills", Paints(text.fills) }
            };
        }

        private static List<object> Paths(List<IRVectorPath> paths)
        {
            var list = new List<object>();
            foreach (IRVectorPath path in paths)
            {
                list.Add(new Dictionary<string, object>
                {
                    { "windingRule", path.windingRule }, { "data", path.data }
                });
            }
            return list;
        }

        private static Dictionary<string, object> Vector(IRVector vector)
        {
            return new Dictionary<string, object>
            {
                { "svgPath", vector.svgPath },
                { "fillGeometry", Paths(vector.fillGeometry) },
                { "strokeGeometry", Paths(vector.strokeGeometry) }
            };
        }

        private static Dictionary<string, object> Image(IRImageRef image)
        {
            var d = new Dictionary<string, object> { { "imageHash", image.imageHash } };
            if (image.url != null) d["url"] = image.url;
            if (image.bytes != null) d["bytes"] = image.bytes;
            d["scaleMode"] = image.scaleMode;
            return d;
        }

        private static Dictionary<string, object> Tokens(IRDesignTokens tokens)
        {
            var colors = new Dictionary<string, object>();
            foreach (IRColorToken token in tokens.colors) colors[token.name] = Color(token.color);

            var typography = new Dictionary<string, object>();
            foreach (IRTextStyleToken token in tokens.typography)
            {
                typography[token.name] = new Dictionary<string, object>
                {
                    { "fontFamily", token.fontFamily },
                    { "fontWeight", (double)token.fontWeight },
                    { "fontStyle", token.fontStyle },
                    { "fontSize", (double)token.fontSize },
                    { "lineHeight", LineHeight(token.lineHeight) },
                    { "letterSpacing", LetterSpacing(token.letterSpacing) },
                    { "textCase", token.textCase },
                    { "textDecoration", token.textDecoration }
                };
            }

            return new Dictionary<string, object>
            {
                { "colors", colors },
                { "typography", typography },
                { "spacing", Numbers(tokens.spacing) },
                { "radii", Numbers(tokens.radii) }
            };
        }

        private static Dictionary<string, object> Numbers(List<IRNumberToken> tokens)
        {
            var d = new Dictionary<string, object>();
            foreach (IRNumberToken token in tokens) d[token.name] = (double)token.value;
            return d;
        }
    }
}
