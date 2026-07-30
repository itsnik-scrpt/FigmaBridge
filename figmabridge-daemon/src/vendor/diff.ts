/**
 * Vendored pure-TS JSON diff / RFC 6902 JSON Patch implementation.
 * ------------------------------------------------------------------------
 * Fresh, equivalent implementation of the diff/patch utilities provided by
 * `figmabridge-core`. Vendored here so figmabridge-daemon can be built and
 * typechecked independently of the core package.
 *
 * - diffJson(oldValue, newValue): computes a minimal set of RFC 6902
 *   operations (add/remove/replace) that transform oldValue into newValue.
 *   Arrays are diffed positionally with a simple LCS-based algorithm to
 *   avoid pathological replace-everything diffs; objects are diffed by key.
 * - applyJsonPatch(document, patches): applies RFC 6902 operations
 *   (add/remove/replace/move/copy/test) to a deep clone of `document` and
 *   returns the resulting value. Throws on malformed pointers or failed
 *   "test" operations.
 */

import type { JsonPatchOperation, JsonPatchOp } from "./ir";

// ---------------------------------------------------------------------------
// JSON Pointer (RFC 6901) helpers
// ---------------------------------------------------------------------------

/** Escapes a single reference token per RFC 6901 (~ -> ~0, / -> ~1). */
function escapeToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Unescapes a single reference token per RFC 6901 (~1 -> /, ~0 -> ~). */
function unescapeToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Splits a JSON Pointer string into unescaped reference tokens. */
function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) {
    throw new Error(`Invalid JSON Pointer: '${pointer}' must be empty or start with '/'`);
  }
  return pointer
    .split("/")
    .slice(1)
    .map(unescapeToken);
}

