/**
 * AssetCache: content-addressed (SHA-256) binary asset store for the
 * FigmaBridge daemon.
 * ------------------------------------------------------------------------
 * - Stores assets on disk under `<cacheDir>/objects/<hash[0:2]>/<hash>.<ext>`
 *   alongside a `.json` metadata sidecar.
 * - Maintains an in-memory index (hash -> AssetRecord) for fast lookups.
 * - Watches the cache directory with chokidar to keep the in-memory index
 *   in sync with out-of-band filesystem changes (e.g. manual cleanup).
 * - Provides best-effort PNG -> WebP conversion via a lazily-required
 *   `sharp` dependency; if sharp is not installed/loadable, conversion
 *   falls back to returning the original bytes with a warning log.
 * - Provides a download() helper with timeout, size cap, and retry with
 *   backoff, used when assets are referenced by URL rather than inline
 *   bytes.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as fsp from "fs/promises";
import * as path from "path";
import * as http from "http";
import * as https from "https";
import { EventEmitter } from "events";
import type { FSWatcher } from "chokidar";

import { Logger, logger as defaultLogger } from "./logger";

export interface AssetRecord {
  hash: string;
  type: string;
  mimeType: string;
  byteLength: number;
  filePath: string;
  createdAt: number;
  updatedAt: number;
}

interface AssetMetadataFile {
  hash: string;
  type: string;
  mimeType: string;
  byteLength: number;
  createdAt: number;
  updatedAt: number;
}

const DOWNLOAD_TIMEOUT_MS = 15_000;
const DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_MAX_RETRIES = 3;
const DOWNLOAD_RETRY_BASE_DELAY_MS = 300;

const EXT_BY_TYPE: Record<string, string> = {
  PNG: "png",
  JPEG: "jpg",
  SVG: "svg",
  WEBP: "webp",
  KTX2: "ktx2",
  FONT: "bin",
};

function extensionForType(type: string): string {
  return EXT_BY_TYPE[type] || "bin";
}

/** Lowercase hex SHA-256 digest of `data`. */
export function sha256Hex(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Content-addressed asset cache backed by the filesystem, with an
 * in-memory index kept warm by a chokidar filesystem watcher.
 *
 * Emits ("change", record) on add/update and ("remove", hash) on unlink,
 * plus ("error", err) for non-fatal watcher errors.
 */
export class AssetCache extends EventEmitter {
  private readonly cacheDir: string;
  private readonly objectsDir: string;
  private readonly index: Map<string, AssetRecord> = new Map();
  private readonly log: Logger;
  private watcher: FSWatcher | null = null;

  constructor(cacheDir: string, log: Logger = defaultLogger) {
    super();
    this.cacheDir = cacheDir;
    this.objectsDir = path.join(cacheDir, "objects");
    this.log = log.child("asset-cache");
  }

  /** Ensures cache directories exist and loads any pre-existing index from disk. */
  async init(): Promise<void> {
    await fsp.mkdir(this.objectsDir, { recursive: true });
    await this.rebuildIndexFromDisk();
    this.startWatching();
  }

  /** Stops the filesystem watcher, if running. Safe to call multiple times. */
  async close(): Promise<void> {
    if (this.watcher) {
      try {
        await this.watcher.close();
      } catch (err) {
        this.log.warn("error closing asset cache watcher", { error: String(err) });
      }
      this.watcher = null;
    }
  }

  /**
   * Throws unless `data`'s SHA-256 digest equals `hash` (data integrity
   * guard for bytes received from a plugin or downloaded from a URL).
   */
  verify(hash: string, data: Buffer): void {
    const actualHash = sha256Hex(data);
    if (actualHash !== hash) {
      throw new Error(
        `AssetCache.store: SHA-256 mismatch for asset (expected '${hash}', computed '${actualHash}')`
      );
    }
  }

  /**
   * Verifies `data`'s SHA-256 digest matches `hash`, then writes the asset
   * bytes and metadata sidecar to disk and updates the in-memory index.
   * Throws if the digest does not match.
   *
   * Pass `{ derived: true }` to store bytes that were produced *from* an
   * already-verified source (e.g. a WebP re-encode of a PNG): they are
   * filed under the source's hash, which stays the asset's identity, and
   * are not themselves hashed.
   */
  async store(
    hash: string,
    data: Buffer,
    type: string,
    options: { derived?: boolean } = {}
  ): Promise<AssetRecord> {
    if (!options.derived) {
      this.verify(hash, data);
    }

    const ext = extensionForType(type);
    const shardDir = path.join(this.objectsDir, hash.slice(0, 2));
    await fsp.mkdir(shardDir, { recursive: true });

    const filePath = path.join(shardDir, `${hash}.${ext}`);
    const metaPath = path.join(shardDir, `${hash}.json`);

    const now = Date.now();
    const existing = this.index.get(hash);
    const record: AssetRecord = {
      hash,
      type,
      mimeType: mimeTypeForType(type),
      byteLength: data.length,
      filePath,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    await fsp.writeFile(filePath, data);
    const meta: AssetMetadataFile = {
      hash: record.hash,
      type: record.type,
      mimeType: record.mimeType,
      byteLength: record.byteLength,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2));

    this.index.set(hash, record);
    this.emit("change", record);
    return record;
  }

  get(hash: string): AssetRecord | null {
    return this.index.get(hash) ?? null;
  }

  has(hash: string): boolean {
    return this.index.has(hash);
  }

  list(): AssetRecord[] {
    return Array.from(this.index.values());
  }

  /**
   * Downloads binary content from `url` with a 15s timeout, a 64MB size
   * cap, and up to 3 retries with exponential backoff. Returns the
   * downloaded bytes and content type. Throws if all retries fail or the
   * size cap is exceeded.
   */
  async download(url: string): Promise<Buffer> {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= DOWNLOAD_MAX_RETRIES; attempt++) {
      try {
        return await this.downloadOnce(url);
      } catch (err) {
        lastError = err as Error;
        this.log.warn("download attempt failed", {
          url,
          attempt,
          error: lastError.message,
        });
        if (attempt < DOWNLOAD_MAX_RETRIES) {
          await sleep(DOWNLOAD_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
        }
      }
    }
    throw new Error(
      `AssetCache.download: failed to download '${url}' after ${DOWNLOAD_MAX_RETRIES} attempts: ${lastError?.message}`
    );
  }

  private downloadOnce(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch (err) {
        reject(new Error(`AssetCache.download: invalid URL '${url}': ${(err as Error).message}`));
        return;
      }

      const client = parsed.protocol === "http:" ? http : https;
      const req = client.get(parsed, (res) => {
        const statusCode = res.statusCode ?? 0;
        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          reject(new Error(`AssetCache.download: HTTP ${statusCode} for '${url}'`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > DOWNLOAD_MAX_BYTES) {
            req.destroy(new Error(`AssetCache.download: response exceeded ${DOWNLOAD_MAX_BYTES} bytes`));
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          resolve(Buffer.concat(chunks));
        });

        res.on("error", (err) => reject(err));
      });

      req.setTimeout(DOWNLOAD_TIMEOUT_MS, () => {
        req.destroy(new Error(`AssetCache.download: timed out after ${DOWNLOAD_TIMEOUT_MS}ms for '${url}'`));
      });

      req.on("error", (err) => reject(err));
    });
  }

  /**
   * Attempts to convert `data` (assumed PNG or other sharp-supported
   * raster format) to WebP using the optional `sharp` dependency. If
   * `sharp` is not installed or fails to load, logs a warning and returns
   * the original bytes unchanged rather than throwing.
   */
  async convertToWebP(data: Buffer, quality = 85): Promise<Buffer> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sharpModule = require("sharp") as (input: Buffer) => {
        webp: (opts: { quality: number }) => { toBuffer: () => Promise<Buffer> };
      };
      const converted = await sharpModule(data).webp({ quality }).toBuffer();
      return converted;
    } catch (err) {
      this.log.warn("sharp unavailable or conversion failed; returning original bytes", {
        error: err instanceof Error ? err.message : String(err),
      });
      return data;
    }
  }

  /** Removes cache entries older than `maxAgeMs` (by updatedAt). Returns the count removed. */
  async prune(maxAgeMs: number): Promise<number> {
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;

    for (const record of this.list()) {
      if (record.updatedAt < cutoff) {
        try {
          await fsp.rm(record.filePath, { force: true });
          const metaPath = this.metaPathFor(record);
          await fsp.rm(metaPath, { force: true });
          this.index.delete(record.hash);
          this.emit("remove", record.hash);
          removed++;
        } catch (err) {
          this.log.warn("failed to prune asset", { hash: record.hash, error: String(err) });
        }
      }
    }

    return removed;
  }

  private metaPathFor(record: AssetRecord): string {
    const dir = path.dirname(record.filePath);
    return path.join(dir, `${record.hash}.json`);
  }

  private async rebuildIndexFromDisk(): Promise<void> {
    this.index.clear();
    let shardDirs: string[];
    try {
      shardDirs = await fsp.readdir(this.objectsDir);
    } catch (err) {
      this.log.warn("could not read objects dir during index rebuild", { error: String(err) });
      return;
    }

    for (const shard of shardDirs) {
      const shardPath = path.join(this.objectsDir, shard);
      let entries: string[];
      try {
        const stat = await fsp.stat(shardPath);
        if (!stat.isDirectory()) continue;
        entries = await fsp.readdir(shardPath);
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue;
        const metaPath = path.join(shardPath, entry);
        try {
          const raw = await fsp.readFile(metaPath, "utf8");
          const meta = JSON.parse(raw) as AssetMetadataFile;
          const filePath = path.join(shardPath, `${meta.hash}.${extensionForType(meta.type)}`);
          if (!fs.existsSync(filePath)) continue;
          this.index.set(meta.hash, {
            hash: meta.hash,
            type: meta.type,
            mimeType: meta.mimeType,
            byteLength: meta.byteLength,
            filePath,
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
          });
        } catch (err) {
          this.log.warn("failed to load asset metadata during index rebuild", {
            metaPath,
            error: String(err),
          });
        }
      }
    }
  }

  private startWatching(): void {
    let chokidar: typeof import("chokidar");
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      chokidar = require("chokidar");
    } catch (err) {
      this.log.warn("chokidar unavailable; asset cache will not auto-refresh on external changes", {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    try {
      this.watcher = chokidar.watch(this.objectsDir, {
        ignoreInitial: true,
        depth: 2,
        awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
      });

      this.watcher.on("add", (filePath: string) => this.handleFsAddOrChange(filePath));
      this.watcher.on("change", (filePath: string) => this.handleFsAddOrChange(filePath));
      this.watcher.on("unlink", (filePath: string) => this.handleFsUnlink(filePath));
      this.watcher.on("error", (err: unknown) => {
        this.log.error("asset cache watcher error", { error: err instanceof Error ? err.message : String(err) });
        this.emit("error", err);
      });
    } catch (err) {
      this.log.warn("failed to start asset cache watcher", { error: String(err) });
      this.watcher = null;
    }
  }

  private async handleFsAddOrChange(filePath: string): Promise<void> {
    if (!filePath.endsWith(".json")) return;
    try {
      const raw = await fsp.readFile(filePath, "utf8");
      const meta = JSON.parse(raw) as AssetMetadataFile;
      const dataPath = path.join(path.dirname(filePath), `${meta.hash}.${extensionForType(meta.type)}`);
      if (!fs.existsSync(dataPath)) return;
      const record: AssetRecord = {
        hash: meta.hash,
        type: meta.type,
        mimeType: meta.mimeType,
        byteLength: meta.byteLength,
        filePath: dataPath,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      };
      this.index.set(record.hash, record);
      this.emit("change", record);
    } catch (err) {
      this.log.warn("failed to process watcher add/change event", {
        filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private handleFsUnlink(filePath: string): void {
    if (!filePath.endsWith(".json")) return;
    const base = path.basename(filePath, ".json");
    if (this.index.has(base)) {
      this.index.delete(base);
      this.emit("remove", base);
    }
  }
}

function mimeTypeForType(type: string): string {
  switch (type) {
    case "PNG":
      return "image/png";
    case "JPEG":
      return "image/jpeg";
    case "SVG":
      return "image/svg+xml";
    case "WEBP":
      return "image/webp";
    case "KTX2":
      return "image/ktx2";
    case "FONT":
      return "font/ttf";
    default:
      return "application/octet-stream";
  }
}
