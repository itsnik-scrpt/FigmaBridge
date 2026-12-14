import { describe, expect, it } from "vitest";

import { PatchEngine } from "../src/patch-engine";
import { applyJsonPatch, diffJson } from "../src/vendor/diff";
import type { JsonPatchOperation } from "../src/vendor/ir";
import { clone, makeDocument, makeNode, SilentLogger } from "./helpers";

function engine(): PatchEngine {
  return new PatchEngine(new SilentLogger());
}

describe("PatchEngine.computeDelta", () => {
  it("requires a full sync the first time a document is seen and stores it at version 1", () => {
    const patches = engine();
    const document = makeDocument();

    expect(patches.computeDelta("doc-1", document)).toEqual({
      needsFullSync: true,
      patches: [],
      baseVersion: 0,
    });
    expect(patches.getState("doc-1")).toEqual(document);
    expect(patches.getVersion("doc-1")).toBe(1);
  });

  it("returns ops based on the pre-update version and advances the baseline", () => {
    const patches = engine();
    const v1 = makeDocument();
    patches.computeDelta("doc-1", v1);

    const v2 = clone(v1);
    v2.name = "v2";
    const delta = patches.computeDelta("doc-1", v2);

    expect(delta).toEqual({
      needsFullSync: false,
      baseVersion: 1,
      patches: [{ op: "replace", path: "/name", value: "v2" }],
    });
    expect(patches.getVersion("doc-1")).toBe(2);
    expect(patches.getState("doc-1")).toEqual(v2);
  });

  it("returns an empty patch, but still bumps the version, for an unchanged document", () => {
    const patches = engine();
    patches.computeDelta("doc-1", makeDocument());
    expect(patches.computeDelta("doc-1", makeDocument())).toEqual({
      needsFullSync: false,
      baseVersion: 1,
      patches: [],
    });
    expect(patches.getVersion("doc-1")).toBe(2);
  });

  it("requires a full sync again after reset", () => {
    const patches = engine();
    patches.computeDelta("doc-1", makeDocument());
    patches.reset("doc-1");

    expect(patches.getState("doc-1")).toBeNull();
    expect(patches.getVersion("doc-1")).toBe(0);
    expect(patches.computeDelta("doc-1", makeDocument()).needsFullSync).toBe(true);
  });
});

describe("PatchEngine.apply", () => {
  it("applies patches to the stored baseline and bumps the version", () => {
    const patches = engine();
    patches.setState("doc-1", makeDocument());

    const updated = patches.apply("doc-1", [
      { op: "add", path: "/root/children/-", value: makeNode("1:3", "Footer") },
      { op: "replace", path: "/name", value: "patched" },
    ]);

    expect(updated.name).toBe("patched");
    expect(updated.root.children.map((child) => child.name)).toEqual(["Header", "Body", "Footer"]);
    expect(patches.getState("doc-1")).toEqual(updated);
    expect(patches.getVersion("doc-1")).toBe(2);
  });

  it("throws when there is no baseline", () => {
    expect(() => engine().apply("missing", [])).toThrow(
      /no stored state for documentId 'missing'; a FULL_SYNC is required first/
    );
  });

  it("throws and leaves the baseline untouched when a patch does not apply", () => {
    const patches = engine();
    const document = makeDocument();
    patches.setState("doc-1", document);

    expect(() =>
      patches.apply("doc-1", [
        { op: "replace", path: "/name", value: "half-applied" },
        { op: "remove", path: "/root/children/42" },
      ])
    ).toThrow(/failed to apply patch for documentId 'doc-1'/);

    expect(patches.getState("doc-1")).toEqual(document);
    expect(patches.getVersion("doc-1")).toBe(1);
  });
});

describe("PatchEngine state", () => {
  it("lists tracked documents and keeps them independent", () => {
    const patches = engine();
    patches.setState("a", makeDocument("a"));
    patches.setState("b", makeDocument("b"));
    patches.apply("b", [{ op: "replace", path: "/name", value: "B" }]);

    expect(patches.listDocumentIds()).toEqual(["a", "b"]);
    expect(patches.getVersion("a")).toBe(1);
    expect(patches.getVersion("b")).toBe(2);
    expect(patches.getState("a")?.name).toBe("Document");
  });

  it("setState replaces history at version 1", () => {
    const patches = engine();
    patches.computeDelta("doc-1", makeDocument());
    patches.computeDelta("doc-1", makeDocument("doc-1", "v2"));
    patches.setState("doc-1", makeDocument("doc-1", "fresh"));
    expect(patches.getVersion("doc-1")).toBe(1);
    expect(patches.getState("doc-1")?.name).toBe("fresh");
  });
});

