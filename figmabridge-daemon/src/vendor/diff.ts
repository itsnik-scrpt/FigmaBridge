// GENERATED FILE - DO NOT EDIT.
// Copied from figmabridge-core/src/diff.ts by scripts/sync-vendored.js.
// Edit the core file, then run `npm run sync:vendored`.

/**
 * Pure, dependency-free structural JSON diff/patch utilities producing and
 * consuming RFC 6902 JSON-Patch operations.
 *
 * Diff algorithm
 * --------------
 * Objects (plain, non-array, non-null) are diffed key by key:
 *   - keys present only in `oldVal`  -> "remove"
 *   - keys present only in `newVal`  -> "add"
 *   - keys present in both with different values -> recurse (or "replace"
 *     when the values are not both diffable containers of the same kind)
 *
 * Arrays are diffed using a deterministic, LCS-free "common prefix / common
 * suffix trim" strategy rather than a true longest-common-subsequence diff:
 *   1. Walk from the start of both arrays while elements are deep-equal,
 *      recording the length of this common prefix.
 *   2. Walk from the end of both arrays (excluding indices already claimed
 *      by the prefix) while elements are deep-equal, recording the length
 *      of this common suffix.
 *   3. Whatever remains between the prefix and suffix in each array is the
 *      "middle" region. If both middles are empty, the arrays are equal. If
 *      only one middle is non-empty, elements are added/removed at the
 *      prefix boundary. If both middles are non-empty, each overlapping
 *      index is replaced (recursively, so nested objects still get minimal
 *      diffs) and any length difference is handled by trailing add/remove
 *      ops. This is not minimal in the general case (it will not detect
 *      moves or reorderings the way a true LCS/Myers diff would), but it is
 *      simple, fully deterministic, dependency-free, and always produces a
 *      correct, replayable patch.
 *
 * All primitive value changes become "replace" ops. `test` ops are only
 * emitted when the caller opts in via `{ emitTestOps: true }`, in which case
 * a "test" op (asserting the prior value) is inserted immediately before
 * every "replace" and "remove" op.
 *
 * Both `diffJson` and `applyJsonPatch` are pure: inputs are deep-cloned
 * before use and are never mutated.
 */

