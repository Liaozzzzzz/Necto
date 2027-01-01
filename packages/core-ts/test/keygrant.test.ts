import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decodeKeyAck,
  decodeKeyGrant,
  encodeKeyAck,
  encodeKeyGrant,
  keyAckForGrant,
  keyGrantID,
  openKeyGrant,
  sealKeyGrant,
} from '../src/keygrant';
import { identityFromSecrets } from '../src/identity';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('KeyGrant golden vector', () => {
  it('seals, encodes, derives grant_id/KeyAck and opens key material', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/keygrant-01.json', import.meta.url)), 'utf8'),
    );
    const stream = fromHex(v.recipient_seed_reader_hex);
    const recipient = identityFromSecrets(stream.slice(0, 32), stream.slice(32, 64));
    expect(hex(recipient.x25519Public)).toBe(v.recipient_x_pub_hex);
    expect(hex(recipient.deviceId)).toBe(v.recipient_device_id_hex);
    const entries = v.entries.map((e: any) => ({ epoch: e.epoch, key: fromHex(e.key_hex) }));
    const rng = fromHex(v.random_reader_hex);
    let off = 0;
    const g = sealKeyGrant({
      groupId: fromHex(v.group_id_hex),
      recipientDeviceId: recipient.deviceId,
      recipientXPub: recipient.x25519Public,
      epoch: v.epoch,
      entries,
      issuedAtMs: v.issued_at_ms,
      random: (n) => {
        expect(n === 32 || n === 24).toBeTruthy();
        const out = rng.slice(off, off + n);
        off += n;
        return out;
      },
    });
    expect(hex(g.kem)).toBe(v.kem_hex);
    expect(hex(g.nonce)).toBe(v.nonce_hex);
    expect(hex(encodeKeyGrant(g))).toBe(v.grant_hex);
    expect(hex(keyGrantID(g))).toBe(v.grant_id_hex);
    const ack = keyAckForGrant(g);
    expect(hex(encodeKeyAck(ack))).toBe(v.key_ack_hex);
    expect(decodeKeyAck(fromHex(v.key_ack_hex))).toEqual(ack);
    const decoded = decodeKeyGrant(fromHex(v.grant_hex));
    expect(decoded.keyEpochs).toEqual(entries.map((e: any) => e.epoch));
    expect(openKeyGrant(decoded, recipient.x25519Private)).toEqual(entries);
  });
});
