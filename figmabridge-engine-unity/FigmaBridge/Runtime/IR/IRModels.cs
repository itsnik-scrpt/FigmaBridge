using System;
using System.Collections.Generic;

namespace FigmaBridge.IR
{
    // ------------------------------------------------------------------
    // Enum-as-string constant classes. FigmaBridge IR uses plain strings
    // for enums on the wire so JSON stays simple and forward-compatible.
    // ------------------------------------------------------------------

    public static class IRNodeType
    {
        public const string Frame = "FRAME";
        public const string Group = "GROUP";
        public const string Text = "TEXT";
        public const string Vector = "VECTOR";
        public const string Rectangle = "RECTANGLE";
        public const string Image = "IMAGE";
        public const string Component = "COMPONENT";
        public const string Instance = "INSTANCE";
        public const string Unknown = "UNKNOWN";
    }

    public static class IRLayoutMode
    {
        public const string None = "NONE";
        public const string Horizontal = "HORIZONTAL";
        public const string Vertical = "VERTICAL";
    }

    public static class IRAxisAlign
    {
        public const string Start = "START";
        public const string Center = "CENTER";
        public const string End = "END";
        public const string SpaceBetween = "SPACE_BETWEEN";
        public const string Stretch = "STRETCH";
    }

    public static class IRAxisSizing
    {
        public const string Fixed = "FIXED";
        public const string HugContent = "HUG_CONTENT";
        public const string FillContainer = "FILL_CONTAINER";
    }

    public static class IRLayoutWrap
    {
        public const string NoWrap = "NO_WRAP";
        public const string Wrap = "WRAP";
    }

    public static class IRDimensionMode
    {
        public const string Auto = "AUTO";
        public const string Fixed = "FIXED";
        public const string Percent = "PERCENT";
    }

    public static class IRPaintType
    {
        public const string Solid = "SOLID";
        public const string GradientLinear = "GRADIENT_LINEAR";
        public const string GradientRadial = "GRADIENT_RADIAL";
        public const string Image = "IMAGE";
    }

    public static class IRStrokeAlign
    {
        public const string Inside = "INSIDE";
        public const string Outside = "OUTSIDE";
        public const string Center = "CENTER";
    }

    public static class IREffectType
    {
        public const string DropShadow = "DROP_SHADOW";
        public const string InnerShadow = "INNER_SHADOW";
        public const string LayerBlur = "LAYER_BLUR";
        public const string BackgroundBlur = "BACKGROUND_BLUR";
    }

    public static class IRBlendMode
    {
        public const string Normal = "NORMAL";
        public const string Multiply = "MULTIPLY";
        public const string Screen = "SCREEN";
        public const string Overlay = "OVERLAY";
    }

    public static class IRTextAlignHorizontal
    {
        public const string Left = "LEFT";
        public const string Center = "CENTER";
        public const string Right = "RIGHT";
        public const string Justified = "JUSTIFIED";
    }

    public static class IRTextAlignVertical
    {
        public const string Top = "TOP";
        public const string Center = "CENTER";
        public const string Bottom = "BOTTOM";
    }

    public static class IRTextAutoResize
    {
        public const string None = "NONE";
        public const string WidthAndHeight = "WIDTH_AND_HEIGHT";
        public const string Height = "HEIGHT";
        public const string Truncate = "TRUNCATE";
    }

    public static class IRTextDecoration
    {
        public const string None = "NONE";
        public const string Underline = "UNDERLINE";
        public const string Strikethrough = "STRIKETHROUGH";
    }

    public static class IRTextCase
    {
        public const string Original = "ORIGINAL";
        public const string Upper = "UPPER";
        public const string Lower = "LOWER";
        public const string Title = "TITLE";
    }

    public static class IRUnit
    {
        public const string Pixels = "PIXELS";
        public const string Percent = "PERCENT";
        public const string Auto = "AUTO";
    }

    public static class IRScaleMode
    {
        public const string Fill = "FILL";
        public const string Fit = "FIT";
        public const string Crop = "CROP";
        public const string Tile = "TILE";
    }

    public static class IRAssetType
    {
        public const string Image = "IMAGE";
        public const string Font = "FONT";
        public const string Vector = "VECTOR";
    }

