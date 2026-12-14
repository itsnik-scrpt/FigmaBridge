#!/usr/bin/env node
/**
 * FigmaBridge demo: the whole pipeline on one machine, no Figma or game
 * engine required.
 *
 *   npm run demo
 *
 * Starts the daemon, then plays the part of the Figma plugin: it sends a
 * sample game menu and keeps "editing" it. Open the printed URL to watch
 * the browser preview receiver hot-reload each change from the daemon's
 * patches. Run the real Figma plugin instead and the same page shows your
 * own design.
 *
 *   --port <n>       daemon port (default 4300)
 *   --interval <ms>  time between edits (default 1800)
 *   --check          validate every demo document against the IR and exit
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const requireBuilt = (relative) => {
  const file = path.join(ROOT, relative);
  if (!fs.existsSync(file)) {
    console.error(`Missing ${relative}. Run \`npm run build\` first (or use \`npm run demo\`).`);
    process.exit(1);
  }
  return require(file);
};

const { validateIRDocument, createMessageId } = requireBuilt("figmabridge-core/dist/index.js");
const { createDocument, initialState, EDITS, ASSETS } = require("./document");

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : Number(process.argv[index + 1]);
}

function check() {
  let state = initialState();
  validateIRDocument(createDocument(state));
  for (const edit of EDITS) {
    const [description, next] = edit(state);
    try {
      validateIRDocument(createDocument(next));
    } catch (error) {
      console.error(`Demo document is invalid after "${description}": ${error.message}`);
      process.exit(1);
    }
    state = next;
  }
  console.log(`Demo documents are valid IR (${EDITS.length + 1} snapshots checked).`);
}

async function main() {
  if (process.argv.includes("--check")) {
    check();
    return;
  }

  const { createDaemon } = requireBuilt("figmabridge-daemon/dist/daemon.js");
  const { Logger } = requireBuilt("figmabridge-daemon/dist/logger.js");
  const WebSocket = require(path.join(ROOT, "node_modules", "ws"));

  const port = argument("--port", 4300);
  const interval = argument("--interval", 1800);

  // Keep the daemon's own log out of the way; the demo narrates instead.
  class QuietLogger extends Logger {
    child() {
      return this;
    }
    debug() {}
    info() {}
    warn(message, fields) {
      console.warn(`  daemon warning: ${message}`, fields || "");
    }
    error(message, fields) {
      console.error(`  daemon error: ${message}`, fields || "");
    }
  }

  const daemon = createDaemon(
    {
      port,
      host: "127.0.0.1",
      cacheDir: path.join(os.tmpdir(), "figmabridge-demo-cache"),
      maxPayloadBytes: 32 * 1024 * 1024,
      heartbeatIntervalMs: 10_000,
      enableWebpConversion: false,
      webpQuality: 85,
    },
    new QuietLogger(),
    { installSignalHandlers: false }
  );

  try {
    await daemon.start();
  } catch (error) {
    console.error(
      error.code === "EADDRINUSE"
        ? `Port ${port} is already in use. Stop the other daemon or pass --port <n>.`
        : `Could not start the daemon: ${error.message}`
    );
    process.exit(1);
  }

  const url = `http://127.0.0.1:${port}/`;
  console.log("");
  console.log("  FigmaBridge demo");
  console.log("  ----------------");
  console.log(`  Preview:  ${url}   <- open this in a browser`);
  console.log(`  Daemon:   ws://127.0.0.1:${port}`);
  console.log("  A simulated Figma plugin is editing a sample game menu. Ctrl+C to stop.");
  console.log("");

  const plugin = new WebSocket(`ws://127.0.0.1:${port}`);
  const send = (body) => plugin.send(JSON.stringify({ id: createMessageId(), timestamp: Date.now(), ...body }));
  await new Promise((resolve, reject) => {
    plugin.once("open", resolve);
    plugin.once("error", reject);
  });
  plugin.on("message", (data) => {
    const message = JSON.parse(data.toString());
    if (message.type === "ACK" && !message.ok) {
      console.error(`  daemon rejected a message: ${message.error}`);
    }
  });

  send({ type: "HELLO", clientType: "PLUGIN", clientName: "Demo plugin (simulated)", protocolVersion: "1.0.0" });

  let state = initialState();
  const sync = () => send({ type: "FULL_SYNC", document: validateIRDocument(createDocument(state)) });

  sync();
  for (const asset of ASSETS) {
    send({
      type: "ASSET",
      asset: { hash: asset.hash, type: asset.type, mimeType: asset.mimeType },
      dataBase64: asset.data.toString("base64"),
    });
  }
  console.log("  sent the initial design");

  let step = 0;
  const timer = setInterval(() => {
    const [description, next] = EDITS[step % EDITS.length](state);
    state = { ...next, tick: state.tick + 1 };
    step += 1;
    sync();
    const viewers = daemon.router.listEngineClients().length;
    console.log(`  edit ${String(step).padStart(3)}: ${description}  (${viewers} receiver${viewers === 1 ? "" : "s"} connected)`);
  }, interval);

  const shutdown = async () => {
    clearInterval(timer);
    plugin.close();
    await daemon.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
