import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BindingMethod, deriveSessionKeys, transcriptHash } from '../src/handshake';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('handshake transcript golden vectors', () => {
  for (const file of ['handshake-01.json', 'handshake-firsttime-01.json']) {
    it(`matches ${file}`, () => {
      const v = JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../../tests/vectors/${file}`, import.meta.url)), 'utf8'),
      );
      const transcript = transcriptHash(
        v.binding_method as BindingMethod,
        fromHex(v.hello_body_hex),
        fromHex(v.hello_ack_body_hex),
        fromHex(v.binding_data_hex),
      );
      expect(hex(transcript)).toBe(v.transcript_hex);
      const keys = deriveSessionKeys(
        fromHex(v.ikm_hex),
        fromHex(v.transcript_hex),
        fromHex(v.nonce_c_hex),
        fromHex(v.nonce_s_hex),
      );
      expect(hex(keys.c2s)).toBe(v.k_c2s_hex);
      expect(hex(keys.s2c)).toBe(v.k_s2c_hex);
    });
  }
});
