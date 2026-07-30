#!/usr/bin/env node
/**
 * figmabridge-daemon entry point.
 * ------------------------------------------------------------------------
 * Wires together config loading, the asset cache, the patch engine, the
 * message router, and the WebSocket server, then starts listening.
 *
 * Sync semantics:
 *  - When a plugin sends FULL_SYNC, the PatchEngine computes a delta
 *    against the last-synced state for that documentId.
 *      - If no prior state existed, the engines have nothing to diff
 *        against, so the raw FULL_SYNC is broadcast (this already happens
 *        in MessageRouter.handleFullSync at the wire level; here we keep
 *        PatchEngine's own baseline in sync so subsequent FULL_SYNCs can
 *        be diffed).
 *      - If prior state existed, a PATCH is broadcast to already-synced
 *        engines instead of the full document, saving bandwidth.
 *
 * Fatal vs non-fatal errors:
 *  - Uncaught exceptions and unhandled promise rejections are logged and
 *    the process continues running (a single bad message or asset should
 *    not take down the whole daemon).
 *  - Errors during startup (config validation, port binding) are fatal:
 *    they are logged and the process exits with a non-zero code, since
 *    there is nothing useful the daemon can do without a listening
 *    socket.
 */

import { ConfigError, loadConfig } from "./config";
import { logger } from "./logger";
import { AssetCache } from "./asset-cache";
import { PatchEngine } from "./patch-engine";
import { MessageRouter } from "./message-router";
import { BridgeDaemonServer } from "./server";
import { createMessageId } from "./vendor/ir";
import type { FullSyncMessage, PatchMessage } from "./vendor/ir";

const PROTOCOL_VERSION = "1.0.0";

function printBanner(port: number, host: string, cacheDir: string): void {
  const lines = [
    "",
    "  FigmaBridge Daemon",
    "  ------------------",
    `  protocol      : v${PROTOCOL_VERSION}`,
    `  listening on  : ws://${host}:${port}`,
    `  cache dir     : ${cacheDir}`,
    `  pid           : ${process.pid}`,
    "",
  ];
  process.stdout.write(lines.join("\n") + "\n");
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      logger.error("invalid configuration; exiting", { error: err.message });
    } else {
      logger.error("unexpected error while loading configuration; exiting", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    process.exit(1);
    return;
  }

  logger.info("starting figmabridge-daemon", {
    port: config.port,
    host: config.host,
    cacheDir: config.cacheDir,
    enableWebpConversion: config.enableWebpConversion,
  });

  const assetCache = new AssetCache(config.cacheDir, logger);
  try {
    await assetCache.init();
  } catch (err) {
    logger.error("failed to initialize asset cache; exiting", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
    return;
  }

  const patchEngine = new PatchEngine(logger);
  const router = new MessageRouter(assetCache, logger);

  // Keep PatchEngine's baseline in sync with every FULL_SYNC the router
  // receives from a plugin, and downgrade to a PATCH broadcast when the
  // engines already have a prior baseline for this document.
  router.on("fullSyncReceived", (documentId, message: FullSyncMessage) => {
    const hadPriorState = patchEngine.getState(documentId) !== null;
    const delta = patchEngine.computeDelta(documentId, message.document);

    if (hadPriorState && !delta.needsFullSync && router.listEngineClients().length > 0) {
      const patchMessage: PatchMessage = {
        id: createMessageId(),
        timestamp: Date.now(),
        type: "PATCH",
        documentId,
        baseVersion: delta.baseVersion,
        patches: delta.patches,
      };
      logger.debug("broadcasting PATCH derived from FULL_SYNC", {
        documentId,
        opCount: delta.patches.length,
      });
      router.broadcastToEngines(patchMessage);
    }
    // When there was no prior state, MessageRouter has already broadcast
    // the raw FULL_SYNC message to engines at the wire level, so no
    // further action is needed here.
  });

  router.on("patchReceived", (message: PatchMessage) => {
    try {
      patchEngine.apply(message.documentId, message.patches);
    } catch (err) {
      logger.warn("failed to apply incoming PATCH to local baseline; resetting document state", {
        documentId: message.documentId,
        error: err instanceof Error ? err.message : String(err),
      });
      patchEngine.reset(message.documentId);
    }
  });

  router.on("error", (err, context) => {
    logger.error("router error", { error: err.message, ...context });
  });

  router.on("assetStored", (message) => {
    logger.debug("asset stored and forwarded to engines", {
      hash: message.asset.hash,
      localPath: message.asset.localPath,
    });
  });

  assetCache.on("error", (err: unknown) => {
    logger.warn("asset cache watcher error", { error: err instanceof Error ? err.message : String(err) });
  });

  const server = new BridgeDaemonServer(config, router, assetCache, logger);

  try {
    await server.start();
  } catch (err) {
    logger.error("failed to start bridge daemon server; exiting", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
    return;
  }

  printBanner(config.port, config.host, config.cacheDir);
  logger.info("figmabridge-daemon is ready");
}

process.on("uncaughtException", (err) => {
  logger.error("uncaught exception", { error: err.message, stack: err.stack });
  // Intentionally do not exit: a single bad handler/message should not
  // take down the whole daemon once it is up and serving connections.
});

process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  logger.error("unhandled promise rejection", { error: message, stack });
});

main().catch((err) => {
  logger.error("fatal error during daemon startup", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
