import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { blake3Parts } from './ids';
import { asMap, decodeCbor, encodeCbor, getArray, getBytes, getInt, getUint, type CborValue } from './cbor';
import { NONCE_SIZE, TAG_SIZE } from './crypto';
import { deriveWrapKey } from './pairwrap';
import { decodeKeyMaterial, encodeKeyMaterial, type KeyEntry } from './pairwrap';
import { x25519SharedSecret } from './identity';
import { x25519 } from '@noble/curves/ed25519.js';
import type { RandomBytes } from './identity';

export { type KeyEntry };

export class KeyGrantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyGrantError';
  }
}

export interface KeyGrant {
  epoch: number;
  groupId: Uint8Array;
  grantTo: Uint8Array;
  kem: Uint8Array;
  nonce: Uint8Array;
  ct: Uint8Array;
  keyEpochs: number[];
  issuedAtMs: number;
}

export interface KeyAck {
  epoch: number;
  grantId: Uint8Array;
}

export function validateKeyGrant(g: KeyGrant): void {
  if (!Number.isInteger(g.epoch) || g.epoch < 0 || g.epoch > 0xffffffff)
    throw new KeyGrantError('keygrant: invalid epoch');
  if (g.groupId.length !== 16) throw new KeyGrantError('keygrant: group_id must be 16 bytes');
  if (g.grantTo.length !== 16) throw new KeyGrantError('keygrant: grant_to must be 16 bytes');
  if (g.kem.length !== 32) throw new KeyGrantError('keygrant: kem must be 32 bytes');
  if (g.nonce.length !== NONCE_SIZE) throw new KeyGrantError('keygrant: nonce must be 24 bytes');
  if (g.ct.length < TAG_SIZE) throw new KeyGrantError('keygrant: ct is too short');
  if (g.keyEpochs.length === 0) throw new KeyGrantError('keygrant: key_epochs is empty');
  const seen = new Set<number>();
  for (const e of g.keyEpochs) {
    if (seen.has(e)) throw new KeyGrantError('keygrant: duplicate key_epoch');
    seen.add(e);
  }
  if (!seen.has(g.epoch)) throw new KeyGrantError('keygrant: key_epochs does not include epoch');
}

export function encodeKeyGrant(g: KeyGrant): Uint8Array {
  validateKeyGrant(g);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, g.epoch],
      [2, g.groupId],
      [3, g.grantTo],
      [4, g.kem],
      [5, g.nonce],
      [6, g.ct],
      [7, g.keyEpochs],
      [8, g.issuedAtMs],
    ]),
  );
}

export function decodeKeyGrant(data: Uint8Array): KeyGrant {
  const m = asMap(decodeCbor(data));
  const rawEpochs = getArray(m, 7);
  const epochs = rawEpochs.map((v) => {
    if (typeof v !== 'number') throw new KeyGrantError('keygrant: invalid epoch array');
    return v;
  });
  const g: KeyGrant = {
    epoch: getUint(m, 1),
    groupId: getBytes(m, 2),
    grantTo: getBytes(m, 3),
    kem: getBytes(m, 4),
    nonce: getBytes(m, 5),
    ct: getBytes(m, 6),
    keyEpochs: epochs,
    issuedAtMs: getInt(m, 8),
  };
  validateKeyGrant(g);
  return g;
}

export function grantAAD(groupId: Uint8Array, epoch: number, grantTo: Uint8Array, kem: Uint8Array): Uint8Array {
  if (groupId.length !== 16 || grantTo.length !== 16) throw new KeyGrantError('keygrant: invalid group_id/grant_to');
  if (kem.length !== 32) throw new KeyGrantError('keygrant: kem must be 32 bytes');
  const out = new Uint8Array(16 + 4 + 16 + 32);
  out.set(groupId, 0);
  new DataView(out.buffer).setUint32(16, epoch, false);
  out.set(grantTo, 20);
  out.set(kem, 36);
  return out;
}

