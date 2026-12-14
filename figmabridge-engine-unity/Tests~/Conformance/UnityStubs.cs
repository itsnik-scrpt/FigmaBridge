// Minimal stand-ins for the UnityEngine types used by Runtime/IR, so those
// files can be compiled and run by the plain .NET SDK.

using System;
using System.Collections.Generic;

namespace UnityEngine
{
    public static class Debug
    {
        /// <summary>Warnings and errors the code under test logged, for assertions.</summary>
        public static readonly List<string> Messages = new List<string>();

        public static void Log(object message) { }
        public static void LogWarning(object message) { Messages.Add("warning: " + message); }
        public static void LogError(object message) { Messages.Add("error: " + message); }
    }

    public struct Color
    {
        public float r, g, b, a;

        public Color(float r, float g, float b, float a)
        {
            this.r = r;
            this.g = g;
            this.b = b;
            this.a = a;
        }
    }
}
