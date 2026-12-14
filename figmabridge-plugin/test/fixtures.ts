import type { IRDocument, IRNode } from "../src/ir-types";

export function makeNode(id: string, name: string, children: IRNode[] = []): IRNode {
  return {
    id,
    name,
    type: "FRAME",
    visible: true,
    locked: false,
    opacity: 1,
    children,
    layout: {
      mode: "VERTICAL",
      primaryAxisAlign: "START",
      counterAxisAlign: "START",
      primaryAxisSizing: "FIXED",
      counterAxisSizing: "FIXED",
      width: { mode: "FIXED", value: 100 },
      height: { mode: "FIXED", value: 100 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      itemSpacing: 0,
      layoutWrap: "NO_WRAP",
    },
    style: {
      fills: [],
      strokes: [],
      strokeWeight: 0,
      strokeAlign: "INSIDE",
      cornerRadius: 0,
      effects: [],
      blendMode: "NORMAL",
      opacity: 1,
    },
    constraints: { horizontal: "MIN", vertical: "MIN" },
  };
}

export function makeDocument(documentId = "doc-1", name = "Document"): IRDocument {
  return {
    schemaVersion: "1.0.0",
    documentId,
    name,
    lastModified: 1_700_000_000_000,
    root: makeNode("0:1", "Root", [makeNode("1:1", "Child")]),
    tokens: { colors: {}, typography: {}, spacing: {}, radii: {} },
    assets: [],
  };
}
