import { blake3Parts } from "./ids";

export const CHUNK_MIN_SIZE = 64 << 10;
export const CHUNK_AVG_SIZE = 256 << 10;
export const CHUNK_MAX_SIZE = 512 << 10;
const MASK_AFTER_AVG = (1 << 17) - 1;
const MASK_BEFORE_AVG = (1 << 20) - 1;

let gearTable: Uint32Array | null = null;

function table(): Uint32Array {
  if (gearTable) return gearTable;
  const prefix = new TextEncoder().encode("necto/1/chunker/gear");
  const gear = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const digest = blake3Parts(prefix, new Uint8Array([i]));
    // The cut mask only inspects the low 20 bits. Modulo-2^32 arithmetic
    // produces identical low bits to the 64-bit Go implementation while
    // avoiding a BigInt operation for every input byte (which stalls Hermes).
    gear[i] =
      (digest[0] | (digest[1] << 8) | (digest[2] << 16) | (digest[3] << 24)) >>> 0;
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
      let fp = 0;
      for (let i = start; i < start + CHUNK_MIN_SIZE - 1; i++) {
        fp = ((fp << 1) + gear[data[i]]) >>> 0;
      }
      let found = false;
      for (let i = start + CHUNK_MIN_SIZE - 1; i < start + limit; i++) {
        fp = ((fp << 1) + gear[data[i]]) >>> 0;
        const size = i - start + 1;
        const mask = size >= CHUNK_AVG_SIZE ? MASK_AFTER_AVG : MASK_BEFORE_AVG;
        if ((fp & mask) === 0) {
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

/**
 * Incremental FastCDC splitter with the same cut points as fastCdcSplit over
 * the whole stream. Feed arbitrary-sized chunks and call finish() at EOF; the
 * returned pieces are byte-identical to a single fastCdcSplit call.
 */
export class StreamingFastCdc {
  private parts: Uint8Array[] = [];
  private buffered = 0;
  private finished = false;

  push(data: Uint8Array): Uint8Array[] {
    if (this.finished) throw new Error("chunker: push after finish");
    if (data.length > 0) {
      this.parts.push(data);
      this.buffered += data.length;
    }
    return this.drain(false);
  }

  finish(): Uint8Array[] {
    if (this.finished) return [];
    this.finished = true;
    return this.drain(true);
  }

  private flatten(): Uint8Array {
    if (this.parts.length === 1) {
      const only = this.parts[0];
      this.parts = [];
      return only;
    }
    const out = new Uint8Array(this.buffered);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    this.parts = [];
    this.buffered = 0;
    return out;
  }

  private drain(final: boolean): Uint8Array[] {
    const out: Uint8Array[] = [];
    if (final) {
      if (this.buffered === 0) return out;
      const data = this.flatten();
      this.buffered = 0;
      out.push(...fastCdcSplit(data));
      return out;
    }
    while (this.buffered >= CHUNK_MAX_SIZE) {
      const data = this.flatten();
      const first = fastCdcSplit(data.subarray(0, CHUNK_MAX_SIZE))[0];
      out.push(first.slice());
      const rest = data.slice(first.length);
      this.parts = rest.length > 0 ? [rest] : [];
      this.buffered = rest.length;
    }
    return out;
  }
}
