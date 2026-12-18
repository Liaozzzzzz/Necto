import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeClipPut, encodeClipPut } from "../src/clipboard";
import { contentId } from "../src/ids";

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string { return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""); }

describe("ClipPut golden vector", () => {
  it("decodes and re-encodes cbor-01 byte-for-byte", () => {
    const v = JSON.parse(readFileSync(fileURLToPath(new URL("../../../tests/vectors/cbor-01.json", import.meta.url)), "utf8"));
    const body = fromHex(v.body_hex);
    const c = decodeClipPut(body);
    expect(hex(c.contentId)).toBe(v.content_id_hex);
    expect(c.preview).toBe(v.preview);
    expect(c.mime).toBe(v.mime);
    expect(c.seq).toBe(v.seq);
    expect(c.kind).toBe(v.kind);
    expect(hex(c.payload.inline!)).toBe(v.content_hex);
    expect(hex(contentId(c.kind, c.payload.inline!))).toBe(v.content_id_hex);
    expect(hex(encodeClipPut(c))).toBe(v.body_hex);
  });
});
