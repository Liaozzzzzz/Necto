import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chunkAad, sealChunk } from '../src/crypto';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('chunk crypto vectors', () => {
  it('matches cid-01 AAD, key, chunk id and ciphertext', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/cid-01.json', import.meta.url)), 'utf8'),
    );
    const plain = new Uint8Array(65536);
    for (let i = 0; i < plain.length; i++) plain[i] = i % 256;
    const sealed = sealChunk(fromHex(v.file_key_hex), fromHex(v.content_id_hex), v.index, v.offset, plain);
    expect(hex(sealed.aad)).toBe(v.aad_hex);
    expect(hex(sealed.chunkKey)).toBe(v.chunk_key_hex);
    expect(hex(sealed.cid)).toBe(v.cid_hex);
    expect(hex(sealed.chunkId)).toBe(v.chunk_id_hex);
    const expected = fromHex(
      v.expected_ciphertext_hex ??
        readFileSync(fileURLToPath(new URL('../../../tests/vectors/cid-01.bin', import.meta.url))).toString('hex'),
    );
    expect(sealed.ciphertext).toEqual(expected);
    expect(sealed.ciphertext).toHaveLength(v.ciphertext_len);
  });

  it('chunkAad writes little-endian index and offset', () => {
    const aad = chunkAad(new Uint8Array(32).fill(0xab), 0x01020304, 0x0807060504030201n, 0x0a0b0c0d);
    expect(aad).toHaveLength(69);
    expect(hex(aad.subarray(-20))).toBe('040302010000000001020304050607080d0c0b0a');
  });
});