// The daemon ships its own diff implementation (LCS-based arrays) rather
// than importing figmabridge-core's, so it needs its own correctness proof:
// these are the patches engines actually apply.
describe("vendored diffJson / applyJsonPatch", () => {
  function roundtrip(a: unknown, b: unknown): JsonPatchOperation[] {
    const before = JSON.stringify(a);
    const ops = diffJson(a, b);
    expect(applyJsonPatch(a, ops)).toEqual(b);
    expect(JSON.stringify(a)).toBe(before);
    return ops;
  }

  it("returns no ops for equal values", () => {
    expect(diffJson(makeDocument(), makeDocument())).toEqual([]);
  });

  it.each<[string, unknown, unknown]>([
    ["object add/remove/replace", { a: 1, b: 2 }, { b: 3, c: 4 }],
    ["nested change", { a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }],
    ["array append", [1, 2], [1, 2, 3]],
    ["array prepend", [2, 3], [1, 2, 3]],
    ["array middle insert", [1, 3], [1, 2, 3]],
    ["array removal", [1, 2, 3, 4], [1, 4]],
    ["array reorder", [1, 2, 3, 4], [4, 2, 3, 1]],
    ["array to empty", [1, 2], []],
    ["array from empty", [], [1, 2]],
    ["kind change", { a: [1] }, { a: { x: 1 } }],
    ["root replace", [1], { a: 1 }],
    ["escaped keys", { "a/b": 1, "c~d": 1 }, { "a/b": 2, "c~d": 2 }],
    ["null handling", { a: null }, { a: 0, b: null }],
  ])("roundtrips: %s", (_name, a, b) => {
    roundtrip(a, b);
  });

  it("keeps an insertion at the front of a child list small", () => {
    const before = makeDocument();
    const after = clone(before);
    after.root.children.unshift(makeNode("9:9", "Inserted"));
    const ops = roundtrip(before, after);
    expect(ops).toEqual([{ op: "add", path: "/root/children/0", value: makeNode("9:9", "Inserted") }]);
  });

  it("roundtrips randomly generated JSON pairs", () => {
    let seed = 0x0badf00d;
    const rand = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)];
    const keys = ["a", "b", "c", "x/y", "t~d"];
    const gen = (depth: number): unknown => {
      const roll = rand();
      if (depth <= 0 || roll < 0.35) return pick<unknown>([0, 1, 2, "s", "t", true, null]);
      if (roll < 0.7) return Array.from({ length: Math.floor(rand() * 5) }, () => gen(depth - 1));
      const obj: Record<string, unknown> = {};
      for (let i = Math.floor(rand() * 4); i > 0; i--) obj[pick(keys)] = gen(depth - 1);
      return obj;
    };
    const mutate = (value: unknown, depth: number): unknown => {
      if (rand() < 0.2) return gen(depth);
      if (Array.isArray(value)) {
        const copy = value.map((item) => mutate(item, depth - 1));
        if (rand() < 0.3) copy.splice(Math.floor(rand() * (copy.length + 1)), 0, gen(depth - 1));
        if (rand() < 0.3 && copy.length > 0) copy.splice(Math.floor(rand() * copy.length), 1);
        return copy;
      }
      if (value !== null && typeof value === "object") {
        const copy: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value)) {
          if (rand() < 0.15) continue;
          copy[key] = mutate(child, depth - 1);
        }
        return copy;
      }
      return value;
    };

    for (let i = 0; i < 500; i++) {
      const a = gen(4);
      roundtrip(a, gen(4));
      roundtrip(a, mutate(a, 4));
    }
  });

  it("rejects patches that do not apply", () => {
    expect(() => applyJsonPatch({ a: 1 }, [{ op: "remove", path: "/missing" }])).toThrow();
    expect(() => applyJsonPatch({ a: 1 }, [{ op: "test", path: "/a", value: 2 }])).toThrow();
    expect(() => applyJsonPatch([1], [{ op: "replace", path: "/5", value: 0 }])).toThrow();
  });
});
