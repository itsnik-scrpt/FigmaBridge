import { describe, expect, it } from "vitest";

import { validateIRDocument } from "../../figmabridge-core/src";
import type { IRLogicGraph } from "../src/ir-types";
import { defaultGraph, flattenEvent, hasInput, mergePrototypeLinks, outputPins, parseStoredGraph, sanitizeGraph } from "../src/logic";
import { makeDocument } from "./fixtures";

/** A graph is only useful if a document carrying it is valid IR. */
function expectValid(graph: IRLogicGraph): void {
  const doc = makeDocument();
  doc.root.children[0].logic = graph;
  expect(() => validateIRDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();
}

const event = (id: string, name: "CLICKED" | "HOVERED" = "CLICKED") => ({ id, x: 0, y: 0, event: name });
const quit = (id: string) => ({ id, x: 0, y: 0, action: { trigger: "ON_CLICK" as const, action: "QUIT" as const } });
const level = (id: string, levelName: string) => ({ id, x: 0, y: 0, action: { trigger: "ON_CLICK" as const, action: "OPEN_LEVEL" as const, levelName } });

describe("pins", () => {
  it("gives a sequence one output per step and everything else one output", () => {
    expect(outputPins({ id: "s", x: 0, y: 0, sequence: 3 })).toEqual(["then_0", "then_1", "then_2"]);
    expect(outputPins({ id: "d", x: 0, y: 0, delay: 1 })).toEqual(["then"]);
    expect(hasInput(event("e"))).toBe(false);
    expect(hasInput(quit("q"))).toBe(true);
  });
});

describe("sanitizeGraph", () => {
  it("keeps a well-formed graph as it is", () => {
    const graph: IRLogicGraph = {
      nodes: [event("e"), { id: "s", x: 10, y: 20, sequence: 2 }, quit("q"), { id: "d", x: 0, y: 0, delay: 0.5 }, { id: "p", x: 0, y: 0, print: "hi" }],
      links: [
        { from: "e", fromPin: "then", to: "s" },
        { from: "s", fromPin: "then_0", to: "d" },
        { from: "s", fromPin: "then_1", to: "p" },
        { from: "d", fromPin: "then", to: "q" },
      ],
    };
    expect(sanitizeGraph(JSON.parse(JSON.stringify(graph)))).toEqual(graph);
    expectValid(graph);
  });

  it("drops bad nodes: duplicates, second copies of an event, invalid actions, nothing-nodes", () => {
    const graph = sanitizeGraph({
      nodes: [
        event("e"),
        event("e2"),
        { id: "e", x: 0, y: 0, print: "duplicate id" },
        { id: "bad", x: 0, y: 0, action: { action: "EVENT", eventName: "has space" } },
        { id: "empty", x: 0, y: 0 },
        { x: 0, y: 0, print: "no id" },
        "junk",
        { id: "ok", x: "12", y: null, delay: 9999 },
        { id: "seq", x: 0, y: 0, sequence: 99 },
      ],
      links: [],
    });
    expect(graph.nodes).toEqual([event("e"), { id: "ok", x: 0, y: 0, delay: 3600 }, { id: "seq", x: 0, y: 0, sequence: 8 }]);
    expectValid(graph);
  });

  it("drops bad links and keeps the last wire on an output", () => {
    const graph = sanitizeGraph({
      nodes: [event("e"), quit("q"), level("l", "Arena")],
      links: [
        { from: "e", fromPin: "then", to: "q" },
        { from: "e", fromPin: "then", to: "l" },
        { from: "q", fromPin: "then", to: "e" },
        { from: "q", fromPin: "then", to: "q" },
        { from: "q", fromPin: "nope", to: "l" },
        { from: "q", fromPin: "then", to: "missing" },
      ],
    });
    expect(graph.links).toEqual([{ from: "e", fromPin: "then", to: "l" }]);
  });

  it("survives garbage", () => {
    expect(sanitizeGraph(null)).toEqual({ nodes: [], links: [] });
    expect(sanitizeGraph({ nodes: "x", links: 4 })).toEqual({ nodes: [], links: [] });
    expect(parseStoredGraph("")).toBeNull();
    expect(parseStoredGraph("{oops")).toBeNull();
    expect(parseStoredGraph(JSON.stringify(defaultGraph()))).toEqual(defaultGraph());
  });
});

describe("flattenEvent", () => {
  it("follows wires depth-first and sequence outputs in order, skipping delays and prints", () => {
    const graph = sanitizeGraph({
      nodes: [event("e"), { id: "s", x: 0, y: 0, sequence: 2 }, level("l1", "A"), { id: "d", x: 0, y: 0, delay: 1 }, level("l2", "B"), quit("q")],
      links: [
        { from: "e", fromPin: "then", to: "s" },
        { from: "s", fromPin: "then_0", to: "l1" },
        { from: "l1", fromPin: "then", to: "d" },
        { from: "d", fromPin: "then", to: "l2" },
        { from: "s", fromPin: "then_1", to: "q" },
      ],
    });
    expect(flattenEvent(graph, "CLICKED").map((a) => a.levelName ?? a.action)).toEqual(["A", "B", "QUIT"]);
    expect(flattenEvent(graph, "HOVERED")).toEqual([]);
  });

  it("lists a node reached twice once", () => {
    const graph = sanitizeGraph({
      nodes: [event("e"), { id: "s", x: 0, y: 0, sequence: 2 }, quit("q")],
      links: [
        { from: "e", fromPin: "then", to: "s" },
        { from: "s", fromPin: "then_0", to: "q" },
        { from: "s", fromPin: "then_1", to: "q" },
      ],
    });
    expect(flattenEvent(graph, "CLICKED")).toHaveLength(1);
  });
});

describe("mergePrototypeLinks", () => {
  const back = { trigger: "ON_CLICK" as const, action: "BACK" as const };
  const url = { trigger: "ON_CLICK" as const, action: "OPEN_URL" as const, url: "https://example.com" };

  it("returns the graph untouched when there are no links, and null when there is nothing", () => {
    const graph = defaultGraph();
    expect(mergePrototypeLinks(graph, [])).toBe(graph);
    expect(mergePrototypeLinks(null, [])).toBeNull();
  });

  it("builds On Clicked -> links when there is no graph", () => {
    const merged = mergePrototypeLinks(null, [back, url])!;
    expect(flattenEvent(merged, "CLICKED")).toEqual([back, url]);
    expectValid(merged);
  });

  it("wires links to a bare On Clicked", () => {
    const merged = mergePrototypeLinks(defaultGraph(), [back])!;
    expect(merged.nodes).toHaveLength(2);
    expect(flattenEvent(merged, "CLICKED")).toEqual([back]);
  });

  it("runs links after an existing chain through a sequence, without changing the original", () => {
    const original = sanitizeGraph({ nodes: [event("e"), quit("q")], links: [{ from: "e", fromPin: "then", to: "q" }] });
    const before = JSON.stringify(original);
    const merged = mergePrototypeLinks(original, [back])!;
    expect(JSON.stringify(original)).toBe(before);
    expect(flattenEvent(merged, "CLICKED").map((a) => a.action)).toEqual(["QUIT", "BACK"]);
    expect(merged.nodes.some((n) => n.sequence === 2)).toBe(true);
    expectValid(merged);
  });

  it("adds On Clicked next to other events, avoiding id clashes", () => {
    const graph = sanitizeGraph({ nodes: [event("event_clicked", "HOVERED")], links: [] });
    const merged = mergePrototypeLinks(graph, [back])!;
    const ids = merged.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(flattenEvent(merged, "CLICKED")).toEqual([back]);
    expectValid(merged);
  });
});
