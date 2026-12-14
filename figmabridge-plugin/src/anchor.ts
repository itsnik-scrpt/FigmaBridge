/**
 * anchor.ts
 *
 * The "anchor": one panel (frame, component, section or group) that the
 * plugin keeps syncing regardless of what is selected. While a panel is
 * anchored, only that panel is extracted, and only edits inside it trigger
 * a sync.
 *
 * Everything here is plain logic over minimal node shapes, so it can be
 * tested without Figma.
 */

import type { IRNode } from "./ir-types";

/** Key under which a page remembers its anchored node id (page plugin data). */
export const ANCHOR_PLUGIN_DATA_KEY = "figmabridge.anchor";

/** Node types that can be anchored and offered by "Anchor panel by name". */
export const PANEL_NODE_TYPES = ["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION", "GROUP"] as const;

/** The part of a Figma node this module needs. */
export interface NodeLike {
  id: string;
  parent?: NodeLike | null;
  removed?: boolean;
}

/** The part of a Figma "nodechange" entry this module needs. */
export interface NodeChangeLike {
  type: string;
  node: NodeLike;
}

export interface PanelLike {
  id: string;
  name: string;
}

/** True if `node` is the node with id `ancestorId`, or sits somewhere inside it. */
export function isWithin(node: NodeLike | null | undefined, ancestorId: string): boolean {
  let current: NodeLike | null | undefined = node;
  // The bound only guards against a malformed parent cycle.
  for (let depth = 0; current && depth < 10000; depth += 1) {
    if (current.id === ancestorId) return true;
    try {
      current = current.parent;
    } catch {
      // Reading the parent of a removed node can throw.
      return false;
    }
  }
  return false;
}

/** Every node id in an extracted tree. */
export function collectNodeIds(root: IRNode, into: Set<string> = new Set()): Set<string> {
  into.add(root.id);
  for (const child of root.children) {
    collectNodeIds(child, into);
  }
  return into;
}

/**
 * Whether a batch of page changes touches the anchored panel.
 *
 * A removed node has lost its parent, so it cannot be traced back to the
 * anchor; `knownIds` (the ids in the last extraction of the anchor) settles
 * that case.
 */
export function changesAffectAnchor(
  changes: readonly NodeChangeLike[],
  anchorId: string,
  knownIds: ReadonlySet<string>
): boolean {
  return changes.some((change) => {
    const node = change.node;
    if (!node) return false;
    if (knownIds.has(node.id)) return true;
    if (change.type === "DELETE" || node.removed === true) return false;
    return isWithin(node, anchorId);
  });
}

/**
 * Panels whose name contains `query` (case-insensitive), names that start
 * with it first, then alphabetically. An empty query matches everything.
 */
export function findPanels<T extends PanelLike>(panels: readonly T[], query: string, limit = 30): T[] {
  const needle = query.trim().toLowerCase();
  const rank = (panel: T): number => {
    const name = panel.name.toLowerCase();
    if (needle.length === 0) return 1;
    if (name === needle) return 0;
    if (name.startsWith(needle)) return 1;
    return name.includes(needle) ? 2 : -1;
  };
  return panels
    .map((panel) => ({ panel, rank: rank(panel) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.panel.name.localeCompare(b.panel.name))
    .slice(0, limit)
    .map((entry) => entry.panel);
}
