/**
 * createDaemon: wires together the asset cache, the patch engine, the
 * message router, and the WebSocket server into one startable unit.
 * ------------------------------------------------------------------------
 * Kept separate from `index.ts` (the CLI entry point) so the fully wired
 * daemon can be embedded in another process or driven by integration tests
 * without loading configuration from argv/env or touching `process`.
 *
 * The router and the patch engine share one baseline per document: the
 * router records every plugin FULL_SYNC/PATCH in the patch engine and uses
 * it to decide whether an engine needs the whole document or just a PATCH
 * (see message-router.ts for the routing rules).
 */

import type { DaemonConfig } from "./config";
import { Logger, logger as defaultLogger } from "./logger";
import { AssetCache } from "./asset-cache";
import { PatchEngine } from "./patch-engine";
import { MessageRouter } from "./message-router";
import { BridgeDaemonServer } from "./server";
import type { BridgeDaemonServerOptions } from "./server";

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
  const router = new MessageRouter(assetCache, logger, {
    patchEngine,
    enableWebpConversion: config.enableWebpConversion,
    webpQuality: config.webpQuality,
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
