import { describe, expect, it } from "vitest";

import { isButtonLike } from "../src/extractor";
import type { IRNode, IRPaint } from "../src/ir-types";
import { makeNode } from "./fixtures";

const GREEN: IRPaint = { type: "SOLID", color: { r: 0.27, g: 0.43, b: 0.13, a: 1 } };
const GREY: IRPaint = { type: "SOLID", color: { r: 0.8, g: 0.8, b: 0.8, a: 1 } };

function sized(node: IRNode, width: number, height: number): IRNode {
  node.layout.width = { mode: "FIXED", value: width };
  node.layout.height = { mode: "FIXED", value: height };
  return node;
}

function label(characters: string, name = characters): IRNode {
  const node = sized(makeNode(`t:${name}`, name), 60, 21);
  node.type = "TEXT";
  node.text = {
    characters,
    fontFamily: "Inter",
    fontWeight: 600,
    fontStyle: "Semi Bold",
    fontSize: 14,
    lineHeight: { unit: "AUTO" },
    letterSpacing: { unit: "PIXELS", value: 0 },
    textAlignHorizontal: "LEFT",
    textAlignVertical: "TOP",
    textAutoResize: "WIDTH_AND_HEIGHT",
    textDecoration: "NONE",
    textCase: "ORIGINAL",
    fills: [],
  };
  return node;
}

function icon(name = "Icon"): IRNode {
  const node = sized(makeNode(`v:${name}`, name), 16, 16);
  node.type = "VECTOR";
  return node;
}

/** A frame holding `children`, filled and/or outlined. */
function frame(name: string, children: IRNode[], options: { fill?: IRPaint; stroke?: IRPaint; width?: number; height?: number } = {}): IRNode {
  const node = sized(makeNode(`f:${name}`, name, children), options.width ?? 101, options.height ?? 40);
  if (options.fill) node.style.fills = [options.fill];
  if (options.stroke) {
    node.style.strokes = [options.stroke];
    node.style.strokeWeight = 1;
  }
  return node;
}

describe("isButtonLike", () => {
  it("recognises a filled shape holding one label (Basket, Default)", () => {
    expect(isButtonLike(frame("Frame 12", [label("Basket (3)")], { fill: GREEN, width: 126, height: 48 }))).toBe(true);
  });

  it("recognises an outlined shape holding one label (A-Z, List view)", () => {
    expect(isButtonLike(frame("Frame 13", [label("A-Z")], { stroke: GREY, width: 62 }))).toBe(true);
  });

  it("recognises a label with icons", () => {
    expect(isButtonLike(frame("Frame 14", [icon("Left"), label("Next"), icon("Right")], { fill: GREEN }))).toBe(true);
  });

  it("recognises a layer named like a button even without a background", () => {
    expect(isButtonLike(frame("Cart button", [label("Basket (3)")]))).toBe(true);
    expect(isButtonLike(frame("Filter chip", [label("Default")]))).toBe(true);
    expect(isButtonLike(frame("btn-primary", [label("Go")]))).toBe(true);
    expect(isButtonLike(frame("Close button", [icon("X")], { width: 32, height: 32 }))).toBe(true);
  });

  it("works for components and instances", () => {
    const instance = frame("Primary", [label("Play")], { fill: GREEN });
    instance.type = "INSTANCE";
    expect(isButtonLike(instance)).toBe(true);
  });

  it("does not treat a bare frame with a label as a button", () => {
    expect(isButtonLike(frame("Frame 15", [label("Fresh")]))).toBe(false);
  });

  it("does not treat cards, lists and navigation bars as buttons", () => {
    const card = frame("Tomato", [label("Heirloom tomato"), label("$5.99 / lb"), label("Grown in CA")], { fill: GREY, width: 395, height: 444 });
    const nav = frame("Navigation", [label("Shop"), label("Newstand"), label("Who we are")], { fill: GREY, width: 1440, height: 112 });
    expect(isButtonLike(card)).toBe(false);
    expect(isButtonLike(nav)).toBe(false);
  });

  it("does not treat a filled frame of the wrong size as a button", () => {
    expect(isButtonLike(frame("Banner", [label("Sale")], { fill: GREEN, width: 1200, height: 300 }))).toBe(false);
    expect(isButtonLike(frame("Line", [label("x")], { fill: GREEN, width: 400, height: 8 }))).toBe(false);
  });

  it("does not treat a long paragraph in a box as a button", () => {
    expect(isButtonLike(frame("Note", [label("This box holds a sentence that is far too long to be a button label.")], { fill: GREY, width: 400, height: 60 }))).toBe(false);
  });

  it("does not treat groups of buttons or other tab-like containers as one button", () => {
    expect(isButtonLike(frame("Tab bar", [label("Home")], { fill: GREY }))).toBe(false);
    expect(isButtonLike(frame("Buttons", [label("OK")], { fill: GREY }))).toBe(false);
    expect(isButtonLike(frame("Table", [label("Row")], { fill: GREY }))).toBe(false);
  });

  it("does not match button words inside other words", () => {
    expect(isButtonLike(frame("Stable", [label("Hi")]))).toBe(false);
    expect(isButtonLike(frame("Buttonhole", [label("Hi")]))).toBe(false);
  });

  it("ignores hidden children and invisible paints", () => {
    const hidden = label("Hidden");
    hidden.visible = false;
    expect(isButtonLike(frame("Frame 16", [label("OK"), hidden], { fill: GREEN }))).toBe(true);
    expect(isButtonLike(frame("Frame 17", [label("OK")], { fill: { ...GREEN, visible: false } }))).toBe(false);
  });

  it("never marks text, vectors or groups themselves", () => {
    expect(isButtonLike(label("Play"))).toBe(false);
    expect(isButtonLike(icon())).toBe(false);
    const group = frame("Group button", [label("Go")], { fill: GREEN });
    group.type = "GROUP";
    expect(isButtonLike(group)).toBe(false);
  });
});
