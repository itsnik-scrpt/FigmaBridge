/**
 * graph-editor.ts
 *
 * A Blueprint-style node editor for a layer's logic graph: event, action and
 * flow nodes on a dark grid, wired together with execution connections.
 *
 *   - drag a node by its title to move it;
 *   - drag from a pin to another pin to wire them; drop a wire on empty
 *     space to pick the next node, which is wired in for you;
 *   - Alt-click a pin to break its wires;
 *   - right-click the canvas (or press "Add node") to add a node;
 *   - drag the canvas to pan, scroll to zoom;
 *   - select a node and press Delete to remove it.
 */

import { toEventName } from "./actions";
import type { IRInteraction, IRInteractionAction, IRLogicEvent, IRLogicGraph, IRLogicNode, IRVisibilityChange } from "./ir-types";
import { EVENT_TITLES, LOGIC_EVENTS, hasInput, outputPins } from "./logic";

export interface GraphTargets {
  screens: Array<{ id: string; name: string }>;
  layers: Array<{ id: string; name: string }>;
}

interface Catalog {
  key: string;
  title: string;
  category: string;
  /** Builds a node of this kind at a position; null if it cannot exist right now (no screens to go to, event already used). */
  make: (x: number, y: number) => IRLogicNode | null;
}

const GRID = 16;
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2;

const ACTION_TITLES: Record<IRInteractionAction, string> = {
  NAVIGATE: "Go to Screen",
  OVERLAY: "Open Overlay",
  BACK: "Go Back",
  CLOSE_OVERLAY: "Close Overlay",
  OPEN_URL: "Open URL",
  EVENT: "Call Blueprint Event",
  SET_VISIBILITY: "Set Layer Visibility",
  OPEN_LEVEL: "Open Level",
  QUIT: "Quit Game",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A white exec-pin arrow; filled once something is wired to it. */
function execIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("class", "bp-exec");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2.5 2.5H8L11.5 7L8 11.5H2.5Z");
  svg.appendChild(path);
  return svg;
}

export class GraphEditor {
  private graph: IRLogicGraph = { nodes: [], links: [] };
  private targets: GraphTargets = { screens: [], layers: [] };
  private view = { x: 80, y: 60, zoom: 1 };
  private selected: string | null = null;
  private nodeEls = new Map<string, HTMLElement>();
  private nextId = 1;

  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly wires: SVGSVGElement;
  private readonly menu: HTMLElement;
  private dragWire: { from: { node: string; pin: string } | null; to: string | null; path: SVGPathElement } | null = null;

  constructor(host: HTMLElement, private readonly onChange: (graph: IRLogicGraph) => void) {
    this.viewport = el("div", "bp-viewport");
    this.viewport.tabIndex = 0;
    this.world = el("div", "bp-world");
    this.wires = document.createElementNS(SVG_NS, "svg");
    this.wires.setAttribute("class", "bp-wires");
    this.world.appendChild(this.wires);
    this.viewport.appendChild(this.world);
    this.menu = el("div", "bp-menu");
    this.menu.hidden = true;
    this.viewport.appendChild(this.menu);
    host.appendChild(this.viewport);
    this.bindCanvas();
  }

  /** Shows a graph. Its object is copied; edits are reported through onChange. */
  load(graph: IRLogicGraph, targets: GraphTargets): void {
    this.graph = JSON.parse(JSON.stringify(graph));
    this.targets = targets;
    this.selected = null;
    this.nextId = 1;
    this.hideMenu();
    this.renderAll();
    this.frameAll();
  }

  /** Opens the add-node menu in the middle of the view. */
  openMenuAtCenter(): void {
    const rect = this.viewport.getBoundingClientRect();
    this.showMenu(rect.left + rect.width / 2 - 110, rect.top + 60, null);
  }

  focus(): void {
    this.viewport.focus();
  }

  // -------------------------------------------------------------------------
  // Catalog
  // -------------------------------------------------------------------------

  private newId(prefix: string): string {
    let id = `${prefix}_${this.nextId++}`;
    while (this.graph.nodes.some((node) => node.id === id)) id = `${prefix}_${this.nextId++}`;
    return id;
  }

