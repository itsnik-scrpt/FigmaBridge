import * as crypto from "crypto";
import { describe, expect, it } from "vitest";

import { validateIRDocument } from "../../figmabridge-core/src";
import { prepareImage, resolveDocumentImages, sniffImageType, toBase64 } from "../src/assets";
import type { PreparedImage } from "../src/assets";
import { sha256Hex } from "../src/sha256";
import { makeDocument, makeNode } from "./fixtures";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

describe("sha256Hex", () => {
  const reference = (data: Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

  it("matches the known digests of the empty string and 'abc'", () => {
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("matches Node's implementation across block-boundary lengths", () => {
    for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65537]) {
      const data = new Uint8Array(length);
      for (let i = 0; i < length; i++) data[i] = (i * 31 + length) & 0xff;
      expect(sha256Hex(data)).toBe(reference(data));
    }
  });

  it("matches Node's implementation on random data", () => {
    const data = crypto.randomBytes(300_000);
    expect(sha256Hex(data)).toBe(reference(data));
  });
});

describe("sniffImageType", () => {
  it("recognizes PNG, JPEG and WebP by signature", () => {
    expect(sniffImageType(PNG)).toEqual({ type: "PNG", mimeType: "image/png" });
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toEqual({
      type: "JPEG",
      mimeType: "image/jpeg",
    });
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toEqual({
      type: "WEBP",
      mimeType: "image/webp",
    });
  });

  it("returns null for formats the IR cannot carry", () => {
    expect(sniffImageType(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe("prepareImage", () => {
  it("hashes and encodes an image the daemon will accept", () => {
    const prepared = prepareImage(PNG);
    expect(prepared).toEqual({
      hash: crypto.createHash("sha256").update(PNG).digest("hex"),
      type: "PNG",
      mimeType: "image/png",
      dataBase64: PNG.toString("base64"),
    });
  });

  it("returns null for an unsupported format", () => {
    expect(prepareImage(new TextEncoder().encode("GIF89a"))).toBeNull();
  });

  it("base64-encodes payloads larger than one chunk", () => {
    const data = crypto.randomBytes(100_000);
    expect(toBase64(data)).toBe(data.toString("base64"));
  });
});

describe("resolveDocumentImages", () => {
  const image = (seed: string): PreparedImage => ({
    hash: crypto.createHash("sha256").update(seed).digest("hex"),
    type: "PNG",
    mimeType: "image/png",
    dataBase64: "",
  });

  it("rewrites Figma hashes everywhere they occur and lists referenced assets once", () => {
    const hero = image("hero");
    const unused = image("unused");
    const document = makeDocument();
    const photo = makeNode("1:9", "Photo");
    photo.type = "IMAGE";
    photo.image = { imageHash: "figma-hero", scaleMode: "FILL" };
    photo.style.fills = [
      { type: "IMAGE", imageHash: "figma-hero", scaleMode: "FILL" },
      { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } },
    ];
    photo.style.strokes = [{ type: "IMAGE", imageHash: "figma-missing", scaleMode: "TILE" }];
    document.root.children[0].children.push(photo);

    const resolved = resolveDocumentImages(
      document,
      new Map([
        ["figma-hero", hero],
        ["figma-unused", unused],
      ])
    );

    const out = resolved.root.children[0].children[0];
    expect(out.image).toEqual({ imageHash: hero.hash, scaleMode: "FILL" });
    expect(out.style.fills[0]).toEqual({ type: "IMAGE", imageHash: hero.hash, scaleMode: "FILL" });
    // No bytes for this one: left as-is rather than invented.
    expect(out.style.strokes[0]).toMatchObject({ imageHash: "figma-missing" });
    expect(resolved.assets).toEqual([{ hash: hero.hash, type: "PNG", mimeType: "image/png" }]);
    expect(() => validateIRDocument(JSON.parse(JSON.stringify(resolved)))).not.toThrow();
  });

  it("does not mutate the document it is given", () => {
    const document = makeDocument();
    document.root.style.fills = [{ type: "IMAGE", imageHash: "figma-a", scaleMode: "FIT" }];
    const before = JSON.stringify(document);

    resolveDocumentImages(document, new Map([["figma-a", image("a")]]));

    expect(JSON.stringify(document)).toBe(before);
  });
});
