using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEngine;

namespace FigmaBridge.IR
{
    /// <summary>
    /// Thrown when JSON text cannot be parsed or an IR document is malformed
    /// beyond tolerable recovery. Carries the character offset for diagnostics.
    /// </summary>
    public class IRParseException : Exception
    {
        public int Position { get; }

        public IRParseException(string message, int position) : base(FormatMessage(message, position))
        {
            Position = position;
        }

        public IRParseException(string message, int position, Exception inner)
            : base(FormatMessage(message, position), inner)
        {
            Position = position;
        }

        private static string FormatMessage(string message, int position)
        {
            return string.Format(CultureInfo.InvariantCulture, "{0} (at position {1})", message, position);
        }
    }

    /// <summary>
    /// A minimal but complete recursive-descent JSON parser and serializer.
    /// Parses into plain CLR object graphs: Dictionary&lt;string,object&gt;,
    /// List&lt;object&gt;, string, double, bool, or null. This is intentionally
    /// independent from UnityEngine.JsonUtility because JsonUtility cannot
    /// represent polymorphic / dictionary-shaped documents such as JSON Patch
    /// values or heterogeneous IR payloads.
    /// </summary>
    public static class MiniJson
    {
        public static object Parse(string json)
        {
            if (json == null)
            {
                throw new IRParseException("Input JSON string was null", 0);
            }

            var parser = new Parser(json);
            object result = parser.ParseValue();
            parser.SkipWhitespace();
            if (!parser.AtEnd)
            {
                throw new IRParseException("Unexpected trailing content after JSON value", parser.Position);
            }

            return result;
        }

        public static string Serialize(object value)
        {
            var sb = new StringBuilder();
            SerializeValue(value, sb);
            return sb.ToString();
        }

        private static void SerializeValue(object value, StringBuilder sb)
        {
            if (value == null)
            {
                sb.Append("null");
                return;
            }

            if (value is bool b)
            {
                sb.Append(b ? "true" : "false");
                return;
            }

            if (value is string s)
            {
                SerializeString(s, sb);
                return;
            }

            if (value is double || value is float || value is int || value is long ||
                value is short || value is byte || value is uint || value is ulong)
            {
                double d = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                SerializeNumber(d, sb);
                return;
            }

            if (value is IDictionary<string, object> dict)
            {
                sb.Append('{');
                bool first = true;
                foreach (var kvp in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    SerializeString(kvp.Key, sb);
                    sb.Append(':');
                    SerializeValue(kvp.Value, sb);
                }
                sb.Append('}');
                return;
            }

            if (value is System.Collections.IEnumerable enumerable)
            {
                sb.Append('[');
                bool first = true;
                foreach (var item in enumerable)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    SerializeValue(item, sb);
                }
                sb.Append(']');
                return;
            }

            // Fallback: treat as string representation.
            SerializeString(value.ToString(), sb);
        }

        private static void SerializeNumber(double d, StringBuilder sb)
        {
            if (double.IsNaN(d) || double.IsInfinity(d))
            {
                sb.Append('0');
                return;
            }

            if (Math.Abs(d % 1) < double.Epsilon && Math.Abs(d) < 1e15)
            {
                sb.Append(((long)d).ToString(CultureInfo.InvariantCulture));
            }
            else
            {
                sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
            }
        }

        private static void SerializeString(string s, StringBuilder sb)
        {
            sb.Append('"');
            if (s != null)
            {
                foreach (char c in s)
                {
                    switch (c)
                    {
                        case '"': sb.Append("\\\""); break;
                        case '\\': sb.Append("\\\\"); break;
                        case '\b': sb.Append("\\b"); break;
                        case '\f': sb.Append("\\f"); break;
                        case '\n': sb.Append("\\n"); break;
                        case '\r': sb.Append("\\r"); break;
                        case '\t': sb.Append("\\t"); break;
                        default:
                            if (c < ' ')
                            {
                                sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                            }
                            else
                            {
                                sb.Append(c);
                            }
                            break;
                    }
                }
            }
            sb.Append('"');
        }

        private sealed class Parser
        {
            private readonly string _text;
            private int _pos;

            public Parser(string text)
            {
                _text = text;
                _pos = 0;
            }

            public int Position => _pos;
            public bool AtEnd => _pos >= _text.Length;

            private char Current
            {
                get
                {
                    if (_pos >= _text.Length)
                    {
                        throw new IRParseException("Unexpected end of JSON input", _pos);
                    }
                    return _text[_pos];
                }
            }

            public void SkipWhitespace()
            {
                while (_pos < _text.Length)
                {
                    char c = _text[_pos];
                    if (c == ' ' || c == '\t' || c == '\n' || c == '\r')
                    {
                        _pos++;
                    }
                    else
                    {
                        break;
                    }
                }
            }

            public object ParseValue()
            {
                SkipWhitespace();
                if (AtEnd)
                {
                    throw new IRParseException("Unexpected end of JSON input while expecting a value", _pos);
                }

                char c = Current;
                switch (c)
                {
                    case '{':
                        return ParseObject();
                    case '[':
                        return ParseArray();
                    case '"':
                        return ParseString();
                    case 't':
                    case 'f':
                        return ParseBool();
                    case 'n':
                        return ParseNull();
                    default:
                        if (c == '-' || (c >= '0' && c <= '9'))
                        {
                            return ParseNumber();
                        }
                        throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Unexpected character '{0}'", c), _pos);
                }
            }

