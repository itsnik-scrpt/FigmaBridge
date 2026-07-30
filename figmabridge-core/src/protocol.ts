/**
 * WebSocket protocol helpers shared by the FigmaBridge Figma plugin (sender)
 * and game-engine clients (receivers): version/port constants, message id
 * generation, (de)serialization, and a runtime type guard.
 */

import * as nodeCrypto from "crypto";
import type { BridgeMessage } from "./ir";
import { BridgeValidationError, validateBridgeMessage } from "./validate";

/** Semantic version of the FigmaBridge wire protocol implemented by this package. */
export const PROTOCOL_VERSION = "1.0.0";

/** Default TCP port the FigmaBridge WebSocket server listens on. */
export const DEFAULT_PORT = 4300;

// ---------------------------------------------------------------------------
// UUID v4 generation (no external dependencies)
// ---------------------------------------------------------------------------

/** Minimal shape of the Web Crypto API surface we rely on, for environments (browsers, Figma plugin sandbox) that expose it. */
interface WebCryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
  randomUUID?: () => string;
}

function getWebCrypto(): WebCryptoLike | undefined {
  const globalCrypto = (globalThis as { crypto?: WebCryptoLike }).crypto;
  if (globalCrypto && typeof globalCrypto.getRandomValues === "function") {
    return globalCrypto;
  }
  return undefined;
}

function randomBytes(length: number): Uint8Array {
  const webCrypto = getWebCrypto();
  if (webCrypto) {
    const bytes = new Uint8Array(length);
    webCrypto.getRandomValues(bytes);
    return bytes;
  }
  // Node.js fallback: use the built-in `crypto` module.
  const buffer = nodeCrypto.randomBytes(length);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Generates a RFC 4122 version 4 UUID string, e.g.
 * "3fa85f64-5717-4562-b3fc-2c963f66afa6". Prefers the platform's
 * `crypto.randomUUID()` when available, otherwise derives one from
 * cryptographically secure random bytes without any external dependency.
 */
export function createMessageId(): string {
  const webCrypto = getWebCrypto();
  if (webCrypto && typeof webCrypto.randomUUID === "function") {
    return webCrypto.randomUUID();
  }
  if (typeof nodeCrypto.randomUUID === "function") {
    return nodeCrypto.randomUUID();
  }

  const bytes = randomBytes(16);
  // Per RFC 4122 §4.4: set version (4) and variant (10) bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytesToHex(bytes);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

// ---------------------------------------------------------------------------
// (De)serialization
// ---------------------------------------------------------------------------

/**
 * Serializes a `BridgeMessage` to its JSON wire representation.
 */
export function serializeMessage(msg: BridgeMessage): string {
  return JSON.stringify(msg);
}

/**
 * Parses and validates a JSON string as a `BridgeMessage`.
 *
 * @throws {BridgeValidationError} if `json` is not valid JSON, or if the
 * parsed value does not conform to any known bridge message shape.
 */
export function deserializeMessage(json: string): BridgeMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BridgeValidationError(
      `Malformed JSON while deserializing BridgeMessage: ${reason}`,
      []
    );
  }
  return validateBridgeMessage(parsed);
}

/**
 * Runtime type guard that returns true when `data` conforms to the
 * `BridgeMessage` discriminated union.
 */
export function isBridgeMessage(data: unknown): data is BridgeMessage {
  try {
    validateBridgeMessage(data);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Protocol constants
// ---------------------------------------------------------------------------

export interface ProtocolConstants {
  /** Default TCP port the FigmaBridge WebSocket server listens on. */
  port: number;
  /** Maximum allowed size, in bytes, of a single serialized message payload. */
  maxPayloadBytes: number;
  /** Interval, in milliseconds, at which PING heartbeats should be sent. */
  heartbeatIntervalMs: number;
  /** Ordered backoff delays, in milliseconds, to use across successive reconnect attempts. */
  reconnectBackoffMs: number[];
}

export const PROTOCOL_CONSTANTS: ProtocolConstants = {
  port: DEFAULT_PORT,
  maxPayloadBytes: 32 * 1024 * 1024, // 32 MB
  heartbeatIntervalMs: 10_000,
  reconnectBackoffMs: [500, 1000, 2000, 5000, 10000],
};
