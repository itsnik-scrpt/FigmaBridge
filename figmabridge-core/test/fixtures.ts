/**
 * Shared IR / protocol fixtures for the figmabridge-core test suite.
 * Every factory returns a fresh object so tests can mutate freely.
 */

import type {
  AckMessage,
  AssetMessage,
  BridgeMessage,
  FullSyncMessage,
  HelloMessage,
  IRAsset,
  IRDocument,
  IRLayout,
  IRNode,
  IRStyle,
  PatchMessage,
  PingMessage,
  PongMessage,
} from "../src";

export const SAMPLE_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

export function makeLayout(overrides: Partial<IRLayout> = {}): IRLayout {
  return {
    mode: "NONE",
    primaryAxisAlign: "START",
    counterAxisAlign: "START",
    primaryAxisSizing: "FIXED",
    counterAxisSizing: "FIXED",
    width: { mode: "FIXED", value: 100 },
    height: { mode: "FIXED", value: 100 },
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    itemSpacing: 0,
    layoutWrap: "NO_WRAP",
    ...overrides,
  };
}

export function makeStyle(overrides: Partial<IRStyle> = {}): IRStyle {
  return {
    fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
    strokes: [],
    strokeWeight: 0,
    strokeAlign: "INSIDE",
    cornerRadius: 0,
    effects: [],
    blendMode: "NORMAL",
    opacity: 1,
    ...overrides,
  };
}

export function makeNode(overrides: Partial<IRNode> = {}): IRNode {
  return {
    id: "1:1",
    name: "Node",
    type: "FRAME",
    visible: true,
    locked: false,
    opacity: 1,
    children: [],
    layout: makeLayout(),
    style: makeStyle(),
    constraints: { horizontal: "MIN", vertical: "MIN" },
    ...overrides,
  };
}

export function makeAsset(overrides: Partial<IRAsset> = {}): IRAsset {
  return {
    hash: SAMPLE_HASH,
    type: "PNG",
    mimeType: "image/png",
    ...overrides,
  };
}

/** Smallest document the schema accepts: only required fields. */
export function makeMinimalDocument(): IRDocument {
  return {
    schemaVersion: "1.0.0",
    documentId: "doc-minimal",
    name: "Minimal",
    lastModified: 1_700_000_000_000,
    root: makeNode({ id: "0:1", name: "Root" }),
    tokens: { colors: {}, typography: {}, spacing: {}, radii: {} },
    assets: [],
  };
}