/** Builds a JSON Pointer string from a parent pointer and a child token. */
function joinPointer(parent: string, token: string | number): string {
  return `${parent}/${escapeToken(String(token))}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isObject(a) && isObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Navigation for apply
// ---------------------------------------------------------------------------

interface Located {
  parent: unknown;
  key: string | number | null;
}

/**
 * Resolves the parent container and final key/index for a JSON Pointer
 * against `root`, creating intermediate access as needed for reads.
 * Returns key === null when pointer is the root ("").
 */
function locate(root: unknown, pointer: string): Located {
  const tokens = parsePointer(pointer);
  if (tokens.length === 0) {
    return { parent: null, key: null };
  }
  let current: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(current)) {
      const idx = arrayIndex(current, token, false);
      current = current[idx];
    } else if (isObject(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        throw new Error(`JSON Patch: path segment '${token}' does not exist`);
      }
      current = current[token];
    } else {
      throw new Error(`JSON Patch: cannot descend into non-container at segment '${token}'`);
    }
  }
  const lastToken = tokens[tokens.length - 1];
  if (Array.isArray(current)) {
    return { parent: current, key: lastToken === "-" ? "-" : arrayIndex(current, lastToken, true) };
  }
  if (isObject(current)) {
    return { parent: current, key: lastToken };
  }
  throw new Error(`JSON Patch: cannot resolve pointer '${pointer}' against non-container value`);
}

function arrayIndex(arr: unknown[], token: string, allowLength: boolean): number {
  if (token === "-") {
    if (allowLength) return arr.length;
    throw new Error("JSON Patch: '-' index not allowed in this position");
  }
  if (!/^(0|[1-9][0-9]*)$/.test(token)) {
    throw new Error(`JSON Patch: invalid array index '${token}'`);
  }
  const idx = Number(token);
  const maxIdx = allowLength ? arr.length : arr.length - 1;
  if (idx > maxIdx || idx < 0) {
    throw new Error(`JSON Patch: array index '${token}' out of bounds`);
  }
  return idx;
}

function getValueAt(root: unknown, pointer: string): unknown {
  if (pointer === "") return root;
  const tokens = parsePointer(pointer);
  let current: unknown = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      const idx = arrayIndex(current, token, false);
      current = current[idx];
    } else if (isObject(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        throw new Error(`JSON Patch: path segment '${token}' does not exist`);
      }
      current = current[token];
    } else {
      throw new Error(`JSON Patch: cannot descend into non-container at segment '${token}'`);
    }
  }
  return current;
}

function setValueAt(located: Located, root: unknown, value: unknown): unknown {
  if (located.key === null) {
    // Replace the whole document.
    return deepClone(value);
  }
  const { parent, key } = located;
  if (Array.isArray(parent)) {
    const idx = key === "-" ? parent.length : (key as number);
    parent.splice(idx, 0, deepClone(value));
  } else if (isObject(parent)) {
    parent[key as string] = deepClone(value);
  } else {
    throw new Error("JSON Patch: cannot set value on non-container parent");
  }
  return root;
}

function removeValueAt(located: Located, root: unknown): { root: unknown; removed: unknown } {
  if (located.key === null) {
    throw new Error("JSON Patch: cannot remove the root document");
  }
  const { parent, key } = located;
  if (Array.isArray(parent)) {
    const idx = key === "-" ? parent.length - 1 : (key as number);
    if (idx < 0 || idx >= parent.length) {
      throw new Error(`JSON Patch: array index '${idx}' out of bounds for remove`);
    }
    const [removed] = parent.splice(idx, 1);
    return { root, removed };
  }
  if (isObject(parent)) {
    if (!Object.prototype.hasOwnProperty.call(parent, key as string)) {
      throw new Error(`JSON Patch: cannot remove non-existent key '${key}'`);
    }
    const removed = parent[key as string];
    delete parent[key as string];
    return { root, removed };
  }
  throw new Error("JSON Patch: cannot remove from non-container parent");
}

// ---------------------------------------------------------------------------
// applyJsonPatch
// ---------------------------------------------------------------------------

/**
 * Applies a sequence of RFC 6902 JSON Patch operations to `document`.
 * Operates on a deep clone; the input document is never mutated.
 * Supports add, remove, replace, move, copy, and test operations, with
 * standard '~0'/'~1' pointer unescaping and '-' array-append semantics.
 * Throws an Error describing the first failure (invalid pointer, out of
 * bounds index, or failed "test" assertion).
 */
export function applyJsonPatch<T>(document: T, patches: JsonPatchOperation[]): T {
  let root: unknown = deepClone(document);

  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i];
    validateOperation(patch, i);

    switch (patch.op as JsonPatchOp) {
      case "add": {
        const located = locate(root, patch.path);
        root = setValueAt(located, root, patch.value);
        break;
      }
      case "remove": {
        const located = locate(root, patch.path);
        const result = removeValueAt(located, root);
        root = result.root;
        break;
      }
      case "replace": {
        if (patch.path === "") {
          root = deepClone(patch.value);
          break;
        }
        const located = locate(root, patch.path);
        removeValueAt(located, root);
        root = setValueAt(located, root, patch.value);
        break;
      }
      case "move": {
        if (patch.from === undefined) {
          throw new Error(`JSON Patch op[${i}] 'move' requires a 'from' pointer`);
        }
        if (patch.path.startsWith(patch.from) && patch.path !== patch.from) {
          const rest = patch.path.slice(patch.from.length);
          if (rest.startsWith("/")) {
            throw new Error(`JSON Patch op[${i}] 'move' cannot move into its own child`);
          }
        }
        const fromLocated = locate(root, patch.from);
        const { removed } = removeValueAt(fromLocated, root);
        const toLocated = locate(root, patch.path);
        root = setValueAt(toLocated, root, removed);
        break;
      }
      case "copy": {
        if (patch.from === undefined) {
          throw new Error(`JSON Patch op[${i}] 'copy' requires a 'from' pointer`);
        }
        const value = getValueAt(root, patch.from);
        const toLocated = locate(root, patch.path);
        root = setValueAt(toLocated, root, value);
        break;
      }
      case "test": {
        const value = getValueAt(root, patch.path);
        if (!deepEqual(value, patch.value)) {
          throw new Error(
            `JSON Patch op[${i}] 'test' failed at path '${patch.path}': value mismatch`
          );
        }
        break;
      }
      default:
        throw new Error(`JSON Patch op[${i}] has unknown op '${(patch as { op: string }).op}'`);
    }
  }

  return root as T;
}

function validateOperation(patch: JsonPatchOperation, index: number): void {
  if (typeof patch.path !== "string") {
    throw new Error(`JSON Patch op[${index}] missing string 'path'`);
  }
  const validOps: JsonPatchOp[] = ["add", "remove", "replace", "move", "copy", "test"];
  if (!validOps.includes(patch.op)) {
    throw new Error(`JSON Patch op[${index}] has invalid op '${patch.op}'`);
  }
  if ((patch.op === "add" || patch.op === "replace" || patch.op === "test") && !("value" in patch)) {
    throw new Error(`JSON Patch op[${index}] '${patch.op}' requires a 'value' field`);
  }
  if ((patch.op === "move" || patch.op === "copy") && typeof patch.from !== "string") {
    throw new Error(`JSON Patch op[${index}] '${patch.op}' requires a 'from' field`);
  }
}

// ---------------------------------------------------------------------------
// diffJson
// ---------------------------------------------------------------------------

/**
 * Computes a minimal RFC 6902 patch set transforming `oldValue` into
 * `newValue`. Objects are diffed key-by-key (add/remove/replace); arrays
 * use a longest-common-subsequence based positional diff to minimize
 * churn on reordered/appended elements; primitives fall back to replace.
 */
export function diffJson(oldValue: unknown, newValue: unknown): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = [];
  diffValues(oldValue, newValue, "", ops);
  return ops;
}

function diffValues(oldValue: unknown, newValue: unknown, path: string, ops: JsonPatchOperation[]): void {
  if (deepEqual(oldValue, newValue)) {
    return;
  }

  const oldIsArray = Array.isArray(oldValue);
  const newIsArray = Array.isArray(newValue);
  const oldIsObj = isObject(oldValue);
  const newIsObj = isObject(newValue);

  if (oldIsArray && newIsArray) {
    diffArrays(oldValue, newValue, path, ops);
    return;
  }

  if (oldIsObj && newIsObj) {
    diffObjects(oldValue, newValue, path, ops);
    return;
  }

  // Type mismatch or primitive change: replace wholesale.
  ops.push(makeReplaceOrAdd(oldValue, newValue, path));
}

function makeReplaceOrAdd(oldValue: unknown, newValue: unknown, path: string): JsonPatchOperation {
  if (path === "") {
    return { op: "replace", path: "", value: deepClone(newValue) };
  }
  return oldValue === undefined
    ? { op: "add", path, value: deepClone(newValue) }
    : { op: "replace", path, value: deepClone(newValue) };
}

function diffObjects(
  oldObj: Record<string, unknown>,
  newObj: Record<string, unknown>,
  path: string,
  ops: JsonPatchOperation[]
): void {
  const oldKeys = Object.keys(oldObj);
  const newKeys = Object.keys(newObj);

  // Removed keys.
  for (const key of oldKeys) {
    if (!Object.prototype.hasOwnProperty.call(newObj, key)) {
      ops.push({ op: "remove", path: joinPointer(path, key) });
    }
  }

  // Added or changed keys, in the new object's key order for stable output.
  for (const key of newKeys) {
    const childPath = joinPointer(path, key);
    if (!Object.prototype.hasOwnProperty.call(oldObj, key)) {
      ops.push({ op: "add", path: childPath, value: deepClone(newObj[key]) });
    } else {
      diffValues(oldObj[key], newObj[key], childPath, ops);
    }
  }
}

/**
 * Positional array diff using an LCS over deep-equality to find a common
 * subsequence of unchanged elements, then emits remove ops (back-to-front
 * biased by original suffix indices) and add ops for the remaining
 * elements. This keeps patches small for common append/remove/reorder
 * edits instead of always replacing the whole array.
 */
function diffArrays(oldArr: unknown[], newArr: unknown[], path: string, ops: JsonPatchOperation[]): void {
  const n = oldArr.length;
  const m = newArr.length;

  // DP table for LCS length using deep equality.
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = deepEqual(oldArr[i], newArr[j])
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // Walk the DP table to build an edit script of keep/remove/insert.
  type Edit = { kind: "keep" | "remove" | "insert"; oldIndex?: number; newIndex?: number };
  const edits: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (deepEqual(oldArr[i], newArr[j])) {
      edits.push({ kind: "keep", oldIndex: i, newIndex: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      edits.push({ kind: "remove", oldIndex: i });
      i++;
    } else {
      edits.push({ kind: "insert", newIndex: j });
      j++;
    }
  }
  while (i < n) {
    edits.push({ kind: "remove", oldIndex: i });
    i++;
  }
  while (j < m) {
    edits.push({ kind: "insert", newIndex: j });
    j++;
  }

  // Emit removals first, from highest original index to lowest, so that
  // earlier removals do not shift the indices of later ones.
  const removeIndices = edits
    .filter((e) => e.kind === "remove")
    .map((e) => e.oldIndex as number)
    .sort((a, b) => b - a);
  for (const idx of removeIndices) {
    ops.push({ op: "remove", path: joinPointer(path, idx) });
  }

  // Recompute the array length after removals to correctly append/insert.
  // Since JSON Patch operations are applied strictly in order, and this
  // diff is later applied wholesale, track the "virtual" length.
  let virtualLength = n - removeIndices.length;

  for (const edit of edits) {
    if (edit.kind !== "insert") continue;
    const value = newArr[edit.newIndex as number];
    const insertPos = edit.newIndex as number;
    if (insertPos >= virtualLength) {
      ops.push({ op: "add", path: joinPointer(path, "-"), value: deepClone(value) });
    } else {
      ops.push({ op: "add", path: joinPointer(path, insertPos), value: deepClone(value) });
    }
    virtualLength++;
  }

  // For kept elements whose nested content differs only in sub-structure,
  // deepEqual already guarantees exact equality above, so no further
  // recursive diffing is required for "keep" edits.
}
