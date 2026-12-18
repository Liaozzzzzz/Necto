import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CborError, asMap, decodeCbor, encodeCbor, getUint } from "../src/cbor";

const vectorUrl = new URL("../../../tests/vectors/cbor-01.json", import.meta.url);
const vector = JSON.parse(readFileSync(fileURLToPath(vectorUrl), "utf8")) as { body_hex: string };

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe("canonical CBOR", () => {
  it("re-encodes the ClipPut golden vector byte-for-byte", () => {
    const bytes = hexToBytes(vector.body_hex);
    const value = decodeCbor(bytes);
    expect(encodeCbor(value)).toEqual(bytes);
    expect(getUint(asMap(value), 3)).toBe(7);
  });

  it("round-trips the supported value types", () => {
    const value = new Map<number, any>([
      [1, null],
      [2, true],
      [3, false],
      [4, -1],
      [5, 1000],
      [6, new Uint8Array([1, 2, 3])],
      [7, "hello"],
      [8, [0, 1, "x"]],
      [9, new Map([[1, "nested"]])],
      [10, (1n << 60n) + 7n],
    ]);
    expect(decodeCbor(encodeCbor(value))).toEqual(value);
  });

  it("rejects non-canonical map ordering and trailing data", () => {
    expect(() => decodeCbor(new Uint8Array([0xa2, 0x02, 0x01, 0x01, 0x02]))).toThrow(CborError);
    expect(() => decodeCbor(new Uint8Array([0x01, 0x02]))).toThrow(CborError);
  });

  it("rejects floats and non-minimal integers", () => {
    expect(() => encodeCbor(1.5)).toThrow(CborError);
    expect(() => decodeCbor(new Uint8Array([0x18, 0x01]))).toThrow(CborError);
  });
});
