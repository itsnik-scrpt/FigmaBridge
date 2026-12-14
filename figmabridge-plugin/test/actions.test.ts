import { describe, expect, it } from "vitest";

import {
  describeAction,
  findStateVariants,
  parseStoredActions,
  reactionsToInteractions,
  sanitizeActions,
  stateFromValue,
  toEventName,
} from "../src/actions";

describe("reactionsToInteractions", () => {
  it("converts click links: navigate, overlay, swap, back, close and URL", () => {
    const result = reactionsToInteractions([
      { trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "2:1", navigation: "NAVIGATE" }] },
      { trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "3:1", navigation: "OVERLAY" }] },
      { trigger: { type: "ON_PRESS" }, actions: [{ type: "NODE", destinationId: "4:1", navigation: "SWAP" }] },
      { trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }, { type: "CLOSE" }] },
      { trigger: { type: "ON_CLICK" }, actions: [{ type: "URL", url: "https://example.com" }] },
    ]);
    expect(result).toEqual([
      { trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "2:1" },
      { trigger: "ON_CLICK", action: "OVERLAY", destinationId: "3:1" },
      { trigger: "ON_CLICK", action: "OVERLAY", destinationId: "4:1" },
      { trigger: "ON_CLICK", action: "BACK" },
      { trigger: "ON_CLICK", action: "CLOSE_OVERLAY" },
      { trigger: "ON_CLICK", action: "OPEN_URL", url: "https://example.com" },
    ]);
  });

  it("reads the older single `action` field", () => {
    expect(reactionsToInteractions([{ trigger: { type: "ON_CLICK" }, action: { type: "BACK" } }])).toEqual([
      { trigger: "ON_CLICK", action: "BACK" },
    ]);
  });

  it("skips other triggers and actions it cannot carry", () => {
    expect(
      reactionsToInteractions([
        { trigger: { type: "ON_HOVER" }, actions: [{ type: "BACK" }] },
        { trigger: { type: "AFTER_TIMEOUT" }, actions: [{ type: "BACK" }] },
        { trigger: null, actions: [{ type: "BACK" }] },
        { trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "2:1", navigation: "SCROLL_TO" }] },
        { trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: null, navigation: "NAVIGATE" }] },
        { trigger: { type: "ON_CLICK" }, actions: [{ type: "URL" }] },
      ])
    ).toEqual([]);
    expect(reactionsToInteractions(undefined)).toEqual([]);
  });
});

describe("sanitizeActions / parseStoredActions", () => {
  it("keeps well-formed actions and drops names", () => {
    expect(
      sanitizeActions([
        { action: "EVENT", eventName: "StartGame" },
        { action: "SET_VISIBILITY", targetId: "5:1", targetName: "stale", visibility: "TOGGLE" },
        { action: "OPEN_LEVEL", levelName: " Arena_01 " },
        { action: "NAVIGATE", destinationId: "2:1", destinationName: "stale" },
        { action: "OPEN_URL", url: "https://example.com" },
        { action: "QUIT" },
        { action: "BACK" },
      ])
    ).toEqual([
      { trigger: "ON_CLICK", action: "EVENT", eventName: "StartGame" },
      { trigger: "ON_CLICK", action: "SET_VISIBILITY", targetId: "5:1", visibility: "TOGGLE" },
      { trigger: "ON_CLICK", action: "OPEN_LEVEL", levelName: "Arena_01" },
      { trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "2:1" },
      { trigger: "ON_CLICK", action: "OPEN_URL", url: "https://example.com" },
      { trigger: "ON_CLICK", action: "QUIT" },
      { trigger: "ON_CLICK", action: "BACK" },
    ]);
  });

  it("drops anything incomplete, unknown or unsafe", () => {
    expect(
      sanitizeActions([
        null,
        "EVENT",
        { action: "EVENT", eventName: "Start Game" },
        { action: "EVENT" },
        { action: "SET_VISIBILITY", targetId: "5:1", visibility: "FADE" },
        { action: "SET_VISIBILITY", visibility: "SHOW" },
        { action: "OPEN_LEVEL", levelName: "  " },
        { action: "NAVIGATE" },
        { action: "OPEN_URL", url: "javascript:alert(1)" },
        { action: "SELF_DESTRUCT" },
      ])
    ).toEqual([]);
    expect(sanitizeActions({ action: "QUIT" })).toEqual([]);
  });

  it("reads stored JSON and survives garbage", () => {
    expect(parseStoredActions('[{"action":"QUIT"}]')).toEqual([{ trigger: "ON_CLICK", action: "QUIT" }]);
    expect(parseStoredActions("")).toEqual([]);
    expect(parseStoredActions("{not json")).toEqual([]);
  });
});

describe("toEventName", () => {
  it("turns free text into a Blueprint-safe name", () => {
    expect(toEventName("start game!")).toBe("StartGame");
    expect(toEventName("open_settings")).toBe("OpenSettings");
    expect(toEventName("OnPlayPressed")).toBe("OnPlayPressed");
    expect(toEventName("3d mode")).toBe("DMode");
    expect(toEventName("!!!")).toBe("");
  });
});

describe("describeAction", () => {
  it("describes each kind of action", () => {
    expect(describeAction({ trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "2:1", destinationName: "Settings" })).toBe('Go to "Settings"');
    expect(describeAction({ trigger: "ON_CLICK", action: "EVENT", eventName: "StartGame" })).toBe("Run Blueprint event StartGame");
    expect(describeAction({ trigger: "ON_CLICK", action: "SET_VISIBILITY", targetId: "5:1", visibility: "HIDE" })).toBe('Hide "5:1"');
    expect(describeAction({ trigger: "ON_CLICK", action: "QUIT" })).toBe("Quit the game");
  });
});

describe("variant states", () => {
  it("recognises state words", () => {
    expect(stateFromValue("Hover")).toBe("hovered");
    expect(stateFromValue("on-hover".replace("on-", ""))).toBe("hovered");
    expect(stateFromValue("Pressed")).toBe("pressed");
    expect(stateFromValue("Active")).toBe("pressed");
    expect(stateFromValue("Disabled")).toBe("disabled");
    expect(stateFromValue("Default")).toBeNull();
    expect(stateFromValue("Large")).toBeNull();
  });

  it("finds the variants that differ only in the state property", () => {
    const variant = (props: Record<string, string>) => ({ variantProperties: props });
    const siblings = [
      variant({ Size: "Large", State: "Default" }),
      variant({ Size: "Large", State: "Hover" }),
      variant({ Size: "Large", State: "Pressed" }),
      variant({ Size: "Small", State: "Hover" }),
      variant({ Size: "Large", State: "Disabled" }),
      variant({ Size: "Large" }),
    ];
    const found = findStateVariants({ Size: "Large", State: "Default" }, siblings);
    expect(found.hovered).toBe(siblings[1]);
    expect(found.pressed).toBe(siblings[2]);
    expect(found.disabled).toBe(siblings[4]);
  });

  it("finds nothing for a variant that is itself a state", () => {
    const siblings = [{ variantProperties: { State: "Default" } }, { variantProperties: { State: "Pressed" } }];
    expect(findStateVariants({ State: "Hover" }, siblings)).toEqual({});
  });
});
