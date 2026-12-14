#!/usr/bin/env node
/**
 * Keeps figmabridge-plugin/src/ir-types.ts identical to the canonical IR
 * definitions in figmabridge-core/src/ir.ts.
 *
 * The Figma plugin is bundled on its own and cannot import the core
 * package, so it carries a generated copy of the types instead.
 *
 *   node scripts/sync-ir-types.js          regenerate the copy
 *   node scripts/sync-ir-types.js --check  exit 1 if the copy is stale (CI)
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SOURCE = path.join(ROOT, "figmabridge-core", "src", "ir.ts");
const TARGET = path.join(ROOT, "figmabridge-plugin", "src", "ir-types.ts");

const HEADER = [
  "// GENERATED FILE - DO NOT EDIT.",
  "// Copied from figmabridge-core/src/ir.ts by scripts/sync-ir-types.js.",
  "// Edit the core file, then run `npm run sync:ir-types`.",
  "",
  "",
].join("\n");

const expected = HEADER + fs.readFileSync(SOURCE, "utf8");

if (process.argv.includes("--check")) {
  const actual = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (actual !== expected) {
    console.error(
      "figmabridge-plugin/src/ir-types.ts is out of date with figmabridge-core/src/ir.ts.\n" +
        "Run `npm run sync:ir-types` and commit the result."
    );
    process.exit(1);
  }
  console.log("ir-types.ts is in sync with figmabridge-core/src/ir.ts");
} else {
  fs.writeFileSync(TARGET, expected);
  console.log(`Wrote ${path.relative(ROOT, TARGET)}`);
}
