import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/hashes/utils.js';
import {
  asBytes,
  asMap,
  decodeCbor,
  encodeCbor,
  getBytes,
  getInt,
  getUint,
  type CborMap,
  type CborValue,
} from './cbor';
import { NONCE_SIZE, TAG_SIZE, deriveEnvKey } from './crypto';
import { deviceId } from './ids';
import { ed25519PublicFromSeed, signEd25519Seed, verifyEd25519 } from './identity';

export const ENVELOPE_VERSION = 1;
export const ENVELOPE_SIGNATURE_DOMAIN = 'necto/1/env';
const encoder = new TextEncoder();

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

export interface EnvelopeHeader {
  version?: number;
  groupId: Uint8Array;
  epoch: number;
  sender: Uint8Array;
  msgId: Uint8Array;
  sentAtMs: number;
  ttlMs: number | bigint;
  recipients: Uint8Array[];
  bodyType: number;
  /** Optional 16-byte clear grouping hint, outside AAD (admin queue folding only). */
  threadId?: Uint8Array;
  /**
   * Clear queued-delivery hint, outside AAD: the sender had no live path to
   * the recipient when this was created. Receivers use it for reconnect
   * catch-up policy instead of comparing two devices' wall clocks.
   */
  backlog?: boolean;
}

export interface Envelope extends EnvelopeHeader {
  version: number;
  nonce: Uint8Array;
  body: Uint8Array;
}

function validateHeader(h: EnvelopeHeader): void {
  if ((h.version ?? ENVELOPE_VERSION) !== ENVELOPE_VERSION) throw new EnvelopeError('envelope: unsupported version');
  if (h.groupId.length !== 16) throw new EnvelopeError('envelope: group_id must be 16 bytes');
  if (h.sender.length !== 16) throw new EnvelopeError('envelope: sender must be 16 bytes');
  if (h.msgId.length !== 16) throw new EnvelopeError('envelope: msg_id must be 16 bytes');
  if (!Number.isInteger(h.epoch) || h.epoch < 0 || h.epoch > 0xffffffff)
    throw new EnvelopeError('envelope: invalid epoch');
  if (h.bodyType === 0 || h.bodyType < 0 || h.bodyType > 0xffff) throw new EnvelopeError('envelope: invalid body_type');
  for (const r of h.recipients) {
    if (r.length !== 16) throw new EnvelopeError('envelope: recipient must be 16 bytes');
  }
  if (h.threadId !== undefined && h.threadId.length !== 16) {
    throw new EnvelopeError('envelope: thread_id must be 16 bytes');
  }
}

export function encodeHeader(h: EnvelopeHeader): Uint8Array {
  validateHeader(h);
  const map: CborMap = new Map<number, CborValue>([
    [1, h.version ?? ENVELOPE_VERSION],
    [2, h.groupId],
    [3, h.epoch],
    [4, h.sender],
    [5, h.msgId],
    [6, h.sentAtMs],
    [7, h.ttlMs],
    [8, h.recipients],
    [9, h.bodyType],
  ]);
  return encodeCbor(map);
}

export function signatureInput(aad: Uint8Array, nonce: Uint8Array, msgCbor: Uint8Array): Uint8Array {
  const out = new Uint8Array(
    encoder.encode(ENVELOPE_SIGNATURE_DOMAIN).length + aad.length + nonce.length + msgCbor.length,
  );
  let offset = 0;
  const domain = encoder.encode(ENVELOPE_SIGNATURE_DOMAIN);
  out.set(domain, offset);
  offset += domain.length;
  out.set(aad, offset);
  offset += aad.length;
  out.set(nonce, offset);
  offset += nonce.length;
  out.set(msgCbor, offset);
  return out;
}

export function encodeEnvelope(env: Envelope): Uint8Array {
  validateHeader(env);
  validateEnvelope(env);
  const map: CborMap = new Map<number, CborValue>([
    [1, env.version],
    [2, env.groupId],
    [3, env.epoch],
    [4, env.sender],
    [5, env.msgId],
    [6, env.sentAtMs],
    [7, env.ttlMs],
    [8, env.recipients],
    [9, env.bodyType],
    [10, env.nonce],
    [11, env.body],
  ]);
  if (env.threadId !== undefined && env.threadId.length > 0) map.set(12, env.threadId);
  if (env.backlog === true) map.set(13, true);
  return encodeCbor(map);
}

function validateEnvelope(e: Envelope): void {
  if (e.version !== ENVELOPE_VERSION) throw new EnvelopeError('envelope: unsupported version');
  if (e.nonce.length !== NONCE_SIZE) throw new EnvelopeError('envelope: nonce must be 24 bytes');
  if (e.body.length < TAG_SIZE) throw new EnvelopeError('envelope: body is shorter than 16 bytes');
}

