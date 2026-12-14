/**
 * Daemon configuration loading and validation.
 * ------------------------------------------------------------------------
 * Resolution order (highest precedence last-wins, applied in this order):
 *   1. Hard-coded defaults.
 *   2. Environment variables (FIGMABRIDGE_PORT, FIGMABRIDGE_CACHE_DIR).
 *   3. CLI arguments (--port, --cache-dir, --webp, --no-webp).
 *
 * All numeric/boolean values are validated; invalid values throw a
 * descriptive ConfigError so the daemon fails fast on startup instead of
 * silently running with a broken configuration.
 */

import * as os from "os";
import * as path from "path";

export const DEFAULT_PORT = 4300;

export interface DaemonConfig {
  port: number;
  host: string;
  cacheDir: string;
  maxPayloadBytes: number;
  heartbeatIntervalMs: number;
  enableWebpConversion: boolean;
  webpQuality: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const MIN_PORT = 1024;
const MAX_PORT = 65535;

function defaultCacheDir(): string {
  return path.join(os.homedir(), ".figmabridge", "cache");
}

function defaultConfig(): DaemonConfig {
  return {
    port: DEFAULT_PORT,
    host: "127.0.0.1",
    cacheDir: defaultCacheDir(),
    maxPayloadBytes: 32 * 1024 * 1024,
    heartbeatIntervalMs: 10_000,
    enableWebpConversion: false,
    webpQuality: 85,
  };
}

function validatePort(port: number, source: string): number {
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new ConfigError(
      `Invalid port from ${source}: '${port}'. Must be an integer between ${MIN_PORT} and ${MAX_PORT}.`
    );
  }
  return port;
}

function parsePortValue(raw: string, source: string): number {
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) {
    throw new ConfigError(`Invalid port from ${source}: '${raw}' is not a number.`);
  }
  return validatePort(parsed, source);
}

/**
 * Applies environment variable overrides on top of `base`, returning a new
 * config object. Does not mutate `base`.
 */
function applyEnvOverrides(base: DaemonConfig, env: NodeJS.ProcessEnv): DaemonConfig {
  const config: DaemonConfig = { ...base };

  const envPort = env.FIGMABRIDGE_PORT;
  if (envPort !== undefined && envPort.trim() !== "") {
    config.port = parsePortValue(envPort.trim(), "FIGMABRIDGE_PORT env var");
  }

  const envCacheDir = env.FIGMABRIDGE_CACHE_DIR;
  if (envCacheDir !== undefined && envCacheDir.trim() !== "") {
    config.cacheDir = path.resolve(envCacheDir.trim());
  }

  return config;
}

/**
 * Applies CLI argument overrides on top of `base`, returning a new config
 * object. Does not mutate `base`. Supported flags:
 *   --port <number>          (also accepts --port=<number>)
 *   --cache-dir <path>       (also accepts --cache-dir=<path>)
 *   --webp                   re-encodes PNG/JPEG assets as WebP before forwarding
 *   --no-webp                disables WebP conversion (the default)
 */
function applyCliOverrides(base: DaemonConfig, argv: string[]): DaemonConfig {
  const config: DaemonConfig = { ...base };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--webp") {
      config.enableWebpConversion = true;
      continue;
    }
    if (arg === "--no-webp") {
      config.enableWebpConversion = false;
      continue;
    }

    if (arg === "--port") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new ConfigError("--port flag requires a value");
      }
      config.port = parsePortValue(value, "--port CLI flag");
      i++;
      continue;
    }
    if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      config.port = parsePortValue(value, "--port CLI flag");
      continue;
    }

    if (arg === "--cache-dir") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new ConfigError("--cache-dir flag requires a value");
      }
      config.cacheDir = path.resolve(value);
      i++;
      continue;
    }
    if (arg.startsWith("--cache-dir=")) {
      const value = arg.slice("--cache-dir=".length);
      if (value.trim() === "") {
        throw new ConfigError("--cache-dir flag requires a non-empty value");
      }
      config.cacheDir = path.resolve(value);
      continue;
    }
  }

  return config;
}

/**
 * Loads the full daemon configuration by layering defaults, environment
 * variables, and CLI arguments (in that precedence order). Throws
 * ConfigError if any provided override value is invalid.
 */
export function loadConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): DaemonConfig {
  let config = defaultConfig();
  config = applyEnvOverrides(config, env);
  config = applyCliOverrides(config, argv);

  // Final validation pass in case defaults were somehow tampered with.
  validatePort(config.port, "final config");
  if (config.maxPayloadBytes <= 0) {
    throw new ConfigError(`Invalid maxPayloadBytes: '${config.maxPayloadBytes}'. Must be positive.`);
  }
  if (config.heartbeatIntervalMs <= 0) {
    throw new ConfigError(`Invalid heartbeatIntervalMs: '${config.heartbeatIntervalMs}'. Must be positive.`);
  }
  if (config.webpQuality < 1 || config.webpQuality > 100) {
    throw new ConfigError(`Invalid webpQuality: '${config.webpQuality}'. Must be between 1 and 100.`);
  }
  if (!config.cacheDir || config.cacheDir.trim() === "") {
    throw new ConfigError("cacheDir must not be empty.");
  }

  return config;
}
