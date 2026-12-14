/**
 * Runs the shared conformance fixtures in /fixtures through the TypeScript
 * implementation. The Unity C# parser runs against the same files.
 */

import * as fs from "fs";
import * as path from "path";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import jsonSchema from "../FigmaBridgeIR.v1.json";
import { applyJsonPatch, diffJson, safeValidateIRDocument } from "../src";
import type { JsonPatchOperation } from "../src";

const FIXTURES = path.join(__dirname, "..", "..", "fixtures");

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(jsonSchema);
const schemaAccepts = ajv.getSchema(`${jsonSchema.$id}#/definitions/IRDocument`)!;

interface InvalidFixture {
  reason: string;
  document: unknown;
}

interface PatchFixture {
  description: string;
  before: unknown;
  patch: JsonPatchOperation[];
  after: unknown;
}

function load<T>(directory: string): Array<[string, T]> {
  return fs
    .readdirSync(path.join(FIXTURES, directory))
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => [file, JSON.parse(fs.readFileSync(path.join(FIXTURES, directory, file), "utf8")) as T]);
}

describe("fixtures/valid", () => {
  const cases = load<unknown>("valid");

  it("has fixtures", () => {
    expect(cases.length).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("%s is accepted by zod and the JSON Schema", (_file, document) => {
    const result = safeValidateIRDocument(document);
    expect(result.success ? "" : result.error.message).toBe("");
    expect(schemaAccepts(document)).toBe(true);
  });
});

describe("fixtures/invalid", () => {
  const cases = load<InvalidFixture>("invalid");

  it("has fixtures", () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  it.each(cases)("%s is rejected by zod and the JSON Schema", (_file, fixture) => {
    expect(typeof fixture.reason).toBe("string");
    expect(safeValidateIRDocument(fixture.document).success).toBe(false);
    expect(schemaAccepts(fixture.document)).toBe(false);
  });
});

describe("fixtures/patch", () => {
  const cases = load<PatchFixture>("patch");

  it("has fixtures", () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases)("%s: applying the patch to `before` gives `after`", (_file, fixture) => {
    expect(applyJsonPatch(fixture.before, fixture.patch)).toEqual(fixture.after);
  });

  it.each(cases)("%s: diffing `before` and `after` roundtrips", (_file, fixture) => {
    expect(applyJsonPatch(fixture.before, diffJson(fixture.before, fixture.after))).toEqual(fixture.after);
  });
});
