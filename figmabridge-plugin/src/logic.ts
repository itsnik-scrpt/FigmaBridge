/**
 * logic.ts
 *
 * Logic graphs: what happens when a layer is clicked, hovered and so on,
 * drawn as nodes wired together like an Unreal Blueprint event graph. A
 * layer's graph is stored on it as plugin data. Plain logic, testable
 * without Figma.
 */

import { sanitizeActions } from "./actions";
import type { IRInteraction, IRLogicEvent, IRLogicGraph, IRLogicLink, IRLogicNode } from "./ir-types";

/** Plugin-data key under which a layer's logic graph is stored, as JSON. */
export const LOGIC_PLUGIN_DATA_KEY = "figmabridge.logic";

export const LOGIC_EVENTS: readonly IRLogicEvent[] = ["CLICKED", "PRESSED", "RELEASED", "HOVERED", "UNHOVERED"];

export const EVENT_TITLES: Record<IRLogicEvent, string> = {
  CLICKED: "On Clicked",
  PRESSED: "On Pressed",
  RELEASED: "On Released",
  HOVERED: "On Hovered",
  UNHOVERED: "On Unhovered",
};

/** Output pins of a node, in order. */
export function outputPins(node: IRLogicNode): string[] {
  if (node.sequence !== undefined) {
    return Array.from({ length: node.sequence }, (_, index) => `then_${index}`);
  }
  return ["then"];
}

/** Whether a node has an execution input (events do not). */
export function hasInput(node: IRLogicNode): boolean {
  return node.event === undefined;
}

/** A new graph: one "On Clicked" event. */
export function defaultGraph(): IRLogicGraph {
  return { nodes: [{ id: "event_clicked", x: 40, y: 80, event: "CLICKED" }], links: [] };
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback;
}

/**
 * Keeps only well-formed nodes and links from untrusted JSON: each node is
 * exactly one thing, ids are unique, each event appears once, each output
 * pin has at most one wire (the last one wins, as in Unreal), and wires
 * only go from an existing output to a node that has an input.
 */
export function sanitizeGraph(value: unknown): IRLogicGraph {
  const graph: IRLogicGraph = { nodes: [], links: [] };
  if (typeof value !== "object" || value === null) return graph;
  const raw = value as { nodes?: unknown; links?: unknown };

  const ids = new Set<string>();
  const events = new Set<IRLogicEvent>();
  for (const entry of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const source = entry as Record<string, unknown>;
    const id = typeof source.id === "string" ? source.id : "";
    if (!id || ids.has(id)) continue;
    const node: IRLogicNode = { id, x: Math.round(finite(source.x, 0)), y: Math.round(finite(source.y, 0)) };

    if (typeof source.event === "string" && LOGIC_EVENTS.indexOf(source.event as IRLogicEvent) !== -1) {
      const event = source.event as IRLogicEvent;
      if (events.has(event)) continue;
      events.add(event);
      node.event = event;
    } else if (source.action !== undefined) {
      const [action] = sanitizeActions([source.action]);
      if (!action) continue;
      node.action = action;
    } else if (source.delay !== undefined) {
      node.delay = Math.min(3600, Math.max(0, finite(source.delay, 1)));
    } else if (source.sequence !== undefined) {
      node.sequence = Math.min(8, Math.max(2, Math.round(finite(source.sequence, 2))));
    } else if (typeof source.print === "string") {
      node.print = source.print.slice(0, 500);
    } else {
      continue;
    }
    ids.add(id);
    graph.nodes.push(node);
  }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const byPin = new Map<string, IRLogicLink>();
  for (const entry of Array.isArray(raw.links) ? raw.links : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const link = entry as Record<string, unknown>;
    const from = byId.get(String(link.from));
    const to = byId.get(String(link.to));
    const fromPin = String(link.fromPin);
    if (!from || !to || from === to || !hasInput(to) || outputPins(from).indexOf(fromPin) === -1) continue;
    byPin.set(`${from.id}|${fromPin}`, { from: from.id, fromPin, to: to.id });
  }
  graph.links = Array.from(byPin.values());
  return graph;
}

