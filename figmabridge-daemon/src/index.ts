#!/usr/bin/env node
/**
 * figmabridge-daemon entry point.
 * ------------------------------------------------------------------------
 * Loads configuration, builds the daemon via `createDaemon()`, starts
 * listening, and installs process-level error handlers.
 *
 * The wiring itself (and the sync semantics it implements) lives in
 * `daemon.ts` so it can be embedded and tested without starting a process.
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
import { createDaemon } from "./daemon";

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

  const daemon = createDaemon(config, logger);

  try {
    await daemon.start();
  } catch (err) {
    logger.error("failed to start figmabridge-daemon; exiting", {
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