/** Document exercising every optional field and every union branch. */
export function makeRichDocument(): IRDocument {
  const textNode = makeNode({
    id: "1:2",
    name: "Title",
    type: "TEXT",
    text: {
      characters: "Hello, bridge",
      fontFamily: "Inter",
      fontWeight: 600,
      fontStyle: "Semi Bold",
      fontSize: 24,
      lineHeight: { unit: "PIXELS", value: 32 },
      letterSpacing: { unit: "PERCENT", value: -1 },
      textAlignHorizontal: "CENTER",
      textAlignVertical: "TOP",
      textAutoResize: "HEIGHT",
      textDecoration: "UNDERLINE",
      textCase: "UPPER",
      fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.9, visible: true }],
    },
  });

  const vectorNode = makeNode({
    id: "1:3",
    name: "Icon",
    type: "VECTOR",
    vector: {
      svgPath: "M0 0L10 10",
      fillGeometry: [{ windingRule: "NONZERO", data: "M0 0L10 10Z" }],
      strokeGeometry: [{ windingRule: "EVENODD", data: "M0 0L5 5" }],
    },
    constraints: { horizontal: "SCALE", vertical: "CENTER" },
  });

  const imageNode = makeNode({
    id: "1:4",
    name: "Hero",
    type: "IMAGE",
    image: { imageHash: SAMPLE_HASH, url: "https://example.com/hero.png", scaleMode: "FIT" },
    style: makeStyle({
      fills: [{ type: "IMAGE", imageHash: SAMPLE_HASH, scaleMode: "TILE" }],
      cornerRadius: { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 },
    }),
  });

  const instanceNode = makeNode({
    id: "1:5",
    name: "Button/Primary",
    type: "INSTANCE",
    componentKey: "button-key",
    variantProperties: { State: "Hover", Size: "Large" },
    role: "BUTTON",
    clipsContent: true,
    interactions: [
      { trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "9:1", destinationName: "Settings" },
      { trigger: "ON_CLICK", action: "OPEN_URL", url: "https://example.com/help" },
      { trigger: "ON_CLICK", action: "EVENT", eventName: "StartGame" },
      { trigger: "ON_CLICK", action: "SET_VISIBILITY", targetId: "1:2", targetName: "Tooltip", visibility: "TOGGLE" },
      { trigger: "ON_CLICK", action: "OPEN_LEVEL", levelName: "Arena_01" },
      { trigger: "ON_CLICK", action: "QUIT" },
    ],
    logic: {
      nodes: [
        { id: "e1", x: 0, y: 0, event: "CLICKED" },
        { id: "s1", x: 240, y: 0, sequence: 2 },
        { id: "a1", x: 480, y: -80, action: { trigger: "ON_CLICK", action: "EVENT", eventName: "StartGame" } },
        { id: "d1", x: 480, y: 80, delay: 0.5 },
        { id: "a2", x: 720, y: 80, action: { trigger: "ON_CLICK", action: "OPEN_LEVEL", levelName: "Arena_01" } },
        { id: "e2", x: 0, y: 200, event: "HOVERED" },
        { id: "p1", x: 240, y: 200, print: "hovered" },
      ],
      links: [
        { from: "e1", fromPin: "then", to: "s1" },
        { from: "s1", fromPin: "then_0", to: "a1" },
        { from: "s1", fromPin: "then_1", to: "d1" },
        { from: "d1", fromPin: "then", to: "a2" },
        { from: "e2", fromPin: "then", to: "p1" },
      ],
    },
    stateStyles: {
      hovered: makeStyle({ fills: [{ type: "SOLID", color: { r: 0.3, g: 0.5, b: 0.2, a: 1 } }], cornerRadius: 8 }),
      pressed: makeStyle({ fills: [{ type: "SOLID", color: { r: 0.1, g: 0.3, b: 0.05, a: 1 } }], cornerRadius: 8 }),
    },
    layout: makeLayout({
      mode: "HORIZONTAL",
      primaryAxisAlign: "SPACE_BETWEEN",
      counterAxisAlign: "STRETCH",
      primaryAxisSizing: "HUG_CONTENT",
      counterAxisSizing: "FILL_CONTAINER",
      width: { mode: "HUG_CONTENT", value: 120 },
      height: { mode: "FILL_CONTAINER", value: 40 },
      padding: { top: 8, right: 16, bottom: 8, left: 16 },
      itemSpacing: 8,
      counterAxisSpacing: 4,
      layoutWrap: "WRAP",
      position: { x: 24, y: -8 },
    }),
    style: makeStyle({
      fills: [
        {
          type: "GRADIENT_LINEAR",
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
            { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
          ],
          gradientTransform: [1, 0, 0, 0, 1, 0],
        },
        {
          type: "GRADIENT_RADIAL",
          gradientStops: [{ position: 0.5, color: { r: 0, g: 1, b: 0, a: 0.5 } }],
          gradientTransform: [0.5, 0, 0.25, 0, 0.5, 0.25],
          opacity: 0.5,
          visible: false,
        },
      ],
      strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
      strokeWeight: 2,
      strokeAlign: "OUTSIDE",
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
          color: { r: 1, g: 1, b: 1, a: 0.1 },
          offset: { x: 0, y: -1 },
          radius: 2,
          spread: 1,
          visible: true,
        },
        { type: "LAYER_BLUR", radius: 4, visible: false },
        { type: "BACKGROUND_BLUR", radius: 12, visible: true },
      ],
      blendMode: "MULTIPLY",
      opacity: 0.8,
    }),
    children: [makeNode({ id: "1:6", name: "Label", type: "RECTANGLE" })],
  });

  return {
    schemaVersion: "1.0.0",
    documentId: "doc-rich",
    name: "Rich",
    lastModified: 1_700_000_000_123,
    root: makeNode({
      id: "0:1",
      name: "Page",
      children: [
        textNode,
        vectorNode,
        imageNode,
        instanceNode,
        makeNode({ id: "1:7", name: "Group", type: "GROUP" }),
        makeNode({ id: "1:8", name: "Master", type: "COMPONENT", componentKey: "button-key" }),
      ],
    }),
    tokens: {
      colors: { "brand/primary": { r: 0.1, g: 0.2, b: 0.9, a: 1 } },
      typography: {
        "heading/l": {
          fontFamily: "Inter",
          fontWeight: 700,
          fontStyle: "Bold",
          fontSize: 32,
          lineHeight: { unit: "AUTO" },
          letterSpacing: { unit: "PIXELS", value: 0 },
          textCase: "ORIGINAL",
          textDecoration: "NONE",
        },
      },
      spacing: { sm: 4, md: 8 },
      radii: { card: 12 },
    },
    assets: [
      makeAsset({ url: "https://example.com/hero.png", width: 640, height: 480 }),
      makeAsset({ hash: "b".repeat(64), type: "JPEG", mimeType: "image/jpeg" }),
      makeAsset({
        hash: "a".repeat(64),
        type: "FONT",
        mimeType: "font/ttf",
        localPath: "/tmp/inter.ttf",
      }),
    ],
  };
}