/** Reads the graph stored on a layer; null when there is none or it cannot be read. */
export function parseStoredGraph(json: string): IRLogicGraph | null {
  if (!json) return null;
  try {
    const graph = sanitizeGraph(JSON.parse(json));
    return graph.nodes.length > 0 ? graph : null;
  } catch {
    return null;
  }
}

/**
 * The actions an event runs, flattened in the order they start: wires are
 * followed depth-first, and a sequence's outputs in order. Delays and
 * prints are left out. A node reached twice is only listed once.
 */
export function flattenEvent(graph: IRLogicGraph, event: IRLogicEvent): IRInteraction[] {
  const start = graph.nodes.find((node) => node.event === event);
  if (!start) return [];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const next = new Map(graph.links.map((link) => [`${link.from}|${link.fromPin}`, link.to]));
  const visited = new Set<string>();
  const result: IRInteraction[] = [];

  const walk = (node: IRLogicNode): void => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    if (node.action) result.push({ ...node.action, trigger: "ON_CLICK" });
    for (const pin of outputPins(node)) {
      const target = byId.get(next.get(`${node.id}|${pin}`) ?? "");
      if (target) walk(target);
    }
  };
  walk(start);
  return result;
}

/**
 * Adds a layer's Figma prototype links to its graph, so a receiver only
 * needs the graph. They run after the graph's own "On Clicked" chain: when
 * that chain exists, a sequence is put in front of it. Returns null when
 * there is neither a graph nor any links.
 */
export function mergePrototypeLinks(graph: IRLogicGraph | null, links: readonly IRInteraction[]): IRLogicGraph | null {
  if (links.length === 0) return graph;
  const result: IRLogicGraph = graph
    ? { nodes: graph.nodes.map((node) => ({ ...node })), links: graph.links.map((link) => ({ ...link })) }
    : { nodes: [], links: [] };

  let clicked = result.nodes.find((node) => node.event === "CLICKED");
  if (!clicked) {
    clicked = { id: "event_clicked", x: 40, y: 80, event: "CLICKED" };
    let suffix = 1;
    while (result.nodes.some((node) => node.id === clicked!.id)) clicked.id = `event_clicked_${suffix++}`;
    result.nodes.push(clicked);
  }

  const taken = new Set(result.nodes.map((node) => node.id));
  const newId = (base: string): string => {
    let id = base;
    for (let index = 1; taken.has(id); index += 1) id = `${base}_${index}`;
    taken.add(id);
    return id;
  };

  const bottom = result.nodes.reduce((max, node) => Math.max(max, node.y), clicked.y) + 160;
  const chain: IRLogicNode[] = links.map((action, index) => ({
    id: newId(`prototype_${index}`),
    x: clicked!.x + 280 * (index + 1),
    y: bottom,
    action: { ...action },
  }));
  result.nodes.push(...chain);
  for (let index = 1; index < chain.length; index += 1) {
    result.links.push({ from: chain[index - 1].id, fromPin: "then", to: chain[index].id });
  }

  const existing = result.links.find((link) => link.from === clicked!.id && link.fromPin === "then");
  if (existing) {
    const sequence: IRLogicNode = { id: newId("prototype_sequence"), x: clicked.x + 140, y: clicked.y + 120, sequence: 2 };
    result.nodes.push(sequence);
    result.links.push({ from: sequence.id, fromPin: "then_0", to: existing.to });
    result.links.push({ from: sequence.id, fromPin: "then_1", to: chain[0].id });
    existing.to = sequence.id;
  } else {
    result.links.push({ from: clicked.id, fromPin: "then", to: chain[0].id });
  }
  return result;
}

/** Fills in destination and target names on the graph's actions. */
export async function nameGraphActions(graph: IRLogicGraph, nameOf: (id: string) => Promise<string | undefined>): Promise<void> {
  for (const node of graph.nodes) {
    const action = node.action;
    if (!action) continue;
    if (action.destinationId) {
      const name = await nameOf(action.destinationId);
      if (name !== undefined) action.destinationName = name;
    }
    if (action.targetId) {
      const name = await nameOf(action.targetId);
      if (name !== undefined) action.targetName = name;
    }
  }
}
