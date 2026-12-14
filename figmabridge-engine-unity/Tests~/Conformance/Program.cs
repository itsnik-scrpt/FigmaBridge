using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using FigmaBridge.IR;

namespace FigmaBridge.Conformance
{
    /// <summary>
    /// Conformance run for the Unity receiver's engine-independent code,
    /// against the same fixtures the TypeScript implementation is tested on.
    /// Exits non-zero if any check fails.
    /// </summary>
    public static class Program
    {
        private static int _passed;
        private static readonly List<string> Failures = new List<string>();

        public static int Main(string[] args)
        {
            string fixtures = args.Length > 0 ? args[0] : FindFixtures();
            Console.WriteLine("Fixtures: " + fixtures);

            foreach (string file in Files(fixtures, "valid"))
            {
                Check("valid/" + Path.GetFileName(file) + " is read without loss", () => ValidDocument(file));
            }
            foreach (string file in Files(fixtures, "patch"))
            {
                Check("patch/" + Path.GetFileName(file) + " produces `after`", () => PatchCase(file));
            }
            Check("a failing patch leaves the document untouched", FailedPatchIsAtomic);
            Check("copy from the root pointer", CopyFromRoot);
            Check("ASSET message from the daemon", AssetMessage);
            Check("PATCH message", PatchMessage);
            Check("ACK message", AckMessage);
            Check("FULL_SYNC message", () => FullSyncMessage(Path.Combine(fixtures, "valid", "rich.json")));
            Check("unknown enum values fall back with a warning instead of throwing", TolerantEnums);
            Check("a document without a root is rejected", MissingRoot);

            Console.WriteLine();
            Console.WriteLine(_passed + " passed, " + Failures.Count + " failed");
            foreach (string failure in Failures) Console.WriteLine("  FAILED " + failure);
            return Failures.Count == 0 ? 0 : 1;
        }

        // ------------------------------------------------------------------
        // Checks
        // ------------------------------------------------------------------

        private static void ValidDocument(string file)
        {
            UnityEngine.Debug.Messages.Clear();
            var original = (Dictionary<string, object>)MiniJson.Parse(File.ReadAllText(file));
            IRDocument parsed = IRDocumentParser.ParseDocument(original);

            // A valid document must parse cleanly: any warning means the
            // parser did not recognize something the canonical IR allows.
            if (UnityEngine.Debug.Messages.Count > 0)
            {
                throw new Exception("parser logged: " + string.Join(" | ", UnityEngine.Debug.Messages.Take(5)));
            }

            var differences = new List<string>();
            Compare(original, CanonicalWriter.Document(parsed), "", differences);
            if (differences.Count > 0)
            {
                throw new Exception(differences.Count + " field(s) differ after a parse/write roundtrip:\n      " +
                                    string.Join("\n      ", differences.Take(12)));
            }

            // The serializer the receiver uses for outgoing messages must
            // roundtrip through its own parser too.
            var reparsed = MiniJson.Parse(MiniJson.Serialize(original));
            Compare(original, reparsed, "", differences);
            if (differences.Count > 0)
            {
                throw new Exception("MiniJson serialize/parse roundtrip differs at " + differences[0]);
            }
        }

        private static void PatchCase(string file)
        {
            var fixture = (Dictionary<string, object>)MiniJson.Parse(File.ReadAllText(file));
            var before = (Dictionary<string, object>)fixture["before"];
            string beforeJson = MiniJson.Serialize(before);
            List<JsonPatchOperation> patch = IRDocumentParser.ParsePatchList((List<object>)fixture["patch"]);

            Dictionary<string, object> result = JsonPatch.Apply(patch, before);

            var differences = new List<string>();
            Compare(fixture["after"], result, "", differences);
            if (differences.Count > 0)
            {
                throw new Exception(differences.Count + " difference(s), first: " + differences[0]);
            }
            if (MiniJson.Serialize(before) != beforeJson)
            {
                throw new Exception("JsonPatch.Apply mutated its input document");
            }
        }

        private static void FailedPatchIsAtomic()
        {
            var doc = (Dictionary<string, object>)MiniJson.Parse("{\"a\":1,\"list\":[1,2]}");
            List<JsonPatchOperation> patch = IRDocumentParser.ParsePatchList((List<object>)MiniJson.Parse(
                "[{\"op\":\"replace\",\"path\":\"/a\",\"value\":2},{\"op\":\"remove\",\"path\":\"/list/9\"}]"));
            try
            {
                JsonPatch.Apply(patch, doc);
            }
            catch (JsonPatchException)
            {
                Expect(MiniJson.Serialize(doc), "{\"a\":1,\"list\":[1,2]}", "document after a failed patch");
                return;
            }
            throw new Exception("expected a JsonPatchException");
        }

