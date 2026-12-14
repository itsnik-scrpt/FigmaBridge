/**
 * build.js
 *
 * Plain Node build script (no ts-node required) that:
 *   1. Bundles src/main.ts -> dist/main.js using esbuild's JS API
 *      (format: iife, target: es2017, bundle: true), suitable for Figma's
 *      plugin main-thread sandbox (no ESM/CJS module system available).
 *   2. Bundles src/ui.ts the same way and inlines the result into
 *      src/ui.html -> dist/ui.html. Figma loads the UI as a single HTML
 *      string, so its script cannot be a separate file.
 *
 * Usage:
 *   node build.js            one-off production build
 *   node build.js --watch    incremental rebuild on file changes
 */

"use strict";

const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const ROOT_DIR = __dirname;
const SRC_DIR = path.join(ROOT_DIR, "src");
const DIST_DIR = path.join(ROOT_DIR, "dist");

const ENTRY_POINT = path.join(SRC_DIR, "main.ts");
const OUTFILE = path.join(DIST_DIR, "main.js");
const UI_SRC = path.join(SRC_DIR, "ui.html");
const UI_DEST = path.join(DIST_DIR, "ui.html");

function ensureDistDir() {
  if (!fs.existsSync(DIST_DIR)) {
    fs.mkdirSync(DIST_DIR, { recursive: true });
  }
}

const UI_ENTRY_POINT = path.join(SRC_DIR, "ui.ts");
const UI_SCRIPT_PLACEHOLDER = "/*__FIGMABRIDGE_UI_SCRIPT__*/";

async function buildUiHtml() {
  const html = fs.readFileSync(UI_SRC, "utf8");
  if (!html.includes(UI_SCRIPT_PLACEHOLDER)) {
    throw new Error(`${UI_SRC} is missing the ${UI_SCRIPT_PLACEHOLDER} placeholder`);
  }
  const result = await esbuild.build({
    entryPoints: [UI_ENTRY_POINT],
    bundle: true,
    format: "iife",
    target: "es2017",
    platform: "browser",
    write: false,
    logLevel: "silent",
  });
  // A literal "</script>" inside the bundle would end the inline script early.
  const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  fs.writeFileSync(UI_DEST, html.replace(UI_SCRIPT_PLACEHOLDER, () => script));
  // eslint-disable-next-line no-console
  console.log(`[build] Bundled ${path.relative(ROOT_DIR, UI_ENTRY_POINT)} into ${path.relative(ROOT_DIR, UI_DEST)}`);
}

/** @type {import('esbuild').BuildOptions} */
const esbuildOptions = {
  entryPoints: [ENTRY_POINT],
  outfile: OUTFILE,
  bundle: true,
  format: "iife",
  target: "es2017",
  platform: "browser",
  logLevel: "info",
  sourcemap: false,
  minify: false,
};

async function buildOnce() {
  ensureDistDir();
  try {
    await esbuild.build(esbuildOptions);
    // eslint-disable-next-line no-console
    console.log(`[build] Bundled ${path.relative(ROOT_DIR, ENTRY_POINT)} -> ${path.relative(ROOT_DIR, OUTFILE)}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[build] esbuild bundling failed:", err);
    process.exitCode = 1;
    throw err;
  }
  await buildUiHtml();
}

async function buildWatch() {
  await buildOnce();
  // eslint-disable-next-line no-console
  console.log("[build] Watching src/ for changes...");

  let pending = null;
  fs.watch(SRC_DIR, { persistent: true }, () => {
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      buildOnce().catch(() => {
        // buildOnce already reported the failure; keep watching.
      });
    }, 100);
  });
}

async function main() {
  const watchMode = process.argv.includes("--watch");
  if (watchMode) {
    await buildWatch();
  } else {
    await buildOnce();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[build] Build failed:", err);
  process.exitCode = 1;
});
