import { describe, expect, it } from "vitest";

import { changesAffectAnchor, collectNodeIds, findPanels, isWithin } from "../src/anchor";
import type { NodeLike } from "../src/anchor";
import { makeNode } from "./fixtures";

/** page > hud > (title, button > label), page > shop > price */
function makeTree(): Record<string, NodeLike> {
  const page: NodeLike = { id: "0:1", parent: null };
  const hud: NodeLike = { id: "1:1", parent: page };
  const title: NodeLike = { id: "1:2", parent: hud };
  const button: NodeLike = { id: "1:3", parent: hud };
  const label: NodeLike = { id: "1:4", parent: button };
  const shop: NodeLike = { id: "2:1", parent: page };
  const price: NodeLike = { id: "2:2", parent: shop };
  return { page, hud, title, button, label, shop, price };
}

describe("isWithin", () => {
  const tree = makeTree();

  it("accepts the node itself and anything nested inside it", () => {
    expect(isWithin(tree.hud, "1:1")).toBe(true);
    expect(isWithin(tree.title, "1:1")).toBe(true);
    expect(isWithin(tree.label, "1:1")).toBe(true);
  });

  it("rejects siblings, ancestors and missing nodes", () => {
    expect(isWithin(tree.price, "1:1")).toBe(false);
    expect(isWithin(tree.page, "1:1")).toBe(false);
    expect(isWithin(null, "1:1")).toBe(false);
  });

  it("treats a node whose parent cannot be read as outside", () => {
    const removed = {
      id: "9:9",
      get parent(): NodeLike {
        throw new Error("node was removed");
      },
    };
    expect(isWithin(removed, "1:1")).toBe(false);
  });

  it("stops on a parent cycle instead of looping forever", () => {
    const a: NodeLike = { id: "a" };
    const b: NodeLike = { id: "b", parent: a };
    a.parent = b;
    expect(isWithin(a, "missing")).toBe(false);
  });
});

describe("changesAffectAnchor", () => {
  const tree = makeTree();
  const known = new Set(["1:1", "1:2", "1:3", "1:4"]);

  it("is true for an edit inside the anchored panel", () => {
    expect(changesAffectAnchor([{ type: "PROPERTY_CHANGE", node: tree.label }], "1:1", known)).toBe(true);
  });

  it("is true for an edit to the anchored panel itself", () => {
    expect(changesAffectAnchor([{ type: "PROPERTY_CHANGE", node: tree.hud }], "1:1", known)).toBe(true);
  });

  it("is false for edits elsewhere on the page", () => {
    expect(
      changesAffectAnchor(
        [
          { type: "PROPERTY_CHANGE", node: tree.price },
          { type: "CREATE", node: { id: "3:1", parent: tree.shop } },
        ],
        "1:1",
        known
      )
    ).toBe(false);
  });

  it("is true for a node created inside the panel, which no extraction has seen yet", () => {
    expect(changesAffectAnchor([{ type: "CREATE", node: { id: "1:9", parent: tree.button } }], "1:1", known)).toBe(true);
  });

  it("recognises a deletion inside the panel by its id, since a removed node has no parent", () => {
    expect(changesAffectAnchor([{ type: "DELETE", node: { id: "1:4", removed: true } }], "1:1", known)).toBe(true);
  });

  it("ignores a deletion outside the panel", () => {
    expect(changesAffectAnchor([{ type: "DELETE", node: { id: "2:2", removed: true } }], "1:1", known)).toBe(false);
  });

  it("is true when any change of a mixed batch is inside", () => {
    expect(
      changesAffectAnchor(
        [
          { type: "PROPERTY_CHANGE", node: tree.price },
          { type: "PROPERTY_CHANGE", node: tree.title },
        ],
        "1:1",
        known
      )
    ).toBe(true);
  });

  it("is false for an empty batch", () => {
    expect(changesAffectAnchor([], "1:1", known)).toBe(false);
  });
});

describe("collectNodeIds", () => {
  it("returns the id of every node in the tree", () => {
    const root = makeNode("1:1", "HUD", [makeNode("1:2", "Title"), makeNode("1:3", "Button", [makeNode("1:4", "Label")])]);
    expect(Array.from(collectNodeIds(root)).sort()).toEqual(["1:1", "1:2", "1:3", "1:4"]);
  });
});

describe("findPanels", () => {
  const panels = [
    { id: "1", name: "Main Menu" },
    { id: "2", name: "Shop" },
    { id: "3", name: "Shop / Item card" },
    { id: "4", name: "Workshop" },
    { id: "5", name: "HUD" },
  ];

  it("lists everything alphabetically for an empty query", () => {
    expect(findPanels(panels, "").map((p) => p.name)).toEqual(["HUD", "Main Menu", "Shop", "Shop / Item card", "Workshop"]);
  });

  it("matches case-insensitively, exact name first, then prefixes, then other matches", () => {
    expect(findPanels(panels, "shop").map((p) => p.name)).toEqual(["Shop", "Shop / Item card", "Workshop"]);
  });

  it("returns nothing when no name matches", () => {
    expect(findPanels(panels, "settings")).toEqual([]);
  });

  it("ignores surrounding spaces and honours the limit", () => {
    expect(findPanels(panels, "  shop ", 1).map((p) => p.id)).toEqual(["2"]);
  });
});
