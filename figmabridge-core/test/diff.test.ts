import { describe, expect, it } from "vitest";
import { applyJsonPatch, diffJson, jsonPointer } from "../src";
import type { JsonPatchOperation } from "../src";
import { clone, makeMinimalDocument, makeNode, makeRichDocument } from "./fixtures";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/** Asserts diff(a, b) applied to a yields b, with and without test ops, and never mutates inputs. */
function expectRoundtrip(a: unknown, b: unknown): JsonPatchOperation[] {
  const frozenA = deepFreeze(clone(a));
  const frozenB = deepFreeze(clone(b));
  const patch = diffJson(frozenA, frozenB);
  expect(applyJsonPatch(frozenA, patch)).toEqual(b);
  const guarded = diffJson(frozenA, frozenB, { emitTestOps: true });
  expect(applyJsonPatch(frozenA, guarded)).toEqual(b);
  return patch;
}

describe("diffJson", () => {
  it("returns no operations for deeply equal documents", () => {
    expect(diffJson(makeRichDocument(), makeRichDocument())).toEqual([]);
    expect(diffJson(null, null)).toEqual([]);
    expect(diffJson([1, [2, { a: 3 }]], [1, [2, { a: 3 }]])).toEqual([]);
    expect(diffJson(Number.NaN, Number.NaN)).toEqual([]);
  });

  it("ignores object key order", () => {
    expect(diffJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
  });

  it("emits a single replace for a changed primitive", () => {
    expect(diffJson({ a: 1 }, { a: 2 })).toEqual([{ op: "replace", path: "/a", value: 2 }]);
  });

  it("emits removes, then nested changes, then adds for objects", () => {
    const patch = diffJson({ gone: 1, kept: { x: 1 } }, { kept: { x: 2 }, fresh: true });
    expect(patch).toEqual([
      { op: "remove", path: "/gone" },
      { op: "replace", path: "/kept/x", value: 2 },
      { op: "add", path: "/fresh", value: true },
    ]);
  });

  it("recurses into nested objects to keep patches minimal", () => {
    const patch = diffJson({ a: { b: { c: 1, d: 2 } } }, { a: { b: { c: 1, d: 3 } } });
    expect(patch).toEqual([{ op: "replace", path: "/a/b/d", value: 3 }]);
  });

  it("replaces wholesale when the value kind changes", () => {
    expect(diffJson({ a: [1] }, { a: { 0: 1 } })).toEqual([
      { op: "replace", path: "/a", value: { 0: 1 } },
    ]);
    expect(diffJson({ a: null }, { a: {} })).toEqual([{ op: "replace", path: "/a", value: {} }]);
    expect(diffJson({ a: "1" }, { a: 1 })).toEqual([{ op: "replace", path: "/a", value: 1 }]);
  });

  it("replaces the root with an empty pointer", () => {
    expect(diffJson(1, { a: 1 })).toEqual([{ op: "replace", path: "", value: { a: 1 } }]);
    expect(applyJsonPatch(1, diffJson(1, { a: 1 }))).toEqual({ a: 1 });
  });

  it("escapes '~' and '/' in keys per RFC 6901", () => {
    const patch = diffJson({ "a/b": 1, "m~n": 1, "": 1 }, { "a/b": 2, "m~n": 2, "": 2 });
    expect(patch).toEqual([
      { op: "replace", path: "/a~1b", value: 2 },
      { op: "replace", path: "/m~0n", value: 2 },
      { op: "replace", path: "/", value: 2 },
    ]);
    expectRoundtrip({ "a/b": { "~1": [1] } }, { "a/b": { "~1": [1, 2], "~0/": null } });
  });

  describe("arrays", () => {
    it("appends new trailing elements", () => {
      expect(diffJson([1, 2], [1, 2, 3, 4])).toEqual([
        { op: "add", path: "/2", value: 3 },
        { op: "add", path: "/3", value: 4 },
      ]);
    });

    it("inserts before a common suffix", () => {
      const patch = expectRoundtrip([1, 2, 3], [1, 9, 2, 3]);
      expect(patch).toEqual([{ op: "add", path: "/1", value: 9 }]);
    });

    it("removes from the end of the changed region backwards", () => {
      const patch = expectRoundtrip([1, 2, 3, 4, 5], [1, 5]);
      expect(patch).toEqual([
        { op: "remove", path: "/3" },
        { op: "remove", path: "/2" },
        { op: "remove", path: "/1" },
      ]);
    });

    it("diffs index-aligned elements in the changed region recursively", () => {
      const patch = expectRoundtrip(
        [{ id: 1, v: "a" }, { id: 2, v: "b" }, { id: 3, v: "c" }],
        [{ id: 1, v: "a" }, { id: 2, v: "B" }, { id: 3, v: "c" }]
      );
      expect(patch).toEqual([{ op: "replace", path: "/1/v", value: "B" }]);
    });

    it.each<[string, unknown[], unknown[]]>([
      ["grow from empty", [], [1, 2, 3]],
      ["shrink to empty", [1, 2, 3], []],
      ["prepend", [2, 3], [1, 2, 3]],
      ["drop head", [1, 2, 3], [2, 3]],
      ["reverse", [1, 2, 3, 4], [4, 3, 2, 1]],
      ["rotate", [1, 2, 3, 4], [2, 3, 4, 1]],
      ["swap middle", [1, 2, 3, 4], [1, 3, 2, 4]],
      ["replace and grow with suffix", [1, 2, 3], [1, 8, 9, 3]],
      ["replace and shrink with suffix", [1, 2, 3, 4, 5], [1, 9, 5]],
      ["duplicates", [1, 1, 1], [1, 1]],
      ["duplicates grow", [1, 1], [1, 1, 1, 1]],
      ["nested arrays", [[1, 2], [3]], [[1], [3, 4], []]],
      ["mixed kinds", [1, "a", null, { x: 1 }], [{ x: 2 }, null, "a", 1, true]],
    ])("roundtrips: %s", (_name, a, b) => {
      expectRoundtrip(a, b);
      expectRoundtrip({ list: a }, { list: b });
    });
  });

  describe("emitTestOps", () => {
    it("guards every replace and remove with a test of the prior value, but not adds", () => {
      const patch = diffJson({ a: 1, b: [1, 2], c: 3 }, { a: 2, b: [1], d: 4 }, { emitTestOps: true });
      expect(patch).toEqual([
        { op: "test", path: "/c", value: 3 },
        { op: "remove", path: "/c" },
        { op: "test", path: "/a", value: 1 },
        { op: "replace", path: "/a", value: 2 },
        { op: "test", path: "/b/1", value: 2 },
        { op: "remove", path: "/b/1" },
        { op: "add", path: "/d", value: 4 },
      ]);
    });

    it("produces a patch that refuses to apply to a drifted document", () => {
      const patch = diffJson({ a: 1 }, { a: 2 }, { emitTestOps: true });
      expect(() => applyJsonPatch({ a: 99 }, patch)).toThrow(/"test" operation failed at "\/a"/);
    });
  });

  it("does not alias input values into the produced operations", () => {
    const next = { a: { nested: [1] } };
    const patch = diffJson({}, next);
    next.a.nested.push(2);
    expect(patch).toEqual([{ op: "add", path: "/a", value: { nested: [1] } }]);
  });

  it("roundtrips realistic IR document edits", () => {
    const before = makeRichDocument();
    const after = makeRichDocument();
    after.name = "Renamed";
    after.root.children[0].text!.characters = "Changed";
    after.root.children.splice(1, 1);
    after.root.children.push(makeNode({ id: "9:9", name: "New" }));
    after.root.children[2].style.fills = [];
    after.tokens.colors["brand/secondary"] = { r: 1, g: 1, b: 0, a: 1 };
    delete after.tokens.spacing.sm;
    after.assets = [];

    const patch = expectRoundtrip(before, after);
    expect(patch.length).toBeGreaterThan(0);
    expect(patch.some((op) => op.path === "/tokens/colors/brand~1secondary")).toBe(true);

    expectRoundtrip(makeMinimalDocument(), makeRichDocument());
    expectRoundtrip(makeRichDocument(), makeMinimalDocument());
  });

  it("roundtrips randomly generated JSON pairs", () => {
    // Deterministic mulberry32 PRNG so failures are reproducible.
    let seed = 0x5eed1234;
    const rand = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)];
    const keys = ["a", "b", "c", "x/y", "t~d", ""];
    const gen = (depth: number): unknown => {
      const roll = rand();
      if (depth <= 0 || roll < 0.35) {
        return pick<unknown>([0, 1, 2, "s", "t", true, false, null]);
      }
      if (roll < 0.7) {
        return Array.from({ length: Math.floor(rand() * 5) }, () => gen(depth - 1));
      }
      const obj: Record<string, unknown> = {};
      const count = Math.floor(rand() * 4);
      for (let i = 0; i < count; i++) {
        obj[pick(keys)] = gen(depth - 1);
      }
      return obj;
    };
    /** Produces a lightly edited copy so diffs exercise the minimal paths too. */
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
        if (rand() < 0.3) copy[pick(keys)] = gen(depth - 1);
        return copy;
      }
      return value;
    };

    for (let i = 0; i < 500; i++) {
      const a = gen(4);
      expectRoundtrip(a, gen(4));
      expectRoundtrip(a, mutate(a, 4));
    }
  });
});