        private static void CopyFromRoot()
        {
            var doc = (Dictionary<string, object>)MiniJson.Parse("{\"a\":1}");
            List<JsonPatchOperation> patch = IRDocumentParser.ParsePatchList((List<object>)MiniJson.Parse(
                "[{\"op\":\"copy\",\"from\":\"\",\"path\":\"/self\"}]"));
            Expect(MiniJson.Serialize(JsonPatch.Apply(patch, doc)), "{\"a\":1,\"self\":{\"a\":1}}", "result");
        }

        private static void AssetMessage()
        {
            string hash = new string('a', 64);
            BridgeMessage message = IRDocumentParser.ParseMessage(
                "{\"id\":\"m1\",\"timestamp\":1700000000000,\"type\":\"ASSET\",\"asset\":{\"hash\":\"" + hash +
                "\",\"type\":\"JPEG\",\"mimeType\":\"image/jpeg\",\"localPath\":\"/cache/objects/aa/x.jpg\",\"width\":64,\"height\":32}}");

            Expect(message.type, BridgeMessageType.Asset, "type");
            Expect(message.timestamp, 1700000000000L, "timestamp");
            Expect(message.asset != null, true, "asset present");
            Expect(message.asset.hash, hash, "asset.hash");
            Expect(message.asset.type, IRAssetType.Jpeg, "asset.type");
            Expect(message.asset.mimeType, "image/jpeg", "asset.mimeType");
            Expect(message.asset.localPath, "/cache/objects/aa/x.jpg", "asset.localPath");
            Expect(message.asset.width, 64f, "asset.width");
            Expect(message.dataBase64, null, "dataBase64 (the daemon strips it)");
        }

        private static void PatchMessage()
        {
            BridgeMessage message = IRDocumentParser.ParseMessage(
                "{\"id\":\"m2\",\"timestamp\":1,\"type\":\"PATCH\",\"documentId\":\"doc-1\",\"baseVersion\":7," +
                "\"patches\":[{\"op\":\"replace\",\"path\":\"/name\",\"value\":\"x\"},{\"op\":\"move\",\"from\":\"/a\",\"path\":\"/b\"}]}");

            Expect(message.documentId, "doc-1", "documentId");
            Expect(message.baseVersion, 7L, "baseVersion");
            Expect(message.patches.Count, 2, "patches.Count");
            Expect(message.patches[0].op, "replace", "patches[0].op");
            Expect(message.patches[0].value as string, "x", "patches[0].value");
            Expect(message.patches[1].from, "/a", "patches[1].from");
        }

        private static void AckMessage()
        {
            BridgeMessage message = IRDocumentParser.ParseMessage(
                "{\"id\":\"m3\",\"timestamp\":1,\"type\":\"ACK\",\"messageId\":\"hello-1\",\"ok\":false,\"error\":\"nope\"}");

            Expect(message.messageId, "hello-1", "messageId");
            Expect(message.ok, false, "ok");
            Expect(message.error, "nope", "error");
        }

        private static void FullSyncMessage(string documentFile)
        {
            string json = "{\"id\":\"m4\",\"timestamp\":1,\"type\":\"FULL_SYNC\",\"document\":" + File.ReadAllText(documentFile) + "}";
            BridgeMessage message = IRDocumentParser.ParseMessage(json);

            Expect(message.type, BridgeMessageType.FullSync, "type");
            Expect(message.document.documentId, "doc-rich", "document.documentId");
            Expect(message.document.schemaVersion, "1.0.0", "document.schemaVersion");
            Expect(message.document.root.children.Count, 6, "root.children.Count");
            Expect(message.document.assets.Count, 3, "assets.Count");
        }

        private static void TolerantEnums()
        {
            UnityEngine.Debug.Messages.Clear();
            string json = File.ReadAllText(Path.Combine(FindFixtures(), "valid", "minimal.json"))
                .Replace("\"FRAME\"", "\"HOLOGRAM\"");
            IRDocument doc = IRDocumentParser.Parse(json);

            Expect(doc.root.type, IRNodeType.Unknown, "root.type");
            Expect(UnityEngine.Debug.Messages.Count > 0, true, "a warning was logged");
        }

