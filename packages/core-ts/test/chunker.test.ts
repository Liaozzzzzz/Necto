import { createHash } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { fastCdcSplit } from "../src/chunker";

function stream(): Uint8Array {
  const data = new Uint8Array(3 << 20);
  let off = 0;
  for (let i = 0; off < data.length; i++) {
    const block = new Uint8Array(4);
    new DataView(block.buffer).setUint32(0, i, true);
    const sum = sha256(block);
    data.set(sum, off);
    off += sum.length;
  }
  return data;
}

describe("FastCDC chunker", () => {
  it("matches the Go chunk.Split golden lengths and SHA-256 prefixes", () => {
    const parts = fastCdcSplit(stream());
    expect(parts.map((p) => p.length)).toEqual([
      340294, 263635, 326640, 377072, 190693, 449313, 335260, 283090, 450450, 129281,
    ]);
    const prefixes = parts.map((p) => createHash("sha256").update(p).digest("hex").slice(0, 12));
    expect(prefixes).toEqual([
      "0ab82fbef31c", "939e2cde03f1", "f31e06a43254", "7c61f8a01c8d", "ed65153f3167",
      "5f919224a65d", "3c3a6744f277", "e0c1c3b2d586", "80afe980868a", "2bbe7dd706d6",
    ]);
  });

  it("returns [] for empty input and one chunk for small input", () => {
    expect(fastCdcSplit(new Uint8Array())).toEqual([]);
    const small = Uint8Array.from([1, 2, 3]);
    expect(fastCdcSplit(small)).toEqual([small]);
  });
});