    public static class BridgeMessageType
    {
        public const string FullSync = "FULL_SYNC";
        public const string Patch = "PATCH";
        public const string Asset = "ASSET";
        public const string Hello = "HELLO";
        public const string Ack = "ACK";
        public const string Ping = "PING";
        public const string Pong = "PONG";
    }

    public static class JsonPatchOp
    {
        public const string Add = "add";
        public const string Remove = "remove";
        public const string Replace = "replace";
        public const string Move = "move";
        public const string Copy = "copy";
        public const string Test = "test";
    }

    // ------------------------------------------------------------------
    // Core POCOs
    // ------------------------------------------------------------------

    [Serializable]
    public class IRDimension
    {
        public string mode = IRDimensionMode.Auto;
        public float value;

        public IRDimension() { }

        public IRDimension(string mode, float value)
        {
            this.mode = mode;
            this.value = value;
        }
    }

    [Serializable]
    public class IRPadding
    {
        public float top;
        public float right;
        public float bottom;
        public float left;
    }

    [Serializable]
    public class IRLayout
    {
        public string mode = IRLayoutMode.None;
        public string primaryAxisAlign = IRAxisAlign.Start;
        public string counterAxisAlign = IRAxisAlign.Start;
        public string primaryAxisSizing = IRAxisSizing.HugContent;
        public string counterAxisSizing = IRAxisSizing.HugContent;
        public IRDimension width = new IRDimension();
        public IRDimension height = new IRDimension();
        public IRPadding padding = new IRPadding();
        public float itemSpacing;
        public float counterAxisSpacing;
        public string layoutWrap = IRLayoutWrap.NoWrap;
    }

    [Serializable]
    public class IRColor
    {
        public float r;
        public float g;
        public float b;
        public float a = 1f;

        public IRColor() { }

        public IRColor(float r, float g, float b, float a)
        {
            this.r = r;
            this.g = g;
            this.b = b;
            this.a = a;
        }

        public UnityEngine.Color ToUnityColor()
        {
            return new UnityEngine.Color(r, g, b, a);
        }
    }

    [Serializable]
    public class IRGradientStop
    {
        public float position;
        public IRColor color = new IRColor(0, 0, 0, 1);
    }

    [Serializable]
    public class IRPaint
    {
        public string type = IRPaintType.Solid;
        public IRColor color;
        public List<IRGradientStop> gradientStops = new List<IRGradientStop>();
        public float[] gradientTransform;
        public string imageHash;
        public string scaleMode = IRScaleMode.Fill;
        public float opacity = 1f;
        public bool visible = true;
    }

    [Serializable]
    public class IRCornerRadius
    {
        public float topLeft;
        public float topRight;
        public float bottomRight;
        public float bottomLeft;

        public bool IsUniform()
        {
            return Math.Abs(topLeft - topRight) < 0.0001f &&
                   Math.Abs(topRight - bottomRight) < 0.0001f &&
                   Math.Abs(bottomRight - bottomLeft) < 0.0001f;
        }
    }

    [Serializable]
    public class IREffect
    {
        public string type = IREffectType.DropShadow;
        public IRColor color;
        public IRVector2 offset;
        public float radius;
        public float spread;
        public bool visible = true;
    }

    [Serializable]
    public class IRVector2
    {
        public float x;
        public float y;
    }

    [Serializable]
    public class IRStyle
    {
        public List<IRPaint> fills = new List<IRPaint>();
        public List<IRPaint> strokes = new List<IRPaint>();
        public float strokeWeight;
        public string strokeAlign = IRStrokeAlign.Inside;

        // cornerRadius may be a single float OR a per-corner object on the wire.
        // We normalize into both fields: uniformCornerRadius is used when
        // perCornerRadius is null.
        public float uniformCornerRadius;
        public IRCornerRadius perCornerRadius;

        public List<IREffect> effects = new List<IREffect>();
        public string blendMode = IRBlendMode.Normal;
        public float opacity = 1f;
    }

    [Serializable]
    public class IRLineHeight
    {
        public string unit = IRUnit.Auto;
        public float value;
    }

