using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace FigmaBridge.Assets
{
    /// <summary>
    /// Central hash-keyed texture cache used by the UI Toolkit renderer.
    /// Loads persisted assets from disk on demand, receives freshly written
    /// assets pushed by <see cref="FigmaBridge.Net.FigmaBridgeReceiver"/>,
    /// dedupes by content hash, and provides a placeholder texture for
    /// missing or corrupt images so the UI never breaks rendering.
    /// </summary>
    public sealed class AssetRegistry
    {
        private static AssetRegistry _instance;

        /// <summary>
        /// Lazily-created singleton. Safe to access from the main thread only
        /// (Texture2D creation and file IO happen here).
        /// </summary>
        public static AssetRegistry Instance
        {
            get
            {
                if (_instance == null)
                {
                    _instance = new AssetRegistry();
                }
                return _instance;
            }
        }

        private const string AssetsSubfolder = "FigmaBridge/Assets";

        private readonly Dictionary<string, Texture2D> _cache = new Dictionary<string, Texture2D>(StringComparer.Ordinal);
        private readonly HashSet<string> _pending = new HashSet<string>(StringComparer.Ordinal);
        private Texture2D _placeholder;

        /// <summary>Raised on the main thread whenever a texture becomes available (or a placeholder is substituted).</summary>
        public event Action<string, Texture2D> OnAssetReady;

        private AssetRegistry()
        {
        }

        /// <summary>
        /// Returns the cached texture for the given content hash, loading it
        /// from disk on first access if necessary. Returns a 1x1 transparent
        /// placeholder texture (never null) if the asset is missing, corrupt,
        /// or not yet received; a warning is logged the first time this
        /// happens for a given hash.
        /// </summary>
        public Texture2D GetTexture(string hash)
        {
            if (string.IsNullOrEmpty(hash))
            {
                return GetPlaceholder();
            }

            if (_cache.TryGetValue(hash, out Texture2D cached) && cached != null)
            {
                return cached;
            }

            Texture2D loaded = TryLoadFromDisk(hash);
            if (loaded != null)
            {
                _cache[hash] = loaded;
                return loaded;
            }

            if (_pending.Add(hash))
            {
                Debug.LogWarning("[FigmaBridge] Asset '" + hash + "' not yet available; using placeholder texture");
            }

            return GetPlaceholder();
        }

        /// <summary>
        /// Called by the receiver (on the main thread) right after an ASSET
        /// message has been written to disk. Decodes the bytes into a
        /// Texture2D, caches it by hash, and notifies listeners.
        /// </summary>
        public void NotifyAssetWritten(string hash, string filePath, byte[] bytes)
        {
            if (string.IsNullOrEmpty(hash))
            {
                Debug.LogWarning("[FigmaBridge] NotifyAssetWritten called with empty hash");
                return;
            }

            Texture2D tex = DecodeTexture(bytes, hash);
            _cache[hash] = tex;
            _pending.Remove(hash);
            OnAssetReady?.Invoke(hash, tex);
        }

        /// <summary>
        /// Explicitly registers an already-decoded texture under a hash,
        /// useful for editor tooling or tests.
        /// </summary>
        public void Register(string hash, Texture2D texture)
        {
            if (string.IsNullOrEmpty(hash) || texture == null)
            {
                return;
            }
            _cache[hash] = texture;
            _pending.Remove(hash);
            OnAssetReady?.Invoke(hash, texture);
        }

        public bool TryPeek(string hash, out Texture2D texture)
        {
            return _cache.TryGetValue(hash, out texture) && texture != null;
        }

        public void Clear()
        {
            foreach (var kvp in _cache)
            {
                if (kvp.Value != null && kvp.Value != _placeholder)
                {
                    UnityEngine.Object.Destroy(kvp.Value);
                }
            }
            _cache.Clear();
            _pending.Clear();
        }

        private Texture2D TryLoadFromDisk(string hash)
        {
            string dir;
            try
            {
                dir = Path.Combine(Application.persistentDataPath, AssetsSubfolder);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Could not resolve persistent data path: " + ex.Message);
                return null;
            }

            if (!Directory.Exists(dir))
            {
                return null;
            }

            string[] candidates;
            try
            {
                candidates = Directory.GetFiles(dir, hash + ".*");
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Failed to enumerate asset directory: " + ex.Message);
                return null;
            }

            if (candidates.Length == 0)
            {
                return null;
            }

            try
            {
                byte[] bytes = File.ReadAllBytes(candidates[0]);
                return DecodeTexture(bytes, hash);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Failed to read cached asset '" + hash + "' from disk: " + ex.Message);
                return null;
            }
        }

        private Texture2D DecodeTexture(byte[] bytes, string hash)
        {
            if (bytes == null || bytes.Length == 0)
            {
                Debug.LogWarning("[FigmaBridge] Asset '" + hash + "' had empty byte payload; using placeholder texture");
                return GetPlaceholder();
            }

            try
            {
                var tex = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                tex.name = "FigmaBridgeAsset_" + hash;
                bool ok = tex.LoadImage(bytes, false);
                if (!ok)
                {
                    Debug.LogWarning("[FigmaBridge] Asset '" + hash + "' could not be decoded (corrupt image data); using placeholder texture");
                    UnityEngine.Object.Destroy(tex);
                    return GetPlaceholder();
                }
                tex.wrapMode = TextureWrapMode.Clamp;
                return tex;
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Exception decoding asset '" + hash + "': " + ex.Message + "; using placeholder texture");
                return GetPlaceholder();
            }
        }

        private Texture2D GetPlaceholder()
        {
            if (_placeholder == null)
            {
                _placeholder = new Texture2D(1, 1, TextureFormat.RGBA32, false)
                {
                    name = "FigmaBridgePlaceholder"
                };
                _placeholder.SetPixel(0, 0, new Color(0, 0, 0, 0));
                _placeholder.Apply(false, false);
            }
            return _placeholder;
        }
    }
}
