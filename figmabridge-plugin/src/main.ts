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

import {
  ANCHOR_PLUGIN_DATA_KEY,
  PANEL_NODE_TYPES,
  changesAffectAnchor,
  collectNodeIds,
  findPanels,
  isWithin,
} from "./anchor";
import type { NodeChangeLike, PanelLike } from "./anchor";
import { LOGIC_PLUGIN_DATA_KEY, defaultGraph, nameGraphActions, parseStoredGraph, sanitizeGraph } from "./logic";
import { extractDocument } from "./extractor";
import { IRDocument, IRLogicGraph } from "./ir-types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const UI_WIDTH = 340;
const UI_HEIGHT = 600;
const DOCUMENT_CHANGE_DEBOUNCE_MS = 150;
const SELECTION_CHANGE_DEBOUNCE_MS = 300;

// ---------------------------------------------------------------------------
// Message types exchanged with the UI thread
// ---------------------------------------------------------------------------

type MainToUiMessage =
  | { type: "extraction"; reason: string; document: IRDocument }
  | { type: "image"; imageHash: string; bytes: Uint8Array }
  | { type: "anchor"; name: string | null }
  | { type: "selection"; selection: SelectionInfo | null }
  | { type: "error"; message: string };

/** What the action editor needs to know about the selected layer. */
interface SelectionInfo {
  id: string;
  name: string;
  /** The layer's logic graph, or a fresh one with just On Clicked. */
  graph: IRLogicGraph;
  /** Top-level frames on the page: the screens a click can go to. */
  screens: Array<{ id: string; name: string }>;
  /** Layers in the same screen as the selection: what a click can show or hide. */
  layers: Array<{ id: string; name: string }>;
}

type UiToMainMessage =
  | { type: "request-full-sync" }
  | { type: "anchor-selection" }
  | { type: "clear-anchor" }
  | { type: "set-logic"; nodeId: string; graph: unknown }
  | { type: "resize"; width: number; height: number }
  | { type: "close" };

const UI_MESSAGE_TYPES = ["request-full-sync", "anchor-selection", "clear-anchor", "set-logic", "resize", "close"];

function isUiToMainMessage(value: unknown): value is UiToMainMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown };
  return typeof v.type === "string" && UI_MESSAGE_TYPES.indexOf(v.type) !== -1;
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
    // there is nowhere left to report the error â€” log to the plugin console.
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

// ---------------------------------------------------------------------------
// Anchor: a panel that stays the sync root whatever is selected
// ---------------------------------------------------------------------------

/** Id of the panel anchored on the current page, or null when following the selection. */
let anchorId: string | null = null;
/** Node ids in the last extraction of the anchor, to recognise deletions inside it. */
let anchoredNodeIds: Set<string> = new Set();

function notify(message: string): void {
  try {
    figma.notify(message);
  } catch {
    // Notifications are a courtesy; never let one break a sync.
  }
}

/** Reads the anchor the current page remembers from an earlier run. */
function loadAnchorForCurrentPage(): void {
  try {
    const stored = figma.currentPage.getPluginData(ANCHOR_PLUGIN_DATA_KEY);
    anchorId = stored.length > 0 ? stored : null;
  } catch {
    anchorId = null;
  }
  anchoredNodeIds = new Set();
}

function setAnchor(node: SceneNode | null): void {
  anchorId = node ? node.id : null;
  anchoredNodeIds = new Set();
  try {
    figma.currentPage.setPluginData(ANCHOR_PLUGIN_DATA_KEY, anchorId ?? "");
  } catch (err) {
    reportError("Failed to remember the anchor", err);
  }
  postToUi({ type: "anchor", name: node ? node.name : null });
}

function isPanel(node: BaseNode): node is SceneNode {
  return (PANEL_NODE_TYPES as readonly string[]).indexOf(node.type) !== -1;
}

/** The anchored node, or null if nothing is anchored or it no longer exists on this page. */
async function resolveAnchor(): Promise<SceneNode | null> {
  if (anchorId === null) return null;
  try {
    const node = await figma.getNodeByIdAsync(anchorId);
    if (node && !node.removed && node.type !== "PAGE" && node.type !== "DOCUMENT" && isWithin(node, figma.currentPage.id)) {
      return node as SceneNode;
    }
  } catch {
    // Fall through: treat an unreadable anchor as gone.
  }
  setAnchor(null);
  notify("FigmaBridge: the anchored panel is gone; following the selection again");
  return null;
}