import type { JsonPatchOperation } from "./ir";

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/** Deep-clones any JSON-compatible value (objects, arrays, primitives). */
function deepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    result[key] = deepClone((value as Record<string, unknown>)[key]);
  }
  return result as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== typeof b) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) {
        return false;
      }
      if (!deepEqual(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  // Different container kinds (e.g. array vs object) or primitives that
  // failed strict equality (e.g. NaN handled below).
  if (typeof a === "number" && typeof b === "number") {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  return false;
}

/** Escapes a single reference-token per RFC 6901 (~ -> ~0, / -> ~1). */
function escapeToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Unescapes a single reference-token per RFC 6901 (~1 -> /, ~0 -> ~). */
function unescapeToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function joinPointer(basePath: string, token: string | number): string {
  return `${basePath}/${escapeToken(String(token))}`;
}

/** Splits an RFC 6901 JSON pointer into its unescaped reference tokens. */
function parsePointer(pointer: string): string[] {
  if (pointer === "") {
    return [];
  }
  if (!pointer.startsWith("/")) {
    throw new Error(
      `Invalid JSON pointer "${pointer}": pointers must be empty or start with "/"`
    );
  }
  return pointer
    .split("/")
    .slice(1)
    .map((segment) => unescapeToken(segment));
}

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

export interface DiffJsonOptions {
  /**
   * When true, a "test" op asserting the previous value is inserted
   * immediately before every "replace" and "remove" op. Defaults to false.
   */
  emitTestOps?: boolean;
}

/**
 * Computes a deterministic RFC 6902 JSON-Patch that transforms `oldDoc` into
 * `newDoc`. See the module-level doc comment for the exact array-diffing
 * strategy used. Pure: neither argument is mutated.
 */
export function diffJson(
  oldDoc: unknown,
  newDoc: unknown,
  options: DiffJsonOptions = {}
): JsonPatchOperation[] {
  const emitTestOps = options.emitTestOps === true;
  const oldClone = deepClone(oldDoc);
  const newClone = deepClone(newDoc);
  const ops: JsonPatchOperation[] = [];
  diffValue(oldClone, newClone, "", ops, emitTestOps);
  return ops;
}

function pushRemove(
  path: string,
  priorValue: unknown,
  ops: JsonPatchOperation[],
  emitTestOps: boolean
): void {
  if (emitTestOps) {
    ops.push({ op: "test", path, value: deepClone(priorValue) });
  }
  ops.push({ op: "remove", path });
}

function pushReplace(
  path: string,
  priorValue: unknown,
  nextValue: unknown,
  ops: JsonPatchOperation[],
  emitTestOps: boolean
): void {
  if (emitTestOps) {
    ops.push({ op: "test", path, value: deepClone(priorValue) });
  }
  ops.push({ op: "replace", path, value: deepClone(nextValue) });
}

function pushAdd(
  path: string,
  nextValue: unknown,
  ops: JsonPatchOperation[]
): void {
  ops.push({ op: "add", path, value: deepClone(nextValue) });
}

function diffValue(
  oldVal: unknown,
  newVal: unknown,
  path: string,
  ops: JsonPatchOperation[],
  emitTestOps: boolean
): void {
  if (deepEqual(oldVal, newVal)) {
    return;
  }

  if (Array.isArray(oldVal) && Array.isArray(newVal)) {
    diffArray(oldVal, newVal, path, ops, emitTestOps);
    return;
  }

  if (isPlainObject(oldVal) && isPlainObject(newVal)) {
    diffObject(oldVal, newVal, path, ops, emitTestOps);
    return;
  }

  // Different kinds of value (primitive <-> object/array, or both
  // primitives that differ, or null <-> non-null): replace wholesale.
  if (path === "") {
    // Root replacement cannot be expressed as an "add"/"remove"; RFC 6902
    // requires at least one path segment for those, so we always use
    // "replace" at the root.
    pushReplace(path, oldVal, newVal, ops, emitTestOps);
    return;
  }
  pushReplace(path, oldVal, newVal, ops, emitTestOps);
}

function diffObject(
  oldObj: Record<string, unknown>,
  newObj: Record<string, unknown>,
  path: string,
  ops: JsonPatchOperation[],
  emitTestOps: boolean
): void {
  const oldKeys = Object.keys(oldObj);
  const newKeys = Object.keys(newObj);
  const newKeySet = new Set(newKeys);
  const oldKeySet = new Set(oldKeys);

  // Removed keys first (stable order matching old object's key order).
  for (const key of oldKeys) {
    if (!newKeySet.has(key)) {
      pushRemove(joinPointer(path, key), oldObj[key], ops, emitTestOps);
    }
  }

  // Keys present in both: recurse.
  for (const key of oldKeys) {
    if (newKeySet.has(key)) {
      diffValue(oldObj[key], newObj[key], joinPointer(path, key), ops, emitTestOps);
    }
  }

  // Added keys last (stable order matching new object's key order).
  for (const key of newKeys) {
    if (!oldKeySet.has(key)) {
      pushAdd(joinPointer(path, key), newObj[key], ops);
    }
  }
}

function diffArray(
  oldArr: unknown[],
  newArr: unknown[],
  path: string,
  ops: JsonPatchOperation[],
  emitTestOps: boolean
): void {
  const oldLen = oldArr.length;
  const newLen = newArr.length;
  const maxCommon = Math.min(oldLen, newLen);

  // 1. Common prefix.
  let prefixLen = 0;
  while (prefixLen < maxCommon && deepEqual(oldArr[prefixLen], newArr[prefixLen])) {
    prefixLen++;
  }

  // 2. Common suffix, not overlapping the prefix already claimed.
  let suffixLen = 0;
  const remainingAfterPrefix = maxCommon - prefixLen;
  while (
    suffixLen < remainingAfterPrefix &&
    deepEqual(
      oldArr[oldLen - 1 - suffixLen],
      newArr[newLen - 1 - suffixLen]
    )
  ) {
    suffixLen++;
  }

  const oldMiddle = oldArr.slice(prefixLen, oldLen - suffixLen);
  const newMiddle = newArr.slice(prefixLen, newLen - suffixLen);

  if (oldMiddle.length === 0 && newMiddle.length === 0) {
    // Arrays are equal after prefix/suffix trim; nothing left to do.
    return;
  }

  const overlap = Math.min(oldMiddle.length, newMiddle.length);

  // Replace overlapping middle elements in place (index-aligned), recursing
  // so nested object/array changes stay minimal.
  for (let i = 0; i < overlap; i++) {
    diffValue(
      oldMiddle[i],
      newMiddle[i],
      joinPointer(path, prefixLen + i),
      ops,
      emitTestOps
    );
  }

  if (newMiddle.length > oldMiddle.length) {
    // Extra elements were inserted. Append them at the tail of the middle
    // region (i.e. immediately before the common suffix), preserving
    // order, using sequential "add" ops.
    for (let i = overlap; i < newMiddle.length; i++) {
      const insertIndex = prefixLen + i;
      // If we're inserting at (or past) the position where the untouched
      // suffix begins in the *current* (old) array length, use "-" to
      // append; otherwise target the explicit index so the element lands
      // before the existing suffix.
      const targetIndex = Math.min(insertIndex, oldLen - suffixLen + (i - overlap));
      pushAdd(joinPointer(path, targetIndex), newMiddle[i], ops);
    }
  } else if (oldMiddle.length > newMiddle.length) {
    // Extra elements must be removed. Remove from the end of the middle
    // region backwards so earlier indices remain valid as removals occur.
    for (let i = oldMiddle.length - 1; i >= overlap; i--) {
      const removeIndex = prefixLen + i;
      pushRemove(joinPointer(path, removeIndex), oldMiddle[i], ops, emitTestOps);
    }
  }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/**
 * Applies an RFC 6902 JSON-Patch document to `doc`, returning a new value.
 * `doc` is deep-cloned before mutation; the input is never modified.
 *
 * Throws an `Error` if any operation references an invalid path, a missing
 * "from"/"value" field, or fails a "test" assertion.
 */
export function applyJsonPatch(
  doc: unknown,
  patch: JsonPatchOperation[]
): unknown {
  let working = deepClone(doc);
  for (const operation of patch) {
    working = applyOperation(working, operation);
  }
  return working;
}

function applyOperation(doc: unknown, operation: JsonPatchOperation): unknown {
  switch (operation.op) {
    case "add":
      return applyAdd(doc, operation.path, operation.value);
    case "remove":
      return applyRemove(doc, operation.path);
    case "replace":
      return applyReplace(doc, operation.path, operation.value);
    case "move":
      return applyMove(doc, operation);
    case "copy":
      return applyCopy(doc, operation);
    case "test":
      applyTest(doc, operation.path, operation.value);
      return doc;
    default: {
      const exhaustiveCheck: never = operation.op;
      throw new Error(`Unsupported JSON Patch operation: ${String(exhaustiveCheck)}`);
    }
  }
}

/** Navigates to the parent container of the pointer target, returning [parent, lastToken]. */
function resolveParent(
  root: unknown,
  tokens: string[]
): { parent: unknown; lastToken: string } {
  if (tokens.length === 0) {
    throw new Error("Cannot resolve parent of the root pointer");
  }
  let current = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    current = stepInto(current, token);
  }
  return { parent: current, lastToken: tokens[tokens.length - 1] };
}

function stepInto(current: unknown, token: string): unknown {
  if (Array.isArray(current)) {
    const index = parseArrayIndex(token, current.length, false);
    if (index < 0 || index >= current.length) {
      throw new Error(`JSON pointer array index out of bounds: "${token}"`);
    }
    return current[index];
  }
  if (isPlainObject(current)) {
    if (!Object.prototype.hasOwnProperty.call(current, token)) {
      throw new Error(`JSON pointer references missing object key: "${token}"`);
    }
    return current[token];
  }
  throw new Error(
    `Cannot traverse into non-container value at pointer segment "${token}"`
  );
}

function parseArrayIndex(
  token: string,
  length: number,
  allowAppend: boolean
): number {
  if (allowAppend && token === "-") {
    return length;
  }
  if (!/^(0|[1-9]\d*)$/.test(token)) {
    throw new Error(`Invalid array index in JSON pointer: "${token}"`);
  }
  return Number.parseInt(token, 10);
}

function getValueAtPointer(root: unknown, pointer: string): unknown {
  const tokens = parsePointer(pointer);
  if (tokens.length === 0) {
    return root;
  }
  let current = root;
  for (const token of tokens) {
    current = stepInto(current, token);
  }
  return current;
}

function applyAdd(doc: unknown, path: string, value: unknown): unknown {
  if (!Object.prototype.hasOwnProperty.call({ value: 1 }, "value")) {
    // unreachable guard kept for symmetry; real check below.
  }
  if (value === undefined) {
    throw new Error(`"add" operation at "${path}" is missing a "value" field`);
  }
  const tokens = parsePointer(path);
  if (tokens.length === 0) {
    return deepClone(value);
  }
  const { parent, lastToken } = resolveParent(doc, tokens);
  if (Array.isArray(parent)) {
    const index = parseArrayIndex(lastToken, parent.length, true);
    if (index < 0 || index > parent.length) {
      throw new Error(`"add" array index out of bounds at "${path}"`);
    }
    parent.splice(index, 0, deepClone(value));
    return doc;
  }
  if (isPlainObject(parent)) {
    parent[lastToken] = deepClone(value);
    return doc;
  }
  throw new Error(`"add" operation targets a non-container parent at "${path}"`);
}

function applyRemove(doc: unknown, path: string): unknown {
  const tokens = parsePointer(path);
  if (tokens.length === 0) {
    throw new Error('"remove" operation cannot target the document root');
  }
  const { parent, lastToken } = resolveParent(doc, tokens);
  if (Array.isArray(parent)) {
    const index = parseArrayIndex(lastToken, parent.length, false);
    if (index < 0 || index >= parent.length) {
      throw new Error(`"remove" array index out of bounds at "${path}"`);
    }
    parent.splice(index, 1);
    return doc;
  }
  if (isPlainObject(parent)) {
    if (!Object.prototype.hasOwnProperty.call(parent, lastToken)) {
      throw new Error(`"remove" targets missing object key at "${path}"`);
    }
    delete parent[lastToken];
    return doc;
  }
  throw new Error(`"remove" operation targets a non-container parent at "${path}"`);
}

function applyReplace(doc: unknown, path: string, value: unknown): unknown {
  if (value === undefined) {
    throw new Error(`"replace" operation at "${path}" is missing a "value" field`);
  }
  const tokens = parsePointer(path);
  if (tokens.length === 0) {
    return deepClone(value);
  }
  const { parent, lastToken } = resolveParent(doc, tokens);
  if (Array.isArray(parent)) {
    const index = parseArrayIndex(lastToken, parent.length, false);
    if (index < 0 || index >= parent.length) {
      throw new Error(`"replace" array index out of bounds at "${path}"`);
    }
    parent[index] = deepClone(value);
    return doc;
  }
  if (isPlainObject(parent)) {
    if (!Object.prototype.hasOwnProperty.call(parent, lastToken)) {
      throw new Error(`"replace" targets missing object key at "${path}"`);
    }
    parent[lastToken] = deepClone(value);
    return doc;
  }
  throw new Error(`"replace" operation targets a non-container parent at "${path}"`);
}

function applyMove(doc: unknown, operation: JsonPatchOperation): unknown {
  if (operation.from === undefined) {
    throw new Error(`"move" operation at "${operation.path}" is missing a "from" field`);
  }
  if (operation.path.startsWith(`${operation.from}/`) || operation.path === operation.from) {
    throw new Error(
      `"move" operation "from" ("${operation.from}") cannot be a prefix of "path" ("${operation.path}")`
    );
  }
  const value = getValueAtPointer(doc, operation.from);
  const afterRemove = applyRemove(doc, operation.from);
  return applyAdd(afterRemove, operation.path, deepClone(value));
}

function applyCopy(doc: unknown, operation: JsonPatchOperation): unknown {
  if (operation.from === undefined) {
    throw new Error(`"copy" operation at "${operation.path}" is missing a "from" field`);
  }
  const value = getValueAtPointer(doc, operation.from);
  return applyAdd(doc, operation.path, deepClone(value));
}

function applyTest(doc: unknown, path: string, expected: unknown): void {
  const actual = getValueAtPointer(doc, path);
  if (!deepEqual(actual, expected)) {
    throw new Error(
      `"test" operation failed at "${path}": value does not match expected value`
    );
  }
}

// Re-exported for callers that need direct access to the RFC 6901 pointer
// parsing behavior (e.g. for building custom tooling around patches).
export const jsonPointer = {
  parse: parsePointer,
  escapeToken,
  unescapeToken,
};
