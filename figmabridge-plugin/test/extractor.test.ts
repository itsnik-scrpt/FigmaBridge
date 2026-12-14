/**
 * Runs the extractor against a fake Figma document and checks that what
 * comes out is valid FigmaBridge IR, per both the zod validators and the
 * published JSON Schema.
 */

import Ajv2020 from "ajv/dist/2020";
import { beforeEach, describe, expect, it, vi } from "vitest";

import jsonSchema from "../../figmabridge-core/FigmaBridgeIR.v1.json";
import { validateIRDocument } from "../../figmabridge-core/src";
import { containsEmoji, extractDocument, fontWeightFromStyleName } from "../src/extractor";
import type { ExtractionResult } from "../src/extractor";
import type { IRDocument, IRNode } from "../src/ir-types";

const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(jsonSchema);
const schemaAccepts = ajv.getSchema(`${jsonSchema.$id}#/definitions/IRDocument`)!;

const MIXED = Symbol("figma.mixed");

type FakeNode = Record<string, unknown> & { id: string; name: string; type: string; children?: FakeNode[] };

let nextId = 1;

/** Builds a fake scene node and wires `parent` on its children. */
function node(type: string, props: Record<string, unknown> = {}, children?: FakeNode[]): FakeNode {
  const created: FakeNode = {
    id: `1:${nextId++}`,
    name: type.toLowerCase(),
    type,
    visible: true,
    locked: false,
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    opacity: 1,
    blendMode: "PASS_THROUGH",
    fills: [],
    strokes: [],
    effects: [],
    ...props,
  };
  if (children) {
    created.children = children;
    for (const child of children) child.parent = created;
  }
  return created;
}

const solid = (r: number, g: number, b: number, extra: object = {}): object => ({
  type: "SOLID",
  color: { r, g, b },
  ...extra,
});

function text(props: Record<string, unknown> = {}): FakeNode {
  return node("TEXT", {
    characters: "Play",
    fontName: { family: "Inter", style: "Semi Bold" },
    fontSize: 24,
    fontWeight: 600,
    lineHeight: { unit: "PIXELS", value: 32 },
    letterSpacing: { unit: "PERCENT", value: 2 },
    textAlignHorizontal: "CENTER",
    textAlignVertical: "CENTER",
    textAutoResize: "WIDTH_AND_HEIGHT",
    textDecoration: "NONE",
    textCase: "UPPER",
    fills: [solid(1, 1, 1)],
    getStyledTextSegments: () => [],
    ...props,
  });
}

function installFigma(page: FakeNode, overrides: Record<string, unknown> = {}): void {
  vi.stubGlobal("figma", {
    mixed: MIXED,
    currentPage: page,
    getLocalPaintStylesAsync: async () => [
      { name: "brand/primary", paints: [solid(0.2, 0.4, 1, { opacity: 0.5 })] },
      { name: "gradient-only", paints: [{ type: "GRADIENT_LINEAR" }] },
    ],
    getLocalTextStylesAsync: async () => [
      {
        name: "heading/l",
        fontName: { family: "Inter", style: "Bold Italic" },
        fontSize: 32,
        lineHeight: { unit: "AUTO" },
        letterSpacing: { unit: "PIXELS", value: -0.5 },
        textCase: "ORIGINAL",
        textDecoration: "UNDERLINE",
      },
    ],
    ...overrides,
  });
}

async function extract(root: FakeNode): Promise<ExtractionResult> {
  const result = await extractDocument(root as unknown as BaseNode);
  // Whatever goes in, valid IR must come out.
  const wire = JSON.parse(JSON.stringify(result.document));
  expect(() => validateIRDocument(wire)).not.toThrow();
  if (!schemaAccepts(wire)) {
    throw new Error(`JSON Schema rejected the document: ${ajv.errorsText(schemaAccepts.errors)}`);
  }
  return result;
}

function find(root: IRNode, name: string): IRNode {
  if (root.name === name) return root;
  for (const child of root.children) {
    try {
      return find(child, name);
    } catch {
      // keep looking
    }
  }
  throw new Error(`no node named ${name}`);
}