            private Dictionary<string, object> ParseObject()
            {
                var result = new Dictionary<string, object>();
                Expect('{');
                SkipWhitespace();
                if (!AtEnd && Current == '}')
                {
                    _pos++;
                    return result;
                }

                while (true)
                {
                    SkipWhitespace();
                    if (AtEnd || Current != '"')
                    {
                        throw new IRParseException("Expected string key in object", _pos);
                    }

                    string key = ParseString();
                    SkipWhitespace();
                    Expect(':');
                    object value = ParseValue();
                    result[key] = value;

                    SkipWhitespace();
                    if (AtEnd)
                    {
                        throw new IRParseException("Unterminated object", _pos);
                    }

                    if (Current == ',')
                    {
                        _pos++;
                        continue;
                    }

                    if (Current == '}')
                    {
                        _pos++;
                        break;
                    }

                    throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Expected ',' or '}}' in object but found '{0}'", Current), _pos);
                }

                return result;
            }

            private List<object> ParseArray()
            {
                var result = new List<object>();
                Expect('[');
                SkipWhitespace();
                if (!AtEnd && Current == ']')
                {
                    _pos++;
                    return result;
                }

                while (true)
                {
                    object value = ParseValue();
                    result.Add(value);

                    SkipWhitespace();
                    if (AtEnd)
                    {
                        throw new IRParseException("Unterminated array", _pos);
                    }

                    if (Current == ',')
                    {
                        _pos++;
                        continue;
                    }

                    if (Current == ']')
                    {
                        _pos++;
                        break;
                    }

                    throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Expected ',' or ']' in array but found '{0}'", Current), _pos);
                }

                return result;
            }

            private string ParseString()
            {
                Expect('"');
                var sb = new StringBuilder();
                while (true)
                {
                    if (AtEnd)
                    {
                        throw new IRParseException("Unterminated string literal", _pos);
                    }

                    char c = _text[_pos];
                    if (c == '"')
                    {
                        _pos++;
                        break;
                    }

                    if (c == '\\')
                    {
                        _pos++;
                        if (AtEnd)
                        {
                            throw new IRParseException("Unterminated escape sequence in string", _pos);
                        }

                        char esc = _text[_pos];
                        switch (esc)
                        {
                            case '"': sb.Append('"'); _pos++; break;
                            case '\\': sb.Append('\\'); _pos++; break;
                            case '/': sb.Append('/'); _pos++; break;
                            case 'b': sb.Append('\b'); _pos++; break;
                            case 'f': sb.Append('\f'); _pos++; break;
                            case 'n': sb.Append('\n'); _pos++; break;
                            case 'r': sb.Append('\r'); _pos++; break;
                            case 't': sb.Append('\t'); _pos++; break;
                            case 'u':
                                _pos++;
                                if (_pos + 4 > _text.Length)
                                {
                                    throw new IRParseException("Truncated \\u escape sequence", _pos);
                                }
                                string hex = _text.Substring(_pos, 4);
                                if (!ushort.TryParse(hex, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out ushort code))
                                {
                                    throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Invalid \\u escape sequence '{0}'", hex), _pos);
                                }
                                sb.Append((char)code);
                                _pos += 4;
                                break;
                            default:
                                throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Invalid escape character '\\{0}'", esc), _pos);
                        }
                    }
                    else if (c < ' ')
                    {
                        throw new IRParseException("Invalid unescaped control character in string", _pos);
                    }
                    else
                    {
                        sb.Append(c);
                        _pos++;
                    }
                }

                return sb.ToString();
            }

            private double ParseNumber()
            {
                int start = _pos;

                if (!AtEnd && Current == '-')
                {
                    _pos++;
                }

                if (AtEnd || !IsDigit(Current))
                {
                    throw new IRParseException("Invalid number literal", start);
                }

                if (Current == '0')
                {
                    _pos++;
                }
                else
                {
                    while (!AtEnd && IsDigit(Current))
                    {
                        _pos++;
                    }
                }

                if (!AtEnd && Current == '.')
                {
                    _pos++;
                    if (AtEnd || !IsDigit(Current))
                    {
                        throw new IRParseException("Invalid number literal: expected digit after decimal point", _pos);
                    }
                    while (!AtEnd && IsDigit(Current))
                    {
                        _pos++;
                    }
                }

                if (!AtEnd && (Current == 'e' || Current == 'E'))
                {
                    _pos++;
                    if (!AtEnd && (Current == '+' || Current == '-'))
                    {
                        _pos++;
                    }
                    if (AtEnd || !IsDigit(Current))
                    {
                        throw new IRParseException("Invalid number literal: expected digit in exponent", _pos);
                    }
                    while (!AtEnd && IsDigit(Current))
                    {
                        _pos++;
                    }
                }

                string numText = _text.Substring(start, _pos - start);
                if (!double.TryParse(numText, NumberStyles.Float, CultureInfo.InvariantCulture, out double result))
                {
                    throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Could not parse numeric literal '{0}'", numText), start);
                }

                return result;
            }

