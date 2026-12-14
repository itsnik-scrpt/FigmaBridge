import * as fs from "fs";
import * as fsp from "fs/promises";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssetCache } from "../src/asset-cache";
import type { AssetRecord } from "../src/asset-cache";
import { makeTempDir, sha256Hex, SilentLogger } from "./helpers";

const BYTES = Buffer.from("asset bytes");
const HASH = sha256Hex(BYTES);

let cacheDir: string;
let cache: AssetCache;
const extraCaches: AssetCache[] = [];

beforeEach(async () => {
  cacheDir = await makeTempDir();
  cache = new AssetCache(cacheDir, new SilentLogger());
  await cache.init();
});

afterEach(async () => {
  await cache.close();
  for (const extra of extraCaches.splice(0)) {
    await extra.close();
  }
  await fsp.rm(cacheDir, { recursive: true, force: true });
});

describe("AssetCache.store", () => {
  it("writes bytes and a metadata sidecar under a hash-prefixed shard directory", async () => {
    const changes: AssetRecord[] = [];
    cache.on("change", (record: AssetRecord) => changes.push(record));

    const record = await cache.store(HASH, BYTES, "SVG");

    const shard = path.join(cacheDir, "objects", HASH.slice(0, 2));
    expect(record).toMatchObject({
      hash: HASH,
      type: "SVG",
      mimeType: "image/svg+xml",
      byteLength: BYTES.length,
      filePath: path.join(shard, `${HASH}.svg`),
    });
    expect(record.createdAt).toBe(record.updatedAt);
    expect(fs.readFileSync(record.filePath).equals(BYTES)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(shard, `${HASH}.json`), "utf8"))).toEqual({
      hash: HASH,
      type: "SVG",
      mimeType: "image/svg+xml",
      byteLength: BYTES.length,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    expect(changes[0]).toEqual(record);
  });

  it("refuses data whose SHA-256 differs from the declared hash, writing nothing", async () => {
    const declared = sha256Hex(Buffer.from("other"));
    await expect(cache.store(declared, BYTES, "PNG")).rejects.toThrow(
      `AssetCache.store: SHA-256 mismatch for asset (expected '${declared}', computed '${HASH}')`
    );
    expect(cache.has(declared)).toBe(false);
    expect(cache.list()).toEqual([]);
    expect(fs.readdirSync(path.join(cacheDir, "objects"))).toEqual([]);
  });

  it.each([
    ["PNG", "png", "image/png"],
    ["JPEG", "jpg", "image/jpeg"],
    ["SVG", "svg", "image/svg+xml"],
    ["WEBP", "webp", "image/webp"],
    ["KTX2", "ktx2", "image/ktx2"],
    ["FONT", "bin", "font/ttf"],
    ["MYSTERY", "bin", "application/octet-stream"],
  ])("maps type %s to .%s and %s", async (type, extension, mimeType) => {
    const record = await cache.store(HASH, BYTES, type);
    expect(path.extname(record.filePath)).toBe(`.${extension}`);
    expect(record.mimeType).toBe(mimeType);
  });

  it("verify() throws on a digest mismatch and passes otherwise", () => {
    expect(() => cache.verify(HASH, BYTES)).not.toThrow();
    expect(() => cache.verify(HASH, Buffer.from("tampered"))).toThrow(/SHA-256 mismatch/);
  });

  it("files derived bytes under the source hash without hashing them", async () => {
    const reencoded = Buffer.from("a re-encoding of the source bytes");

    const record = await cache.store(HASH, reencoded, "WEBP", { derived: true });

    expect(record).toMatchObject({ hash: HASH, type: "WEBP", mimeType: "image/webp" });
    expect(path.basename(record.filePath)).toBe(`${HASH}.webp`);
    expect(fs.readFileSync(record.filePath).equals(reencoded)).toBe(true);
    expect(cache.get(HASH)).toEqual(record);
  });

  it("preserves createdAt when the same asset is stored again", async () => {
    const first = await cache.store(HASH, BYTES, "SVG");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await cache.store(HASH, BYTES, "SVG");

    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
    expect(cache.list()).toHaveLength(1);
  });

  it("exposes stored assets through get/has/list", async () => {
    expect(cache.get(HASH)).toBeNull();
    const record = await cache.store(HASH, BYTES, "SVG");
    expect(cache.get(HASH)).toEqual(record);
    expect(cache.has(HASH)).toBe(true);
    expect(cache.list()).toEqual([record]);
  });
});

