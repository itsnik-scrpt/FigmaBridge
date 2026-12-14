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

    /// <summary>What a node is for, when it is more than its looks (IRNode.role).</summary>
    public static class IRNodeRole
    {
        public const string Button = "BUTTON";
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

    /// <summary>How a node sizes itself along one axis (IRDimension.mode).</summary>
    public static class IRDimensionMode
    {
        public const string Fixed = "FIXED";
        public const string HugContent = "HUG_CONTENT";
        public const string FillContainer = "FILL_CONTAINER";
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
        public const string Tile = "TILE";
        public const string Stretch = "STRETCH";
    }

    public static class IRAssetType
    {
        public const string Png = "PNG";
        public const string Jpeg = "JPEG";
        public const string Svg = "SVG";
        public const string Webp = "WEBP";
        public const string Ktx2 = "KTX2";
        public const string Font = "FONT";
    }

    public static class IRConstraintValue
    {
        public const string Min = "MIN";
        public const string Center = "CENTER";
        public const string Max = "MAX";
        public const string Stretch = "STRETCH";
        public const string Scale = "SCALE";
    }

    public static class IRWindingRule
    {
        public const string NonZero = "NONZERO";
        public const string EvenOdd = "EVENODD";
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
        public string mode = IRDimensionMode.Fixed;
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
        /// <summary>False when the document omitted counterAxisSpacing (it is optional).</summary>
        public bool hasCounterAxisSpacing;
        public string layoutWrap = IRLayoutWrap.NoWrap;
        /// <summary>
        /// Offset from the parent's top-left corner, in pixels. Only applies
        /// when the parent's layout mode is NONE; see hasPosition.
        /// </summary>
        public IRVector2 position = new IRVector2();
        /// <summary>False when the document omitted position (it is optional).</summary>
        public bool hasPosition;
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
        /// <summary>False when the document omitted opacity (it is optional).</summary>
        public bool hasOpacity;
        /// <summary>False when the document omitted visible (it is optional).</summary>
        public bool hasVisible;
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
        /// <summary>False when the document omitted value (it is optional, e.g. for AUTO).</summary>
        public bool hasValue;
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
        /// <summary>The font's style name as authored, e.g. "Semi Bold Italic".</summary>
        public string fontStyle = "Regular";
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
    public class IRVectorPath
    {
        public string windingRule = IRWindingRule.NonZero;
        /// <summary>SVG path data, e.g. "M0 0L10 0L10 10Z".</summary>
        public string data = string.Empty;
    }

    [Serializable]
    public class IRVector
    {
        public string svgPath = string.Empty;
        public List<IRVectorPath> fillGeometry = new List<IRVectorPath>();
        public List<IRVectorPath> strokeGeometry = new List<IRVectorPath>();
    }

    [Serializable]
    public class IRImageRef
    {
        public string imageHash = string.Empty;
        public string url;
        public string bytes;
        public string scaleMode = IRScaleMode.Fill;
    }

    [Serializable]
    public class IRAsset
    {
        /// <summary>Lowercase hex SHA-256 of the asset's bytes; what imageHash fields refer to.</summary>
        public string hash = string.Empty;
        public string type = IRAssetType.Png;
        public string url;
        public string localPath;
        public float width;
        public float height;
        public bool hasWidth;
        public bool hasHeight;
        public string mimeType;
    }

    [Serializable]
    public class IRConstraints
    {
        public string horizontal = IRConstraintValue.Min;
        public string vertical = IRConstraintValue.Min;
    }

    // Design tokens are name -> value records on the wire. They are held as
    // lists of named entries here because Unity cannot serialize dictionaries.

    [Serializable]
    public class IRColorToken
    {
        public string name = string.Empty;
        public IRColor color = new IRColor(0, 0, 0, 1);
    }

    [Serializable]
    public class IRNumberToken
    {
        public string name = string.Empty;
        public float value;
    }

    [Serializable]
    public class IRTextStyleToken
    {
        public string name = string.Empty;
        public string fontFamily = "Arial";
        public int fontWeight = 400;
        public string fontStyle = "Regular";
        public float fontSize = 14f;
        public IRLineHeight lineHeight = new IRLineHeight();
        public IRLetterSpacing letterSpacing = new IRLetterSpacing();
        public string textCase = IRTextCase.Original;
        public string textDecoration = IRTextDecoration.None;
    }

    [Serializable]
    public class IRDesignTokens
    {
        public List<IRColorToken> colors = new List<IRColorToken>();
        public List<IRTextStyleToken> typography = new List<IRTextStyleToken>();
        public List<IRNumberToken> spacing = new List<IRNumberToken>();
        public List<IRNumberToken> radii = new List<IRNumberToken>();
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
        /// <summary>Set when the node was recognised as interactive (see IRNodeRole); null otherwise.</summary>
        public string role;
        /// <summary>True when the node hides children that fall outside it (Figma's "Clip content").</summary>
        public bool clipsContent;
        /// <summary>False when the document omitted clipsContent (it is optional; absent means false).</summary>
        public bool hasClipsContent;

        // Click actions and interaction states (IRNode.interactions, logic,
        // stateStyles). The Unity receiver does not act on them yet; they
        // are kept exactly as read (MiniJson values) so nothing is lost.
        /// <summary>The flat list of what a click does, as read; null when absent.</summary>
        public object interactions;
        /// <summary>The logic graph (events, actions, links), as read; null when absent.</summary>
        public object logic;
        /// <summary>Hovered, pressed and disabled styles, as read; null when absent.</summary>
        public object stateStyles;

        public IRConstraints constraints = new IRConstraints();
    }

    [Serializable]
    public class IRDocument
    {
        public string schemaVersion = "1.0.0";
        public string documentId = string.Empty;
        public string name = string.Empty;
        /// <summary>Epoch milliseconds of the last modification.</summary>
        public long lastModified;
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
        // FULL_SYNC
        public IRDocument document;
        // PATCH
        public string documentId;
        public long baseVersion;
        public List<JsonPatchOperation> patches;
        // ASSET
        public IRAsset asset;
        /// <summary>Base64 asset bytes, when a sender transports them inline. The daemon strips this and sets asset.localPath instead.</summary>
        public string dataBase64;
        // HELLO
        public string clientType;
        public string clientName;
        public string protocolVersion;
        // ACK
        public string messageId;
        public bool ok = true;
        public string error;

        // Fallback bag for anything not explicitly modeled above, keyed
        // by field name, holding parsed MiniJson values.
        public Dictionary<string, object> rawPayload;
    }
}
