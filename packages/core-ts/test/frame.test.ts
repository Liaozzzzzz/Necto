import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeFrame, encodeFrame, openPayload, sealPayload } from '../src/frame';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('frame layer golden vector', () => {
  it('seals and opens frame-sealed-01 exactly', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/frame-sealed-01.json', import.meta.url)), 'utf8'),
    );
    const result = sealPayload(
      fromHex(v.key_hex),
      v.frame_type,
      v.flags,
      fromHex(v.plaintext_hex),
      v.direction,
      fromHex(v.nonce_hex),
    );
    expect(hex(result.payload)).toBe(v.payload_hex);
    expect(hex(encodeFrame(result.frame))).toBe(v.wire_hex);
    const decoded = decodeFrame(fromHex(v.wire_hex));
    expect(decoded.type).toBe(v.frame_type);
    expect(decoded.flags).toBe(v.flags);
    expect(hex(openPayload(fromHex(v.key_hex), decoded, v.direction))).toBe(v.plaintext_hex);
  });

  it('rejects bad flags, magic and trailing bytes', () => {
    expect(() => encodeFrame({ type: 2, flags: 1, payload: new Uint8Array() })).toThrow();
    expect(() => decodeFrame(new Uint8Array(13))).toThrow();
    const frame = encodeFrame({ type: 2, flags: 0, payload: new Uint8Array([1]) });
    expect(() => decodeFrame(new Uint8Array([...frame, 0]))).toThrow();
  });
});