describe("AssetCache index persistence", () => {
  async function reopen(): Promise<AssetCache> {
    const reopened = new AssetCache(cacheDir, new SilentLogger());
    extraCaches.push(reopened);
    await reopened.init();
    return reopened;
  }

  it("rebuilds its index from disk on init", async () => {
    const stored = await cache.store(HASH, BYTES, "SVG");
    const reopened = await reopen();
    expect(reopened.get(HASH)).toEqual(stored);
  });

  it("skips entries whose data file is missing or whose metadata is corrupt", async () => {
    const kept = await cache.store(HASH, BYTES, "SVG");

    const orphan = Buffer.from("orphaned");
    const orphanRecord = await cache.store(sha256Hex(orphan), orphan, "PNG");
    fs.rmSync(orphanRecord.filePath);

    const shard = path.join(cacheDir, "objects", "zz");
    fs.mkdirSync(shard);
    fs.writeFileSync(path.join(shard, "broken.json"), "{not json");
    fs.writeFileSync(path.join(cacheDir, "objects", "stray-file"), "ignored");

    const reopened = await reopen();
    expect(reopened.list()).toEqual([kept]);
  });

  it("picks up out-of-band deletions through the filesystem watcher", async () => {
    const record = await cache.store(HASH, BYTES, "SVG");
    // Let chokidar finish its initial scan before changing the directory.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const removed = new Promise<string>((resolve) => cache.once("remove", resolve));

    fs.rmSync(record.filePath);
    fs.rmSync(path.join(path.dirname(record.filePath), `${HASH}.json`));

    expect(await removed).toBe(HASH);
    expect(cache.has(HASH)).toBe(false);
  });

  it("can be closed repeatedly", async () => {
    await cache.close();
    await expect(cache.close()).resolves.toBeUndefined();
  });
});

describe("AssetCache.prune", () => {
  it("removes only entries older than the cutoff, from disk and from the index", async () => {
    const old = await cache.store(HASH, BYTES, "SVG");
    const freshBytes = Buffer.from("fresh");
    const fresh = await cache.store(sha256Hex(freshBytes), freshBytes, "PNG");
    const removedHashes: string[] = [];
    cache.on("remove", (hash: string) => removedHashes.push(hash));

    // Age the first record by two hours without waiting.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 2 * 60 * 60 * 1000);
    (cache.get(fresh.hash) as AssetRecord).updatedAt = now + 2 * 60 * 60 * 1000;

    const removed = await cache.prune(60 * 60 * 1000);
    vi.restoreAllMocks();

    expect(removed).toBe(1);
    expect(removedHashes).toEqual([old.hash]);
    expect(cache.list().map((record) => record.hash)).toEqual([fresh.hash]);
    expect(fs.existsSync(old.filePath)).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(old.filePath), `${old.hash}.json`))).toBe(false);
    expect(fs.existsSync(fresh.filePath)).toBe(true);
  });

  it("removes nothing when everything is recent", async () => {
    await cache.store(HASH, BYTES, "SVG");
    expect(await cache.prune(60_000)).toBe(0);
    expect(cache.has(HASH)).toBe(true);
  });
});

describe("AssetCache.download", () => {
  it("rejects an invalid URL after exhausting its retries", async () => {
    vi.useFakeTimers();
    try {
      const attempt = cache.download("not a url");
      const assertion = expect(attempt).rejects.toThrow(
        /failed to download 'not a url' after 3 attempts: .*invalid URL/
      );
      await vi.runAllTimersAsync();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
