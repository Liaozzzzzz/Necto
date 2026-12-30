const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) DECODE[ALPHABET.charCodeAt(i)] = i;
const ENCODE_CODES = Uint16Array.from(
  ALPHABET,
  character => character.charCodeAt(0),
);
// Avoid hundreds of millions of tiny string appends on Hermes. Building a
// fixed-size code-unit block and joining a few thousand blocks is dramatically
// faster than `out +=` for every base64 quartet.
const ENCODE_BLOCK_BYTES = 3 * 2048;

/** Encode bytes as standard base64 (with padding). Pure JS for Hermes. */
export function encodeBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const pieces: string[] = [];
  for (let start = 0; start < bytes.length; start += ENCODE_BLOCK_BYTES) {
    const end = Math.min(bytes.length, start + ENCODE_BLOCK_BYTES);
    const length = end - start;
    const units = new Uint16Array(Math.ceil(length / 3) * 4);
    let out = 0;
    let i = start;
    const fullEnd = start + Math.floor(length / 3) * 3;
    for (; i < fullEnd; i += 3) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      units[out++] = ENCODE_CODES[b0 >> 2];
      units[out++] = ENCODE_CODES[((b0 & 3) << 4) | (b1 >> 4)];
      units[out++] = ENCODE_CODES[((b1 & 15) << 2) | (b2 >> 6)];
      units[out++] = ENCODE_CODES[b2 & 63];
    }
    const remainder = end - i;
    if (remainder === 1) {
      const b0 = bytes[i];
      units[out++] = ENCODE_CODES[b0 >> 2];
      units[out++] = ENCODE_CODES[(b0 & 3) << 4];
      units[out++] = 61;
      units[out++] = 61;
    } else if (remainder === 2) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      units[out++] = ENCODE_CODES[b0 >> 2];
      units[out++] = ENCODE_CODES[((b0 & 3) << 4) | (b1 >> 4)];
      units[out++] = ENCODE_CODES[(b1 & 15) << 2];
      units[out++] = 61;
    }
    pieces.push(String.fromCharCode.apply(null, units as unknown as number[]));
  }
  return pieces.join("");
}

/** Decode standard base64 (padding optional, whitespace ignored). */
export function decodeBase64(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "").replace(/=+$/, "");
  if (clean.length % 4 === 1) throw new Error("base64: invalid length");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  const valueAt = (index: number): number => {
    const code = clean.charCodeAt(index);
    const value = code < 128 ? DECODE[code] : -1;
    if (value < 0) throw new Error("base64: invalid character");
    return value;
  };
  let i = 0;
  for (; i + 3 < clean.length; i += 4) {
    const a = valueAt(i);
    const b = valueAt(i + 1);
    const c = valueAt(i + 2);
    const d = valueAt(i + 3);
    out[pos++] = (a << 2) | (b >> 4);
    out[pos++] = ((b & 15) << 4) | (c >> 2);
    out[pos++] = ((c & 3) << 6) | d;
  }
  const remaining = clean.length - i;
  if (remaining === 2) {
    const a = valueAt(i);
    const b = valueAt(i + 1);
    out[pos++] = (a << 2) | (b >> 4);
  } else if (remaining === 3) {
    const a = valueAt(i);
    const b = valueAt(i + 1);
    const c = valueAt(i + 2);
    out[pos++] = (a << 2) | (b >> 4);
    out[pos++] = ((b & 15) << 4) | (c >> 2);
  }
  return out.subarray(0, pos);
}
