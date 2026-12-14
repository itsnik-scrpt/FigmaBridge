/**
 * ui.ts
 *
 * Plugin UI thread (the iframe created by figma.showUI). Bundled by
 * build.js and inlined into dist/ui.html.
 *
 * Receives extracted documents and image bytes from the plugin main thread
 * and streams them to the local FigmaBridge daemon: a FULL_SYNC for the
 * document, plus an ASSET for every image it references that the daemon
 * has not been sent on the current connection.
 */

import { describeAction } from "./actions";
import { GraphEditor } from "./graph-editor";
import { EVENT_TITLES, flattenEvent } from "./logic";
import { prepareImage, resolveDocumentImages } from "./assets";
import type { PreparedImage } from "./assets";
import type { BridgeMessage, IRDocument, IRLogicGraph, IRNode } from "./ir-types";
import { BridgeSocketClient } from "./ws-client";
import type { BridgeSocketState } from "./ws-client";

const WS_URL = "ws://localhost:4300";
const MAX_LOG_ENTRIES = 50;

type MainToUiMessage =
  | { type: "extraction"; reason: string; document: IRDocument }
  | { type: "image"; imageHash: string; bytes: Uint8Array }
  | { type: "anchor"; name: string | null }
  | { type: "selection"; selection: SelectionInfo | null }
  | { type: "error"; message: string };

interface SelectionInfo {
  id: string;
  name: string;
  graph: IRLogicGraph;
  screens: Array<{ id: string; name: string }>;
  layers: Array<{ id: string; name: string }>;
}

type UiToMainMessage =
  | { type: "request-full-sync" }
  | { type: "anchor-selection" }
  | { type: "clear-anchor" }
  | { type: "set-logic"; nodeId: string; graph: IRLogicGraph }
  | { type: "resize"; width: number; height: number }
  | { type: "close" };

type LogLevel = "info" | "success" | "error";

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`ui.html is missing #${id}`);
  }
  return element as T;
}

const statusDot = byId("statusDot");
const statusText = byId("statusText");
const syncBtn = byId<HTMLButtonElement>("syncBtn");
const autoReconnectToggle = byId<HTMLInputElement>("autoReconnectToggle");
const actionsTarget = byId("actionsTarget");
const actionList = byId<HTMLUListElement>("actionList");
const editLogicBtn = byId<HTMLButtonElement>("editLogicBtn");
const logicView = byId("logicView");
const logicTarget = byId("logicTarget");
const logicHost = byId("logicHost");
const logicAddBtn = byId<HTMLButtonElement>("logicAddBtn");
const logicDoneBtn = byId<HTMLButtonElement>("logicDoneBtn");
const anchorText = byId("anchorText");
const anchorBtn = byId<HTMLButtonElement>("anchorBtn");
const ackBanner = byId("ackBanner");
const logPanel = byId("logPanel");
const queueInfo = byId("queueInfo");
const nodeInfo = byId("nodeInfo");

const STATE_LABELS: Record<BridgeSocketState, string> = {
  DISCONNECTED: "Disconnected: is the daemon running?",
  CONNECTING: "Connectingâ€¦",
  CONNECTED: "Connected to daemon",
  RECONNECTING: "Reconnectingâ€¦",
};

function timeLabel(): string {
  const now = new Date();
  const pad = (value: number): string => (value < 10 ? `0${value}` : String(value));
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

/** The newest log line, so a repeat of it can be counted instead of added again. */
let lastLog: { message: string; level: LogLevel; time: HTMLElement; count: HTMLElement; repeats: number } | null = null;

function log(message: string, level: LogLevel = "info"): void {
  if (lastLog && lastLog.message === message && lastLog.level === level && lastLog.time.isConnected) {
    lastLog.repeats += 1;
    lastLog.time.textContent = timeLabel();
    lastLog.count.textContent = `Ã—${lastLog.repeats}`;
    lastLog.count.hidden = false;
    return;
  }

  const entry = document.createElement("div");
  entry.className = `log-entry ${level}`;
  const time = document.createElement("span");
  time.className = "log-time";
  time.textContent = timeLabel();
  entry.appendChild(time);
  entry.appendChild(document.createTextNode(message));
  const count = document.createElement("span");
  count.className = "log-count";
  count.hidden = true;
  entry.appendChild(count);
  logPanel.appendChild(entry);
  lastLog = { message, level, time, count, repeats: 1 };
  while (logPanel.childElementCount > MAX_LOG_ENTRIES) {
    logPanel.removeChild(logPanel.firstElementChild as Element);
  }
  logPanel.scrollTop = logPanel.scrollHeight;
}

let bannerTimer: ReturnType<typeof setTimeout> | null = null;
function showBanner(text: string): void {
  ackBanner.textContent = text;
  if (bannerTimer !== null) clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    ackBanner.textContent = "";
  }, 4000);
}