export function decodeEnvelope(data: Uint8Array): Envelope {
  const map = asMap(decodeCbor(data));
  const version = getUint(map, 1);
  if (version !== ENVELOPE_VERSION) throw new EnvelopeError('envelope: unsupported version');
  const rawRecipients = map.get(8);
  if (!Array.isArray(rawRecipients)) throw new EnvelopeError('envelope: recipients must be an array');
  const recipients = rawRecipients.map((r) => asBytes(r));
  const rawThread = map.get(12);
  const threadId = rawThread === undefined || rawThread === null ? undefined : asBytes(rawThread);
  const backlog = map.get(13) === true;
  const env: Envelope = {
    version,
    groupId: getBytes(map, 2),
    epoch: getUint(map, 3),
    sender: getBytes(map, 4),
    msgId: getBytes(map, 5),
    sentAtMs: getInt(map, 6),
    ttlMs: typeof map.get(7) === 'bigint' ? (map.get(7) as bigint) : getUint(map, 7),
    recipients,
    bodyType: getUint(map, 9),
    nonce: getBytes(map, 10),
    body: getBytes(map, 11),
    ...(threadId === undefined ? {} : { threadId }),
    ...(backlog ? { backlog: true } : {}),
  };
  validateHeader(env);
  validateEnvelope(env);
  return env;
}

function canonicalMsg(msgCbor: Uint8Array): CborMap {
  const decoded = decodeCbor(msgCbor);
  const map = asMap(decoded);
  const again = encodeCbor(decoded);
  if (again.length !== msgCbor.length) throw new EnvelopeError('envelope: msg is not canonical CBOR');
  for (let i = 0; i < again.length; i++)
    if (again[i] !== msgCbor[i]) throw new EnvelopeError('envelope: msg is not canonical CBOR');
  return map;
}

export function sealEnvelopeCBOR(
  header: EnvelopeHeader,
  groupKey: Uint8Array,
  senderSeed: Uint8Array,
  msgCbor: Uint8Array,
  nonce: Uint8Array = randomBytes(NONCE_SIZE),
): Envelope {
  validateHeader(header);
  if (nonce.length !== NONCE_SIZE) throw new EnvelopeError('envelope: nonce must be 24 bytes');
  if (groupKey.length !== 32) throw new EnvelopeError('envelope: group key must be 32 bytes');
  const msg = canonicalMsg(msgCbor);
  const senderPub = ed25519PublicFromSeed(senderSeed);
  if (!equalBytes(deviceId(senderPub), header.sender))
    throw new EnvelopeError('envelope: sender does not match identity key');
  const aad = encodeHeader(header);
  const sig = signEd25519Seed(senderSeed, signatureInput(aad, nonce, msgCbor));
  const bodyPlain = encodeCbor(
    new Map<number, CborValue>([
      [1, sig],
      [2, msg],
    ]),
  );
  const envKey = deriveEnvKey(groupKey);
  const body = xchacha20poly1305(envKey, nonce, aad).encrypt(bodyPlain);
  return { ...header, version: header.version ?? ENVELOPE_VERSION, nonce, body };
}

export function sealEnvelope(
  header: EnvelopeHeader,
  groupKey: Uint8Array,
  senderSeed: Uint8Array,
  msg: CborMap,
  nonce: Uint8Array = randomBytes(NONCE_SIZE),
): Envelope {
  return sealEnvelopeCBOR(header, groupKey, senderSeed, encodeCbor(msg), nonce);
}

export interface OpenedEnvelope {
  sig: Uint8Array;
  msg: CborMap;
  msgBytes: Uint8Array;
}

export function openEnvelope(e: Envelope, groupKey: Uint8Array, senderPub: Uint8Array): OpenedEnvelope {
  validateEnvelope(e);
  if (e.sender.length !== 16) throw new EnvelopeError('envelope: sender must be 16 bytes');
  if (senderPub.length !== 32) throw new EnvelopeError('envelope: sender public key must be 32 bytes');
  if (!equalBytes(deviceId(senderPub), e.sender))
    throw new EnvelopeError('envelope: sender does not match identity key');
  const aad = encodeHeader(e);
  const envKey = deriveEnvKey(groupKey);
  let plain: Uint8Array;
  try {
    plain = xchacha20poly1305(envKey, e.nonce, aad).decrypt(e.body);
  } catch (err) {
    throw new EnvelopeError(`envelope: open body failed: ${String(err)}`);
  }
  const wrapper = asMap(decodeCbor(plain));
  const sig = getBytes(wrapper, 1);
  const rawMsg = wrapper.get(2);
  if (!(rawMsg instanceof Map)) throw new EnvelopeError('envelope: body wrapper msg is not a map');
  const msg = rawMsg as CborMap;
  const msgBytes = encodeCbor(msg);
  if (!verifyEd25519(senderPub, signatureInput(aad, e.nonce, msgBytes), sig)) {
    throw new EnvelopeError('envelope: bad signature');
  }
  return { sig, msg, msgBytes };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