  private catalog(): Catalog[] {
    const items: Catalog[] = [];
    for (const event of LOGIC_EVENTS) {
      items.push({
        key: `event:${event}`,
        title: EVENT_TITLES[event],
        category: "Events",
        make: (x, y) => (this.graph.nodes.some((node) => node.event === event) ? null : { id: this.newId("event"), x, y, event }),
      });
    }
    const action = (kind: IRInteractionAction, category: string, extra: () => Partial<IRInteraction> | null) => {
      items.push({
        key: `action:${kind}`,
        title: ACTION_TITLES[kind],
        category,
        make: (x, y) => {
          const fields = extra();
          return fields ? { id: this.newId("action"), x, y, action: { trigger: "ON_CLICK", action: kind, ...fields } } : null;
        },
      });
    };
    const firstScreen = () => (this.targets.screens[0] ? { destinationId: this.targets.screens[0].id, destinationName: this.targets.screens[0].name } : null);
    action("NAVIGATE", "Screens", firstScreen);
    action("OVERLAY", "Screens", firstScreen);
    action("BACK", "Screens", () => ({}));
    action("CLOSE_OVERLAY", "Screens", () => ({}));
    action("SET_VISIBILITY", "Layers", () =>
      this.targets.layers[0] ? { targetId: this.targets.layers[0].id, targetName: this.targets.layers[0].name, visibility: "TOGGLE" } : null
    );
    action("EVENT", "Game", () => ({ eventName: "CustomEvent" }));
    action("OPEN_LEVEL", "Game", () => ({ levelName: "MainMenu" }));
    action("QUIT", "Game", () => ({}));
    action("OPEN_URL", "Game", () => ({ url: "https://example.com" }));
    items.push({ key: "flow:delay", title: "Delay", category: "Flow", make: (x, y) => ({ id: this.newId("delay"), x, y, delay: 0.5 }) });
    items.push({ key: "flow:sequence", title: "Sequence", category: "Flow", make: (x, y) => ({ id: this.newId("sequence"), x, y, sequence: 2 }) });
    items.push({ key: "debug:print", title: "Print String", category: "Debug", make: (x, y) => ({ id: this.newId("print"), x, y, print: "Hello" }) });
    return items;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  private kindOf(node: IRLogicNode): "event" | "action" | "flow" | "debug" {
    if (node.event) return "event";
    if (node.action) return "action";
    if (node.print !== undefined) return "debug";
    return "flow";
  }

  private titleOf(node: IRLogicNode): string {
    if (node.event) return EVENT_TITLES[node.event];
    if (node.action) return ACTION_TITLES[node.action.action];
    if (node.delay !== undefined) return "Delay";
    if (node.sequence !== undefined) return "Sequence";
    return "Print String";
  }

  private iconOf(node: IRLogicNode): string {
    switch (this.kindOf(node)) {
      case "event":
        return "◆";
      case "action":
        return "ƒ";
      case "debug":
        return "ƒ";
      default:
        return node.delay !== undefined ? "◷" : "⇶";
    }
  }

  private renderAll(): void {
    for (const element of this.nodeEls.values()) element.remove();
    this.nodeEls.clear();
    for (const node of this.graph.nodes) this.renderNode(node);
    this.applyView();
    this.renderWires();
  }

  private renderNode(node: IRLogicNode): void {
    const box = el("div", `bp-node bp-${this.kindOf(node)}`);
    box.dataset.id = node.id;
    if (node.id === this.selected) box.classList.add("selected");
    box.style.left = `${node.x}px`;
    box.style.top = `${node.y}px`;

    const head = el("div", "bp-head");
    head.append(el("span", "bp-icon", this.iconOf(node)), el("span", "bp-title", this.titleOf(node)));
    box.appendChild(head);

    const body = el("div", "bp-body");
    const pins = el("div", "bp-pins");
    const left = el("div", "bp-col");
    const right = el("div", "bp-col bp-right");
    if (hasInput(node)) left.appendChild(this.pin(node, "exec", "in", ""));
    outputPins(node).forEach((pin, index) => {
      const label = node.sequence !== undefined ? `Then ${index}` : node.delay !== undefined ? "Completed" : "";
      right.appendChild(this.pin(node, pin, "out", label));
    });
    pins.append(left, right);
    body.appendChild(pins);
    const params = this.params(node);
    if (params) body.appendChild(params);
    box.appendChild(body);

    box.addEventListener("mousedown", (event) => this.startNodeDrag(event, node));
    this.world.appendChild(box);
    this.nodeEls.set(node.id, box);
  }

  private pin(node: IRLogicNode, pin: string, side: "in" | "out", label: string): HTMLElement {
    const row = el("div", `bp-pin bp-pin-${side}`);
    row.dataset.node = node.id;
    row.dataset.pin = pin;
    row.dataset.side = side;
    const icon = execIcon();
    const connected = side === "out"
      ? this.graph.links.some((link) => link.from === node.id && link.fromPin === pin)
      : this.graph.links.some((link) => link.to === node.id);
    if (connected) icon.classList.add("connected");
    if (side === "in") {
      row.append(icon);
    } else {
      if (label) row.append(el("span", "bp-pin-label", label));
      row.append(icon);
    }
    row.title = side === "in" ? "Exec in · drag to wire · Alt-click to break" : "Exec out · drag to wire · Alt-click to break";
    row.addEventListener("mousedown", (event) => this.startWireDrag(event, node.id, pin, side));
    return row;
  }

  /** Editable fields inside a node, or null for nodes without any. */
  private params(node: IRLogicNode): HTMLElement | null {
    const box = el("div", "bp-params");
    const stop = (element: HTMLElement) => element.addEventListener("mousedown", (event) => event.stopPropagation());
    const select = (items: Array<{ id: string; name: string }>, value: string | undefined, onPick: (id: string, name: string) => void) => {
      const field = el("select");
      for (const item of items) {
        const option = el("option", undefined, item.name);
        option.value = item.id;
        if (item.id === value) option.selected = true;
        field.appendChild(option);
      }
      if (value && !items.some((item) => item.id === value)) {
        const missing = el("option", undefined, "(missing)");
        missing.value = value;
        missing.selected = true;
        field.appendChild(missing);
      }
      field.addEventListener("change", () => {
        const item = items.find((candidate) => candidate.id === field.value);
        if (item) onPick(item.id, item.name);
      });
      stop(field);
      return field;
    };
    /** A text field that only accepts valid values; anything else reverts. */
    const text = (value: string, placeholder: string, accept: (raw: string) => string | null, onSet: (clean: string) => void) => {
      const field = el("input");
      field.type = "text";
      field.value = value;
      field.placeholder = placeholder;
      field.spellcheck = false;
      const commit = () => {
        const clean = accept(field.value);
        if (clean === null) {
          field.value = value;
          field.classList.add("bp-invalid");
          setTimeout(() => field.classList.remove("bp-invalid"), 600);
          return;
        }
        field.value = clean;
        if (clean !== value) {
          value = clean;
          onSet(clean);
        }
      };
      field.addEventListener("change", commit);
      field.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Enter") field.blur();
      });
      stop(field);
      return field;
    };
    const row = (label: string, field: HTMLElement) => {
      const line = el("label", "bp-param");
      line.append(el("span", undefined, label), field);
      box.appendChild(line);
    };

