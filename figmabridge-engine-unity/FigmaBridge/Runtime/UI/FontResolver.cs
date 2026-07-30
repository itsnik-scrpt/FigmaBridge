using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UIElements;

namespace FigmaBridge.UI
{
    /// <summary>
    /// Resolves a Figma `fontFamily` string to a Unity <see cref="Font"/> for
    /// use with UI Toolkit's <c>style.unityFontDefinition</c>. Resolution
    /// order:
    ///   1. Resources.Load&lt;Font&gt;("Fonts/&lt;family&gt;") (exact name)
    ///   2. Same, with all whitespace stripped from the family name
    ///   3. The font assigned on the active PanelSettings (if one was
    ///      registered via <see cref="SetPanelSettingsFallbackFont"/>)
    ///   4. A dynamically created OS font, trying the family name itself,
    ///      then "Arial", "Helvetica", "Segoe UI"
    ///   5. Unity's built-in legacy runtime font as an absolute last resort.
    /// Results are cached per family name. Missing families only log a
    /// warning once.
    /// </summary>
    public static class FontResolver
    {
        private static readonly Dictionary<string, Font> _cache = new Dictionary<string, Font>(StringComparer.OrdinalIgnoreCase);
        private static readonly HashSet<string> _warned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private static Font _panelSettingsFallback;
        private static Font _builtInFallback;

        /// <summary>
        /// Allows host code (e.g. the bootstrap that creates the root
        /// UIDocument/PanelSettings) to register a project-wide fallback
        /// font sourced from PanelSettings, used before falling back to OS
        /// dynamic fonts.
        /// </summary>
        public static void SetPanelSettingsFallbackFont(Font font)
        {
            _panelSettingsFallback = font;
        }

        /// <summary>
        /// Resolves a Font instance for the given family name, applying the
        /// full fallback chain. Never returns null.
        /// </summary>
        public static Font Resolve(string fontFamily)
        {
            string key = string.IsNullOrEmpty(fontFamily) ? "Arial" : fontFamily;

            if (_cache.TryGetValue(key, out Font cached) && cached != null)
            {
                return cached;
            }

            Font resolved = ResolveUncached(key);
            _cache[key] = resolved;
            return resolved;
        }

        /// <summary>
        /// Applies the resolved font for <paramref name="fontFamily"/> onto
        /// the given UI Toolkit style via unityFontDefinition.
        /// </summary>
        public static void Apply(IStyle style, string fontFamily)
        {
            if (style == null)
            {
                return;
            }

            Font font = Resolve(fontFamily);
            style.unityFontDefinition = FontDefinition.FromFont(font);
        }

        private static Font ResolveUncached(string fontFamily)
        {
            // 1. Exact resource name.
            Font font = SafeResourcesLoad("Fonts/" + fontFamily);
            if (font != null)
            {
                return font;
            }

            // 2. Whitespace-stripped variant.
            string stripped = StripWhitespace(fontFamily);
            if (!string.Equals(stripped, fontFamily, StringComparison.Ordinal))
            {
                font = SafeResourcesLoad("Fonts/" + stripped);
                if (font != null)
                {
                    return font;
                }
            }

            // 3. PanelSettings-provided fallback.
            if (_panelSettingsFallback != null)
            {
                WarnOnce(fontFamily, "not found as a Resources font; using PanelSettings fallback font");
                return _panelSettingsFallback;
            }

            // 4. OS dynamic font attempts: family itself, then common fallbacks.
            string[] osCandidates = { fontFamily, "Arial", "Helvetica", "Segoe UI" };
            foreach (string candidate in osCandidates)
            {
                Font dynFont = SafeCreateDynamicFontFromOsFont(candidate);
                if (dynFont != null)
                {
                    WarnOnce(fontFamily, "resolved via OS dynamic font '" + candidate + "' (no Resources/Fonts/" + fontFamily + " asset was found)");
                    return dynFont;
                }
            }

            // 5. Absolute last resort: Unity's built-in legacy runtime font.
            WarnOnce(fontFamily, "could not be resolved via Resources or OS dynamic fonts; using built-in fallback font");
            return GetBuiltInFallback();
        }

        private static Font SafeResourcesLoad(string resourcePath)
        {
            try
            {
                return Resources.Load<Font>(resourcePath);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Exception loading font resource '" + resourcePath + "': " + ex.Message);
                return null;
            }
        }

        private static Font SafeCreateDynamicFontFromOsFont(string osFontName)
        {
            if (string.IsNullOrEmpty(osFontName))
            {
                return null;
            }

            try
            {
#if UNITY_2018_3_OR_NEWER
                Font font = Font.CreateDynamicFontFromOSFont(osFontName, 16);
                return font;
#else
                return null;
#endif
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Exception creating dynamic OS font '" + osFontName + "': " + ex.Message);
                return null;
            }
        }

        private static Font GetBuiltInFallback()
        {
            if (_builtInFallback != null)
            {
                return _builtInFallback;
            }

            try
            {
                _builtInFallback = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Could not load built-in LegacyRuntime.ttf font: " + ex.Message);
            }

            if (_builtInFallback == null)
            {
                try
                {
                    _builtInFallback = Font.CreateDynamicFontFromOSFont("Arial", 16);
                }
                catch (Exception ex)
                {
                    Debug.LogWarning("[FigmaBridge] Could not create final fallback dynamic font: " + ex.Message);
                }
            }

            if (_builtInFallback == null)
            {
                // Extremely last resort: an empty Font object. UI Toolkit
                // will still lay out text using default metrics rather than
                // throwing, so the UI does not crash.
                _builtInFallback = new Font("FigmaBridgeEmptyFallback");
            }

            return _builtInFallback;
        }

        private static string StripWhitespace(string s)
        {
            if (string.IsNullOrEmpty(s))
            {
                return s;
            }

            var chars = new List<char>(s.Length);
            foreach (char c in s)
            {
                if (!char.IsWhiteSpace(c))
                {
                    chars.Add(c);
                }
            }
            return new string(chars.ToArray());
        }

        private static void WarnOnce(string family, string message)
        {
            if (_warned.Contains(family))
            {
                return;
            }
            _warned.Add(family);
            Debug.LogWarning("[FigmaBridge] Font family '" + family + "' " + message);
        }
    }
}
