import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { asMap, decodeCbor, encodeCbor, getArray, getBytes, getInt, getUint, type CborValue } from './cbor';
import { NONCE_SIZE, TAG_SIZE } from './crypto';
import { x25519SharedSecret } from './identity';
import { PairingError } from './pairing';

export interface KeyEntry {
  epoch: number;
  key: Uint8Array;
  /** When this device received the key; used to prune old epochs. */
  receivedAtMs?: number;
}

function validateKeyEntries(entries: KeyEntry[]): void {
  if (entries.length === 0) throw new PairingError('keygrant: empty key material');
  const seen = new Set<number>();
  for (const e of entries) {
    if (e.key.length !== 32) throw new PairingError('keygrant: key must be 32 bytes');
    if (seen.has(e.epoch)) throw new PairingError('keygrant: duplicate key epoch');
    seen.add(e.epoch);
  }
}

export function encodeKeyMaterial(entries: KeyEntry[]): Uint8Array {
  validateKeyEntries(entries);
  return encodeCbor(
    entries.map(
      (e) =>
        new Map<number, CborValue>([
          [1, e.epoch],
          [2, e.key],
        ]),
    ),
  );
}

export function decodeKeyMaterial(data: Uint8Array): KeyEntry[] {
  const raw = decodeCbor(data);
  if (!Array.isArray(raw)) throw new PairingError('keygrant: key material must be an array');
  if (raw.length === 0) throw new PairingError('keygrant: empty key material');
  const entries: KeyEntry[] = raw.map((item) => {
    const m = asMap(item);
    return { epoch: getUint(m, 1), key: getBytes(m, 2) };
  });
  validateKeyEntries(entries);
  return entries;
}

export interface PairWrap {
  epoch: number;
  nonce: Uint8Array;
  ct: Uint8Array;
  keyEpochs: number[];
  issuedAtMs: number;
}

export function validatePairWrap(w: PairWrap): void {
  if (!Number.isInteger(w.epoch) || w.epoch < 0 || w.epoch > 0xffffffff)
    throw new PairingError('pairwrap: invalid epoch');
  if (w.nonce.length !== NONCE_SIZE) throw new PairingError('pairwrap: nonce must be 24 bytes');
  if (w.ct.length < TAG_SIZE) throw new PairingError('pairwrap: ct is too short');
  if (w.keyEpochs.length === 0) throw new PairingError('pairwrap: key_epochs is empty');
  const seen = new Set<number>();
  for (const e of w.keyEpochs) {
    if (seen.has(e)) throw new PairingError('pairwrap: duplicate key_epoch');
    seen.add(e);
  }
  if (!seen.has(w.epoch)) throw new PairingError('pairwrap: key_epochs does not include epoch');
}

export function encodePairWrap(w: PairWrap): Uint8Array {
  validatePairWrap(w);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, w.epoch],
      [2, w.nonce],
      [3, w.ct],
      [4, w.keyEpochs],
      [5, w.issuedAtMs],
    ]),
  );
}

export function decodePairWrap(data: Uint8Array): PairWrap {
  const m = asMap(decodeCbor(data));
  const rawEpochs = getArray(m, 4);
  const epochArray = rawEpochs.map((v) => {
    if (typeof v !== 'number') throw new PairingError('pairwrap: invalid epoch array');
    return v;
  });
  const w: PairWrap = {
    epoch: getUint(m, 1),
    nonce: getBytes(m, 2),
    ct: getBytes(m, 3),
    keyEpochs: epochArray,
    issuedAtMs: getInt(m, 5),
  };
  validatePairWrap(w);
  return w;
}

