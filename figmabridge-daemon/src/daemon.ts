/**
 * createDaemon: wires together the asset cache, the patch engine, the
 * message router, and the WebSocket server into one startable unit.
 * ------------------------------------------------------------------------
 * Kept separate from `index.ts` (the CLI entry point) so the fully wired
 * daemon can be embedded in another process or driven by integration tests
 * without loading configuration from argv/env or touching `process`.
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
 *        engines ahead of the full document.
 */

import type { DaemonConfig } from "./config";
import { Logger, logger as defaultLogger } from "./logger";
import { AssetCache } from "./asset-cache";
import { PatchEngine } from "./patch-engine";
import { MessageRouter } from "./message-router";
import { BridgeDaemonServer } from "./server";
import type { BridgeDaemonServerOptions } from "./server";
import { createMessageId } from "./vendor/ir";
import type { FullSyncMessage, PatchMessage } from "./vendor/ir";

export interface Daemon {
  readonly assetCache: AssetCache;
  readonly patchEngine: PatchEngine;
  readonly router: MessageRouter;
  readonly server: BridgeDaemonServer;
  /** Initializes the asset cache, then binds the server and starts accepting connections. */
  start(): Promise<void>;
  /** Closes all clients, the server, and the asset cache watcher. */
  stop(): Promise<void>;
}

export function createDaemon(
  config: DaemonConfig,
  logger: Logger = defaultLogger,
  serverOptions: BridgeDaemonServerOptions = {}
): Daemon {
  const assetCache = new AssetCache(config.cacheDir, logger);
  const patchEngine = new PatchEngine(logger);
  const router = new MessageRouter(assetCache, logger);

  // Keep PatchEngine's baseline in sync with every FULL_SYNC the router
  // receives from a plugin, and additionally broadcast a PATCH when the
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

  const server = new BridgeDaemonServer(config, router, assetCache, logger, serverOptions);

  return {
    assetCache,
    patchEngine,
    router,
    server,
    async start(): Promise<void> {
      await assetCache.init();
      await server.start();
    },
    stop: () => server.stop(),
  };
}
