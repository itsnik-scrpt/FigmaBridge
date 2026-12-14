import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";

import { ConfigError, DEFAULT_PORT, loadConfig } from "../src/config";

describe("loadConfig", () => {
  it("returns localhost-only defaults", () => {
    expect(loadConfig([], {})).toEqual({
      port: 4300,
      host: "127.0.0.1",
      cacheDir: path.join(os.homedir(), ".figmabridge", "cache"),
      maxPayloadBytes: 32 * 1024 * 1024,
      heartbeatIntervalMs: 10_000,
      enableWebpConversion: false,
      webpQuality: 85,
    });
    expect(DEFAULT_PORT).toBe(4300);
  });

  it("applies environment overrides, trimming whitespace and ignoring blanks", () => {
    const config = loadConfig([], { FIGMABRIDGE_PORT: " 5000 ", FIGMABRIDGE_CACHE_DIR: " /tmp/fb-cache " });
    expect(config.port).toBe(5000);
    expect(config.cacheDir).toBe(path.resolve("/tmp/fb-cache"));

    const blank = loadConfig([], { FIGMABRIDGE_PORT: "  ", FIGMABRIDGE_CACHE_DIR: "" });
    expect(blank.port).toBe(4300);
    expect(blank.cacheDir).toBe(path.join(os.homedir(), ".figmabridge", "cache"));
  });

  it.each([
    [["--port", "5001"]],
    [["--port=5001"]],
  ])("accepts %j", (argv) => {
    expect(loadConfig(argv, {}).port).toBe(5001);
  });

  it.each([
    [["--cache-dir", "relative/cache"]],
    [["--cache-dir=relative/cache"]],
  ])("resolves %j to an absolute path", (argv) => {
    expect(loadConfig(argv, {}).cacheDir).toBe(path.resolve("relative/cache"));
  });

  it("leaves WebP conversion off unless --webp is given; the last flag wins", () => {
    expect(loadConfig([], {}).enableWebpConversion).toBe(false);
    expect(loadConfig(["--webp"], {}).enableWebpConversion).toBe(true);
    expect(loadConfig(["--webp", "--no-webp"], {}).enableWebpConversion).toBe(false);
    expect(loadConfig(["--no-webp", "--webp"], {}).enableWebpConversion).toBe(true);
  });

  it("lets CLI flags win over environment variables", () => {
    const config = loadConfig(["--port", "6000", "--cache-dir", "/cli"], {
      FIGMABRIDGE_PORT: "5000",
      FIGMABRIDGE_CACHE_DIR: "/env",
    });
    expect(config.port).toBe(6000);
    expect(config.cacheDir).toBe(path.resolve("/cli"));
  });

  it("ignores unknown flags", () => {
    expect(loadConfig(["--verbose", "extra"], {})).toEqual(loadConfig([], {}));
  });

  it.each([
    ["a non-numeric port flag", ["--port", "abc"], {}, /'abc' is not a number/],
    ["a privileged port", ["--port", "80"], {}, /Must be an integer between 1024 and 65535/],
    ["a port above 65535", ["--port=70000"], {}, /Must be an integer between 1024 and 65535/],
    ["a fractional port", ["--port", "4300.5"], {}, /Must be an integer/],
    ["a port flag without a value", ["--port"], {}, /--port flag requires a value/],
    ["a cache-dir flag without a value", ["--cache-dir"], {}, /--cache-dir flag requires a value/],
    ["an empty --cache-dir=", ["--cache-dir="], {}, /requires a non-empty value/],
    ["an invalid port env var", [], { FIGMABRIDGE_PORT: "nope" }, /FIGMABRIDGE_PORT env var/],
    ["an out-of-range port env var", [], { FIGMABRIDGE_PORT: "1" }, /FIGMABRIDGE_PORT env var/],
  ])("rejects %s with ConfigError", (_name, argv, env, message) => {
    expect(() => loadConfig(argv, env)).toThrow(ConfigError);
    expect(() => loadConfig(argv, env)).toThrow(message);
  });

  it("does not mutate the argv or env it is given", () => {
    const argv = Object.freeze(["--port", "5002"]) as unknown as string[];
    const env = Object.freeze({ FIGMABRIDGE_PORT: "5000" });
    expect(loadConfig(argv, env).port).toBe(5002);
  });
});