const BASE = { id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", timestamp: 1_700_000_000_000 };

export function makeHello(overrides: Partial<HelloMessage> = {}): HelloMessage {
  return {
    ...BASE,
    type: "HELLO",
    clientType: "PLUGIN",
    clientName: "test-plugin",
    protocolVersion: "1.0.0",
    ...overrides,
  };
}

export function makeFullSync(document: IRDocument = makeMinimalDocument()): FullSyncMessage {
  return { ...BASE, type: "FULL_SYNC", document };
}

export function makePatch(overrides: Partial<PatchMessage> = {}): PatchMessage {
  return {
    ...BASE,
    type: "PATCH",
    documentId: "doc-minimal",
    baseVersion: 1,
    patches: [
      { op: "replace", path: "/name", value: "Renamed" },
      { op: "move", from: "/root/children/0", path: "/root/children/1" },
      { op: "remove", path: "/root/children/2" },
    ],
    ...overrides,
  };
}

export function makeAssetMessage(overrides: Partial<AssetMessage> = {}): AssetMessage {
  return { ...BASE, type: "ASSET", asset: makeAsset(), dataBase64: "aGVsbG8=", ...overrides };
}

export function makeAck(overrides: Partial<AckMessage> = {}): AckMessage {
  return { ...BASE, type: "ACK", messageId: "other-id", ok: true, ...overrides };
}

export function makePing(): PingMessage {
  return { ...BASE, type: "PING" };
}

export function makePong(): PongMessage {
  return { ...BASE, type: "PONG" };
}

/** One valid message of every type in the BridgeMessage union. */
export function makeAllMessages(): BridgeMessage[] {
  return [
    makeHello(),
    makeHello({ clientType: "ENGINE", clientName: "unity" }),
    makeFullSync(),
    makeFullSync(makeRichDocument()),
    makePatch(),
    makeAssetMessage(),
    makeAssetMessage({ dataBase64: undefined, asset: makeAsset({ url: "https://example.com/a.png" }) }),
    makeAck(),
    makeAck({ ok: false, error: "boom" }),
    makePing(),
    makePong(),
  ];
}

/** Deep clone via JSON, which also drops `undefined` properties like the wire does. */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Sets a value at a dotted path (numeric segments index arrays) on a cloned copy. */
export function withPath<T>(source: T, path: string, value: unknown): T {
  const copy = clone(source) as unknown as Record<string, unknown>;
  const segments = path.split(".");
  let cursor: Record<string, unknown> = copy;
  for (let i = 0; i < segments.length - 1; i++) {
    cursor = cursor[segments[i]] as Record<string, unknown>;
  }
  const last = segments[segments.length - 1];
  if (value === undefined) {
    delete cursor[last];
  } else {
    cursor[last] = value;
  }
  return copy as unknown as T;
}