describe("applyJsonPatch", () => {
  it("never mutates the input document or the patch", () => {
    const doc = deepFreeze({ a: [1, 2], b: { c: 1 } });
    const patch = deepFreeze<JsonPatchOperation[]>([
      { op: "add", path: "/a/-", value: { deep: [1] } },
      { op: "remove", path: "/b/c" },
      { op: "move", from: "/a/0", path: "/b/moved" },
    ]);
    expect(applyJsonPatch(doc, patch)).toEqual({ a: [2, { deep: [1] }], b: { moved: 1 } });
    expect(doc).toEqual({ a: [1, 2], b: { c: 1 } });
  });

  it("does not alias patch values into the result", () => {
    const value = { list: [1] };
    const result = applyJsonPatch({}, [{ op: "add", path: "/v", value }]) as { v: { list: number[] } };
    value.list.push(2);
    expect(result.v.list).toEqual([1]);
  });

  describe("add", () => {
    it("inserts into arrays by index and appends with '-'", () => {
      expect(applyJsonPatch([1, 3], [{ op: "add", path: "/1", value: 2 }])).toEqual([1, 2, 3]);
      expect(applyJsonPatch([1], [{ op: "add", path: "/-", value: 2 }])).toEqual([1, 2]);
      expect(applyJsonPatch([1], [{ op: "add", path: "/1", value: 2 }])).toEqual([1, 2]);
    });

    it("sets or overwrites object members", () => {
      expect(applyJsonPatch({ a: 1 }, [{ op: "add", path: "/b", value: null }])).toEqual({ a: 1, b: null });
      expect(applyJsonPatch({ a: 1 }, [{ op: "add", path: "/a", value: 2 }])).toEqual({ a: 2 });
    });

    it("replaces the whole document at the root pointer", () => {
      expect(applyJsonPatch({ a: 1 }, [{ op: "add", path: "", value: [1] }])).toEqual([1]);
    });

    it("rejects out-of-bounds indexes, missing values and non-container parents", () => {
      expect(() => applyJsonPatch([1], [{ op: "add", path: "/3", value: 1 }])).toThrow(/out of bounds/);
      expect(() => applyJsonPatch({}, [{ op: "add", path: "/a" }])).toThrow(/missing a "value"/);
      expect(() => applyJsonPatch({ a: 1 }, [{ op: "add", path: "/a/b", value: 1 }])).toThrow(
        /non-container parent/
      );
    });
  });

  describe("remove", () => {
    it("removes array elements and object members", () => {
      expect(applyJsonPatch([1, 2, 3], [{ op: "remove", path: "/1" }])).toEqual([1, 3]);
      expect(applyJsonPatch({ a: 1, b: 2 }, [{ op: "remove", path: "/a" }])).toEqual({ b: 2 });
    });

    it("rejects the root, missing keys, bad indexes and non-container parents", () => {
      expect(() => applyJsonPatch({}, [{ op: "remove", path: "" }])).toThrow(/document root/);
      expect(() => applyJsonPatch({}, [{ op: "remove", path: "/a" }])).toThrow(/missing object key/);
      expect(() => applyJsonPatch([1], [{ op: "remove", path: "/1" }])).toThrow(/out of bounds/);
      expect(() => applyJsonPatch([1], [{ op: "remove", path: "/-" }])).toThrow(/Invalid array index/);
      expect(() => applyJsonPatch({ a: "s" }, [{ op: "remove", path: "/a/0" }])).toThrow(
        /non-container parent/
      );
    });
  });

  describe("replace", () => {
    it("replaces array elements, object members and the root", () => {
      expect(applyJsonPatch([1, 2], [{ op: "replace", path: "/0", value: 9 }])).toEqual([9, 2]);
      expect(applyJsonPatch({ a: 1 }, [{ op: "replace", path: "/a", value: [1] }])).toEqual({ a: [1] });
      expect(applyJsonPatch({ a: 1 }, [{ op: "replace", path: "", value: "x" }])).toEqual("x");
    });

    it("rejects missing targets, missing values and non-container parents", () => {
      expect(() => applyJsonPatch({}, [{ op: "replace", path: "/a", value: 1 }])).toThrow(
        /missing object key/
      );
      expect(() => applyJsonPatch([1], [{ op: "replace", path: "/1", value: 1 }])).toThrow(
        /out of bounds/
      );
      expect(() => applyJsonPatch({ a: 1 }, [{ op: "replace", path: "/a" }])).toThrow(
        /missing a "value"/
      );
      expect(() => applyJsonPatch({ a: 1 }, [{ op: "replace", path: "/a/b", value: 1 }])).toThrow(
        /non-container parent/
      );
    });
  });

  describe("move and copy", () => {
    it("moves values between containers", () => {
      expect(
        applyJsonPatch({ a: { x: 1 }, b: [] }, [{ op: "move", from: "/a/x", path: "/b/0" }])
      ).toEqual({ a: {}, b: [1] });
      expect(applyJsonPatch([1, 2, 3], [{ op: "move", from: "/0", path: "/2" }])).toEqual([2, 3, 1]);
    });

    it("copies values without aliasing the source", () => {
      const result = applyJsonPatch({ a: { list: [1] } }, [
        { op: "copy", from: "/a", path: "/b" },
        { op: "add", path: "/b/list/-", value: 2 },
      ]);
      expect(result).toEqual({ a: { list: [1] }, b: { list: [1, 2] } });
      expect(applyJsonPatch({ a: 1 }, [{ op: "copy", from: "", path: "/self" }])).toEqual({
        a: 1,
        self: { a: 1 },
      });
    });

    it("rejects a missing 'from', a missing source, and moving a value into itself", () => {
      expect(() => applyJsonPatch({}, [{ op: "move", path: "/a" }])).toThrow(/missing a "from"/);
      expect(() => applyJsonPatch({}, [{ op: "copy", path: "/a" }])).toThrow(/missing a "from"/);
      expect(() => applyJsonPatch({}, [{ op: "copy", from: "/nope", path: "/a" }])).toThrow(
        /missing object key/
      );
      expect(() => applyJsonPatch({ a: {} }, [{ op: "move", from: "/a", path: "/a/b" }])).toThrow(
        /cannot be a prefix/
      );
      expect(() => applyJsonPatch({ a: {} }, [{ op: "move", from: "/a", path: "/a" }])).toThrow(
        /cannot be a prefix/
      );
    });
  });

  describe("test", () => {
    it("passes on deep equality and leaves the document unchanged", () => {
      const doc = { a: [1, { b: null }] };
      expect(applyJsonPatch(doc, [{ op: "test", path: "/a", value: [1, { b: null }] }])).toEqual(doc);
      expect(applyJsonPatch(doc, [{ op: "test", path: "", value: doc }])).toEqual(doc);
    });

    it("fails on any mismatch and aborts the remaining operations", () => {
      expect(() =>
        applyJsonPatch({ a: 1 }, [
          { op: "test", path: "/a", value: "1" },
          { op: "remove", path: "/a" },
        ])
      ).toThrow(/"test" operation failed/);
      expect(() => applyJsonPatch({ a: [1] }, [{ op: "test", path: "/a", value: [1, 2] }])).toThrow();
      expect(() => applyJsonPatch({ a: {} }, [{ op: "test", path: "/a", value: [] }])).toThrow();
      expect(() => applyJsonPatch({ a: { x: 1 } }, [{ op: "test", path: "/a", value: { y: 1 } }])).toThrow();
      expect(() =>
        applyJsonPatch({ a: { x: 1 } }, [{ op: "test", path: "/a", value: { x: 1, y: 1 } }])
      ).toThrow();
    });
  });

  describe("pointer handling", () => {
    it("resolves escaped tokens", () => {
      expect(
        applyJsonPatch({ "a/b": { "m~n": 1 } }, [{ op: "replace", path: "/a~1b/m~0n", value: 2 }])
      ).toEqual({ "a/b": { "m~n": 2 } });
    });

    it("rejects pointers that do not start with '/'", () => {
      expect(() => applyJsonPatch({ a: 1 }, [{ op: "remove", path: "a" }])).toThrow(/Invalid JSON pointer/);
    });

    it("rejects malformed and out-of-range array indexes while traversing", () => {
      expect(() => applyJsonPatch([[1]], [{ op: "remove", path: "/01/0" }])).toThrow(/Invalid array index/);
      expect(() => applyJsonPatch([[1]], [{ op: "remove", path: "/x/0" }])).toThrow(/Invalid array index/);
      expect(() => applyJsonPatch([[1]], [{ op: "remove", path: "/5/0" }])).toThrow(/out of bounds/);
    });

    it("rejects traversal through missing keys and primitives", () => {
      expect(() => applyJsonPatch({}, [{ op: "add", path: "/a/b/c", value: 1 }])).toThrow(
        /missing object key/
      );
      expect(() => applyJsonPatch({ a: 1 }, [{ op: "add", path: "/a/b/c", value: 1 }])).toThrow(
        /Cannot traverse into non-container/
      );
    });
  });

  it("rejects unsupported operations", () => {
    const bogus = [{ op: "merge", path: "/a" }] as unknown as JsonPatchOperation[];
    expect(() => applyJsonPatch({}, bogus)).toThrow(/Unsupported JSON Patch operation: merge/);
  });

  it("applies operations sequentially, each seeing the previous result", () => {
    const result = applyJsonPatch({ list: [] }, [
      { op: "add", path: "/list/-", value: "a" },
      { op: "add", path: "/list/-", value: "b" },
      { op: "copy", from: "/list/0", path: "/list/-" },
      { op: "test", path: "/list", value: ["a", "b", "a"] },
      { op: "remove", path: "/list/0" },
    ]);
    expect(result).toEqual({ list: ["b", "a"] });
  });
});

describe("jsonPointer", () => {
  it("parses pointers into unescaped tokens", () => {
    expect(jsonPointer.parse("")).toEqual([]);
    expect(jsonPointer.parse("/")).toEqual([""]);
    expect(jsonPointer.parse("/a/0/b~1c/d~0e")).toEqual(["a", "0", "b/c", "d~e"]);
    expect(() => jsonPointer.parse("a/b")).toThrow(/Invalid JSON pointer/);
  });

  it("escapes and unescapes symmetrically, including the '~01' edge case", () => {
    for (const token of ["plain", "a/b", "a~b", "~1", "~0", "/~/~", "~01"]) {
      expect(jsonPointer.unescapeToken(jsonPointer.escapeToken(token))).toBe(token);
    }
    expect(jsonPointer.escapeToken("~/")).toBe("~0~1");
    expect(jsonPointer.unescapeToken("~01")).toBe("~1");
  });
});
