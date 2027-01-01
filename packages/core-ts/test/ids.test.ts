import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contentId, cid, chunkId } from '../src/ids';
import { sas } from '../src/crypto';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('necto/1 ids and SAS', () => {
  it('matches all ContentId golden vectors', () => {
    const path = fileURLToPath(new URL('../../../tests/vectors/content-id-01.txt', import.meta.url));
    const rows = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line && !line.startsWith('#'));
    for (const row of rows) {
      const [kind, payloadHex, expected] = row.split('\t');
      expect(toHex(contentId(Number(kind), hexToBytes(payloadHex)))).toBe(expected);
    }
  });

  it('matches the SAS golden vectors', () => {
    const path = fileURLToPath(new URL('../../../tests/vectors/sas-01.txt', import.meta.url));
    const rows = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line && !line.startsWith('#'));
    for (const row of rows) {
      const [transcript, expected] = row.split('\t');
      expect(sas(hexToBytes(transcript))).toBe(expected);
    }
  });

  it('matches the 64 KiB CID vector', () => {
    const path = fileURLToPath(new URL('../../../tests/vectors/cid-01.json', import.meta.url));
    const v = JSON.parse(readFileSync(path, 'utf8'));
    const plain = new Uint8Array(65536);
    for (let i = 0; i < plain.length; i++) plain[i] = i % 256;
    expect(toHex(cid(plain.length, plain))).toBe(v.cid_hex);
    expect(cid(plain.length, plain).length).toBe(32);
  });

  it('hashes raw bytes for chunkId', () => {
    const data = new Uint8Array([1, 2, 3]);
    expect(chunkId(data)).toHaveLength(32);
  });
});