function countNodes(node: IRNode): number {
  return node.children.reduce((total, child) => total + countNodes(child), 1);
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Sync state
// ---------------------------------------------------------------------------

const client = new BridgeSocketClient({ clientName: "Figma plugin" });

/** Figma image hash -> prepared asset, for every image seen this session. */
const images = new Map<string, PreparedImage>();
/** SHA-256 hashes of assets already sent on the current connection. */
const sentAssets = new Set<string>();
/** The latest extraction, exactly as the main thread produced it. */
let latestDocument: IRDocument | null = null;
/** Ids of messages awaiting an ACK-on-failure, mapped to a description for the log. */
const pending = new Map<string, string>();

function updateFooter(): void {
  queueInfo.textContent = `Queue: ${client.getQueueLength()}`;
}

function sendDocument(reason: string): void {
  if (!latestDocument) {
    log(`Nothing to sync yet (${reason})`, "error");
    return;
  }
  const resolved = resolveDocumentImages(latestDocument, images);

  const id = client.send({ type: "FULL_SYNC", document: resolved });
  pending.set(id, `sync "${resolved.name}"`);

  let assetCount = 0;
  const byHash = new Map<string, PreparedImage>();
  images.forEach((image) => byHash.set(image.hash, image));
  for (const asset of resolved.assets) {
    const image = byHash.get(asset.hash);
    if (!image || sentAssets.has(asset.hash)) continue;
    const assetId = client.send({ type: "ASSET", asset, dataBase64: image.dataBase64 });
    pending.set(assetId, `image ${asset.hash.slice(0, 8)}`);
    sentAssets.add(asset.hash);
    assetCount += 1;
  }

  const nodes = countNodes(resolved.root);
  nodeInfo.textContent = `${nodes} node${nodes === 1 ? "" : "s"}`;
  const suffix = assetCount > 0 ? ` + ${assetCount} image${assetCount === 1 ? "" : "s"}` : "";
  const verb = client.getState() === "CONNECTED" ? "Sent" : "Queued";
  log(`${verb} "${resolved.name}" (${nodes} nodes${suffix}) â€“ ${reason}`, "info");
  showBanner(`${verb} ${nodes} nodes${suffix}`);
  updateFooter();
}

client.onStateChange((state) => {
  statusText.textContent = STATE_LABELS[state];
  statusDot.className = `dot ${state.toLowerCase()}`;
  if (state === "CONNECTED") {
    log("Connected to daemon", "success");
    // This may be a freshly started daemon that has seen neither our images
    // nor our document, so replace whatever was queued with current state.
    sentAssets.clear();
    pending.clear();
    client.clearQueue();
    if (latestDocument) {
      sendDocument("connected");
    }
  } else if (state === "DISCONNECTED") {
    log("Disconnected from daemon", "error");
  }
  updateFooter();
});

client.onError((message) => log(message, "error"));

client.onMessage((message: BridgeMessage) => {
  if (message.type === "ACK") {
    const what = pending.get(message.messageId);
    pending.delete(message.messageId);
    if (!message.ok) {
      log(`Daemon rejected ${what ?? "a message"}: ${message.error ?? "unknown error"}`, "error");
    }
  }
  updateFooter();
});

// ---------------------------------------------------------------------------
// Messages from the plugin main thread
// ---------------------------------------------------------------------------

window.onmessage = (event: MessageEvent) => {
  const message = (event.data && event.data.pluginMessage) as MainToUiMessage | undefined;
  if (!message) return;
  try {
    if (message.type === "image") {
      const prepared = prepareImage(new Uint8Array(message.bytes));
      if (prepared) {
        images.set(message.imageHash, prepared);
      } else {
        log(`Skipped an image in an unsupported format (${message.imageHash.slice(0, 8)})`, "error");
      }
    } else if (message.type === "anchor") {
      showAnchor(message.name);
    } else if (message.type === "selection") {
      showSelection(message.selection);
    } else if (message.type === "extraction") {
      latestDocument = message.document;
      sendDocument(message.reason);
    } else if (message.type === "error") {
      log(`Plugin error: ${message.message}`, "error");
    }
  } catch (err) {
    log(`Failed to handle message from plugin: ${describeError(err)}`, "error");
  }
};

function postToMain(message: UiToMainMessage): void {
  parent.postMessage({ pluginMessage: message }, "*");
}

/** Name of the anchored panel, or null while the plugin follows the selection. */
let anchoredName: string | null = null;

function showAnchor(name: string | null): void {
  if (name !== anchoredName) {
    log(name !== null ? `Anchored "${name}": only edits inside it are synced` : "Anchor cleared: following the selection", "info");
  }
  anchoredName = name;
  anchorText.textContent = name !== null ? `Anchored: ${name}` : "Syncing: the selection, or the whole page";
  anchorText.className = name !== null ? "anchor-text anchored" : "anchor-text";
  anchorBtn.textContent = name !== null ? "Clear anchor" : "Anchor selection";
  anchorBtn.title = name !== null
    ? "Go back to syncing whatever is selected"
    : "Keep syncing the selected frame, whatever is selected later";
}

// ---------------------------------------------------------------------------
// Logic: summary in the panel, Blueprint-style editor in a large window
// ---------------------------------------------------------------------------

const PANEL_SIZE = { width: 340, height: 600 };
const EDITOR_SIZE = { width: 1180, height: 720 };

let selection: SelectionInfo | null = null;
let editingId: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const editor = new GraphEditor(logicHost, (graph) => {
  if (!editingId) return;
  const nodeId = editingId;
  if (selection && selection.id === nodeId) selection.graph = graph;
  showSummary();
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    postToMain({ type: "set-logic", nodeId, graph });
  }, 300);
});