export function wrapAAD(groupId: Uint8Array, epoch: number, cDeviceId: Uint8Array, tDeviceId: Uint8Array): Uint8Array {
  if (groupId.length !== 16) throw new PairingError('pairwrap: group_id must be 16 bytes');
  if (cDeviceId.length !== 16 || tDeviceId.length !== 16)
    throw new PairingError('pairwrap: device ids must be 16 bytes');
  if (!Number.isInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new PairingError('pairwrap: invalid epoch');
  const out = new Uint8Array(16 + 4 + 16 + 16);
  out.set(groupId, 0);
  new DataView(out.buffer).setUint32(16, epoch, false);
  out.set(cDeviceId, 20);
  out.set(tDeviceId, 36);
  return out;
}

/** Full HKDF-SHA256 with empty salt over "necto/1/wrap" || group_id || epoch(BE) || C.device_id. */
export function deriveWrapKey(
  shared: Uint8Array,
  groupId: Uint8Array,
  epoch: number,
  recipientDeviceId: Uint8Array,
): Uint8Array {
  if (shared.length !== 32) throw new PairingError('pairwrap: shared secret must be 32 bytes');
  if (groupId.length !== 16 || recipientDeviceId.length !== 16)
    throw new PairingError('pairwrap: group_id/device_id must be 16 bytes');
  const prefix = new TextEncoder().encode('necto/1/wrap');
  const info = new Uint8Array(prefix.length + 16 + 4 + 16);
  info.set(prefix, 0);
  info.set(groupId, prefix.length);
  new DataView(info.buffer).setUint32(prefix.length + 16, epoch, false);
  info.set(recipientDeviceId, prefix.length + 20);
  return hkdf(sha256, shared, undefined, info, 32);
}

export interface SealPairWrapInput {
  groupId: Uint8Array;
  cDeviceId: Uint8Array;
  tDeviceId: Uint8Array;
  cXPub: Uint8Array;
  tXPriv: Uint8Array;
  epoch: number;
  entries: KeyEntry[];
  issuedAtMs: number;
  nonce?: Uint8Array;
}

export function sealPairWrap(args: SealPairWrapInput): PairWrap {
  if (args.cDeviceId.length !== 16 || args.tDeviceId.length !== 16)
    throw new PairingError('pairwrap: device ids must be 16 bytes');
  if (args.cXPub.length !== 32 || args.tXPriv.length !== 32)
    throw new PairingError('pairwrap: X25519 keys must be 32 bytes');
  if (!args.entries.some((e) => e.epoch === args.epoch))
    throw new PairingError('pairwrap: entries do not include epoch');
  const material = encodeKeyMaterial(args.entries);
  const shared = x25519SharedSecret(args.tXPriv, args.cXPub);
  const kWrap = deriveWrapKey(shared, args.groupId, args.epoch, args.cDeviceId);
  const aad = wrapAAD(args.groupId, args.epoch, args.cDeviceId, args.tDeviceId);
  const nonce = args.nonce ?? randomBytes(NONCE_SIZE);
  if (nonce.length !== NONCE_SIZE) throw new PairingError('pairwrap: nonce must be 24 bytes');
  const ct = xchacha20poly1305(kWrap, nonce, aad).encrypt(material);
  return {
    epoch: args.epoch,
    nonce: nonce.slice(),
    ct,
    keyEpochs: args.entries.map((e) => e.epoch),
    issuedAtMs: args.issuedAtMs,
  };
}

export function openPairWrap(
  w: PairWrap,
  groupId: Uint8Array,
  cDeviceId: Uint8Array,
  tDeviceId: Uint8Array,
  cXPriv: Uint8Array,
  tXPub: Uint8Array,
): KeyEntry[] {
  validatePairWrap(w);
  if (cXPriv.length !== 32 || tXPub.length !== 32) throw new PairingError('pairwrap: X25519 keys must be 32 bytes');
  const shared = x25519SharedSecret(cXPriv, tXPub);
  const kWrap = deriveWrapKey(shared, groupId, w.epoch, cDeviceId);
  const aad = wrapAAD(groupId, w.epoch, cDeviceId, tDeviceId);
  let material: Uint8Array;
  try {
    material = xchacha20poly1305(kWrap, w.nonce, aad).decrypt(w.ct);
  } catch {
    throw new PairingError('pairwrap: wrap_C decryption failed');
  }
  const entries = decodeKeyMaterial(material);
  if (entries.length !== w.keyEpochs.length)
    throw new PairingError('pairwrap: key_epochs count does not match key material');
  const listed = new Set(w.keyEpochs);
  for (const e of entries)
    if (!listed.has(e.epoch)) throw new PairingError('pairwrap: key material epoch is not listed');
  return entries;
}
