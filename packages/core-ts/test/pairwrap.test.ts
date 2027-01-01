import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodePairWrap, encodePairWrap, openPairWrap, sealPairWrap, type KeyEntry } from '../src/pairwrap';
import { identityFromSecrets } from '../src/identity';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('pair wrap golden vector', () => {
  const v = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/pairwrap-01.json', import.meta.url)), 'utf8'),
  );
  it('seals, encodes, decodes and opens wrap_C', () => {
    const cStream = fromHex(v.c_identity_seed_reader_hex);
    const tStream = fromHex(v.t_identity_seed_reader_hex);
    const c = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
    const t = identityFromSecrets(tStream.slice(0, 32), tStream.slice(32, 64));
    const entries: KeyEntry[] = v.entries.map((e: { epoch: number; key_hex: string }) => ({
      epoch: e.epoch,
      key: fromHex(e.key_hex),
    }));
    const wrap = sealPairWrap({
      groupId: fromHex(v.group_id_hex),
      cDeviceId: c.deviceId,
      tDeviceId: t.deviceId,
      cXPub: c.x25519Public,
      tXPriv: t.x25519Private,
      epoch: v.epoch,
      entries,
      issuedAtMs: v.issued_at_ms,
      nonce: fromHex(v.nonce_hex),
    });
    expect(hex(wrap.ct)).toBe(v.ct_hex);
    expect(hex(encodePairWrap(wrap))).toBe(v.wrap_hex);
    const decoded = decodePairWrap(fromHex(v.wrap_hex));
    expect(decoded.keyEpochs).toEqual(entries.map((e) => e.epoch));
    const opened = openPairWrap(
      decoded,
      fromHex(v.group_id_hex),
      c.deviceId,
      t.deviceId,
      c.x25519Private,
      t.x25519Public,
    );
    expect(opened).toEqual(entries);
  });
});
