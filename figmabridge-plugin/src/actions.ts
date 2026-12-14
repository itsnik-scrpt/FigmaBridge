/**
 * actions.ts
 *
 * Single actions (go to a screen, run a Blueprint event, show a layer, ...)
 * as they appear in logic graph nodes, Figma prototype links converted into
 * them, and interaction states from component variants.
 *
 * Everything here is plain logic over minimal shapes, so it can be tested
 * without Figma.
 */

import type { IRInteraction, IRInteractionAction, IRVisibilityChange } from "./ir-types";

const ACTIONS: readonly IRInteractionAction[] = [
  "NAVIGATE",
  "OVERLAY",
  "BACK",
  "CLOSE_OVERLAY",
  "OPEN_URL",
  "EVENT",
  "SET_VISIBILITY",
  "OPEN_LEVEL",
  "QUIT",
];
const VISIBILITY: readonly IRVisibilityChange[] = ["SHOW", "HIDE", "TOGGLE"];

/** Blueprint event names: a letter, then letters, digits and underscores. */
export const EVENT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/** Turns free text such as "start game!" into a valid event name ("StartGame"); "" if nothing usable is left. */
export function toEventName(text: string): string {
  const words = text.match(/[A-Za-z0-9]+/g) || [];
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  const trimmed = joined.replace(/^[0-9]+/, "");
  return (trimmed.charAt(0).toUpperCase() + trimmed.slice(1)).slice(0, 64);
}

/**
 * Keeps only well-formed actions from untrusted JSON (plugin data can be
 * from an older version or edited by hand). Names are dropped; they are
 * looked up again at extraction time.
 */
