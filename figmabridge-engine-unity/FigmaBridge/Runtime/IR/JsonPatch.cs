using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEngine;

namespace FigmaBridge.IR
{
    /// <summary>
    /// Thrown when a JSON Patch (RFC 6902) operation cannot be applied,
    /// e.g. an invalid pointer, a "test" mismatch, or an out-of-range index.
    /// </summary>
    public class JsonPatchException : Exception
    {
        public JsonPatchException(string message) : base(message)
        {
        }
    }

    /// <summary>
    /// RFC 6902 JSON Patch applicator operating directly on the MiniJson
    /// object model (Dictionary&lt;string,object&gt; / List&lt;object&gt; / primitives).
    /// Supports add, remove, replace, move, copy, test, full JSON Pointer
    /// resolution (RFC 6901) including ~0/~1 unescaping and the "-" array
    /// append token.
    /// </summary>
    public static class JsonPatch
    {
        /// <summary>
        /// Applies a list of patch operations, in order, to the given root
        /// document object (must be a Dictionary&lt;string,object&gt; or
        /// List&lt;object&gt;). The root reference itself cannot be replaced by
        /// a patch (per RFC 6902, replacing "" would replace the whole
        /// document) — for that case a new root object is returned. Callers
        /// should always use the returned value as the new document root.
        ///
        /// The operation is atomic: the patch is applied to a deep copy, so
        /// <paramref name="doc"/> is never modified, and if any operation
        /// throws, the caller's document is exactly as it was.
        /// </summary>
        public static object Apply(List<JsonPatchOperation> operations, object doc)
        {
            if (operations == null)
            {
                throw new ArgumentNullException(nameof(operations));
            }

            object current = DeepClone(doc);
            foreach (JsonPatchOperation op in operations)
            {
                current = ApplyOne(op, current);
            }

            return current;
        }

        /// <summary>
        /// Convenience overload matching the common signature used by callers
        /// that operate specifically on a document rooted at an object.
        /// </summary>
        public static Dictionary<string, object> Apply(List<JsonPatchOperation> operations, Dictionary<string, object> doc)
        {
            object result = Apply(operations, (object)doc);
            if (result is Dictionary<string, object> dict)
            {
                return dict;
            }

            throw new JsonPatchException("Patch application replaced the document root with a non-object value; root must remain a JSON object.");
        }

        private static object ApplyOne(JsonPatchOperation op, object doc)
        {
            if (op == null)
            {
                throw new JsonPatchException("Encountered a null patch operation");
            }