/** Anchors the single selected panel. Returns false (and says why) if that is not possible. */
function anchorSelection(): boolean {
  const selection = figma.currentPage.selection;
  if (selection.length !== 1) {
    notify("FigmaBridge: select exactly one frame to anchor");
    return false;
  }
  if (!isPanel(selection[0])) {
    notify("FigmaBridge: only frames, components, sections and groups can be anchored");
    return false;
  }
  setAnchor(selection[0]);
  notify(`FigmaBridge: anchored "${selection[0].name}"`);
  return true;
}

/** Every anchorable panel on the current page. */
function listPanels(): PanelLike[] {
  try {
    return figma.currentPage
      .findAllWithCriteria({ types: PANEL_NODE_TYPES.slice() })
      .map((node) => ({ id: node.id, name: node.name }));
  } catch (err) {
    reportError("Failed to list panels", err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Action editor
// ---------------------------------------------------------------------------

/** At most this many layers are offered as show/hide targets. */
const MAX_TARGET_LAYERS = 400;

/** The top-level frame (screen) that holds `node`, or null. */
function screenOf(node: BaseNode): SceneNode | null {
  let current: BaseNode | null = node;
  while (current && current.parent && current.parent.type !== "PAGE") {
    current = current.parent;
  }
  return current && current.parent && current.parent.type === "PAGE" ? (current as SceneNode) : null;
}

/** Tells the panel about the selected layer and its logic; null when not exactly one layer is selected. */
async function postSelection(): Promise<void> {
  const selection = figma.currentPage.selection;
  if (selection.length !== 1) {
    postToUi({ type: "selection", selection: null });
    return;
  }
  const node = selection[0];
  const names = new Map<string, string>();
  const screens: Array<{ id: string; name: string }> = [];
  for (const child of figma.currentPage.children) {
    if (child.type === "FRAME" || child.type === "COMPONENT" || child.type === "SECTION") {
      screens.push({ id: child.id, name: child.name });
      names.set(child.id, child.name);
    }
  }

  const layers: Array<{ id: string; name: string }> = [];
  const screen = screenOf(node);
  if (screen && "findAll" in screen) {
    for (const layer of (screen as FrameNode).findAll(() => true)) {
      if (layers.length >= MAX_TARGET_LAYERS) break;
      if (layer.id !== node.id) {
        layers.push({ id: layer.id, name: layer.name });
        names.set(layer.id, layer.name);
      }
    }
  }

  const graph = parseStoredGraph(node.getPluginData(LOGIC_PLUGIN_DATA_KEY)) ?? defaultGraph();
  await nameGraphActions(graph, async (id) => names.get(id) ?? (await nameOf(id)));
  postToUi({ type: "selection", selection: { id: node.id, name: node.name, graph, screens, layers } });
}

/** A graph worth storing: anything beyond a lone, unwired event. */
function hasLogic(graph: IRLogicGraph): boolean {
  return graph.links.length > 0 || graph.nodes.some((node) => node.event === undefined);
}

async function nameOf(id: string): Promise<string | undefined> {
  try {
    const found = await figma.getNodeByIdAsync(id);
    return found ? found.name : undefined;
  } catch {
    return undefined;
  }
}

/** Saves the logic graph on the layer and re-syncs. */
async function setLogic(nodeId: string, graph: unknown): Promise<void> {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node || node.removed || node.type === "PAGE" || node.type === "DOCUMENT") {
    notify("FigmaBridge: that layer no longer exists");
    return;
  }
  const clean = sanitizeGraph(graph);
  // A lone unwired event is what a fresh editor shows; it is not logic yet.
  node.setPluginData(LOGIC_PLUGIN_DATA_KEY, hasLogic(clean) ? JSON.stringify(clean) : "");
  // Plugin data changes are not reported as edits, so sync explicitly.
  scheduleDocumentChangeExtraction();
}

/**
 * Picks the extraction root: the anchored panel if there is one, otherwise
 * the current selection if it is a single node, otherwise the whole page.
 */
async function pickExtractionRoot(): Promise<BaseNode> {
  const anchor = await resolveAnchor();
  if (anchor) {
    return anchor;
  }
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
    const root = await pickExtractionRoot();
    const { document, imageHashes, rasters } = await extractDocument(root);
    rasters.forEach((bytes, key) => postToUi({ type: "image", imageHash: key, bytes }));
    if (anchorId !== null && root.id === anchorId) {
      anchoredNodeIds = collectNodeIds(document.root);
    }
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

function onNodeChange(event: { nodeChanges: readonly NodeChangeLike[] }): void {
  try {
    // With a panel anchored, edits elsewhere on the page are not ours to push.
    if (anchorId !== null && event && event.nodeChanges && !changesAffectAnchor(event.nodeChanges, anchorId, anchoredNodeIds)) {
      return;
    }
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
        // Each page remembers its own anchor.
        loadAnchorForCurrentPage();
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
        postSelection().catch((err) => reportError("Failed to read the selected layer", err));
        // An anchored panel stays the sync root whatever is selected.
        if (anchorId !== null) return;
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

      if (msg.type === "set-logic") {
        setLogic(msg.nodeId, msg.graph).catch((err) => reportError("Failed to save the logic", err));
        return;
      }

      if (msg.type === "resize") {
        // The logic editor needs room; the panel goes back to its own size after.
        const width = Math.max(UI_WIDTH, Math.min(1600, Math.round(msg.width)));
        const height = Math.max(UI_HEIGHT, Math.min(1200, Math.round(msg.height)));
        figma.ui.resize(width, height);
        return;
      }

      if (msg.type === "anchor-selection" || msg.type === "clear-anchor") {
        const changed = msg.type === "anchor-selection" ? anchorSelection() : (setAnchor(null), true);
        if (changed) {
          runExtractionAndNotify(msg.type === "anchor-selection" ? "anchored" : "anchor cleared").catch((err) => {
            reportError("Unhandled error during extraction after an anchor change", err);
          });
        }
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

/**
 * Applies a menu command before the UI opens. Every command then carries on
 * into the normal panel, so "Anchor panel by name" leaves the plugin running
 * and syncing the panel it anchored.
 */
async function applyCommand(command: string, parameters: ParameterValues | undefined): Promise<void> {
  if (command === "anchor-selection") {
    anchorSelection();
  } else if (command === "clear-anchor") {
    setAnchor(null);
    notify("FigmaBridge: anchor cleared; following the selection");
  } else if (command === "anchor-by-name") {
    const picked = parameters ? (parameters.panel as PanelLike | string | undefined) : undefined;
    // A suggestion carries the node id; typed text is matched by name.
    const id = typeof picked === "string" ? (findPanels(listPanels(), picked, 1)[0] || { id: "" }).id : picked ? picked.id : "";
    const node = id ? await figma.getNodeByIdAsync(id) : null;
    if (node && !node.removed && isPanel(node)) {
      setAnchor(node);
      notify(`FigmaBridge: anchored "${node.name}"`);
    } else {
      notify("FigmaBridge: no panel with that name on this page");
    }
  }
}

async function main(command: string, parameters: ParameterValues | undefined): Promise<void> {
  loadAnchorForCurrentPage();

  try {
    figma.showUI(__html__, { width: UI_WIDTH, height: UI_HEIGHT });
  } catch (err) {
    // If showUI itself fails there's no UI to report to; log and abort.
    // eslint-disable-next-line no-console
    console.error("[FigmaBridge/main] figma.showUI failed:", err);
    return;
  }

  try {
    await applyCommand(command, parameters);
  } catch (err) {
    reportError(`Command "${command}" failed`, err);
  }

  registerUiMessageHandler();
  registerFigmaEventHandlers();

  // Kick off the initial full extraction once the UI has had a chance to
  // attach its message listener. A microtask/short delay avoids a race
  // where postMessage fires before the iframe's script has executed.
  setTimeout(() => {
    resolveAnchor()
      .then((anchor) => {
        postToUi({ type: "anchor", name: anchor ? anchor.name : null });
        return postSelection().then(() => runExtractionAndNotify("initial"));
      })
      .catch((err) => {
        reportError("Unhandled error during initial extraction", err);
      });
  }, 0);
}

// Suggestions for the "Panel" parameter of "Anchor panel by name".
figma.parameters.on("input", ({ key, query, result }: ParameterInputEvent) => {
  if (key !== "panel") {
    result.setSuggestions([]);
    return;
  }
  const matches = findPanels(listPanels(), query);
  if (matches.length === 0) {
    result.setError("No frame with that name on this page");
    return;
  }
  result.setSuggestions(matches.map((panel) => ({ name: panel.name, data: { id: panel.id, name: panel.name } })));
});

// "run" fires for every launch: at once for plain commands, and after the
// parameter has been entered for "Anchor panel by name".
figma.on("run", ({ command, parameters }: RunEvent) => {
  main(command, parameters).catch((err) => {
    // eslint-disable-next-line no-console
    console.error("[FigmaBridge/main] start-up failed:", err);
  });
});
