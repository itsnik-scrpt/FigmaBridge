/**
 * Small structured logger for figmabridge-daemon.
 * ------------------------------------------------------------------------
 * - Levels: debug, info, warn, error.
 * - ISO timestamps on every entry.
 * - Human-readable output by default; set FIGMABRIDGE_LOG=json for
 *   newline-delimited JSON output (useful for log aggregation).
 * - Writes to stdout (stderr is intentionally avoided so ordering with
 *   stdout-based tooling stays consistent; severity is encoded in the
 *   entry itself).
 * - Maintains an in-memory ring buffer of the last 200 entries, retrievable
 *   via getRecentLogs() for runtime diagnostics (e.g. a future /debug
 *   endpoint or CLI inspection command).
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: string;
  fields?: Record<string, unknown>;
}

const RING_BUFFER_SIZE = 200;

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function isJsonMode(): boolean {
  return process.env.FIGMABRIDGE_LOG === "json";
}

function currentMinLevel(): LogLevel {
  const raw = (process.env.FIGMABRIDGE_LOG_LEVEL || "").toLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "debug";
}

/**
 * Structured logger. A single shared instance (`logger`) is exported for
 * convenience, but the class is also exported so tests or alternate
 * entry points can construct isolated instances with their own ring
 * buffers.
 */
export class Logger {
  private readonly ringBuffer: LogEntry[] = [];
  private readonly namePrefix?: string;

  constructor(namePrefix?: string) {
    this.namePrefix = namePrefix;
  }

  child(namePrefix: string): Logger {
    const combined = this.namePrefix ? `${this.namePrefix}:${namePrefix}` : namePrefix;
    return new Logger(combined);
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.log("debug", message, fields);
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.log("info", message, fields);
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.log("warn", message, fields);
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.log("error", message, fields);
  }

  /** Returns a shallow copy of the last 200 (or fewer) log entries recorded. */
  getRecentLogs(): LogEntry[] {
    return this.ringBuffer.slice();
  }

  private log(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[currentMinLevel()]) {
      return;
    }

    const entry: LogEntry = {
      level,
      message: this.namePrefix ? `[${this.namePrefix}] ${message}` : message,
      timestamp: new Date().toISOString(),
      ...(fields ? { fields } : {}),
    };

    this.ringBuffer.push(entry);
    if (this.ringBuffer.length > RING_BUFFER_SIZE) {
      this.ringBuffer.shift();
    }

    if (isJsonMode()) {
      process.stdout.write(`${JSON.stringify(entry)}\n`);
    } else {
      const fieldsStr = fields && Object.keys(fields).length > 0 ? ` ${safeStringify(fields)}` : "";
      process.stdout.write(
        `${entry.timestamp} ${level.toUpperCase().padEnd(5)} ${entry.message}${fieldsStr}\n`
      );
    }
  }
}

function safeStringify(fields: Record<string, unknown>): string {
  try {
    return JSON.stringify(fields);
  } catch {
    return "[unserializable fields]";
  }
}

/** Shared, process-wide default logger instance. */
export const logger = new Logger();