    const action = node.action;
    if (action) {
      if (action.action === "NAVIGATE" || action.action === "OVERLAY") {
        row("Screen", select(this.targets.screens, action.destinationId, (id, name) => {
          action.destinationId = id;
          action.destinationName = name;
          this.changed();
        }));
      } else if (action.action === "SET_VISIBILITY") {
        row("Layer", select(this.targets.layers, action.targetId, (id, name) => {
          action.targetId = id;
          action.targetName = name;
          this.changed();
        }));
        const modes: Array<{ id: IRVisibilityChange; name: string }> = [
          { id: "SHOW", name: "Show" },
          { id: "HIDE", name: "Hide" },
          { id: "TOGGLE", name: "Toggle" },
        ];
        row("Make it", select(modes, action.visibility, (id) => {
          action.visibility = id as IRVisibilityChange;
          this.changed();
        }));
      } else if (action.action === "EVENT") {
        row("Event", text(action.eventName ?? "", "StartGame", (raw) => toEventName(raw) || null, (clean) => {
          action.eventName = clean;
          this.changed();
        }));
      } else if (action.action === "OPEN_LEVEL") {
        row("Level", text(action.levelName ?? "", "MainMenu", (raw) => raw.trim() || null, (clean) => {
          action.levelName = clean;
          this.changed();
        }));
      } else if (action.action === "OPEN_URL") {
        row("URL", text(action.url ?? "", "https://…", (raw) => (/^https?:\/\/\S+$/i.test(raw.trim()) ? raw.trim() : null), (clean) => {
          action.url = clean;
          this.changed();
        }));
      } else {
        return null;
      }
      return box;
    }
    if (node.delay !== undefined) {
      row("Seconds", text(String(node.delay), "0.5", (raw) => {
        const value = Number(raw.replace(",", "."));
        return isFinite(value) && value >= 0 && value <= 3600 ? String(value) : null;
      }, (clean) => {
        node.delay = Number(clean);
        this.changed();
      }));
      return box;
    }
    if (node.sequence !== undefined) {
      const controls = el("div", "bp-stepper");
      const minus = el("button", undefined, "−");
      const plus = el("button", undefined, "+ Add pin");
      minus.disabled = node.sequence <= 2;
      plus.disabled = node.sequence >= 8;
      minus.addEventListener("click", () => {
        node.sequence = Math.max(2, node.sequence! - 1);
        const removed = `then_${node.sequence}`;
        this.graph.links = this.graph.links.filter((link) => !(link.from === node.id && link.fromPin === removed));
        this.changed(true);
      });
      plus.addEventListener("click", () => {
        node.sequence = Math.min(8, node.sequence! + 1);
        this.changed(true);
      });
      stop(minus);
      stop(plus);
      controls.append(minus, plus);
      box.appendChild(controls);
      return box;
    }
    if (node.print !== undefined) {
      row("Text", text(node.print, "Hello", (raw) => raw.slice(0, 500), (clean) => {
        node.print = clean;
        this.changed();
      }));
      return box;
    }
    return null;
  }

  /** Centre of a pin, in graph units. */
  private pinPoint(nodeId: string, pin: string, side: "in" | "out"): { x: number; y: number } | null {
    const box = this.nodeEls.get(nodeId);
    const row = box?.querySelector<HTMLElement>(`.bp-pin[data-side="${side}"][data-pin="${pin}"] .bp-exec`);
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return this.toGraph(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  private toGraph(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.viewport.getBoundingClientRect();
    return { x: (clientX - rect.left - this.view.x) / this.view.zoom, y: (clientY - rect.top - this.view.y) / this.view.zoom };
  }

  private wirePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
    const pull = Math.max(50, Math.abs(b.x - a.x) * 0.5);
    return `M${a.x},${a.y} C${a.x + pull},${a.y} ${b.x - pull},${b.y} ${b.x},${b.y}`;
  }

  private renderWires(): void {
    for (const old of Array.from(this.wires.querySelectorAll(".bp-wire"))) old.remove();
    for (const link of this.graph.links) {
      const a = this.pinPoint(link.from, link.fromPin, "out");
      const b = this.pinPoint(link.to, "exec", "in");
      if (!a || !b) continue;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("class", "bp-wire");
      path.setAttribute("d", this.wirePath(a, b));
      this.wires.insertBefore(path, this.wires.firstChild);
    }
  }

  private applyView(): void {
    const { x, y, zoom } = this.view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    const big = GRID * 8 * zoom;
    const small = GRID * zoom;
    this.viewport.style.backgroundSize = `${big}px ${big}px, ${big}px ${big}px, ${small}px ${small}px, ${small}px ${small}px`;
    this.viewport.style.backgroundPosition = `${x}px ${y}px, ${x}px ${y}px, ${x}px ${y}px, ${x}px ${y}px`;
  }

  /** Pans and zooms so every node is in view. */
  private frameAll(): void {
    if (this.graph.nodes.length === 0) return;
    requestAnimationFrame(() => {
      const rect = this.viewport.getBoundingClientRect();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const node of this.graph.nodes) {
        const box = this.nodeEls.get(node.id);
        const width = box ? box.offsetWidth : 220;
        const height = box ? box.offsetHeight : 90;
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
        maxX = Math.max(maxX, node.x + width);
        maxY = Math.max(maxY, node.y + height);
      }
      const zoom = Math.max(MIN_ZOOM, Math.min(1, (rect.width - 120) / (maxX - minX), (rect.height - 120) / (maxY - minY)));
      this.view = {
        zoom,
        x: (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom,
        y: (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom,
      };
      this.applyView();
      this.renderWires();
    });
  }

  // -------------------------------------------------------------------------
  // Editing
  // -------------------------------------------------------------------------

  /** Reports an edit; `rerender` rebuilds the DOM (for changes that add or remove pins). */
  private changed(rerender = false): void {
    if (rerender) this.renderAll();
    else this.renderWires();
    this.onChange(JSON.parse(JSON.stringify(this.graph)));
  }

  private select(id: string | null): void {
    this.selected = id;
    for (const [nodeId, box] of this.nodeEls) box.classList.toggle("selected", nodeId === id);
  }

  private connect(from: string, fromPin: string, to: string): void {
    const target = this.graph.nodes.find((node) => node.id === to);
    if (!target || !hasInput(target) || from === to) return;
    // An exec output drives one wire, as in Unreal: a new wire replaces the old one.
    this.graph.links = this.graph.links.filter((link) => !(link.from === from && link.fromPin === fromPin));
    this.graph.links.push({ from, fromPin, to });
    this.changed(true);
  }

  private breakPin(nodeId: string, pin: string, side: "in" | "out"): void {
    const before = this.graph.links.length;
    this.graph.links = this.graph.links.filter((link) =>
      side === "out" ? !(link.from === nodeId && link.fromPin === pin) : link.to !== nodeId
    );
    if (this.graph.links.length !== before) this.changed(true);
  }

  private removeNode(id: string): void {
    this.graph.nodes = this.graph.nodes.filter((node) => node.id !== id);
    this.graph.links = this.graph.links.filter((link) => link.from !== id && link.to !== id);
    this.selected = null;
    this.changed(true);
  }

  private addNode(item: Catalog, at: { x: number; y: number }, wireFrom: { node: string; pin: string } | null): void {
    const node = item.make(Math.round(at.x / GRID) * GRID, Math.round(at.y / GRID) * GRID);
    if (!node) return;
    this.graph.nodes.push(node);
    this.selected = node.id;
    if (wireFrom && hasInput(node)) {
      this.graph.links = this.graph.links.filter((link) => !(link.from === wireFrom.node && link.fromPin === wireFrom.pin));
      this.graph.links.push({ from: wireFrom.node, fromPin: wireFrom.pin, to: node.id });
    }
    this.changed(true);
  }

  // -------------------------------------------------------------------------
  // Menu
  // -------------------------------------------------------------------------

  private showMenu(clientX: number, clientY: number, wireFrom: { node: string; pin: string } | null): void {
    const at = this.toGraph(clientX, clientY);
    const rect = this.viewport.getBoundingClientRect();
    this.menu.replaceChildren();
    this.menu.hidden = false;
    this.menu.style.left = `${Math.min(clientX - rect.left, rect.width - 240)}px`;
    this.menu.style.top = `${Math.min(clientY - rect.top, rect.height - 320)}px`;

    const search = el("input", "bp-search");
    search.placeholder = wireFrom ? "Next node…" : "Search nodes…";
    search.spellcheck = false;
    const list = el("div", "bp-menu-list");
    this.menu.append(search, list);

    let items: Catalog[] = [];
    const render = () => {
      list.replaceChildren();
      const query = search.value.trim().toLowerCase();
      items = this.catalog().filter((item) => {
        if (wireFrom && item.category === "Events") return false;
        if (query && item.title.toLowerCase().indexOf(query) === -1) return false;
        return true;
      });
      let category = "";
      items.forEach((item, index) => {
        if (item.category !== category) {
          category = item.category;
          list.appendChild(el("div", "bp-menu-cat", category));
        }
        const probe = item.make(0, 0);
        const entry = el("button", "bp-menu-item", item.title);
        entry.disabled = probe === null;
        if (probe === null) {
          entry.title = item.category === "Events" ? "Already in the graph" : "Nothing to point it at on this page";
        }
        if (index === 0) entry.classList.add("first");
        entry.addEventListener("mousedown", (event) => event.stopPropagation());
        entry.addEventListener("click", () => {
          this.hideMenu();
          this.addNode(item, at, wireFrom);
        });
        list.appendChild(entry);
      });
      if (items.length === 0) list.appendChild(el("div", "bp-menu-empty", "No matching nodes"));
    };
    search.addEventListener("input", render);
    search.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Escape") this.hideMenu();
      if (event.key === "Enter") {
        const first = list.querySelector<HTMLButtonElement>(".bp-menu-item:not(:disabled)");
        if (first) first.click();
      }
    });
    search.addEventListener("mousedown", (event) => event.stopPropagation());
    render();
    setTimeout(() => search.focus(), 0);
  }

  private hideMenu(): void {
    this.menu.hidden = true;
    this.menu.replaceChildren();
  }

  // -------------------------------------------------------------------------
  // Mouse and keyboard
  // -------------------------------------------------------------------------

  private bindCanvas(): void {
    this.viewport.addEventListener("mousedown", (event) => {
      if (event.target !== this.viewport && event.target !== this.world && event.target !== this.wires) return;
      this.hideMenu();
      this.select(null);
      if (event.button !== 0 && event.button !== 1) return;
      event.preventDefault();
      const start = { x: event.clientX, y: event.clientY, viewX: this.view.x, viewY: this.view.y };
      this.viewport.classList.add("panning");
      this.track(
        (move) => {
          this.view.x = start.viewX + move.clientX - start.x;
          this.view.y = start.viewY + move.clientY - start.y;
          this.applyView();
        },
        () => this.viewport.classList.remove("panning")
      );
    });

    this.viewport.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if ((event.target as HTMLElement).closest(".bp-node, .bp-menu")) return;
      this.showMenu(event.clientX, event.clientY, null);
    });

    this.viewport.addEventListener(
      "wheel",
      (event) => {
        // The node menu scrolls its own list; only the canvas zooms.
        if ((event.target as HTMLElement).closest(".bp-menu")) return;
        event.preventDefault();
        const rect = this.viewport.getBoundingClientRect();
        const before = this.toGraph(event.clientX, event.clientY);
        const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.view.zoom * Math.exp(-event.deltaY * 0.0015)));
        this.view.zoom = zoom;
        this.view.x = event.clientX - rect.left - before.x * zoom;
        this.view.y = event.clientY - rect.top - before.y * zoom;
        this.applyView();
        this.renderWires();
      },
      { passive: false }
    );

    this.viewport.addEventListener("keydown", (event) => {
      if ((event.key === "Delete" || event.key === "Backspace") && this.selected) {
        event.preventDefault();
        this.removeNode(this.selected);
      } else if (event.key === "Escape") {
        this.hideMenu();
        this.select(null);
      }
    });
  }

  /** Follows the mouse until the button is released. */
  private track(onMove: (event: MouseEvent) => void, onUp: (event: MouseEvent) => void): void {
    const move = (event: MouseEvent) => onMove(event);
    const up = (event: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      onUp(event);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  private startNodeDrag(event: MouseEvent, node: IRLogicNode): void {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".bp-pin, .bp-params")) return;
    event.preventDefault();
    event.stopPropagation();
    this.hideMenu();
    this.select(node.id);
    this.viewport.focus();
    const box = this.nodeEls.get(node.id)!;
    const start = { x: event.clientX, y: event.clientY, nodeX: node.x, nodeY: node.y };
    let moved = false;
    this.track(
      (move) => {
        moved = true;
        node.x = start.nodeX + (move.clientX - start.x) / this.view.zoom;
        node.y = start.nodeY + (move.clientY - start.y) / this.view.zoom;
        box.style.left = `${node.x}px`;
        box.style.top = `${node.y}px`;
        this.renderWires();
      },
      () => {
        if (!moved) return;
        node.x = Math.round(node.x / GRID) * GRID;
        node.y = Math.round(node.y / GRID) * GRID;
        box.style.left = `${node.x}px`;
        box.style.top = `${node.y}px`;
        this.changed();
      }
    );
  }

  private startWireDrag(event: MouseEvent, nodeId: string, pin: string, side: "in" | "out"): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.hideMenu();
    if (event.altKey) {
      this.breakPin(nodeId, pin, side);
      return;
    }
    const anchor = this.pinPoint(nodeId, pin, side);
    if (!anchor) return;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("class", "bp-wire bp-wire-live");
    this.wires.appendChild(path);
    this.dragWire = { from: side === "out" ? { node: nodeId, pin } : null, to: side === "in" ? nodeId : null, path };

    this.track(
      (move) => {
        const cursor = this.toGraph(move.clientX, move.clientY);
        path.setAttribute("d", side === "out" ? this.wirePath(anchor, cursor) : this.wirePath(cursor, anchor));
      },
      (up) => {
        path.remove();
        const wire = this.dragWire;
        this.dragWire = null;
        if (!wire) return;
        const hit = (document.elementFromPoint(up.clientX, up.clientY) as HTMLElement | null)?.closest<HTMLElement>(".bp-pin");
        if (hit) {
          const hitNode = hit.dataset.node!;
          const hitPin = hit.dataset.pin!;
          if (wire.from && hit.dataset.side === "in") this.connect(wire.from.node, wire.from.pin, hitNode);
          else if (wire.to && hit.dataset.side === "out") this.connect(hitNode, hitPin, wire.to);
          return;
        }
        // Dropped on empty canvas from an output: pick what comes next, as in Unreal.
        if (wire.from && !(up.target as HTMLElement).closest(".bp-node")) {
          this.showMenu(up.clientX, up.clientY, wire.from);
        }
      }
    );
  }
}