beforeEach(() => {
  nextId = 1;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("extractDocument", () => {
  it("extracts a selected auto-layout frame as the document root", async () => {
    const frame = node(
      "FRAME",
      {
        name: "Menu",
        x: 400,
        y: 300,
        width: 320,
        height: 200,
        layoutMode: "VERTICAL",
        primaryAxisAlignItems: "SPACE_BETWEEN",
        counterAxisAlignItems: "CENTER",
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "HUG",
        paddingTop: 16,
        paddingRight: 24,
        paddingBottom: 16,
        paddingLeft: 24,
        itemSpacing: 12,
        cornerRadius: 8,
        fills: [solid(0.1, 0.1, 0.2)],
        constraints: { horizontal: "CENTER", vertical: "SCALE" },
      },
      [text({ name: "Title", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" })]
    );
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(document).toMatchObject({
      schemaVersion: "1.0.0",
      documentId: frame.id,
      name: "Menu",
      assets: [],
    });
    expect(document.root.type).toBe("FRAME");
    expect(document.root.layout).toEqual({
      mode: "VERTICAL",
      primaryAxisAlign: "SPACE_BETWEEN",
      counterAxisAlign: "CENTER",
      primaryAxisSizing: "HUG_CONTENT", // vertical is the primary axis here
      counterAxisSizing: "FIXED",
      width: { mode: "FIXED", value: 320 },
      height: { mode: "HUG_CONTENT", value: 200 },
      padding: { top: 16, right: 24, bottom: 16, left: 24 },
      itemSpacing: 12,
      layoutWrap: "NO_WRAP",
      // no position: the document root sits at the origin
    });
    expect(document.root.style).toMatchObject({
      fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.2, a: 1 } }],
      cornerRadius: 8,
      blendMode: "NORMAL",
    });
    expect(document.root.constraints).toEqual({ horizontal: "CENTER", vertical: "SCALE" });
    expect(document.root.children[0].layout.width.mode).toBe("FILL_CONTAINER");
  });

  it("wraps a page in a root frame sized to its content, with children rebased to the origin", async () => {
    const page = node("PAGE", { name: "Screens" }, [
      node("FRAME", { name: "A", x: -500, y: 200, width: 300, height: 400 }, []),
      node("FRAME", { name: "B", x: 100, y: 100, width: 300, height: 200 }, []),
    ]);
    installFigma(page);

    const { document } = await extract(page);

    expect(document.root).toMatchObject({ id: page.id, name: "Screens", type: "FRAME" });
    expect(document.root.layout).toMatchObject({
      mode: "NONE",
      width: { mode: "FIXED", value: 900 },
      height: { mode: "FIXED", value: 500 },
    });
    expect(find(document.root, "A").layout.position).toEqual({ x: 0, y: 100 });
    expect(find(document.root, "B").layout.position).toEqual({ x: 600, y: 0 });
  });

  it("produces a valid empty root for an empty page", async () => {
    const page = node("PAGE", {}, []);
    installFigma(page);
    const { document } = await extract(page);
    expect(document.root.children).toEqual([]);
    expect(document.root.layout.width.value).toBe(0);
  });

  it("extracts text style into IRText and keeps glyph fills out of the box style", async () => {
    const label = text({ name: "Label" });
    const page = node("PAGE", {}, [label]);
    installFigma(page);

    const { document } = await extract(label);

    expect(document.root.type).toBe("TEXT");
    expect(document.root.style.fills).toEqual([]);
    expect(document.root.text).toEqual({
      characters: "Play",
      fontFamily: "Inter",
      fontWeight: 600,
      fontStyle: "Semi Bold",
      fontSize: 24,
      lineHeight: { unit: "PIXELS", value: 32 },
      letterSpacing: { unit: "PERCENT", value: 2 },
      textAlignHorizontal: "CENTER",
      textAlignVertical: "CENTER",
      textAutoResize: "WIDTH_AND_HEIGHT",
      textDecoration: "NONE",
      textCase: "UPPER",
      fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
    });
    expect(document.root.layout.width.mode).toBe("HUG_CONTENT");
  });

  it("uses the first character's style when text properties are mixed", async () => {
    const label = text({
      fontName: MIXED,
      fontSize: MIXED,
      fontWeight: MIXED,
      fills: MIXED,
      lineHeight: MIXED,
      textCase: "SMALL_CAPS",
      getStyledTextSegments: () => [
        {
          fontName: { family: "Roboto", style: "Black" },
          fontSize: 40,
          fontWeight: 900,
          lineHeight: { unit: "AUTO" },
          fills: [solid(1, 0, 0)],
        },
      ],
    });
    installFigma(node("PAGE", {}, [label]));

    const { document } = await extract(label);

    expect(document.root.text).toMatchObject({
      fontFamily: "Roboto",
      fontStyle: "Black",
      fontWeight: 900,
      fontSize: 40,
      lineHeight: { unit: "AUTO" },
      textCase: "ORIGINAL",
      fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
    });
  });

  it("maps every paint and effect kind onto the IR, dropping what it cannot express", async () => {
    const card = node("RECTANGLE", {
      name: "Card",
      fills: [
        solid(1, 0, 0, { opacity: 0.5, visible: false }),
        {
          type: "GRADIENT_LINEAR",
          gradientTransform: [
            [1, 2, 3],
            [4, 5, 6],
          ],
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
            { position: 1.2, color: { r: 0, g: 0, b: 1, a: 0.5 } },
          ],
        },
        { type: "GRADIENT_ANGULAR", gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [] },
        { type: "VIDEO" },
      ],
      strokes: [solid(0, 0, 0)],
      strokeWeight: MIXED,
      strokeTopWeight: 1,
      strokeRightWeight: 4,
      strokeBottomWeight: 2,
      strokeLeftWeight: 0,
      strokeAlign: "OUTSIDE",
      cornerRadius: MIXED,
      topLeftRadius: 1,
      topRightRadius: 2,
      bottomRightRadius: 3,
      bottomLeftRadius: 4,
      blendMode: "LINEAR_DODGE",
      opacity: 1.4,
      effects: [
        {
          type: "DROP_SHADOW",
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offset: { x: 0, y: 4 },
          radius: 8,
          visible: true,
        },
        { type: "INNER_SHADOW", color: { r: 1, g: 1, b: 1, a: 1 }, offset: { x: 1, y: 1 }, radius: 2, spread: 3 },
        { type: "LAYER_BLUR", radius: 6, visible: false },
        { type: "BACKGROUND_BLUR", radius: 10 },
        { type: "NOISE", radius: 1 },
      ],
    });
    installFigma(node("PAGE", {}, [card]));

    const { document } = await extract(card);

    expect(document.root.style).toEqual({
      fills: [
        { type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 0.5, visible: false },
        {
          type: "GRADIENT_LINEAR",
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
            { position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } },
          ],
          gradientTransform: [1, 4, 2, 5, 3, 6],
        },
        { type: "GRADIENT_RADIAL", gradientStops: [], gradientTransform: [1, 0, 0, 1, 0, 0] },
      ],
      strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
      strokeWeight: 4,
      strokeAlign: "OUTSIDE",
      cornerRadius: { topLeft: 1, topRight: 2, bottomRight: 3, bottomLeft: 4 },
      effects: [
        {
          type: "DROP_SHADOW",
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offset: { x: 0, y: 4 },
          radius: 8,
          spread: 0,
          visible: true,
        },
        {
          type: "INNER_SHADOW",
          color: { r: 1, g: 1, b: 1, a: 1 },
          offset: { x: 1, y: 1 },
          radius: 2,
          spread: 3,
          visible: true,
        },
        { type: "LAYER_BLUR", radius: 6, visible: false },
        { type: "BACKGROUND_BLUR", radius: 10, visible: true },
      ],
      blendMode: "COLOR_DODGE",
      opacity: 1,
    });
    expect(document.root.opacity).toBe(1);
  });

  it("reports image fills as IMAGE nodes and collects their hashes", async () => {
    const frame = node("FRAME", { name: "Gallery" }, [
      node("RECTANGLE", {
        name: "Photo",
        fills: [{ type: "IMAGE", imageHash: "figma-hash-1", scaleMode: "CROP" }],
      }),
      node("RECTANGLE", {
        name: "Hidden photo",
        fills: [{ type: "IMAGE", imageHash: "figma-hash-2", scaleMode: "TILE", visible: false }],
      }),
      node("RECTANGLE", { name: "No hash", fills: [{ type: "IMAGE", imageHash: null, scaleMode: "FIT" }] }),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document, imageHashes } = await extract(frame);

    const photo = find(document.root, "Photo");
    expect(photo.type).toBe("IMAGE");
    expect(photo.image).toEqual({ imageHash: "figma-hash-1", scaleMode: "FILL" });
    expect(photo.style.fills).toEqual([{ type: "IMAGE", imageHash: "figma-hash-1", scaleMode: "FILL" }]);
    expect(find(document.root, "Hidden photo")).toMatchObject({ type: "RECTANGLE" });
    expect(find(document.root, "Hidden photo").image).toBeUndefined();
    expect(find(document.root, "No hash").style.fills).toEqual([]);
    expect(imageHashes.sort()).toEqual(["figma-hash-1", "figma-hash-2"]);
  });

  it("exports shapes as VECTOR nodes with their geometry, and boolean operations without operands", async () => {
    const geometry = [{ windingRule: "EVENODD", data: "M0 0L10 0L10 10Z" }];
    const frame = node("FRAME", { name: "Icons" }, [
      node("ELLIPSE", { name: "Dot", fillGeometry: geometry, strokeGeometry: [] }),
      node("LINE", { name: "Rule", fillGeometry: [], strokeGeometry: [{ windingRule: "NONZERO", data: "M0 0L5 0" }] }),
      node("BOOLEAN_OPERATION", { name: "Union", fillGeometry: geometry }, [node("RECTANGLE", { name: "Operand" })]),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(find(document.root, "Dot")).toMatchObject({
      type: "VECTOR",
      vector: { svgPath: "M0 0L10 0L10 10Z", fillGeometry: geometry, strokeGeometry: [] },
    });
    expect(find(document.root, "Rule").vector?.svgPath).toBe("M0 0L5 0");
    expect(find(document.root, "Union").children).toEqual([]);
    expect(() => find(document.root, "Operand")).toThrow();
  });

  it("sends a picture for a vector shape and for text with emoji, and for nothing else", async () => {
    const exported: string[] = [];
    const exportAsync = (name: string) => async (settings: unknown) => {
      exported.push(`${name}:${JSON.stringify(settings)}`);
      return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    };
    const frame = node("FRAME", { name: "Card", exportAsync: exportAsync("Card") }, [
      node("ELLIPSE", { name: "Icon", fillGeometry: [], strokeGeometry: [], exportAsync: exportAsync("Icon") }),
      text({ name: "Plain", characters: "Play", exportAsync: exportAsync("Plain") }),
      text({ name: "Emoji", characters: "Level up \u{1F680}", exportAsync: exportAsync("Emoji") }),
      node("RECTANGLE", { name: "Box", exportAsync: exportAsync("Box") }),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document, rasters } = await extract(frame);

    const icon = find(document.root, "Icon").image;
    const emoji = find(document.root, "Emoji").image;
    expect(icon).toMatchObject({ scaleMode: "STRETCH" });
    expect(emoji).toMatchObject({ scaleMode: "STRETCH" });
    expect(find(document.root, "Plain").image).toBeUndefined();
    expect(find(document.root, "Box").image).toBeUndefined();
    expect(find(document.root, "Card").image).toBeUndefined();

    // The text itself still travels, for receivers that can draw it.
    expect(find(document.root, "Emoji").text?.characters).toBe("LEVEL UP \u{1F680}".replace("LEVEL UP", "Level up"));

    expect(Array.from(rasters.keys()).sort()).toEqual([icon!.imageHash, emoji!.imageHash].sort());
    expect(exported.map((entry) => entry.split(":")[0]).sort()).toEqual(["Emoji", "Icon"]);
    expect(exported.find((entry) => entry.startsWith("Icon"))).toContain('"format":"PNG"');
    expect(exported.find((entry) => entry.startsWith("Icon"))).toContain('"value":2');
  });

  it("does not render a picture again until the node changes", async () => {
    let renders = 0;
    const icon = node("ELLIPSE", {
      name: "Icon",
      fills: [solid(1, 0, 0)],
      fillGeometry: [],
      strokeGeometry: [],
      exportAsync: async () => {
        renders += 1;
        return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      },
    });
    const frame = node("FRAME", { name: "Card" }, [icon]);
    installFigma(node("PAGE", {}, [frame]));

    const first = await extract(frame);
    const firstKey = find(first.document.root, "Icon").image!.imageHash;
    expect(first.rasters.size).toBe(1);

    // Moving the icon does not change how it looks.
    icon.x = 40;
    const second = await extract(frame);
    expect(renders).toBe(1);
    expect(second.rasters.size).toBe(0);
    expect(find(second.document.root, "Icon").image!.imageHash).toBe(firstKey);

    // Recolouring it does.
    icon.fills = [solid(0, 0, 1)];
    const third = await extract(frame);
    expect(renders).toBe(2);
    expect(third.rasters.size).toBe(1);
    expect(find(third.document.root, "Icon").image!.imageHash).not.toBe(firstKey);
  });

  it("carries on without a picture when a node cannot be rendered", async () => {
    const frame = node("FRAME", { name: "Card" }, [
      node("ELLIPSE", {
        name: "Broken",
        fillGeometry: [],
        strokeGeometry: [],
        exportAsync: async () => {
          throw new Error("export failed");
        },
      }),
      node("ELLIPSE", { name: "Flat", height: 0, fillGeometry: [], strokeGeometry: [], exportAsync: async () => new Uint8Array(4) }),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document, rasters } = await extract(frame);

    expect(find(document.root, "Broken").image).toBeUndefined();
    expect(find(document.root, "Flat").image).toBeUndefined();
    expect(rasters.size).toBe(0);
  });

  it("recognises emoji and pictographs but not ordinary text", () => {
    expect(containsEmoji("Level up \u{1F680}")).toBe(true);
    expect(containsEmoji("❤️")).toBe(true);
    expect(containsEmoji("\u{1F1EE}\u{1F1F9}")).toBe(true);
    expect(containsEmoji("⭐ 4.8")).toBe(true);
    expect(containsEmoji("Play")).toBe(false);
    expect(containsEmoji("Prezzo: 12,50 € – è già scontato")).toBe(false);
    expect(containsEmoji("日本語")).toBe(false);
    expect(containsEmoji("")).toBe(false);
  });

  it("carries Clip content for frames that clip children, and marks buttons", async () => {
    const frame = node("FRAME", { name: "Page" }, [
      node("FRAME", { name: "Card", clipsContent: true, cornerRadius: 12 }, [node("RECTANGLE", { name: "Photo" })]),
      node("FRAME", { name: "Loose", clipsContent: false }, [node("RECTANGLE", { name: "Inner" })]),
      node("FRAME", { name: "Empty clip", clipsContent: true }),
      node("FRAME", { name: "Cart button", width: 126, height: 48 }, [text({ name: "Basket", characters: "Basket (3)" })]),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(find(document.root, "Card").clipsContent).toBe(true);
    expect(find(document.root, "Loose").clipsContent).toBeUndefined();
    expect(find(document.root, "Empty clip").clipsContent).toBeUndefined();
    expect(find(document.root, "Cart button").role).toBe("BUTTON");
    expect(find(document.root, "Card").role).toBeUndefined();
  });

  it("carries the logic graph with prototype links merged in, names filled, and makes the layer a button", async () => {
    const settings = node("FRAME", { name: "Settings" });
    const tooltip = node("FRAME", { name: "Tooltip" });
    const graph = {
      nodes: [
        { id: "e1", x: 0, y: 0, event: "CLICKED" },
        { id: "a1", x: 280, y: 0, action: { action: "EVENT", eventName: "StartGame" } },
        { id: "a2", x: 560, y: 0, action: { action: "SET_VISIBILITY", targetId: tooltip.id, visibility: "TOGGLE" } },
        { id: "e2", x: 0, y: 200, event: "HOVERED" },
        { id: "p1", x: 280, y: 200, print: "hello" },
      ],
      links: [
        { from: "e1", fromPin: "then", to: "a1" },
        { from: "a1", fromPin: "then", to: "a2" },
        { from: "e2", fromPin: "then", to: "p1" },
      ],
    };
    const play = node("FRAME", {
      name: "Play",
      reactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: settings.id, navigation: "NAVIGATE" }] }],
      getPluginData: (key: string) => (key === "figmabridge.logic" ? JSON.stringify(graph) : ""),
    });
    const frame = node("FRAME", { name: "Menu" }, [play, tooltip]);
    const byId = new Map([settings, tooltip, play, frame].map((n) => [n.id, n]));
    installFigma(node("PAGE", {}, [frame, settings]), { getNodeByIdAsync: async (id: string) => byId.get(id) ?? null });

    const { document } = await extract(frame);
    const extracted = find(document.root, "Play");

    expect(extracted.role).toBe("BUTTON");
    // The graph's own chain first, then the prototype link.
    expect(extracted.interactions).toEqual([
      { trigger: "ON_CLICK", action: "EVENT", eventName: "StartGame" },
      { trigger: "ON_CLICK", action: "SET_VISIBILITY", targetId: tooltip.id, targetName: "Tooltip", visibility: "TOGGLE" },
      { trigger: "ON_CLICK", action: "NAVIGATE", destinationId: settings.id, destinationName: "Settings" },
    ]);
    expect(extracted.logic?.nodes.find((n) => n.event === "HOVERED")).toBeDefined();
    expect(extracted.logic?.nodes.some((n) => n.sequence === 2)).toBe(true);
    expect(find(document.root, "Tooltip").logic).toBeUndefined();
  });

  it("turns prototype links alone into a graph", async () => {
    const back = node("FRAME", { name: "Back", reactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }] });
    const frame = node("FRAME", { name: "Menu" }, [back]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);
    const extracted = find(document.root, "Back");

    expect(extracted.interactions).toEqual([{ trigger: "ON_CLICK", action: "BACK" }]);
    expect(extracted.logic?.nodes.map((n) => n.event ?? n.action?.action)).toEqual(["CLICKED", "BACK"]);
    expect(extracted.role).toBe("BUTTON");
  });

  it("carries the look of Hover, Pressed and Disabled variants", async () => {
    const variant = (state: string, color: object) =>
      node("COMPONENT", { name: `State=${state}`, variantProperties: { State: state }, fills: [color] });
    const normal = variant("Default", solid(0.2, 0.4, 0.1));
    const hover = variant("Hover", solid(0.3, 0.5, 0.2));
    const pressed = variant("Pressed", solid(0.1, 0.3, 0.05));
    const set = node("COMPONENT_SET", { name: "Button" }, [normal, hover, pressed]);
    const instance = node("INSTANCE", {
      name: "Button",
      fills: [solid(0.2, 0.4, 0.1)],
      getMainComponentAsync: async () => normal,
    }, [text({ name: "Label" })]);
    const frame = node("FRAME", { name: "Menu" }, [instance]);
    installFigma(node("PAGE", {}, [frame, set]));

    const { document } = await extract(frame);
    const extracted = find(document.root, "Button");

    expect(extracted.role).toBe("BUTTON");
    expect(extracted.stateStyles?.hovered?.fills).toEqual([{ type: "SOLID", color: { r: 0.3, g: 0.5, b: 0.2, a: 1 } }]);
    expect(extracted.stateStyles?.pressed?.fills).toEqual([{ type: "SOLID", color: { r: 0.1, g: 0.3, b: 0.05, a: 1 } }]);
    expect(extracted.stateStyles?.disabled).toBeUndefined();
  });

  it("rebases the children of a group onto the group", async () => {
    const frame = node("FRAME", { name: "Frame" }, [
      node("GROUP", { name: "Group", x: 40, y: 60 }, [node("RECTANGLE", { name: "Inner", x: 50, y: 75 })]),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(find(document.root, "Group").layout.position).toEqual({ x: 40, y: 60 });
    expect(find(document.root, "Inner").layout.position).toEqual({ x: 10, y: 15 });
  });

  it("carries component keys and variant properties", async () => {
    const frame = node("FRAME", { name: "Frame" }, [
      node("COMPONENT", { name: "Button", key: "btn-key", variantProperties: { State: "Hover" } }),
      node("INSTANCE", {
        name: "Button instance",
        variantProperties: { State: "Default" },
        getMainComponentAsync: async () => ({ key: "btn-key" }),
      }),
      node("INSTANCE", {
        name: "Detached",
        getMainComponentAsync: async () => {
          throw new Error("main component is gone");
        },
      }),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(find(document.root, "Button")).toMatchObject({
      type: "COMPONENT",
      componentKey: "btn-key",
      variantProperties: { State: "Hover" },
    });
    expect(find(document.root, "Button instance")).toMatchObject({
      type: "INSTANCE",
      componentKey: "btn-key",
      variantProperties: { State: "Default" },
    });
    expect(find(document.root, "Detached").componentKey).toBeUndefined();
  });

  it("skips unsupported node types and nodes that throw, keeping their siblings", async () => {
    const broken = node("RECTANGLE", { name: "Broken" });
    Object.defineProperty(broken, "effects", {
      get() {
        throw new Error("node was removed mid-extraction");
      },
    });
    const frame = node("FRAME", { name: "Frame" }, [
      node("STICKY", { name: "Sticky" }),
      broken,
      node("RECTANGLE", { name: "Survivor" }),
    ]);
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(document.root.children.map((child) => child.name)).toEqual(["Survivor"]);
  });

  it("falls back to legacy sizing properties when layoutSizing* is unavailable", async () => {
    const frame = node(
      "FRAME",
      { name: "Row", layoutMode: "HORIZONTAL", primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "FIXED" },
      [
        node("RECTANGLE", { name: "Grows", layoutGrow: 1, layoutAlign: "INHERIT" }),
        node("RECTANGLE", { name: "Stretches", layoutGrow: 0, layoutAlign: "STRETCH" }),
        text({ name: "Auto height", textAutoResize: "HEIGHT" }),
      ]
    );
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(document.root.layout).toMatchObject({ primaryAxisSizing: "HUG_CONTENT", counterAxisSizing: "FIXED" });
    expect(find(document.root, "Grows").layout).toMatchObject({
      width: { mode: "FILL_CONTAINER" },
      height: { mode: "FIXED" },
    });
    expect(find(document.root, "Stretches").layout).toMatchObject({
      width: { mode: "FIXED" },
      height: { mode: "FILL_CONTAINER" },
    });
    expect(find(document.root, "Auto height").layout).toMatchObject({
      width: { mode: "FIXED" },
      height: { mode: "HUG_CONTENT" },
    });
  });

  it("emits wrap spacing only for wrapping layouts", async () => {
    const frame = node("FRAME", {
      name: "Grid",
      layoutMode: "HORIZONTAL",
      layoutWrap: "WRAP",
      itemSpacing: 8,
      counterAxisSpacing: 16,
    });
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(document.root.layout).toMatchObject({ layoutWrap: "WRAP", counterAxisSpacing: 16 });
  });

  it("exports local paint and text styles as design tokens", async () => {
    const frame = node("FRAME");
    installFigma(node("PAGE", {}, [frame]));

    const { document } = await extract(frame);

    expect(document.tokens).toEqual({
      colors: { "brand/primary": { r: 0.2, g: 0.4, b: 1, a: 0.5 } },
      typography: {
        "heading/l": {
          fontFamily: "Inter",
          fontWeight: 700,
          fontStyle: "Bold Italic",
          fontSize: 32,
          lineHeight: { unit: "AUTO" },
          letterSpacing: { unit: "PIXELS", value: -0.5 },
          textCase: "ORIGINAL",
          textDecoration: "UNDERLINE",
        },
      },
      spacing: {},
      radii: {},
    });
  });

  it("still returns a document when local styles cannot be read", async () => {
    const frame = node("FRAME");
    installFigma(node("PAGE", {}, [frame]), {
      getLocalPaintStylesAsync: async () => {
        throw new Error("not allowed in this context");
      },
    });
    const { document } = await extract(frame);
    expect(document.tokens.colors).toEqual({});
    expect(Object.keys(document.tokens.typography)).toEqual(["heading/l"]);
  });
});

describe("fontWeightFromStyleName", () => {
  it.each([
    ["Regular", 400],
    ["Italic", 400],
    ["Thin", 100],
    ["Extra Light", 200],
    ["Semi Bold", 600],
    ["SemiBold Italic", 600],
    ["Extra Bold", 800],
    ["Bold", 700],
    ["Bold Condensed", 700],
    ["Black", 900],
    ["500", 500],
    ["Display", 400],
  ])("maps %s to %i", (name, weight) => {
    expect(fontWeightFromStyleName(name)).toBe(weight);
  });
});
