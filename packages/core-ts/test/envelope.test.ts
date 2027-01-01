import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeEnvelope, encodeEnvelope, openEnvelope, sealEnvelopeCBOR, type EnvelopeHeader } from '../src/envelope';
import { ed25519PublicFromSeed } from '../src/identity';
import { deviceId } from '../src/ids';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('envelope golden vector', () => {
  it('seals, encodes, decodes and opens envelope-01 byte-for-byte', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/envelope-01.json', import.meta.url)), 'utf8'),
    );
    const senderSeed = fromHex(v.sender_seed_hex);
    expect(hex(ed25519PublicFromSeed(senderSeed))).toBe(v.sender_pub_hex);
    expect(hex(deviceId(ed25519PublicFromSeed(senderSeed)))).toBe(v.sender_device_id_hex);
    const header: EnvelopeHeader = {
      groupId: fromHex(v.group_id_hex),
      epoch: v.epoch,
      sender: fromHex(v.sender_device_id_hex),
      msgId: fromHex(v.msg_id_hex),
      sentAtMs: v.sent_at_ms,
      ttlMs: v.ttl_ms,
      recipients: v.recipients_hex.map(fromHex),
      bodyType: v.body_type,
    };
    const env = sealEnvelopeCBOR(
      header,
      fromHex(v.group_key_hex),
      senderSeed,
      fromHex(v.msg_body_hex),
      fromHex(v.nonce_hex),
    );
    expect(hex(encodeEnvelope(env))).toBe(v.envelope_hex);
    const decoded = decodeEnvelope(fromHex(v.envelope_hex));
    expect(decoded.body).toEqual(env.body);
    const opened = openEnvelope(decoded, fromHex(v.group_key_hex), fromHex(v.sender_pub_hex));
    expect(hex(opened.msgBytes)).toBe(v.msg_body_hex);
    expect(opened.sig.length).toBe(64);
  });
});

describe('envelope thread id', () => {
  it('round-trips the optional clear grouping hint without changing AAD/open', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/envelope-01.json', import.meta.url)), 'utf8'),
    );
    const senderSeed = fromHex(v.sender_seed_hex);
    const header: EnvelopeHeader = {
      groupId: fromHex(v.group_id_hex),
      epoch: v.epoch,
      sender: fromHex(v.sender_device_id_hex),
      msgId: fromHex(v.msg_id_hex),
      sentAtMs: v.sent_at_ms,
      ttlMs: v.ttl_ms,
      recipients: v.recipients_hex.map(fromHex),
      bodyType: v.body_type,
      threadId: fromHex('ab'.repeat(16)),
    };
    const env = sealEnvelopeCBOR(
      header,
      fromHex(v.group_key_hex),
      senderSeed,
      fromHex(v.msg_body_hex),
      fromHex(v.nonce_hex),
    );
    const decoded = decodeEnvelope(encodeEnvelope(env));
    expect(decoded.threadId).toEqual(header.threadId);
    const opened = openEnvelope(decoded, fromHex(v.group_key_hex), fromHex(v.sender_pub_hex));
    expect(hex(opened.msgBytes)).toBe(v.msg_body_hex);
    expect(encodeEnvelope(decoded)).toEqual(encodeEnvelope(env));
  });
});

describe('envelope backlog hint', () => {
  it('round-trips outside AAD without changing open/signature verification', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/envelope-01.json', import.meta.url)), 'utf8'),
    );
    const senderSeed = fromHex(v.sender_seed_hex);
    const header: EnvelopeHeader = {
      groupId: fromHex(v.group_id_hex),
      epoch: v.epoch,
      sender: fromHex(v.sender_device_id_hex),
      msgId: fromHex(v.msg_id_hex),
      sentAtMs: v.sent_at_ms,
      ttlMs: v.ttl_ms,
      recipients: v.recipients_hex.map(fromHex),
      bodyType: v.body_type,
      backlog: true,
    };
    const env = sealEnvelopeCBOR(
      header,
      fromHex(v.group_key_hex),
      senderSeed,
      fromHex(v.msg_body_hex),
      fromHex(v.nonce_hex),
    );
    const decoded = decodeEnvelope(encodeEnvelope(env));
    expect(decoded.backlog).toBe(true);
    const opened = openEnvelope(decoded, fromHex(v.group_key_hex), fromHex(v.sender_pub_hex));
    expect(hex(opened.msgBytes)).toBe(v.msg_body_hex);
    // The clear hint is not authenticated, so toggling it must not invalidate
    // the AEAD/signature; only the sender uses it for the catch-up policy.
    const withoutHint = { ...decoded, backlog: false };
    expect(hex(openEnvelope(withoutHint, fromHex(v.group_key_hex), fromHex(v.sender_pub_hex)).msgBytes)).toBe(
      v.msg_body_hex,
    );
  });
});
