/**
 * main.ts
 *
 * Figma plugin main-thread entry point. Responsible for:
 *  - Showing the plugin UI (dist/ui.html, bundled separately by build.js).
 *  - Performing the initial full extraction (selection if present, else the
 *    current page) and posting it to the UI.
 *  - Watching the current page, the selection and local styles, re-syncing with
 *    debouncing so rapid edits don't flood the bridge server.
 *  - Handling messages from the UI (manual re-sync request, close).
 *
 * The main thread has no WebSocket/DOM access, so all networking happens in
 * ui.html; this file only talks to the UI via figma.ui.postMessage /
 * figma.ui.onmessage.
 */

import { extractDocument } from "./extractor";
import { IRDocument } from "./ir-types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const UI_WIDTH = 340;
const UI_HEIGHT = 480;
const DOCUMENT_CHANGE_DEBOUNCE_MS = 150;
const SELECTION_CHANGE_DEBOUNCE_MS = 300;

// ---------------------------------------------------------------------------
// Message types exchanged with the UI thread
// ---------------------------------------------------------------------------

type MainToUiMessage =
  | { type: "extraction"; reason: string; document: IRDocument }
  | { type: "image"; imageHash: string; bytes: Uint8Array }
  | { type: "error"; message: string };

type UiToMainMessage = { type: "request-full-sync" } | { type: "close" };

function isUiToMainMessage(value: unknown): value is UiToMainMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown };
  return v.type === "request-full-sync" || v.type === "close";
}

// ---------------------------------------------------------------------------
// Debounce timers
// ---------------------------------------------------------------------------

let documentChangeTimer: ReturnType<typeof setTimeout> | null = null;
let selectionChangeTimer: ReturnType<typeof setTimeout> | null = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function postToUi(message: MainToUiMessage): void {
  try {
    figma.ui.postMessage(message);
  } catch (err) {
    // If postMessage itself throws (e.g. UI not ready / already closed),
    // there is nowhere left to report the error — log to the plugin console.
    // eslint-disable-next-line no-console
    console.error("[FigmaBridge/main] Failed to post message to UI:", err);
  }
}

function reportError(context: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  // eslint-disable-next-line no-console
  console.error(`[FigmaBridge/main] ${context}: ${message}`);
  postToUi({ type: "error", message: `${context}: ${message}` });
}

/**
 * Determines whether the current editor context actually exposes a usable
 * document (guards against Dev Mode "inspect" contexts or other restricted
 * modes where document access may be partially unavailable).
 */
function hasDocumentAccess(): boolean {
  try {
    return !!figma.root && !!figma.currentPage;
  } catch {
    return false;
  }
}

/**
 * Picks the extraction root: the current selection if non-empty, otherwise
 * the whole current page.
 */
function pickExtractionRoot(): BaseNode {
  try {
    const selection = figma.currentPage.selection;
    if (selection && selection.length === 1) {
      return selection[0];
    }
    if (selection && selection.length > 1) {
      // Multiple nodes selected: fall back to the page so we produce one
      // coherent tree rather than an arbitrary single node.
      return figma.currentPage;
    }
    return figma.currentPage;
  } catch (err) {
    reportError("Failed to determine extraction root; falling back to current page", err);
    return figma.currentPage;
  }
}

/** Figma image hashes whose bytes the UI thread already holds. */
const deliveredImages: Set<string> = new Set();

/** Posts the bytes of every not-yet-delivered image to the UI thread. */
async function deliverImages(imageHashes: string[]): Promise<void> {
  for (const imageHash of imageHashes) {
    if (deliveredImages.has(imageHash)) continue;
    try {
      const image = figma.getImageByHash(imageHash);
      if (!image) continue;
      const bytes = await image.getBytesAsync();
      postToUi({ type: "image", imageHash, bytes });
      deliveredImages.add(imageHash);
    } catch (err) {
      reportError(`Failed to read image ${imageHash}`, err);
    }
  }
}

async function runExtractionAndNotify(reason: string): Promise<void> {
  if (!hasDocumentAccess()) {
    reportError(
      "runExtractionAndNotify",
      new Error("No document access in the current editor context (e.g. restricted Dev Mode view)")
    );
    return;
  }

  try {
    const root = pickExtractionRoot();
    const { document, imageHashes } = await extractDocument(root);
    // Images go first so the UI can resolve the document's image hashes
    // into assets by the time the document itself arrives.
    await deliverImages(imageHashes);
    postToUi({ type: "extraction", reason, document });
  } catch (err) {
    reportError("Extraction failed", err);
  }
}

