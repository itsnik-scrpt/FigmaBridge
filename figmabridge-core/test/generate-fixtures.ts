/**
 * Regenerates the shared conformance fixtures in /fixtures from the core
 * test documents and the demo design:
 *
 *   npm run fixtures:generate -w figmabridge-core
 *
 * The fixtures are committed. Every implementation (the TS validators here,
 * the Unity C# parser) must accept the valid ones, reject the invalid ones,
 * and reproduce each patch case's `after` from its `before` and `patch`.
 */

import * as fs from "fs";
import * as path from "path";
import { makeMinimalDocument, makeRichDocument, withPath, clone } from "./fixtures";
import { diffJson } from "../src";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const demo = require("../../demo/document.js");

const out = path.join(__dirname, "..", "..", "fixtures");
/** Valid documents are pretty-printed for reading; the bulkier cases are kept on one line. */
const write = (rel: string, value: unknown, pretty = true) =>
  fs.writeFileSync(path.join(out, rel), JSON.stringify(value, null, pretty ? 2 : undefined) + "\n");

write("valid/minimal.json", makeMinimalDocument());
write("valid/rich.json", makeRichDocument());
write("valid/demo-main-menu.json", demo.createDocument(demo.initialState()));

const invalid: Array<[string, string, string, unknown]> = [
  ["wrong-schema-version", "schemaVersion must be the string \"1.0.0\"", "schemaVersion", "2.0.0"],
  ["missing-root", "root is required", "root", undefined],
  ["unknown-node-type", "ELLIPSE is not an IR node type", "root.type", "ELLIPSE"],
  ["opacity-out-of-range", "opacity must be within [0, 1]", "root.opacity", 1.5],
  ["unknown-layout-mode", "GRID is not a layout mode", "root.layout.mode", "GRID"],
  ["legacy-dimension-mode", "dimension modes are FIXED, HUG_CONTENT, FILL_CONTAINER", "root.layout.width.mode", "AUTO"],
  ["flat-padding", "padding must be an object with four sides", "root.layout.padding", 8],
  ["position-missing-y", "position needs both x and y", "root.children.3.layout.position.y", undefined],
  ["unknown-paint-type", "GRADIENT_ANGULAR is not an IR paint type", "root.style.fills.0.type", "GRADIENT_ANGULAR"],
  ["crop-scale-mode", "image scale modes are FILL, FIT, TILE, STRETCH", "root.children.2.image.scaleMode", "CROP"],
  ["gradient-transform-length", "gradientTransform has exactly six numbers", "root.children.3.style.fills.0.gradientTransform", [1, 0, 0, 1]],
  ["shadow-without-offset", "shadows require an offset", "root.children.3.style.effects.0.offset", undefined],
  ["font-weight-out-of-range", "fontWeight must be within [100, 900]", "root.children.0.text.fontWeight", 950],
  ["vector-geometry-as-string", "fillGeometry is a list of {windingRule, data}", "root.children.1.vector.fillGeometry", "M0 0L10 10Z"],
  ["variant-properties-as-list", "variantProperties is a string-to-string record", "root.children.3.variantProperties", [{ key: "State", value: "Hover" }]],
  ["asset-hash-not-sha256", "asset hashes are 64 lowercase hex characters", "assets.0.hash", "abc123"],
  ["unknown-asset-type", "IMAGE is not an asset type", "assets.0.type", "IMAGE"],
  ["tokens-as-entries", "tokens has colors, typography, spacing and radii", "tokens", { entries: [] }],
];
for (const [name, reason, at, value] of invalid) {
  write(`invalid/${name}.json`, { reason, document: withPath(makeRichDocument(), at, value) }, false);
}

const state0 = demo.initialState();
const patchCases: Array<[string, string, unknown, unknown]> = [];
let state = state0;
demo.EDITS.slice(0, 4).forEach((edit: (s: unknown) => [string, typeof state0], index: number) => {
  const [description, next] = edit(state);
  patchCases.push([`demo-${String(index + 1).padStart(2, "0")}`, description, demo.createDocument(state), demo.createDocument(next)]);
  state = next;
});
const rich = makeRichDocument();
const edited = clone(rich);
edited.root.children.splice(1, 1);
edited.root.children[0].text!.characters = "Changed";
edited.tokens.colors["a/b~c"] = { r: 1, g: 0, b: 0, a: 1 };
delete (edited.tokens.spacing as Record<string, number>).sm;
edited.assets = [];
patchCases.push(["rich-structural", "remove a node, edit text, add an escaped token key, clear assets", rich, edited]);
patchCases.push(["minimal-to-rich", "replace nearly everything", makeMinimalDocument(), makeRichDocument()]);
for (const [name, description, before, after] of patchCases) {
  write(`patch/${name}.json`, { description, before, patch: diffJson(before, after), after }, false);
}
const handWritten = {
  description: "every RFC 6902 operation, including copy from a nested path and an appending add",
  before: { list: ["a", "b"], map: { "x/y": 1, keep: true }, n: 1 },
  patch: [
    { op: "test", path: "/n", value: 1 },
    { op: "add", path: "/list/-", value: "c" },
    { op: "add", path: "/list/0", value: "first" },
    { op: "copy", from: "/map", path: "/copy" },
    { op: "move", from: "/list/1", path: "/moved" },
    { op: "replace", path: "/map/x~1y", value: 2 },
    { op: "remove", path: "/n" },
  ],
  after: { list: ["first", "b", "c"], map: { "x/y": 2, keep: true }, copy: { "x/y": 1, keep: true }, moved: "a" },
};
write("patch/all-operations.json", handWritten);
console.log("fixtures written");
