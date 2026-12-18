import { blake3Parts } from "./ids";

export const CHUNK_MIN_SIZE = 64 << 10;
export const CHUNK_AVG_SIZE = 256 << 10;
export const CHUNK_MAX_SIZE = 512 << 10;
const MASK_BEFORE_AVG = (1n << 20n) - 1n;
const MASK_AFTER_AVG = (1n << 17n) - 1n;
const MASK64 = (1n << 64n) - 1n;

let gearTable: bigint[] | null = null;

function table(): bigint[] {
  if (gearTable) return gearTable;
  const prefix = new TextEncoder().encode("necto/1/chunker/gear");
  const gear = new Array<bigint>(256);
  for (let i = 0; i < 256; i++) {
    const digest = blake3Parts(prefix, new Uint8Array([i]));
    let value = 0n;
    for (let j = 7; j >= 0; j--) value = (value << 8n) | BigInt(digest[j]);
    gear[i] = value;
  }
  gearTable = gear;
  return gear;
}

/** Normalized FastCDC split, byte-for-byte equivalent to Go core/chunk.Chunker. */
export function fastCdcSplit(data: Uint8Array): Uint8Array[] {
  if (data.length === 0) return [];
  const gear = table();
  const out: Uint8Array[] = [];
  let start = 0;
  while (start < data.length) {
    let limit = data.length - start;
    if (limit > CHUNK_MAX_SIZE) limit = CHUNK_MAX_SIZE;
    let cut = limit;
    if (limit > CHUNK_MIN_SIZE) {
      let fp = 0n;
      for (let i = start; i < start + CHUNK_MIN_SIZE - 1; i++) {
        fp = ((fp << 1n) + gear[data[i]]) & MASK64;
      }
      let found = false;
      for (let i = start + CHUNK_MIN_SIZE - 1; i < start + limit; i++) {
        fp = ((fp << 1n) + gear[data[i]]) & MASK64;
        const size = i - start + 1;
        const mask = size >= CHUNK_AVG_SIZE ? MASK_AFTER_AVG : MASK_BEFORE_AVG;
        if ((fp & mask) === 0n) {
          cut = size;
          found = true;
          break;
        }
      }
      if (!found) cut = limit;
    }
    out.push(data.slice(start, start + cut));
    start += cut;
  }
  return out;
}
