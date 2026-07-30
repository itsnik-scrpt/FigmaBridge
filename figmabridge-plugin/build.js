/**
 * build.js
 *
 * Plain Node build script (no ts-node required) that:
 *   1. Bundles src/main.ts -> dist/main.js using esbuild's JS API
 *      (format: iife, target: es2017, bundle: true), suitable for Figma's
 *      plugin main-thread sandbox (no ESM/CJS module system available).
 *   2. Copies src/ui.html -> dist/ui.html unchanged, since the UI's inline
 *      script is plain JS and requires no transpilation/bundling.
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

function copyUiHtml() {
  if (!fs.existsSync(UI_SRC)) {
    throw new Error(`UI source file not found at ${UI_SRC}`);
  }
  fs.copyFileSync(UI_SRC, UI_DEST);
  // eslint-disable-next-line no-console
  console.log(`[build] Copied ${path.relative(ROOT_DIR, UI_SRC)} -> ${path.relative(ROOT_DIR, UI_DEST)}`);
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
  copyUiHtml();
}

async function buildWatch() {
  ensureDistDir();
  copyUiHtml();

  const ctx = await esbuild.context(esbuildOptions);
  await ctx.watch();
  // eslint-disable-next-line no-console
  console.log("[build] Watching for changes in src/main.ts and its dependencies...");

  // Also watch ui.html directly since esbuild's watcher only tracks the
  // main.ts dependency graph, not standalone copied files.
  let copying = false;
  fs.watch(UI_SRC, { persistent: true }, () => {
    if (copying) return;
    copying = true;
    setTimeout(() => {
      try {
        copyUiHtml();
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error("[build] Failed to copy ui.html during watch:", err);
      } finally {
        copying = false;
      }
    }, 50);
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
