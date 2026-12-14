/**
 * The sample design the simulated plugin streams: a game main menu.
 *
 * createDocument(state) is a pure function from a small state object to a
 * complete IR document, the same way the real plugin re-extracts the whole
 * Figma page after every edit. The demo "edits the design" by changing
 * the state and sending the new snapshot; the daemon works out the patch.
 */

"use strict";

const crypto = require("crypto");

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

const EMBLEM_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7cf0ff"/><stop offset="1" stop-color="#6a5cff"/>
    </linearGradient>
  </defs>
  <path d="M48 4 88 20v28c0 22-16 36-40 44C24 84 8 70 8 48V20z" fill="url(#g)"/>
  <path d="M48 22 60 44H52v26h-8V44h-8z" fill="#0d1022"/>
</svg>`
);

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

const EMBLEM = { hash: sha256(EMBLEM_SVG), type: "SVG", mimeType: "image/svg+xml", data: EMBLEM_SVG };

// ---------------------------------------------------------------------------
// IR builders
// ---------------------------------------------------------------------------

function rgb(hex, a = 1) {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255, a };
}

const solid = (hex, a = 1) => ({ type: "SOLID", color: rgb(hex, a) });

/** Top-left to bottom-right, in the IR's [a, b, c, d, tx, ty] form. */
const DIAGONAL = [0.5, -0.5, 0.5, 0.5, 0, 0.5];
/** Left to right. */
const HORIZONTAL = [1, 0, 0, 1, 0, 0];

const gradient = (stops, transform = DIAGONAL) => ({
  type: "GRADIENT_LINEAR",
  gradientStops: stops.map(([position, hex, a]) => ({ position, color: rgb(hex, a === undefined ? 1 : a) })),
  gradientTransform: transform,
});

function node(id, name, type, layout, style, extra = {}) {
  return {
    id,
    name,
    type,
    visible: true,
    locked: false,
    opacity: 1,
    children: [],
    layout: {
      mode: "NONE",
      primaryAxisAlign: "START",
      counterAxisAlign: "START",
      primaryAxisSizing: "FIXED",
      counterAxisSizing: "FIXED",
      width: { mode: "FIXED", value: 0 },
      height: { mode: "FIXED", value: 0 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      itemSpacing: 0,
      layoutWrap: "NO_WRAP",
      ...layout,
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
      ...style,
    },
    constraints: { horizontal: "MIN", vertical: "MIN" },
    ...extra,
  };
}

const fixed = (value) => ({ mode: "FIXED", value });
const hug = (value) => ({ mode: "HUG_CONTENT", value });
const fill = (value) => ({ mode: "FILL_CONTAINER", value });
const pad = (top, right = top, bottom = top, left = right) => ({ top, right, bottom, left });

/** An auto-layout frame. `sizes` are IRDimension objects for width and height. */
function stack(id, name, mode, sizes, options, style, children) {
  const frame = node(
    id,
    name,
    "FRAME",
    {
      mode,
      width: sizes[0],
      height: sizes[1],
      primaryAxisSizing: (mode === "VERTICAL" ? sizes[1] : sizes[0]).mode,
      counterAxisSizing: (mode === "VERTICAL" ? sizes[0] : sizes[1]).mode,
      primaryAxisAlign: options.justify || "START",
      counterAxisAlign: options.align || "START",
      padding: options.padding || pad(0),
      itemSpacing: options.gap || 0,
    },
    style
  );
  frame.children = children.filter(Boolean);
  return frame;
}

function label(id, name, characters, size, weight, hex, options = {}) {
  const width = options.width || hug(Math.round(characters.length * size * 0.56));
  return node(
    id,
    name,
    "TEXT",
    { width, height: hug(Math.round(size * 1.25)) },
    {},
    {
      text: {
        characters,
        fontFamily: "Inter",
        fontWeight: weight,
        fontStyle: weight >= 700 ? "Bold" : weight >= 600 ? "Semi Bold" : "Regular",
        fontSize: size,
        lineHeight: { unit: "PERCENT", value: 125 },
        letterSpacing: { unit: "PERCENT", value: options.tracking || 0 },
        textAlignHorizontal: options.align || "LEFT",
        textAlignVertical: "CENTER",
        textAutoResize: width.mode === "HUG_CONTENT" ? "WIDTH_AND_HEIGHT" : "HEIGHT",
        textDecoration: "NONE",
        textCase: options.upper ? "UPPER" : "ORIGINAL",
        fills: [solid(hex, options.alpha === undefined ? 1 : options.alpha)],
      },
    }
  );
}

// ---------------------------------------------------------------------------
// The design
// ---------------------------------------------------------------------------

const MENU_ITEMS = ["Play", "Loadout", "Store", "Settings"];

function menuButton(index, state) {
  const selected = index === state.selected;
  const name = MENU_ITEMS[index];
  const showBadge = name === "Store" && state.storeBadge;
  return stack(
    `menu:${index}`,
    `Menu / ${name}`,
    "HORIZONTAL",
    [fixed(360), fixed(64)],
    { justify: "SPACE_BETWEEN", align: "CENTER", padding: pad(0, 24) },
    {
      fills: selected
        ? [gradient([[0, "#6a5cff"], [1, "#3fc8ff"]], HORIZONTAL)]
        : [solid("#ffffff", 0.06)],
      strokes: selected ? [] : [solid("#ffffff", 0.1)],
      strokeWeight: selected ? 0 : 1,
      cornerRadius: 14,
      effects: selected
        ? [
            {
              type: "DROP_SHADOW",
              color: rgb("#5b7cff", 0.55),
              offset: { x: 0, y: 10 },
              radius: 28,
              spread: -4,
              visible: true,
            },
          ]
        : [],
    },
    [
      label(`menu:${index}:label`, "Label", name, 22, selected ? 700 : 600, "#ffffff", {
        alpha: selected ? 1 : 0.78,
      }),
      showBadge
        ? stack(
            `menu:${index}:badge`,
            "Badge",
            "HORIZONTAL",
            [hug(52), hug(24)],
            { align: "CENTER", padding: pad(3, 10) },
            { fills: [solid("#ff5c8a")], cornerRadius: 12 },
            [label(`menu:${index}:badge:text`, "Badge text", "NEW", 12, 700, "#ffffff", { tracking: 6 })]
          )
        : null,
    ]
  );
}

function currency(id, name, hex, amount) {
  return stack(
    id,
    name,
    "HORIZONTAL",
    [hug(120), fixed(40)],
    { align: "CENTER", gap: 10, padding: pad(0, 16, 0, 10) },
    { fills: [solid("#000000", 0.28)], strokes: [solid("#ffffff", 0.08)], strokeWeight: 1, cornerRadius: 20 },
    [
      node(`${id}:icon`, "Icon", "RECTANGLE", { width: fixed(22), height: fixed(22) }, { fills: [solid(hex)], cornerRadius: 11 }),
      label(`${id}:amount`, "Amount", amount.toLocaleString("en-US"), 16, 600, "#ffffff"),
    ]
  );
}

function stat(id, name, value) {
  return stack(id, `Stat / ${name}`, "VERTICAL", [fill(100), hug(52)], { gap: 2 }, {}, [
    label(`${id}:value`, "Value", value, 22, 700, "#ffffff"),
    label(`${id}:name`, "Name", name, 12, 600, "#ffffff", { alpha: 0.5, upper: true, tracking: 8 }),
  ]);
}

function playerCard(state) {
  const barWidth = 332;
  return stack(
    "card",
    "Player card",
    "VERTICAL",
    [fixed(380), hug(300)],
    { gap: 20, padding: pad(24) },
    {
      fills: [solid("#ffffff", 0.06)],
      strokes: [solid("#ffffff", 0.12)],
      strokeWeight: 1,
      cornerRadius: 24,
      effects: [
        { type: "BACKGROUND_BLUR", radius: 24, visible: true },
        { type: "DROP_SHADOW", color: rgb("#000000", 0.35), offset: { x: 0, y: 24 }, radius: 48, spread: -12, visible: true },
      ],
    },
    [
      stack("card:head", "Header", "HORIZONTAL", [fill(332), hug(64)], { gap: 16, align: "CENTER" }, {}, [
        node(
          "card:avatar",
          "Avatar",
          "IMAGE",
          { width: fixed(64), height: fixed(64) },
          {
            fills: [solid("#0d1022"), { type: "IMAGE", imageHash: EMBLEM.hash, scaleMode: "FIT" }],
            cornerRadius: 18,
            strokes: [solid("#7cf0ff", 0.6)],
            strokeWeight: 2,
          },
          { image: { imageHash: EMBLEM.hash, scaleMode: "FIT" } }
        ),
        stack("card:id", "Identity", "VERTICAL", [fill(250), hug(52)], { gap: 2 }, {}, [
          label("card:name", "Name", state.playerName, 22, 700, "#ffffff"),
          label("card:rank", "Rank", `Level ${state.level} · Vanguard`, 14, 400, "#ffffff", { alpha: 0.6 }),
        ]),
      ]),
      stack("card:xp", "XP", "VERTICAL", [fill(barWidth), hug(40)], { gap: 8 }, {}, [
        stack("card:xp:row", "XP labels", "HORIZONTAL", [fill(barWidth), hug(16)], { justify: "SPACE_BETWEEN" }, {}, [
          label("card:xp:label", "Label", "Experience", 12, 600, "#ffffff", { alpha: 0.5, upper: true, tracking: 8 }),
          label("card:xp:value", "Value", `${state.xp}%`, 12, 700, "#7cf0ff"),
        ]),
        stack(
          "card:xp:track",
          "Track",
          "HORIZONTAL",
          [fill(barWidth), fixed(10)],
          {},
          { fills: [solid("#ffffff", 0.1)], cornerRadius: 5 },
          [
            node(
              "card:xp:fill",
              "Fill",
              "RECTANGLE",
              { width: fixed(Math.round((barWidth * state.xp) / 100)), height: fixed(10) },
              { fills: [gradient([[0, "#6a5cff"], [1, "#7cf0ff"]], HORIZONTAL)], cornerRadius: 5 }
            ),
          ]
        ),
      ]),
      stack("card:stats", "Stats", "HORIZONTAL", [fill(barWidth), hug(52)], { gap: 16 }, {}, [
        stat("stat:wins", "Wins", String(state.wins)),
        stat("stat:kd", "K/D", "2.41"),
        stat("stat:streak", "Streak", String(state.streak)),
      ]),
    ]
  );
}

function createDocument(state) {
  const root = stack(
    "root",
    "Main Menu",
    "HORIZONTAL",
    [fixed(1280), fixed(720)],
    { justify: "SPACE_BETWEEN", padding: pad(56, 64) },
    {
      fills: [
        gradient([[0, "#0d1022"], [0.55, "#1a1446"], [1, "#2b1a5e"]]),
        {
          type: "GRADIENT_RADIAL",
          gradientStops: [
            { position: 0, color: rgb(state.glow, 0.42) },
            { position: 1, color: rgb(state.glow, 0) },
          ],
          // Centred on the top-right quarter of the screen.
          gradientTransform: [1.4, 0, 0, 1.4, -0.55, 0.1],
        },
      ],
    },
    [
      stack("left", "Left column", "VERTICAL", [hug(420), fill(608)], { justify: "SPACE_BETWEEN" }, {}, [
        stack("brand", "Brand", "VERTICAL", [hug(420), hug(130)], { gap: 8 }, {}, [
          label("brand:eyebrow", "Eyebrow", state.season, 14, 600, "#7cf0ff", { upper: true, tracking: 14 }),
          label("brand:title", "Title", state.title, 64, 800, "#ffffff", { tracking: -2 }),
        ]),
        stack("menu", "Menu", "VERTICAL", [hug(360), hug(304)], { gap: state.menuGap }, {}, MENU_ITEMS.map((_, i) => menuButton(i, state))),
        label("hint", "Hint", "Synced live from the design tool", 13, 400, "#ffffff", { alpha: 0.4 }),
      ]),
      stack("right", "Right column", "VERTICAL", [fixed(380), fill(608)], { justify: "SPACE_BETWEEN", align: "END" }, {}, [
        stack("wallet", "Wallet", "HORIZONTAL", [hug(260), hug(40)], { gap: 12 }, {}, [
          currency("coins", "Coins", "#ffcf4d", state.coins),
          currency("gems", "Gems", "#7cf0ff", state.gems),
        ]),
        playerCard(state),
      ]),
    ]
  );

  return {
    schemaVersion: "1.0.0",
    documentId: "demo:main-menu",
    name: "Main Menu",
    lastModified: state.tick,
    root,
    tokens: {
      colors: { "brand/primary": rgb("#6a5cff"), "brand/accent": rgb("#7cf0ff"), "surface/base": rgb("#0d1022") },
      typography: {},
      spacing: { sm: 8, md: 16, lg: 24 },
      radii: { button: 14, card: 24 },
    },
    assets: [{ hash: EMBLEM.hash, type: EMBLEM.type, mimeType: EMBLEM.mimeType }],
  };
}

// ---------------------------------------------------------------------------
// The "designer": a looping sequence of small edits
// ---------------------------------------------------------------------------

function initialState() {
  return {
    tick: 0,
    selected: 0,
    storeBadge: false,
    title: "STARFALL",
    season: "Season 4 · Eclipse",
    playerName: "Nova_Kestrel",
    level: 41,
    xp: 62,
    wins: 128,
    streak: 3,
    coins: 12450,
    gems: 86,
    menuGap: 16,
    glow: "#6a5cff",
  };
}

/** Each edit takes the state and returns [description, changed state]. */
const EDITS = [
  (s) => ["move the selection to Loadout", { ...s, selected: 1 }],
  (s) => ["award coins", { ...s, coins: s.coins + 250 }],
  (s) => ["fill the XP bar", { ...s, xp: Math.min(100, s.xp + 9) }],
  (s) => ["add a NEW badge to Store", { ...s, storeBadge: true }],
  (s) => ["move the selection to Store", { ...s, selected: 2 }],
  (s) => ["tighten the menu spacing", { ...s, menuGap: 10 }],
  (s) => ["recolour the backdrop glow", { ...s, glow: "#ff5c8a" }],
  (s) => ["rename the title", { ...s, title: "STARFALL II" }],
  (s) => ["record a win", { ...s, wins: s.wins + 1, streak: s.streak + 1 }],
  (s) => ["move the selection to Settings", { ...s, selected: 3 }],
  (s) => ["remove the NEW badge", { ...s, storeBadge: false }],
  (s) => ["loosen the menu spacing", { ...s, menuGap: 16 }],
  (s) => ["level up", { ...s, level: s.level + 1, xp: 8 }],
  (s) => ["restore the title and glow", { ...s, title: "STARFALL", glow: "#6a5cff" }],
  (s) => ["move the selection back to Play", { ...s, selected: 0 }],
];

module.exports = { createDocument, initialState, EDITS, ASSETS: [EMBLEM] };