        private static void MissingRoot()
        {
            try
            {
                IRDocumentParser.Parse("{\"schemaVersion\":\"1.0.0\",\"documentId\":\"d\",\"name\":\"n\"}");
            }
            catch (IRParseException)
            {
                return;
            }
            throw new Exception("expected an IRParseException");
        }

        // ------------------------------------------------------------------
        // Helpers
        // ------------------------------------------------------------------

        private static void Check(string name, Action body)
        {
            try
            {
                body();
                _passed++;
                Console.WriteLine("  ok    " + name);
            }
            catch (Exception ex)
            {
                Failures.Add(name + ": " + ex.Message);
                Console.WriteLine("  FAIL  " + name + "\n      " + ex.Message);
            }
        }

        private static void Expect<T>(T actual, T expected, string what)
        {
            if (!EqualityComparer<T>.Default.Equals(actual, expected))
            {
                throw new Exception(what + ": expected <" + expected + "> but was <" + actual + ">");
            }
        }

        /// <summary>
        /// Deep comparison of two MiniJson values. Numbers are compared with
        /// a small relative tolerance because the Unity model stores floats.
        /// </summary>
        private static void Compare(object expected, object actual, string path, List<string> differences)
        {
            string at = path.Length == 0 ? "(root)" : path;

            if (expected is Dictionary<string, object> expectedDict)
            {
                if (!(actual is Dictionary<string, object> actualDict))
                {
                    differences.Add(at + ": expected an object, got " + Describe(actual));
                    return;
                }
                foreach (KeyValuePair<string, object> entry in expectedDict)
                {
                    if (!actualDict.TryGetValue(entry.Key, out object actualValue))
                    {
                        differences.Add(path + "/" + entry.Key + ": missing");
                        continue;
                    }
                    Compare(entry.Value, actualValue, path + "/" + entry.Key, differences);
                }
                foreach (string key in actualDict.Keys)
                {
                    if (!expectedDict.ContainsKey(key))
                    {
                        differences.Add(path + "/" + key + ": unexpected (" + Describe(actualDict[key]) + ")");
                    }
                }
                return;
            }

            if (expected is List<object> expectedList)
            {
                if (!(actual is List<object> actualList))
                {
                    differences.Add(at + ": expected an array, got " + Describe(actual));
                    return;
                }
                if (expectedList.Count != actualList.Count)
                {
                    differences.Add(at + ": expected " + expectedList.Count + " items, got " + actualList.Count);
                    return;
                }
                for (int i = 0; i < expectedList.Count; i++)
                {
                    Compare(expectedList[i], actualList[i], path + "/" + i, differences);
                }
                return;
            }

            if (expected is double expectedNumber)
            {
                if (!(actual is double actualNumber) ||
                    Math.Abs(expectedNumber - actualNumber) > 1e-4 * Math.Max(1.0, Math.Abs(expectedNumber)))
                {
                    differences.Add(at + ": expected " + Describe(expected) + ", got " + Describe(actual));
                }
                return;
            }

            if (!Equals(expected, actual))
            {
                differences.Add(at + ": expected " + Describe(expected) + ", got " + Describe(actual));
            }
        }

        private static string Describe(object value)
        {
            if (value == null) return "null";
            if (value is string s) return "\"" + s + "\"";
            if (value is double d) return d.ToString("R", CultureInfo.InvariantCulture);
            if (value is bool b) return b ? "true" : "false";
            if (value is Dictionary<string, object>) return "an object";
            if (value is List<object>) return "an array";
            return value.ToString();
        }

        private static IEnumerable<string> Files(string fixtures, string directory)
        {
            string[] files = Directory.GetFiles(Path.Combine(fixtures, directory), "*.json");
            Array.Sort(files, StringComparer.Ordinal);
            if (files.Length == 0)
            {
                throw new Exception("no fixtures found in " + Path.Combine(fixtures, directory));
            }
            return files;
        }

        /// <summary>Walks up from the working directory to the repository's fixtures folder.</summary>
        private static string FindFixtures()
        {
            var dir = new DirectoryInfo(Directory.GetCurrentDirectory());
            while (dir != null)
            {
                string candidate = Path.Combine(dir.FullName, "fixtures");
                if (Directory.Exists(Path.Combine(candidate, "valid")))
                {
                    return candidate;
                }
                dir = dir.Parent;
            }
            throw new Exception("could not find the repository's fixtures directory; pass its path as the first argument");
        }
    }
}