    [Serializable]
    public class IRLetterSpacing
    {
        public string unit = IRUnit.Pixels;
        public float value;
    }

    [Serializable]
    public class IRText
    {
        public string characters = string.Empty;
        public string fontFamily = "Arial";
        public int fontWeight = 400;
        public string fontStyle = "normal";
        public float fontSize = 14f;
        public IRLineHeight lineHeight = new IRLineHeight();
        public IRLetterSpacing letterSpacing = new IRLetterSpacing();
        public string textAlignHorizontal = IRTextAlignHorizontal.Left;
        public string textAlignVertical = IRTextAlignVertical.Top;
        public string textAutoResize = IRTextAutoResize.None;
        public string textDecoration = IRTextDecoration.None;
        public string textCase = IRTextCase.Original;
        public List<IRPaint> fills = new List<IRPaint>();
    }

    [Serializable]
    public class IRVector
    {
        public string svgPath = string.Empty;
        public string fillGeometry = string.Empty;
        public string strokeGeometry = string.Empty;
    }

    [Serializable]
    public class IRImageRef
    {
        public string imageHash = string.Empty;
        public string url;
        public string scaleMode = IRScaleMode.Fill;
    }

    [Serializable]
    public class IRAsset
    {
        public string hash = string.Empty;
        public string type = IRAssetType.Image;
        public string url;
        public string localPath;
        public int width;
        public int height;
        public string mimeType;
    }

    [Serializable]
    public class IRConstraints
    {
        public string horizontal = "LEFT";
        public string vertical = "TOP";
    }

    [Serializable]
    public class IRDesignTokenEntry
    {
        public string key = string.Empty;
        public string type = "color";
        public string value = string.Empty;
    }

    [Serializable]
    public class IRDesignTokens
    {
        public List<IRDesignTokenEntry> entries = new List<IRDesignTokenEntry>();
    }

    [Serializable]
    public class IRVariantProperty
    {
        public string key = string.Empty;
        public string value = string.Empty;
    }

    [Serializable]
    public class IRNode
    {
        public string id = string.Empty;
        public string name = string.Empty;
        public string type = IRNodeType.Frame;
        public bool visible = true;
        public bool locked;
        public float opacity = 1f;
        public List<IRNode> children = new List<IRNode>();
        public IRLayout layout = new IRLayout();
        public IRStyle style = new IRStyle();
        public IRText text;
        public IRVector vector;
        public IRImageRef image;
        public string componentKey;
        public List<IRVariantProperty> variantProperties = new List<IRVariantProperty>();
        public IRConstraints constraints = new IRConstraints();

        // Raw width/height in Figma-space (absolute), useful as a fallback
        // when layout sizing is FIXED but layout.width/height are unset.
        public float absoluteWidth;
        public float absoluteHeight;
    }

    [Serializable]
    public class IRDocument
    {
        public int schemaVersion = 1;
        public string documentId = string.Empty;
        public string name = string.Empty;
        public string lastModified = string.Empty;
        public IRNode root;
        public IRDesignTokens tokens = new IRDesignTokens();
        public List<IRAsset> assets = new List<IRAsset>();
    }

    // ------------------------------------------------------------------
    // Bridge protocol envelope
    // ------------------------------------------------------------------

    [Serializable]
    public class JsonPatchOperation
    {
        public string op = JsonPatchOp.Add;
        public string path = string.Empty;
        public string from;
        public object value;
    }

    [Serializable]
    public class BridgeMessage
    {
        public string id = string.Empty;
        public long timestamp;
        public string type = BridgeMessageType.Ping;

        // Payload fields - only the relevant subset is populated depending
        // on `type`. Kept flat (rather than nested "payload" object) to
        // mirror the wire envelope described in the spec, while still
        // supporting arbitrary nested payload data via rawPayload.
        public IRDocument document;
        public List<JsonPatchOperation> patches;
        public string assetHash;
        public string assetMimeType;
        public string assetBase64;
        public string clientType;
        public string clientName;

        // Fallback bag for anything not explicitly modeled above, keyed
        // by field name, holding parsed MiniJson values.
        public Dictionary<string, object> rawPayload;
    }
}