            private bool ParseBool()
            {
                if (Match("true"))
                {
                    return true;
                }
                if (Match("false"))
                {
                    return false;
                }
                throw new IRParseException("Invalid literal, expected 'true' or 'false'", _pos);
            }

            private object ParseNull()
            {
                if (Match("null"))
                {
                    return null;
                }
                throw new IRParseException("Invalid literal, expected 'null'", _pos);
            }

            private bool Match(string literal)
            {
                if (_pos + literal.Length > _text.Length)
                {
                    return false;
                }

                for (int i = 0; i < literal.Length; i++)
                {
                    if (_text[_pos + i] != literal[i])
                    {
                        return false;
                    }
                }

                _pos += literal.Length;
                return true;
            }

            private void Expect(char c)
            {
                if (AtEnd || Current != c)
                {
                    throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Expected '{0}'", c), _pos);
                }
                _pos++;
            }

            private static bool IsDigit(char c)
            {
                return c >= '0' && c <= '9';
            }
        }
    }

    /// <summary>
    /// Maps the MiniJson object graph (Dictionary/List/primitives) produced by
    /// <see cref="MiniJson"/> onto the strongly typed IR POCOs. Tolerant of
    /// missing optional fields (defaults are used) and unknown enum values
    /// (falls back to a safe default and logs a warning) but throws
    /// <see cref="IRParseException"/> for structurally malformed input
    /// (e.g. a node with no "id", or a document with no "root").
    /// </summary>
    public static class IRDocumentParser
    {
        public static IRDocument Parse(string json)
        {
            object root;
            try
            {
                root = MiniJson.Parse(json);
            }
            catch (IRParseException)
            {
                throw;
            }
            catch (Exception ex)
            {
                throw new IRParseException("Unexpected failure while tokenizing JSON: " + ex.Message, 0, ex);
            }

            if (!(root is Dictionary<string, object> obj))
            {
                throw new IRParseException("Root JSON value must be an object for an IRDocument", 0);
            }

            return ParseDocument(obj);
        }

        public static IRDocument ParseDocument(Dictionary<string, object> obj)
        {
            var doc = new IRDocument
            {
                schemaVersion = GetString(obj, "schemaVersion", "1.0.0"),
                documentId = GetString(obj, "documentId", string.Empty),
                name = GetString(obj, "name", string.Empty),
                lastModified = GetLong(obj, "lastModified", 0L)
            };

            if (obj.TryGetValue("root", out object rootObj) && rootObj is Dictionary<string, object> rootDict)
            {
                doc.root = ParseNode(rootDict);
            }
            else
            {
                throw new IRParseException("IRDocument is missing required 'root' node", 0);
            }

            doc.tokens = ParseTokens(GetDict(obj, "tokens"));
            doc.assets = ParseAssetList(GetList(obj, "assets"));

            return doc;
        }

        public static BridgeMessage ParseMessage(string json)
        {
            object parsed;
            try
            {
                parsed = MiniJson.Parse(json);
            }
            catch (IRParseException)
            {
                throw;
            }
            catch (Exception ex)
            {
                throw new IRParseException("Unexpected failure while tokenizing bridge message: " + ex.Message, 0, ex);
            }

            if (!(parsed is Dictionary<string, object> obj))
            {
                throw new IRParseException("Bridge message root must be a JSON object", 0);
            }

            var msg = new BridgeMessage
            {
                id = GetString(obj, "id", Guid.NewGuid().ToString("N")),
                timestamp = GetLong(obj, "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),
                type = GetString(obj, "type", BridgeMessageType.Ping)
            };

            bool validType = msg.type == BridgeMessageType.FullSync ||
                              msg.type == BridgeMessageType.Patch ||
                              msg.type == BridgeMessageType.Asset ||
                              msg.type == BridgeMessageType.Hello ||
                              msg.type == BridgeMessageType.Ack ||
                              msg.type == BridgeMessageType.Ping ||
                              msg.type == BridgeMessageType.Pong;

            if (!validType)
            {
                Debug.LogWarning(string.Format("[FigmaBridge] Unknown bridge message type '{0}', falling back to PING", msg.type));
                msg.type = BridgeMessageType.Ping;
            }

            if (obj.TryGetValue("document", out object docObj) && docObj is Dictionary<string, object> docDict)
            {
                msg.document = ParseDocument(docDict);
            }

            if (obj.TryGetValue("patches", out object patchesObj) && patchesObj is List<object> patchesList)
            {
                msg.patches = ParsePatchList(patchesList);
            }

            msg.documentId = GetString(obj, "documentId", null);
            msg.baseVersion = GetLong(obj, "baseVersion", 0L);

            var assetDict = GetDict(obj, "asset");
            if (assetDict != null)
            {
                msg.asset = ParseAsset(assetDict);
            }
            msg.dataBase64 = GetString(obj, "dataBase64", null);

            msg.clientType = GetString(obj, "clientType", null);
            msg.clientName = GetString(obj, "clientName", null);
            msg.protocolVersion = GetString(obj, "protocolVersion", null);

            msg.messageId = GetString(obj, "messageId", null);
            msg.ok = GetBool(obj, "ok", true);
            msg.error = GetString(obj, "error", null);

            msg.rawPayload = obj;

            return msg;
        }

        public static List<JsonPatchOperation> ParsePatchList(List<object> list)
        {
            var result = new List<JsonPatchOperation>();
            if (list == null)
            {
                return result;
            }

            foreach (object item in list)
            {
                if (item is Dictionary<string, object> d)
                {
                    result.Add(ParsePatchOperation(d));
                }
                else
                {
                    Debug.LogWarning("[FigmaBridge] Skipping non-object entry in JSON Patch array");
                }
            }

            return result;
        }

        private static JsonPatchOperation ParsePatchOperation(Dictionary<string, object> d)
        {
            string op = GetString(d, "op", null);
            if (op != JsonPatchOp.Add && op != JsonPatchOp.Remove && op != JsonPatchOp.Replace &&
                op != JsonPatchOp.Move && op != JsonPatchOp.Copy && op != JsonPatchOp.Test)
            {
                throw new IRParseException(string.Format(CultureInfo.InvariantCulture, "Invalid JSON Patch operation '{0}'", op), 0);
            }

            string path = GetString(d, "path", null);
            if (path == null)
            {
                throw new IRParseException("JSON Patch operation missing required 'path'", 0);
            }

            var patch = new JsonPatchOperation
            {
                op = op,
                path = path,
                from = GetString(d, "from", null)
            };

            if (d.TryGetValue("value", out object v))
            {
                patch.value = v;
            }

            return patch;
        }

        private static IRNode ParseNode(Dictionary<string, object> d)
        {
            string id = GetString(d, "id", null);
            if (string.IsNullOrEmpty(id))
            {
                throw new IRParseException("IRNode is missing required 'id' field", 0);
            }

            var node = new IRNode
            {
                id = id,
                name = GetString(d, "name", id),
                visible = GetBool(d, "visible", true),
                locked = GetBool(d, "locked", false),
                opacity = GetFloat(d, "opacity", 1f),
                componentKey = GetString(d, "componentKey", null),
                clipsContent = GetBool(d, "clipsContent", false),
                hasClipsContent = d.ContainsKey("clipsContent")
            };

            // An unrecognised role is dropped: the node is still drawn as an
            // ordinary frame, which is what receivers without that role do.
            string role = GetString(d, "role", null);
            if (role != null)
            {
                node.role = ParseEnum(role, new[] { IRNodeRole.Button }, null, "IRNode.role");
            }

            // Not acted on by the Unity receiver yet; kept as read.
            object passthrough;
            if (d.TryGetValue("interactions", out passthrough) && passthrough is List<object>) node.interactions = passthrough;
            if (d.TryGetValue("logic", out passthrough) && passthrough is Dictionary<string, object>) node.logic = passthrough;
            if (d.TryGetValue("stateStyles", out passthrough) && passthrough is Dictionary<string, object>) node.stateStyles = passthrough;

            node.type = ParseNodeType(GetString(d, "type", IRNodeType.Frame));

            var childrenList = GetList(d, "children");
            if (childrenList != null)
            {
                foreach (object c in childrenList)
                {
                    if (c is Dictionary<string, object> cd)
                    {
                        node.children.Add(ParseNode(cd));
                    }
                    else
                    {
                        Debug.LogWarning(string.Format("[FigmaBridge] Skipping non-object child on node '{0}'", id));
                    }
                }
            }

            node.layout = ParseLayout(GetDict(d, "layout"));
            node.style = ParseStyle(GetDict(d, "style"));

            var textDict = GetDict(d, "text");
            if (textDict != null)
            {
                node.text = ParseText(textDict);
            }

            var vectorDict = GetDict(d, "vector");
            if (vectorDict != null)
            {
                node.vector = ParseVector(vectorDict);
            }

            var imageDict = GetDict(d, "image");
            if (imageDict != null)
            {
                node.image = ParseImageRef(imageDict);
            }

            // variantProperties is a name -> value record on the wire.
            var variantDict = GetDict(d, "variantProperties");
            if (variantDict != null)
            {
                foreach (KeyValuePair<string, object> entry in variantDict)
                {
                    node.variantProperties.Add(new IRVariantProperty
                    {
                        key = entry.Key,
                        value = entry.Value as string ?? string.Empty
                    });
                }
            }

            node.constraints = ParseConstraints(GetDict(d, "constraints"));

            return node;
        }

        private static string ParseNodeType(string raw)
        {
            switch (raw)
            {
                case IRNodeType.Frame:
                case IRNodeType.Group:
                case IRNodeType.Text:
                case IRNodeType.Vector:
                case IRNodeType.Rectangle:
                case IRNodeType.Image:
                case IRNodeType.Component:
                case IRNodeType.Instance:
                    return raw;
                default:
                    Debug.LogWarning(string.Format("[FigmaBridge] Unknown IRNode type '{0}', falling back to UNKNOWN", raw));
                    return IRNodeType.Unknown;
            }
        }

        private static IRLayout ParseLayout(Dictionary<string, object> d)
        {
            var layout = new IRLayout();
            if (d == null)
            {
                return layout;
            }

            layout.mode = ParseEnum(GetString(d, "mode", IRLayoutMode.None),
                new[] { IRLayoutMode.None, IRLayoutMode.Horizontal, IRLayoutMode.Vertical },
                IRLayoutMode.None, "IRLayout.mode");

            layout.primaryAxisAlign = ParseEnum(GetString(d, "primaryAxisAlign", IRAxisAlign.Start),
                new[] { IRAxisAlign.Start, IRAxisAlign.Center, IRAxisAlign.End, IRAxisAlign.SpaceBetween },
                IRAxisAlign.Start, "IRLayout.primaryAxisAlign");

            layout.counterAxisAlign = ParseEnum(GetString(d, "counterAxisAlign", IRAxisAlign.Start),
                new[] { IRAxisAlign.Start, IRAxisAlign.Center, IRAxisAlign.End, IRAxisAlign.Stretch },
                IRAxisAlign.Start, "IRLayout.counterAxisAlign");

            layout.primaryAxisSizing = ParseEnum(GetString(d, "primaryAxisSizing", IRAxisSizing.HugContent),
                new[] { IRAxisSizing.Fixed, IRAxisSizing.HugContent, IRAxisSizing.FillContainer },
                IRAxisSizing.HugContent, "IRLayout.primaryAxisSizing");

            layout.counterAxisSizing = ParseEnum(GetString(d, "counterAxisSizing", IRAxisSizing.HugContent),
                new[] { IRAxisSizing.Fixed, IRAxisSizing.HugContent, IRAxisSizing.FillContainer },
                IRAxisSizing.HugContent, "IRLayout.counterAxisSizing");

            layout.width = ParseDimension(GetDict(d, "width"));
            layout.height = ParseDimension(GetDict(d, "height"));

            var paddingDict = GetDict(d, "padding");
            if (paddingDict != null)
            {
                layout.padding = new IRPadding
                {
                    top = GetFloat(paddingDict, "top", 0f),
                    right = GetFloat(paddingDict, "right", 0f),
                    bottom = GetFloat(paddingDict, "bottom", 0f),
                    left = GetFloat(paddingDict, "left", 0f)
                };
            }

            layout.itemSpacing = GetFloat(d, "itemSpacing", 0f);
            layout.hasCounterAxisSpacing = d.ContainsKey("counterAxisSpacing");
            layout.counterAxisSpacing = GetFloat(d, "counterAxisSpacing", layout.itemSpacing);

            layout.layoutWrap = ParseEnum(GetString(d, "layoutWrap", IRLayoutWrap.NoWrap),
                new[] { IRLayoutWrap.NoWrap, IRLayoutWrap.Wrap },
                IRLayoutWrap.NoWrap, "IRLayout.layoutWrap");

            var positionDict = GetDict(d, "position");
            if (positionDict != null)
            {
                layout.hasPosition = true;
                layout.position = new IRVector2
                {
                    x = GetFloat(positionDict, "x", 0f),
                    y = GetFloat(positionDict, "y", 0f)
                };
            }

            return layout;
        }

        private static IRDimension ParseDimension(Dictionary<string, object> d)
        {
            var dim = new IRDimension();
            if (d == null)
            {
                return dim;
            }

            dim.mode = ParseEnum(GetString(d, "mode", IRDimensionMode.Fixed),
                new[] { IRDimensionMode.Fixed, IRDimensionMode.HugContent, IRDimensionMode.FillContainer },
                IRDimensionMode.Fixed, "IRDimension.mode");
            dim.value = GetFloat(d, "value", 0f);
            return dim;
        }

        private static IRStyle ParseStyle(Dictionary<string, object> d)
        {
            var style = new IRStyle();
            if (d == null)
            {
                return style;
            }

            var fillsList = GetList(d, "fills");
            if (fillsList != null)
            {
                foreach (object f in fillsList)
                {
                    if (f is Dictionary<string, object> fd)
                    {
                        style.fills.Add(ParsePaint(fd));
                    }
                }
            }

            var strokesList = GetList(d, "strokes");
            if (strokesList != null)
            {
                foreach (object s in strokesList)
                {
                    if (s is Dictionary<string, object> sd)
                    {
                        style.strokes.Add(ParsePaint(sd));
                    }
                }
            }

            style.strokeWeight = GetFloat(d, "strokeWeight", 0f);
            style.strokeAlign = ParseEnum(GetString(d, "strokeAlign", IRStrokeAlign.Inside),
                new[] { IRStrokeAlign.Inside, IRStrokeAlign.Outside, IRStrokeAlign.Center },
                IRStrokeAlign.Inside, "IRStyle.strokeAlign");

            // cornerRadius: may be a plain number or a per-corner object.
            if (d.TryGetValue("cornerRadius", out object crObj))
            {
                if (crObj is double crNum)
                {
                    style.uniformCornerRadius = (float)crNum;
                    style.perCornerRadius = null;
                }
                else if (crObj is Dictionary<string, object> crDict)
                {
                    style.perCornerRadius = new IRCornerRadius
                    {
                        topLeft = GetFloat(crDict, "topLeft", 0f),
                        topRight = GetFloat(crDict, "topRight", 0f),
                        bottomRight = GetFloat(crDict, "bottomRight", 0f),
                        bottomLeft = GetFloat(crDict, "bottomLeft", 0f)
                    };
                }
            }

            var effectsList = GetList(d, "effects");
            if (effectsList != null)
            {
                foreach (object e in effectsList)
                {
                    if (e is Dictionary<string, object> ed)
                    {
                        style.effects.Add(ParseEffect(ed));
                    }
                }
            }

            style.blendMode = GetString(d, "blendMode", IRBlendMode.Normal);
            style.opacity = GetFloat(d, "opacity", 1f);

            return style;
        }

        private static IRPaint ParsePaint(Dictionary<string, object> d)
        {
            var paint = new IRPaint
            {
                type = ParseEnum(GetString(d, "type", IRPaintType.Solid),
                    new[] { IRPaintType.Solid, IRPaintType.GradientLinear, IRPaintType.GradientRadial, IRPaintType.Image },
                    IRPaintType.Solid, "IRPaint.type"),
                imageHash = GetString(d, "imageHash", null),
                scaleMode = ParseEnum(GetString(d, "scaleMode", IRScaleMode.Fill),
                    new[] { IRScaleMode.Fill, IRScaleMode.Fit, IRScaleMode.Tile, IRScaleMode.Stretch },
                    IRScaleMode.Fill, "IRPaint.scaleMode"),
                opacity = GetFloat(d, "opacity", 1f),
                visible = GetBool(d, "visible", true),
                hasOpacity = d.ContainsKey("opacity"),
                hasVisible = d.ContainsKey("visible")
            };

            var colorDict = GetDict(d, "color");
            if (colorDict != null)
            {
                paint.color = ParseColor(colorDict);
            }

            var stopsList = GetList(d, "gradientStops");
            if (stopsList != null)
            {
                foreach (object s in stopsList)
                {
                    if (s is Dictionary<string, object> sd)
                    {
                        paint.gradientStops.Add(new IRGradientStop
                        {
                            position = GetFloat(sd, "position", 0f),
                            color = ParseColor(GetDict(sd, "color")) ?? new IRColor(0, 0, 0, 1)
                        });
                    }
                }
            }

            var transformList = GetList(d, "gradientTransform");
            if (transformList != null)
            {
                paint.gradientTransform = new float[transformList.Count];
                for (int i = 0; i < transformList.Count; i++)
                {
                    paint.gradientTransform[i] = ToFloat(transformList[i]);
                }
            }

            return paint;
        }

        private static IRColor ParseColor(Dictionary<string, object> d)
        {
            if (d == null)
            {
                return null;
            }

            return new IRColor(
                GetFloat(d, "r", 0f),
                GetFloat(d, "g", 0f),
                GetFloat(d, "b", 0f),
                GetFloat(d, "a", 1f));
        }

        private static IREffect ParseEffect(Dictionary<string, object> d)
        {
            var effect = new IREffect
            {
                type = ParseEnum(GetString(d, "type", IREffectType.DropShadow),
                    new[] { IREffectType.DropShadow, IREffectType.InnerShadow, IREffectType.LayerBlur, IREffectType.BackgroundBlur },
                    IREffectType.DropShadow, "IREffect.type"),
                radius = GetFloat(d, "radius", 0f),
                spread = GetFloat(d, "spread", 0f),
                visible = GetBool(d, "visible", true)
            };

            var colorDict = GetDict(d, "color");
            if (colorDict != null)
            {
                effect.color = ParseColor(colorDict);
            }

            var offsetDict = GetDict(d, "offset");
            if (offsetDict != null)
            {
                effect.offset = new IRVector2
                {
                    x = GetFloat(offsetDict, "x", 0f),
                    y = GetFloat(offsetDict, "y", 0f)
                };
            }
            else
            {
                effect.offset = new IRVector2();
            }

            return effect;
        }

        private static IRText ParseText(Dictionary<string, object> d)
        {
            var text = new IRText
            {
                characters = GetString(d, "characters", string.Empty),
                fontFamily = GetString(d, "fontFamily", "Arial"),
                fontWeight = GetInt(d, "fontWeight", 400),
                fontStyle = GetString(d, "fontStyle", "Regular"),
                fontSize = GetFloat(d, "fontSize", 14f)
            };

            var lineHeightDict = GetDict(d, "lineHeight");
            if (lineHeightDict != null)
            {
                text.lineHeight = new IRLineHeight
                {
                    unit = ParseEnum(GetString(lineHeightDict, "unit", IRUnit.Auto),
                        new[] { IRUnit.Auto, IRUnit.Pixels, IRUnit.Percent },
                        IRUnit.Auto, "IRText.lineHeight.unit"),
                    value = GetFloat(lineHeightDict, "value", 0f),
                    hasValue = lineHeightDict.ContainsKey("value")
                };
            }

            var letterSpacingDict = GetDict(d, "letterSpacing");
            if (letterSpacingDict != null)
            {
                text.letterSpacing = new IRLetterSpacing
                {
                    unit = ParseEnum(GetString(letterSpacingDict, "unit", IRUnit.Pixels),
                        new[] { IRUnit.Pixels, IRUnit.Percent },
                        IRUnit.Pixels, "IRText.letterSpacing.unit"),
                    value = GetFloat(letterSpacingDict, "value", 0f)
                };
            }

            text.textAlignHorizontal = ParseEnum(GetString(d, "textAlignHorizontal", IRTextAlignHorizontal.Left),
                new[] { IRTextAlignHorizontal.Left, IRTextAlignHorizontal.Center, IRTextAlignHorizontal.Right, IRTextAlignHorizontal.Justified },
                IRTextAlignHorizontal.Left, "IRText.textAlignHorizontal");

            text.textAlignVertical = ParseEnum(GetString(d, "textAlignVertical", IRTextAlignVertical.Top),
                new[] { IRTextAlignVertical.Top, IRTextAlignVertical.Center, IRTextAlignVertical.Bottom },
                IRTextAlignVertical.Top, "IRText.textAlignVertical");

            text.textAutoResize = ParseEnum(GetString(d, "textAutoResize", IRTextAutoResize.None),
                new[] { IRTextAutoResize.None, IRTextAutoResize.WidthAndHeight, IRTextAutoResize.Height, IRTextAutoResize.Truncate },
                IRTextAutoResize.None, "IRText.textAutoResize");

            text.textDecoration = ParseEnum(GetString(d, "textDecoration", IRTextDecoration.None),
                new[] { IRTextDecoration.None, IRTextDecoration.Underline, IRTextDecoration.Strikethrough },
                IRTextDecoration.None, "IRText.textDecoration");

            text.textCase = ParseEnum(GetString(d, "textCase", IRTextCase.Original),
                new[] { IRTextCase.Original, IRTextCase.Upper, IRTextCase.Lower, IRTextCase.Title },
                IRTextCase.Original, "IRText.textCase");

            var fillsList = GetList(d, "fills");
            if (fillsList != null)
            {
                foreach (object f in fillsList)
                {
                    if (f is Dictionary<string, object> fd)
                    {
                        text.fills.Add(ParsePaint(fd));
                    }
                }
            }

            return text;
        }

        private static IRVector ParseVector(Dictionary<string, object> d)
        {
            return new IRVector
            {
                svgPath = GetString(d, "svgPath", string.Empty),
                fillGeometry = ParseVectorPaths(GetList(d, "fillGeometry")),
                strokeGeometry = ParseVectorPaths(GetList(d, "strokeGeometry"))
            };
        }

        private static List<IRVectorPath> ParseVectorPaths(List<object> list)
        {
            var result = new List<IRVectorPath>();
            if (list == null)
            {
                return result;
            }
            foreach (object item in list)
            {
                if (item is Dictionary<string, object> pd)
                {
                    result.Add(new IRVectorPath
                    {
                        windingRule = ParseEnum(GetString(pd, "windingRule", IRWindingRule.NonZero),
                            new[] { IRWindingRule.NonZero, IRWindingRule.EvenOdd },
                            IRWindingRule.NonZero, "IRVectorPath.windingRule"),
                        data = GetString(pd, "data", string.Empty)
                    });
                }
            }
            return result;
        }

        private static IRImageRef ParseImageRef(Dictionary<string, object> d)
        {
            return new IRImageRef
            {
                imageHash = GetString(d, "imageHash", string.Empty),
                url = GetString(d, "url", null),
                bytes = GetString(d, "bytes", null),
                scaleMode = ParseEnum(GetString(d, "scaleMode", IRScaleMode.Fill),
                    new[] { IRScaleMode.Fill, IRScaleMode.Fit, IRScaleMode.Tile, IRScaleMode.Stretch },
                    IRScaleMode.Fill, "IRImageRef.scaleMode")
            };
        }

        private static IRConstraints ParseConstraints(Dictionary<string, object> d)
        {
            var c = new IRConstraints();
            if (d == null)
            {
                return c;
            }

            string[] allowed =
            {
                IRConstraintValue.Min, IRConstraintValue.Center, IRConstraintValue.Max,
                IRConstraintValue.Stretch, IRConstraintValue.Scale
            };
            c.horizontal = ParseEnum(GetString(d, "horizontal", IRConstraintValue.Min), allowed,
                IRConstraintValue.Min, "IRConstraints.horizontal");
            c.vertical = ParseEnum(GetString(d, "vertical", IRConstraintValue.Min), allowed,
                IRConstraintValue.Min, "IRConstraints.vertical");
            return c;
        }

        private static IRDesignTokens ParseTokens(Dictionary<string, object> d)
        {
            var tokens = new IRDesignTokens();
            if (d == null)
            {
                return tokens;
            }

            var colors = GetDict(d, "colors");
            if (colors != null)
            {
                foreach (KeyValuePair<string, object> entry in colors)
                {
                    IRColor color = ParseColor(entry.Value as Dictionary<string, object>);
                    if (color != null)
                    {
                        tokens.colors.Add(new IRColorToken { name = entry.Key, color = color });
                    }
                }
            }

            var typography = GetDict(d, "typography");
            if (typography != null)
            {
                foreach (KeyValuePair<string, object> entry in typography)
                {
                    if (entry.Value is Dictionary<string, object> td)
                    {
                        tokens.typography.Add(ParseTextStyleToken(entry.Key, td));
                    }
                }
            }

            tokens.spacing = ParseNumberTokens(GetDict(d, "spacing"));
            tokens.radii = ParseNumberTokens(GetDict(d, "radii"));
            return tokens;
        }

        private static List<IRNumberToken> ParseNumberTokens(Dictionary<string, object> d)
        {
            var result = new List<IRNumberToken>();
            if (d == null)
            {
                return result;
            }
            foreach (KeyValuePair<string, object> entry in d)
            {
                if (entry.Value is double)
                {
                    result.Add(new IRNumberToken { name = entry.Key, value = ToFloat(entry.Value) });
                }
            }
            return result;
        }

        private static IRTextStyleToken ParseTextStyleToken(string name, Dictionary<string, object> d)
        {
            var token = new IRTextStyleToken
            {
                name = name,
                fontFamily = GetString(d, "fontFamily", "Arial"),
                fontWeight = GetInt(d, "fontWeight", 400),
                fontStyle = GetString(d, "fontStyle", "Regular"),
                fontSize = GetFloat(d, "fontSize", 14f),
                textCase = ParseEnum(GetString(d, "textCase", IRTextCase.Original),
                    new[] { IRTextCase.Original, IRTextCase.Upper, IRTextCase.Lower, IRTextCase.Title },
                    IRTextCase.Original, "IRTextStyleToken.textCase"),
                textDecoration = ParseEnum(GetString(d, "textDecoration", IRTextDecoration.None),
                    new[] { IRTextDecoration.None, IRTextDecoration.Underline, IRTextDecoration.Strikethrough },
                    IRTextDecoration.None, "IRTextStyleToken.textDecoration")
            };

            var lineHeightDict = GetDict(d, "lineHeight");
            if (lineHeightDict != null)
            {
                token.lineHeight = new IRLineHeight
                {
                    unit = ParseEnum(GetString(lineHeightDict, "unit", IRUnit.Auto),
                        new[] { IRUnit.Auto, IRUnit.Pixels, IRUnit.Percent },
                        IRUnit.Auto, "IRTextStyleToken.lineHeight.unit"),
                    value = GetFloat(lineHeightDict, "value", 0f),
                    hasValue = lineHeightDict.ContainsKey("value")
                };
            }

            var letterSpacingDict = GetDict(d, "letterSpacing");
            if (letterSpacingDict != null)
            {
                token.letterSpacing = new IRLetterSpacing
                {
                    unit = ParseEnum(GetString(letterSpacingDict, "unit", IRUnit.Pixels),
                        new[] { IRUnit.Pixels, IRUnit.Percent },
                        IRUnit.Pixels, "IRTextStyleToken.letterSpacing.unit"),
                    value = GetFloat(letterSpacingDict, "value", 0f)
                };
            }
            return token;
        }

        private static List<IRAsset> ParseAssetList(List<object> list)
        {
            var result = new List<IRAsset>();
            if (list == null)
            {
                return result;
            }
            foreach (object item in list)
            {
                if (item is Dictionary<string, object> d)
                {
                    result.Add(ParseAsset(d));
                }
            }
            return result;
        }

        public static IRAsset ParseAsset(Dictionary<string, object> d)
        {
            return new IRAsset
            {
                hash = GetString(d, "hash", string.Empty),
                type = ParseEnum(GetString(d, "type", IRAssetType.Png),
                    new[]
                    {
                        IRAssetType.Png, IRAssetType.Jpeg, IRAssetType.Svg,
                        IRAssetType.Webp, IRAssetType.Ktx2, IRAssetType.Font
                    },
                    IRAssetType.Png, "IRAsset.type"),
                url = GetString(d, "url", null),
                localPath = GetString(d, "localPath", null),
                width = GetFloat(d, "width", 0f),
                height = GetFloat(d, "height", 0f),
                hasWidth = d.ContainsKey("width"),
                hasHeight = d.ContainsKey("height"),
                mimeType = GetString(d, "mimeType", null)
            };
        }

        // ---------------- helpers ----------------

        private static string ParseEnum(string raw, string[] allowed, string fallback, string fieldName)
        {
            if (raw == null)
            {
                return fallback;
            }

            for (int i = 0; i < allowed.Length; i++)
            {
                if (allowed[i] == raw)
                {
                    return raw;
                }
            }

            Debug.LogWarning(string.Format(CultureInfo.InvariantCulture,
                "[FigmaBridge] Unknown enum value '{0}' for {1}, falling back to '{2}'", raw, fieldName, fallback));
            return fallback;
        }

        private static Dictionary<string, object> GetDict(Dictionary<string, object> d, string key)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is Dictionary<string, object> dict)
            {
                return dict;
            }
            return null;
        }

        private static List<object> GetList(Dictionary<string, object> d, string key)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is List<object> list)
            {
                return list;
            }
            return null;
        }

        private static string GetString(Dictionary<string, object> d, string key, string fallback)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is string s)
            {
                return s;
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> d, string key, bool fallback)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is bool b)
            {
                return b;
            }
            return fallback;
        }

        private static int GetInt(Dictionary<string, object> d, string key, int fallback)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is double num)
            {
                return (int)num;
            }
            return fallback;
        }

        private static long GetLong(Dictionary<string, object> d, string key, long fallback)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is double num)
            {
                return (long)num;
            }
            return fallback;
        }

        private static float GetFloat(Dictionary<string, object> d, string key, float fallback)
        {
            if (d != null && d.TryGetValue(key, out object v) && v is double num)
            {
                return (float)num;
            }
            return fallback;
        }

        private static float ToFloat(object v)
        {
            if (v is double num)
            {
                return (float)num;
            }
            return 0f;
        }
    }
}
