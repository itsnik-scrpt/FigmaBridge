/**
 * assets.ts
 *
 * Turns the images Figma hands the plugin into FigmaBridge assets.
 *
 * Figma identifies an image by its own hash, while the wire protocol
 * identifies an asset by the SHA-256 of its bytes (which the daemon
 * verifies). The UI thread therefore hashes each image once, then rewrites
 * every `imageHash` in an outgoing document to that SHA-256 and lists the
 * images under `document.assets`.
 */

import type { IRAsset, IRAssetType, IRDocument, IRNode, IRPaint } from "./ir-types";
import { sha256Hex } from "./sha256";

export interface PreparedImage {
  /** SHA-256 of the bytes: the asset's identity on the wire. */
  hash: string;
  type: IRAssetType;
  mimeType: string;
  dataBase64: string;
}

/** Identifies an image format from its leading bytes. Returns null for formats the IR cannot carry. */
export function sniffImageType(bytes: Uint8Array): { type: IRAssetType; mimeType: string } | null {
  const starts = (...signature: number[]): boolean =>
    bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte);

  if (starts(0x89, 0x50, 0x4e, 0x47)) return { type: "PNG", mimeType: "image/png" };
  if (starts(0xff, 0xd8, 0xff)) return { type: "JPEG", mimeType: "image/jpeg" };
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45) {
    return { type: "WEBP", mimeType: "image/webp" };
  }
  return null;
}

/** Base64-encodes bytes without building one enormous argument list. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/** Hashes and encodes one image. Returns null when its format is not supported. */
export function prepareImage(bytes: Uint8Array): PreparedImage | null {
  const format = sniffImageType(bytes);
  if (!format) return null;
  return { hash: sha256Hex(bytes), ...format, dataBase64: toBase64(bytes) };
}

/**
 * Returns a copy of `document` in which every Figma image hash that has a
 * prepared image is replaced by that image's SHA-256, and `assets` lists
 * the images actually referenced. Hashes without a prepared image are left
 * untouched (the image simply will not resolve on the receiving side).
 */
export function resolveDocumentImages(
  document: IRDocument,
  images: ReadonlyMap<string, PreparedImage>
): IRDocument {
  const referenced = new Map<string, PreparedImage>();

  const resolve = (figmaHash: string): string => {
    const image = images.get(figmaHash);
    if (!image) return figmaHash;
    referenced.set(image.hash, image);
    return image.hash;
  };

  const mapPaints = (paints: IRPaint[]): IRPaint[] =>
    paints.map((paint) => (paint.type === "IMAGE" ? { ...paint, imageHash: resolve(paint.imageHash) } : paint));

  const mapNode = (node: IRNode): IRNode => {
    const mapped: IRNode = {
      ...node,
      style: { ...node.style, fills: mapPaints(node.style.fills), strokes: mapPaints(node.style.strokes) },
      children: node.children.map(mapNode),
    };
    if (node.image) {
      mapped.image = { ...node.image, imageHash: resolve(node.image.imageHash) };
    }
    if (node.text) {
      mapped.text = { ...node.text, fills: mapPaints(node.text.fills) };
    }
    return mapped;
  };

  const root = mapNode(document.root);
  const assets: IRAsset[] = Array.from(referenced.values()).map((image) => ({
    hash: image.hash,
    type: image.type,
    mimeType: image.mimeType,
  }));
  return { ...document, root, assets };
}
