/**
 * Canonical CBOR subset for necto/1 (docs/protocol.md §1.2).
 *
 * Maps have integer keys 1..255 in strictly ascending order, integers use the
 * shortest form, and floats/tags/indefinite lengths are rejected. The Go
 * core/codec package is the reference; golden vectors in tests/vectors pin the
 * bytes for both implementations.
 */

export type CborMap = Map<number, CborValue>;
export type CborValue = null | boolean | number | bigint | string | Uint8Array | CborValue[] | CborMap;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CborError';
  }
}

export const CBOR_MAX_DEPTH = 32;
const MAX_ITEMS = 1 << 20;
const MAX_UINT64 = (1n << 64n) - 1n;
const MIN_INT64 = -(1n << 63n);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

class ByteWriter {
  private chunks: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array): void {
    // Copy so caller-owned buffers cannot mutate an already built message.
    this.chunks.push(bytes.slice());
    this.length += bytes.length;
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

function writeHead(writer: ByteWriter, major: number, n: bigint): void {
  const prefix = major << 5;
  if (n < 24n) {
    writer.push(new Uint8Array([prefix | Number(n)]));
  } else if (n <= 0xffn) {
    writer.push(new Uint8Array([prefix | 24, Number(n)]));
  } else if (n <= 0xffffn) {
    writer.push(new Uint8Array([prefix | 25, Number(n >> 8n), Number(n & 0xffn)]));
  } else if (n <= 0xffffffffn) {
    writer.push(
      new Uint8Array([
        prefix | 26,
        Number((n >> 24n) & 0xffn),
        Number((n >> 16n) & 0xffn),
        Number((n >> 8n) & 0xffn),
        Number(n & 0xffn),
      ]),
    );
  } else {
    writer.push(
      new Uint8Array([
        prefix | 27,
        Number((n >> 56n) & 0xffn),
        Number((n >> 48n) & 0xffn),
        Number((n >> 40n) & 0xffn),
        Number((n >> 32n) & 0xffn),
        Number((n >> 24n) & 0xffn),
        Number((n >> 16n) & 0xffn),
        Number((n >> 8n) & 0xffn),
        Number(n & 0xffn),
      ]),
    );
  }
}

function encodeValue(writer: ByteWriter, value: CborValue, depth: number): void {
  if (depth > CBOR_MAX_DEPTH) throw new CborError('nesting too deep');
  if (value === null) {
    writer.push(new Uint8Array([0xf6]));
    return;
  }
  if (typeof value === 'boolean') {
    writer.push(new Uint8Array([value ? 0xf5 : 0xf4]));
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new CborError('floats and non-finite numbers are not supported');
    }
    if (!Number.isSafeInteger(value)) {
      throw new CborError('unsafe JavaScript integer; use bigint for exact values');
    }
    if (value >= 0) {
      writeHead(writer, 0, BigInt(value));
    } else {
      writeHead(writer, 1, -1n - BigInt(value));
    }
    return;
  }
  if (typeof value === 'bigint') {
    if (value < MIN_INT64 || value > MAX_UINT64) {
      throw new CborError('integer outside the necto/1 uint64/int64 range');
    }
    if (value >= 0n) writeHead(writer, 0, value);
    else writeHead(writer, 1, -1n - value);
    return;
  }
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    writeHead(writer, 3, BigInt(bytes.length));
    writer.push(bytes);
    return;
  }
  if (value instanceof Uint8Array) {
    writeHead(writer, 2, BigInt(value.length));
    writer.push(value);
    return;
  }
  if (Array.isArray(value)) {
    writeHead(writer, 4, BigInt(value.length));
    for (const item of value) encodeValue(writer, item, depth + 1);
    return;
  }
  if (value instanceof Map) {
    const keys = [...value.keys()].sort((a, b) => a - b);
    for (const key of keys) {
      if (!Number.isInteger(key) || key < 1 || key > 255) {
        throw new CborError(`map key ${String(key)} is not an integer in 1..255`);
      }
    }
    writeHead(writer, 5, BigInt(keys.length));
    for (const key of keys) {
      writeHead(writer, 0, BigInt(key));
      encodeValue(writer, value.get(key) as CborValue, depth + 1);
    }
    return;
  }
  throw new CborError('unsupported value type');
}

/** Encode a value in the canonical necto/1 CBOR profile. */
export function encodeCbor(value: CborValue): Uint8Array {
  const writer = new ByteWriter();
  encodeValue(writer, value, 0);
  return writer.finish();
}

class ByteReader {
  offset = 0;
  constructor(readonly data: Uint8Array) {}

  remaining(): number {
    return this.data.length - this.offset;
  }