// ---------------------------------------------------------------------------
// Debounced handlers
// ---------------------------------------------------------------------------

function scheduleDocumentChangeExtraction(): void {
  if (documentChangeTimer !== null) {
    clearTimeout(documentChangeTimer);
  }
  documentChangeTimer = setTimeout(() => {
    documentChangeTimer = null;
    // Re-extract the whole root for correctness: one change event can
    // touch arbitrary nested nodes, and the daemon turns consecutive
    // snapshots into minimal patches anyway.
    runExtractionAndNotify("edit").catch((err) => {
      reportError("Unhandled error during extraction after an edit", err);
    });
  }, DOCUMENT_CHANGE_DEBOUNCE_MS);
}

function scheduleSelectionOrPageChangeExtraction(reason: string): void {
  if (selectionChangeTimer !== null) {
    clearTimeout(selectionChangeTimer);
  }
  selectionChangeTimer = setTimeout(() => {
    selectionChangeTimer = null;
    runExtractionAndNotify(reason).catch((err) => {
      reportError(`Unhandled error during ${reason} extraction`, err);
    });
  }, SELECTION_CHANGE_DEBOUNCE_MS);
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

/** The page whose "nodechange" events are currently being listened to. */
let watchedPage: PageNode | null = null;

function onNodeChange(): void {
  try {
    scheduleDocumentChangeExtraction();
  } catch (err) {
    reportError("nodechange handler failed", err);
  }
}

/**
 * Listens for edits on the current page. The plugin declares
 * `documentAccess: "dynamic-page"`, under which the document-wide
 * "documentchange" event would require loading every page of the file
 * first; the page-scoped "nodechange" event does not, and the current page
 * is all this plugin ever syncs.
 */
function watchCurrentPage(): void {
  try {
    if (watchedPage) {
      try {
        watchedPage.off("nodechange", onNodeChange);
      } catch {
        // The previous page may have been deleted; nothing to detach from.
      }
    }
    watchedPage = figma.currentPage;
    watchedPage.on("nodechange", onNodeChange);
  } catch (err) {
    reportError("Failed to watch the current page for changes", err);
  }
}

function registerFigmaEventHandlers(): void {
  watchCurrentPage();

  try {
    figma.on("currentpagechange", () => {
      try {
        watchCurrentPage();
        scheduleSelectionOrPageChangeExtraction("currentpagechange");
      } catch (err) {
        reportError("currentpagechange handler failed", err);
      }
    });
  } catch (err) {
    reportError("Failed to register currentpagechange listener", err);
  }

  try {
    figma.on("selectionchange", () => {
      try {
        scheduleSelectionOrPageChangeExtraction("selectionchange");
      } catch (err) {
        reportError("selectionchange handler failed", err);
      }
    });
  } catch (err) {
    reportError("Failed to register selectionchange listener", err);
  }

  try {
    // Local styles feed the design tokens; re-sync when they change.
    figma.on("stylechange", () => {
      try {
        scheduleDocumentChangeExtraction();
      } catch (err) {
        reportError("stylechange handler failed", err);
      }
    });
  } catch (err) {
    reportError("Failed to register stylechange listener", err);
  }
}

function registerUiMessageHandler(): void {
  figma.ui.onmessage = (msg: unknown) => {
    try {
      if (!isUiToMainMessage(msg)) {
        reportError("registerUiMessageHandler", new Error(`Received malformed message from UI: ${JSON.stringify(msg)}`));
        return;
      }

      if (msg.type === "request-full-sync") {
        runExtractionAndNotify("request-full-sync").catch((err) => {
          reportError("Unhandled error during request-full-sync extraction", err);
        });
        return;
      }

      if (msg.type === "close") {
        try {
          figma.closePlugin();
        } catch (err) {
          reportError("Failed to close plugin", err);
        }
        return;
      }
    } catch (err) {
      reportError("UI message handler crashed", err);
    }
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function main(): void {
  try {
    figma.showUI(__html__, { width: UI_WIDTH, height: UI_HEIGHT });
  } catch (err) {
    // If showUI itself fails there's no UI to report to; log and abort.
    // eslint-disable-next-line no-console
    console.error("[FigmaBridge/main] figma.showUI failed:", err);
    return;
  }

  registerUiMessageHandler();
  registerFigmaEventHandlers();

  // Kick off the initial full extraction once the UI has had a chance to
  // attach its message listener. A microtask/short delay avoids a race
  // where postMessage fires before the iframe's script has executed.
  setTimeout(() => {
    runExtractionAndNotify("initial").catch((err) => {
      reportError("Unhandled error during initial extraction", err);
    });
  }, 0);
}

main();