/** What a click runs, listed under the selected layer's name. */
function showSummary(): void {
  actionList.replaceChildren();
  editLogicBtn.disabled = selection === null;
  if (!selection) {
    actionsTarget.textContent = "Select one layer to give it logic";
    actionsTarget.title = "";
    return;
  }
  actionsTarget.textContent = selection.name;
  actionsTarget.title = selection.name;
  const events = selection.graph.nodes.filter((node) => node.event && selection!.graph.links.some((link) => link.from === node.id));
  for (const event of events) {
    const steps = flattenEvent(selection.graph, event.event!);
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${EVENT_TITLES[event.event!]}: ${steps.length > 0 ? steps.map(describeAction).join(" → ") : "flow only"}`;
    label.title = label.textContent;
    item.appendChild(label);
    actionList.appendChild(item);
  }
}

function showSelection(info: SelectionInfo | null): void {
  // While the editor is open it keeps the layer it was opened for.
  if (editingId && info && info.id === editingId) return;
  selection = info;
  showSummary();
}

function openEditor(): void {
  if (!selection) return;
  editingId = selection.id;
  logicTarget.textContent = selection.name;
  logicView.hidden = false;
  postToMain({ type: "resize", ...EDITOR_SIZE });
  // Give the window a moment to grow so the editor can frame the graph.
  setTimeout(() => {
    editor.load(selection!.graph, { screens: selection!.screens, layers: selection!.layers });
    editor.focus();
  }, 60);
}

function closeEditor(): void {
  if (saveTimer !== null && editingId && selection) {
    clearTimeout(saveTimer);
    saveTimer = null;
    postToMain({ type: "set-logic", nodeId: editingId, graph: selection.graph });
  }
  editingId = null;
  logicView.hidden = true;
  postToMain({ type: "resize", ...PANEL_SIZE });
  log("Logic saved", "success");
}

editLogicBtn.addEventListener("click", openEditor);
logicDoneBtn.addEventListener("click", closeEditor);
logicAddBtn.addEventListener("click", () => editor.openMenuAtCenter());

anchorBtn.addEventListener("click", () => {
  postToMain({ type: anchoredName !== null ? "clear-anchor" : "anchor-selection" });
});

syncBtn.addEventListener("click", () => {
  postToMain({ type: "request-full-sync" });
  log("Requested a fresh extraction", "info");
});


autoReconnectToggle.addEventListener("change", () => {
  if (autoReconnectToggle.checked) {
    log("Auto-reconnect enabled", "info");
    if (client.getState() === "DISCONNECTED") client.connect(WS_URL);
  } else {
    log("Auto-reconnect disabled; connection closed", "info");
    client.close();
  }
});

log("FigmaBridge started", "info");
client.connect(WS_URL);