export function sanitizeActions(value: unknown): IRInteraction[] {
  if (!Array.isArray(value)) return [];
  const result: IRInteraction[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const action = entry.action as IRInteractionAction;
    if (ACTIONS.indexOf(action) === -1) continue;
    const text = (key: string): string => (typeof entry[key] === "string" ? (entry[key] as string).trim() : "");
    const interaction: IRInteraction = { trigger: "ON_CLICK", action };

    if (action === "NAVIGATE" || action === "OVERLAY") {
      if (!text("destinationId")) continue;
      interaction.destinationId = text("destinationId");
    } else if (action === "OPEN_URL") {
      if (!/^https?:\/\//i.test(text("url"))) continue;
      interaction.url = text("url");
    } else if (action === "EVENT") {
      if (!EVENT_NAME_PATTERN.test(text("eventName"))) continue;
      interaction.eventName = text("eventName");
    } else if (action === "SET_VISIBILITY") {
      const visibility = text("visibility") as IRVisibilityChange;
      if (!text("targetId") || VISIBILITY.indexOf(visibility) === -1) continue;
      interaction.targetId = text("targetId");
      interaction.visibility = visibility;
    } else if (action === "OPEN_LEVEL") {
      if (!text("levelName")) continue;
      interaction.levelName = text("levelName");
    }
    result.push(interaction);
  }
  return result;
}

/** Reads the actions stored on a layer; [] when there are none or they cannot be read. */
export function parseStoredActions(json: string): IRInteraction[] {
  if (!json) return [];
  try {
    return sanitizeActions(JSON.parse(json));
  } catch {
    return [];
  }
}

/** The part of a Figma reaction this module needs. */
export interface ReactionLike {
  trigger?: { type?: string } | null;
  action?: ActionLike | null;
  actions?: ReadonlyArray<ActionLike> | null;
}

export interface ActionLike {
  type?: string;
  destinationId?: string | null;
  navigation?: string;
  url?: string;
}

/** Converts Figma prototype reactions on click into interactions. Other triggers and actions are skipped. */
export function reactionsToInteractions(reactions: readonly ReactionLike[] | undefined | null): IRInteraction[] {
  const result: IRInteraction[] = [];
  for (const reaction of reactions || []) {
    const trigger = reaction && reaction.trigger ? reaction.trigger.type : undefined;
    if (trigger !== "ON_CLICK" && trigger !== "ON_PRESS") continue;
    const actions = reaction.actions && reaction.actions.length > 0 ? reaction.actions : reaction.action ? [reaction.action] : [];
    for (const action of actions) {
      if (!action) continue;
      if (action.type === "BACK") {
        result.push({ trigger: "ON_CLICK", action: "BACK" });
      } else if (action.type === "CLOSE") {
        result.push({ trigger: "ON_CLICK", action: "CLOSE_OVERLAY" });
      } else if (action.type === "URL" && action.url) {
        result.push({ trigger: "ON_CLICK", action: "OPEN_URL", url: action.url });
      } else if (action.type === "NODE" && action.destinationId) {
        if (action.navigation === "NAVIGATE") {
          result.push({ trigger: "ON_CLICK", action: "NAVIGATE", destinationId: action.destinationId });
        } else if (action.navigation === "OVERLAY" || action.navigation === "SWAP") {
          result.push({ trigger: "ON_CLICK", action: "OVERLAY", destinationId: action.destinationId });
        }
        // SCROLL_TO and CHANGE_TO (variant swaps) have no engine equivalent yet.
      }
    }
  }
  return result;
}

/** Short human description of an action, for the panel. */
export function describeAction(action: IRInteraction): string {
  switch (action.action) {
    case "NAVIGATE":
      return `Go to "${action.destinationName ?? action.destinationId}"`;
    case "OVERLAY":
      return `Open "${action.destinationName ?? action.destinationId}" on top`;
    case "BACK":
      return "Go back";
    case "CLOSE_OVERLAY":
      return "Close overlay";
    case "OPEN_URL":
      return `Open ${action.url}`;
    case "EVENT":
      return `Run Blueprint event ${action.eventName}`;
    case "SET_VISIBILITY": {
      const verb = action.visibility === "SHOW" ? "Show" : action.visibility === "HIDE" ? "Hide" : "Toggle";
      return `${verb} "${action.targetName ?? action.targetId}"`;
    }
    case "OPEN_LEVEL":
      return `Open level ${action.levelName}`;
    case "QUIT":
      return "Quit the game";
    default:
      return action.action;
  }
}

// ---------------------------------------------------------------------------
// Variant states
// ---------------------------------------------------------------------------

export type StateName = "hovered" | "pressed" | "disabled";

const STATE_WORDS: Record<StateName, readonly string[]> = {
  hovered: ["hover", "hovered", "mouseover", "highlighted", "highlight"],
  pressed: ["pressed", "press", "active", "down", "clicked", "selected"],
  disabled: ["disabled", "inactive", "off"],
};

/** Which interaction state a variant property value names, if any ("Hover" -> "hovered"). */
export function stateFromValue(value: string): StateName | null {
  const word = value.trim().toLowerCase().replace(/[\s_-]+/g, "");
  for (const state of Object.keys(STATE_WORDS) as StateName[]) {
    if (STATE_WORDS[state].indexOf(word) !== -1) return state;
  }
  return null;
}

/**
 * Finds the variants of `current` that differ from it in exactly one
 * property whose value names an interaction state, e.g. for
 * {Size: Large, State: Default}, the variant {Size: Large, State: Hover}.
 * Returns the matching variant for each state.
 */
export function findStateVariants<T extends { variantProperties: Record<string, string> | null }>(
  current: Record<string, string>,
  siblings: readonly T[]
): Partial<Record<StateName, T>> {
  const found: Partial<Record<StateName, T>> = {};
  const keys = Object.keys(current);
  for (const sibling of siblings) {
    const props = sibling.variantProperties;
    if (!props || Object.keys(props).length !== keys.length) continue;
    const differing = keys.filter((key) => props[key] !== current[key]);
    if (differing.length !== 1) continue;
    const state = stateFromValue(props[differing[0]]);
    // The current variant must not itself be a state ("Hover" has no hover variant).
    if (state && !stateFromValue(current[differing[0]]) && !found[state]) {
      found[state] = sibling;
    }
  }
  return found;
}