            switch (op.op)
            {
                case JsonPatchOp.Add:
                    return Add(doc, ParsePointer(op.path), DeepClone(op.value));
                case JsonPatchOp.Remove:
                    return Remove(doc, ParsePointer(op.path));
                case JsonPatchOp.Replace:
                    return Replace(doc, ParsePointer(op.path), DeepClone(op.value));
                case JsonPatchOp.Move:
                    {
                        if (op.from == null)
                        {
                            throw new JsonPatchException("'move' operation requires a 'from' pointer");
                        }
                        List<string> fromTokens = ParsePointer(op.from);
                        object value = Get(doc, fromTokens);
                        object afterRemove = Remove(doc, fromTokens);
                        return Add(afterRemove, ParsePointer(op.path), DeepClone(value));
                    }
                case JsonPatchOp.Copy:
                    {
                        // An empty pointer is valid here: it copies the whole document.
                        if (op.from == null)
                        {
                            throw new JsonPatchException("'copy' operation requires a 'from' pointer");
                        }
                        object value = Get(doc, ParsePointer(op.from));
                        return Add(doc, ParsePointer(op.path), DeepClone(value));
                    }
                case JsonPatchOp.Test:
                    {
                        object actual = Get(doc, ParsePointer(op.path));
                        if (!DeepEquals(actual, op.value))
                        {
                            throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                                "'test' operation failed at path '{0}': value does not match expected", op.path));
                        }
                        return doc;
                    }
                default:
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture, "Unsupported patch operation '{0}'", op.op));
            }
        }

        // ------------------------------------------------------------
        // JSON Pointer (RFC 6901) parsing
        // ------------------------------------------------------------

        public static List<string> ParsePointer(string pointer)
        {
            if (pointer == null)
            {
                throw new JsonPatchException("Patch path cannot be null");
            }

            if (pointer.Length == 0)
            {
                return new List<string>();
            }

            if (pointer[0] != '/')
            {
                throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                    "Invalid JSON Pointer '{0}': must start with '/'", pointer));
            }

            string[] rawTokens = pointer.Substring(1).Split('/');
            var tokens = new List<string>(rawTokens.Length);
            foreach (string raw in rawTokens)
            {
                tokens.Add(UnescapeToken(raw));
            }

            return tokens;
        }

        private static string UnescapeToken(string token)
        {
            if (token.IndexOf('~') < 0)
            {
                return token;
            }

            var sb = new StringBuilder(token.Length);
            for (int i = 0; i < token.Length; i++)
            {
                char c = token[i];
                if (c == '~' && i + 1 < token.Length)
                {
                    char next = token[i + 1];
                    if (next == '0')
                    {
                        sb.Append('~');
                        i++;
                        continue;
                    }
                    if (next == '1')
                    {
                        sb.Append('/');
                        i++;
                        continue;
                    }
                }
                sb.Append(c);
            }

            return sb.ToString();
        }

        // ------------------------------------------------------------
        // Navigation helpers
        // ------------------------------------------------------------

        public static object Get(object doc, List<string> tokens)
        {
            object current = doc;
            for (int i = 0; i < tokens.Count; i++)
            {
                current = Step(current, tokens[i], i, tokens);
            }
            return current;
        }

        private static object Step(object current, string token, int index, List<string> allTokens)
        {
            if (current is Dictionary<string, object> dict)
            {
                if (!dict.TryGetValue(token, out object value))
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "Path '{0}' does not exist: object has no member '{1}'", PointerString(allTokens), token));
                }
                return value;
            }

            if (current is List<object> list)
            {
                int idx = ParseArrayIndex(token, list.Count, false);
                if (idx < 0 || idx >= list.Count)
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "Path '{0}' is out of bounds for array of length {1}", PointerString(allTokens), list.Count));
                }
                return list[idx];
            }

            throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                "Cannot navigate into scalar value at path '{0}'", PointerString(allTokens)));
        }

        private static int ParseArrayIndex(string token, int count, bool allowAppend)
        {
            if (token == "-")
            {
                if (allowAppend)
                {
                    return count;
                }
                throw new JsonPatchException("'-' array append token is not valid in this context");
            }

            if (token.Length == 0 || (token.Length > 1 && token[0] == '0'))
            {
                // RFC 6901 forbids leading zeros for indices other than "0" itself.
                throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture, "Invalid array index token '{0}'", token));
            }

            if (!int.TryParse(token, NumberStyles.None, CultureInfo.InvariantCulture, out int idx))
            {
                throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture, "Invalid array index token '{0}'", token));
            }

            return idx;
        }

        private static string PointerString(List<string> tokens)
        {
            var sb = new StringBuilder();
            foreach (string t in tokens)
            {
                sb.Append('/');
                sb.Append(t.Replace("~", "~0").Replace("/", "~1"));
            }
            return sb.Length == 0 ? "/" : sb.ToString();
        }

        // ------------------------------------------------------------
        // Mutating operations. Each returns the (possibly new) root object,
        // since replacing the document root ("" path) yields a brand new
        // value rather than mutating in place.
        // ------------------------------------------------------------

        private static object Add(object doc, List<string> tokens, object value)
        {
            if (tokens.Count == 0)
            {
                // Replacing the whole document.
                return DeepClone(value);
            }

            object parent = NavigateToParent(doc, tokens, out string lastToken);

            if (parent is Dictionary<string, object> dict)
            {
                dict[lastToken] = DeepClone(value);
                return doc;
            }

            if (parent is List<object> list)
            {
                int idx = ParseArrayIndex(lastToken, list.Count, true);
                if (idx < 0 || idx > list.Count)
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "'add' index {0} out of bounds for array of length {1}", idx, list.Count));
                }
                list.Insert(idx, DeepClone(value));
                return doc;
            }

            throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                "Cannot 'add' at path '{0}': parent is not an object or array", PointerString(tokens)));
        }

        private static object Remove(object doc, List<string> tokens)
        {
            if (tokens.Count == 0)
            {
                throw new JsonPatchException("Cannot 'remove' the entire document root");
            }

            object parent = NavigateToParent(doc, tokens, out string lastToken);

            if (parent is Dictionary<string, object> dict)
            {
                if (!dict.ContainsKey(lastToken))
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "Cannot 'remove': object has no member '{0}'", lastToken));
                }
                dict.Remove(lastToken);
                return doc;
            }

            if (parent is List<object> list)
            {
                int idx = ParseArrayIndex(lastToken, list.Count, false);
                if (idx < 0 || idx >= list.Count)
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "'remove' index {0} out of bounds for array of length {1}", idx, list.Count));
                }
                list.RemoveAt(idx);
                return doc;
            }

            throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                "Cannot 'remove' at path '{0}': parent is not an object or array", PointerString(tokens)));
        }

        private static object Replace(object doc, List<string> tokens, object value)
        {
            if (tokens.Count == 0)
            {
                return DeepClone(value);
            }

            object parent = NavigateToParent(doc, tokens, out string lastToken);

            if (parent is Dictionary<string, object> dict)
            {
                if (!dict.ContainsKey(lastToken))
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "Cannot 'replace': object has no member '{0}'", lastToken));
                }
                dict[lastToken] = DeepClone(value);
                return doc;
            }

            if (parent is List<object> list)
            {
                int idx = ParseArrayIndex(lastToken, list.Count, false);
                if (idx < 0 || idx >= list.Count)
                {
                    throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                        "'replace' index {0} out of bounds for array of length {1}", idx, list.Count));
                }
                list[idx] = DeepClone(value);
                return doc;
            }

            throw new JsonPatchException(string.Format(CultureInfo.InvariantCulture,
                "Cannot 'replace' at path '{0}': parent is not an object or array", PointerString(tokens)));
        }

        private static object NavigateToParent(object doc, List<string> tokens, out string lastToken)
        {
            lastToken = tokens[tokens.Count - 1];
            object current = doc;
            for (int i = 0; i < tokens.Count - 1; i++)
            {
                current = Step(current, tokens[i], i, tokens);
            }
            return current;
        }

        // ------------------------------------------------------------
        // Value helpers
        // ------------------------------------------------------------

        public static object DeepClone(object value)
        {
            if (value == null)
            {
                return null;
            }

            if (value is Dictionary<string, object> dict)
            {
                var clone = new Dictionary<string, object>(dict.Count);
                foreach (var kvp in dict)
                {
                    clone[kvp.Key] = DeepClone(kvp.Value);
                }
                return clone;
            }

            if (value is List<object> list)
            {
                var clone = new List<object>(list.Count);
                foreach (var item in list)
                {
                    clone.Add(DeepClone(item));
                }
                return clone;
            }

            // strings, doubles, bools are immutable value-ish types; safe to share.
            return value;
        }

        public static bool DeepEquals(object a, object b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }

            if (a is Dictionary<string, object> da && b is Dictionary<string, object> db)
            {
                if (da.Count != db.Count) return false;
                foreach (var kvp in da)
                {
                    if (!db.TryGetValue(kvp.Key, out object otherVal)) return false;
                    if (!DeepEquals(kvp.Value, otherVal)) return false;
                }
                return true;
            }

            if (a is List<object> la && b is List<object> lb)
            {
                if (la.Count != lb.Count) return false;
                for (int i = 0; i < la.Count; i++)
                {
                    if (!DeepEquals(la[i], lb[i])) return false;
                }
                return true;
            }

            if (a is double na && b is double nb)
            {
                return Math.Abs(na - nb) < 1e-9;
            }

            if (a is bool ba && b is bool bb)
            {
                return ba == bb;
            }

            if (a is string sa && b is string sb)
            {
                return string.Equals(sa, sb, StringComparison.Ordinal);
            }

            return Equals(a, b);
        }
    }
}