  take(n: number): Uint8Array {
    if (!Number.isInteger(n) || n < 0 || n > this.remaining()) {
      throw new CborError('truncated input');
    }
    const out = this.data.slice(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  head(): { major: number; arg: bigint } {
    if (this.offset >= this.data.length) throw new CborError('truncated input');
    const first = this.data[this.offset++];
    const major = first >> 5;
    const ai = first & 0x1f;
    let arg: bigint;
    if (ai < 24) {
      arg = BigInt(ai);
    } else if (ai === 24) {
      if (this.remaining() < 1) throw new CborError('truncated input');
      arg = BigInt(this.data[this.offset++]);
      if (arg < 24n) throw new CborError('non-canonical integer');
    } else if (ai === 25) {
      if (this.remaining() < 2) throw new CborError('truncated input');
      arg = (BigInt(this.data[this.offset]) << 8n) | BigInt(this.data[this.offset + 1]);
      this.offset += 2;
      if (arg <= 0xffn) throw new CborError('non-canonical integer');
    } else if (ai === 26) {
      if (this.remaining() < 4) throw new CborError('truncated input');
      arg = 0n;
      for (let i = 0; i < 4; i++) arg = (arg << 8n) | BigInt(this.data[this.offset + i]);
      this.offset += 4;
      if (arg <= 0xffffn) throw new CborError('non-canonical integer');
    } else if (ai === 27) {
      if (this.remaining() < 8) throw new CborError('truncated input');
      arg = 0n;
      for (let i = 0; i < 8; i++) arg = (arg << 8n) | BigInt(this.data[this.offset + i]);
      this.offset += 8;
      if (arg <= 0xffffffffn) throw new CborError('non-canonical integer');
    } else {
      throw new CborError(`unsupported CBOR additional info ${ai}`);
    }
    return { major, arg };
  }

  length(arg: bigint): number {
    if (arg > BigInt(MAX_ITEMS)) throw new CborError('collection too large');
    const n = Number(arg);
    if (!Number.isSafeInteger(n) || n < 0) throw new CborError('invalid length');
    return n;
  }
}

function toNumberOrBigint(v: bigint): number | bigint {
  if (v >= -MAX_SAFE && v <= MAX_SAFE) return Number(v);
  return v;
}

function decodeValue(reader: ByteReader, depth: number): CborValue {
  if (depth > CBOR_MAX_DEPTH) throw new CborError('nesting too deep');
  const { major, arg } = reader.head();
  switch (major) {
    case 0:
      return toNumberOrBigint(arg);
    case 1:
      if (arg > (1n << 63n) - 1n) throw new CborError('negative integer outside int64 range');
      return toNumberOrBigint(-1n - arg);
    case 2: {
      const n = reader.length(arg);
      if (n > reader.remaining()) throw new CborError('truncated input');
      return reader.take(n);
    }
    case 3: {
      const n = reader.length(arg);
      if (n > reader.remaining()) throw new CborError('truncated input');
      const bytes = reader.take(n);
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new CborError('text string is not valid UTF-8');
      }
    }
    case 4: {
      const n = reader.length(arg);
      if (n > reader.remaining()) throw new CborError('truncated input');
      const out: CborValue[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = decodeValue(reader, depth + 1);
      return out;
    }
    case 5: {
      const n = reader.length(arg);
      if (n > Math.floor(reader.remaining() / 2)) throw new CborError('truncated input');
      const out: CborMap = new Map();
      let lastKey = -1;
      for (let i = 0; i < n; i++) {
        const { major: keyMajor, arg: keyArg } = reader.head();
        if (keyMajor !== 0 || keyArg < 1n || keyArg > 255n) {
          throw new CborError('map keys must be integers in 1..255');
        }
        const key = Number(keyArg);
        if (key <= lastKey) throw new CborError('map keys are not strictly ascending');
        lastKey = key;
        out.set(key, decodeValue(reader, depth + 1));
      }
      return out;
    }
    case 6:
      throw new CborError('CBOR tags are not supported');
    case 7:
      if (arg === 20n) return false;
      if (arg === 21n) return true;
      if (arg === 22n) return null;
      throw new CborError(`unsupported simple/float value ${arg}`);
    default:
      throw new CborError('invalid major type');
  }
}

/** Decode exactly one canonical CBOR item. Trailing bytes are rejected. */
export function decodeCbor(data: Uint8Array): CborValue {
  const reader = new ByteReader(data);
  const value = decodeValue(reader, 0);
  if (reader.offset !== data.length) throw new CborError('trailing data after top-level item');
  return value;
}

export function asMap(value: CborValue): CborMap {
  if (!(value instanceof Map)) throw new CborError('expected CBOR map');
  return value;
}

export function asBytes(value: CborValue): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new CborError('expected CBOR bytes');
  return value;
}

export function getBytes(map: CborMap, key: number): Uint8Array {
  const value = map.get(key);
  if (!(value instanceof Uint8Array)) throw new CborError(`field ${key} is not bytes`);
  return value;
}

export function getText(map: CborMap, key: number): string {
  const value = map.get(key);
  if (typeof value !== 'string') throw new CborError(`field ${key} is not text`);
  return value;
}

export function getUint(map: CborMap, key: number): number {
  const value = map.get(key);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  throw new CborError(`field ${key} is not a safe unsigned integer`);
}

export function getInt(map: CborMap, key: number): number {
  const value = map.get(key);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'bigint' && value >= -MAX_SAFE && value <= MAX_SAFE) return Number(value);
  throw new CborError(`field ${key} is not a safe signed integer`);
}

export function getBool(map: CborMap, key: number): boolean {
  const value = map.get(key);
  if (typeof value !== 'boolean') throw new CborError(`field ${key} is not a boolean`);
  return value;
}

export function getArray(map: CborMap, key: number): CborValue[] {
  const value = map.get(key);
  if (!Array.isArray(value)) throw new CborError(`field ${key} is not an array`);
  return value;
}