/** BLAKE3("necto/1/keygrant-id" || canonical KeyGrant body)[0..16]. */
export function keyGrantID(g: KeyGrant): Uint8Array {
  return blake3Parts(new TextEncoder().encode('necto/1/keygrant-id'), encodeKeyGrant(g)).slice(0, 16);
}

export interface SealKeyGrantInput {
  groupId: Uint8Array;
  recipientDeviceId: Uint8Array;
  recipientXPub: Uint8Array;
  epoch: number;
  entries: KeyEntry[];
  issuedAtMs: number;
  random?: RandomBytes;
}

export function sealKeyGrant(args: SealKeyGrantInput): KeyGrant {
  if (args.recipientDeviceId.length !== 16) throw new KeyGrantError('keygrant: recipient device_id must be 16 bytes');
  if (args.recipientXPub.length !== 32) throw new KeyGrantError('keygrant: recipient x_pub must be 32 bytes');
  const entries = args.entries;
  encodeKeyMaterial(entries);
  if (!entries.some((e) => e.epoch === args.epoch)) throw new KeyGrantError('keygrant: entries do not include epoch');
  const random = args.random ?? randomBytes;
  const ephPrivate = random(32);
  const nonce = random(24);
  if (ephPrivate.length !== 32 || nonce.length !== 24)
    throw new KeyGrantError('keygrant: random source returned too few bytes');
  const kem = x25519.getPublicKey(ephPrivate);
  const shared = x25519SharedSecret(ephPrivate, args.recipientXPub);
  const kWrap = deriveWrapKey(shared, args.groupId, args.epoch, args.recipientDeviceId);
  const aad = grantAAD(args.groupId, args.epoch, args.recipientDeviceId, kem);
  const material = encodeKeyMaterial(entries);
  const ct = xchacha20poly1305(kWrap, nonce, aad).encrypt(material);
  const g: KeyGrant = {
    epoch: args.epoch,
    groupId: args.groupId.slice(),
    grantTo: args.recipientDeviceId.slice(),
    kem,
    nonce,
    ct,
    keyEpochs: entries.map((e) => e.epoch),
    issuedAtMs: args.issuedAtMs,
  };
  validateKeyGrant(g);
  return g;
}

export function openKeyGrant(g: KeyGrant, recipientXPrivate: Uint8Array): KeyEntry[] {
  validateKeyGrant(g);
  if (recipientXPrivate.length !== 32)
    throw new KeyGrantError('keygrant: recipient X25519 private key must be 32 bytes');
  const shared = x25519SharedSecret(recipientXPrivate, g.kem);
  const kWrap = deriveWrapKey(shared, g.groupId, g.epoch, g.grantTo);
  const aad = grantAAD(g.groupId, g.epoch, g.grantTo, g.kem);
  let material: Uint8Array;
  try {
    material = xchacha20poly1305(kWrap, g.nonce, aad).decrypt(g.ct);
  } catch {
    throw new KeyGrantError('keygrant: decryption failed');
  }
  const entries = decodeKeyMaterial(material);
  if (entries.length !== g.keyEpochs.length)
    throw new KeyGrantError('keygrant: key_epochs count does not match key material');
  const listed = new Set(g.keyEpochs);
  for (const e of entries)
    if (!listed.has(e.epoch)) throw new KeyGrantError('keygrant: key material epoch is not listed');
  return entries;
}

export function encodeKeyAck(a: KeyAck): Uint8Array {
  if (a.grantId.length !== 16) throw new KeyGrantError('keygrant: grant_id must be 16 bytes');
  return encodeCbor(
    new Map<number, CborValue>([
      [1, a.epoch],
      [2, a.grantId],
    ]),
  );
}

export function decodeKeyAck(data: Uint8Array): KeyAck {
  const m = asMap(decodeCbor(data));
  const a = { epoch: getUint(m, 1), grantId: getBytes(m, 2) };
  if (a.grantId.length !== 16) throw new KeyGrantError('keygrant: grant_id must be 16 bytes');
  return a;
}

export function keyAckForGrant(g: KeyGrant): KeyAck {
  return { epoch: g.epoch, grantId: keyGrantID(g) };
}
