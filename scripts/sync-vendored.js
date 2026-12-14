#!/usr/bin/env node
/**
 * Keeps the vendored copies of figmabridge-core sources identical to the
 * originals.
 *
 * The Figma plugin is bundled on its own and the daemon is built without a
 * dependency on the core package, so each carries generated copies of the
 * core files it needs. Edit the core file, never the copy.
 *
 *   node scripts/sync-vendored.js          regenerate the copies
 *   node scripts/sync-vendored.js --check  exit 1 if any copy is stale (CI)
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

/** [source, generated copy], both relative to the repository root. */
const COPIES = [
  ["figmabridge-core/src/ir.ts", "figmabridge-plugin/src/ir-types.ts"],
  ["figmabridge-core/src/diff.ts", "figmabridge-daemon/src/vendor/diff.ts"],
];

function generate(source) {
  const header = [
    "// GENERATED FILE - DO NOT EDIT.",
    `// Copied from ${source} by scripts/sync-vendored.js.`,
    "// Edit the core file, then run `npm run sync:vendored`.",
    "",
    "",
  ].join("\n");
  return header + toLf(fs.readFileSync(path.join(ROOT, source), "utf8"));
}

/**
 * Git may check files out with CRLF line endings (core.autocrlf on Windows).
 * Compare and generate with LF so the check does not depend on that setting.
 */
function toLf(text) {
  return text.replace(/\r\n/g, "\n");
}

const check = process.argv.includes("--check");
let stale = 0;

for (const [source, target] of COPIES) {
  const expected = generate(source);
  const targetPath = path.join(ROOT, target);
  if (check) {
    const actual = fs.existsSync(targetPath) ? toLf(fs.readFileSync(targetPath, "utf8")) : "";
    if (actual !== expected) {
      console.error(`${target} is out of date with ${source}.`);
      stale += 1;
    }
  } else {
    fs.writeFileSync(targetPath, expected);
    console.log(`Wrote ${target}`);
  }
}

if (check) {
  if (stale > 0) {
    console.error("Run `npm run sync:vendored` and commit the result.");
    process.exit(1);
  }
  console.log("Vendored copies are in sync with figmabridge-core.");
}
