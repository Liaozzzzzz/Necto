import { blake3 } from '@noble/hashes/blake3.js';
import { blake3Parts } from './ids';
import { asMap, decodeCbor, encodeCbor, getBool, getBytes, getUint, type CborValue } from './cbor';
import { signEd25519, verifyEd25519, type DeviceIdentity } from './identity';
import { sas as computeSAS } from './crypto';

export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingError';
  }
}

export interface PairHello {
  joinToken: Uint8Array;
  deviceId: Uint8Array;
  idPub: Uint8Array;
  xPub: Uint8Array;
  nonce: Uint8Array;
  /** Optional display metadata (CBOR fields 6/7); advisory, not in transcript. */
  name?: string;
  platform?: number;
}

export interface PairAccept {
  idPub: Uint8Array;
  xPub: Uint8Array;
  nonce: Uint8Array;
  confirm: Uint8Array;
  wrapC: Uint8Array;
  /** Optional display metadata (CBOR fields 6/7); advisory, not in transcript. */
  name?: string;
  platform?: number;
}

export interface PairConfirm {
  confirm: Uint8Array;
  ack: boolean;
}

export enum PairRejectReason {
  Canceled = 1,
  InvitationUsed = 2,
  InvitationExpired = 3,
}

export interface PairReject {
  candidateDeviceId: Uint8Array;
  inviterDeviceId: Uint8Array;
  reason: PairRejectReason;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function validatePairHello(p: PairHello): void {
  if (p.joinToken.length !== 32) throw new PairingError('pairing: join_token must be 32 bytes');
  if (p.deviceId.length !== 16 || p.idPub.length !== 32)
    throw new PairingError('pairing: invalid PairHello device keys');
  if (p.xPub.length !== 32 || p.nonce.length !== 32)
    throw new PairingError('pairing: PairHello x_pub/nonce must be 32 bytes');
  if (!equalBytes(blake3Parts(new TextEncoder().encode('necto/1/device'), p.idPub).slice(0, 16), p.deviceId)) {
    throw new PairingError('pairing: device_id does not derive from id_pub');
  }
}

export function validatePairAccept(p: PairAccept): void {
  if (p.idPub.length !== 32 || p.xPub.length !== 32)
    throw new PairingError('pairing: PairAccept keys must be 32 bytes');
  if (p.nonce.length !== 32) throw new PairingError('pairing: PairAccept nonce must be 32 bytes');
  if (p.confirm.length !== 64) throw new PairingError('pairing: PairAccept confirm must be 64 bytes');
  if (p.wrapC.length === 0) throw new PairingError('pairing: PairAccept wrap_C is empty');
}

export function validatePairConfirm(p: PairConfirm): void {
  if (p.confirm.length !== 64) throw new PairingError('pairing: PairConfirm confirm must be 64 bytes');
  if (!p.ack) throw new PairingError('pairing: PairConfirm ack is false');
}

export function encodePairHello(p: PairHello): Uint8Array {
  validatePairHello(p);
  const fields = new Map<number, CborValue>([
    [1, p.joinToken],
    [2, p.deviceId],
    [3, p.idPub],
    [4, p.xPub],
    [5, p.nonce],
  ]);
  if (p.name) fields.set(6, p.name);
  if (p.platform !== undefined && (p.platform !== 0 || Boolean(p.name))) fields.set(7, p.platform);
  return encodeCbor(fields);
}
export function decodePairHello(data: Uint8Array): PairHello {
  const m = asMap(decodeCbor(data));
  const p: PairHello = {
    joinToken: getBytes(m, 1),
    deviceId: getBytes(m, 2),
    idPub: getBytes(m, 3),
    xPub: getBytes(m, 4),
    nonce: getBytes(m, 5),
  };
  const name = m.get(6);
  if (typeof name === 'string') p.name = name;
  const platform = m.get(7);
  if (typeof platform === 'number') p.platform = platform;
  validatePairHello(p);
  return p;
}

export function encodePairAccept(p: PairAccept): Uint8Array {
  validatePairAccept(p);
  const fields = new Map<number, CborValue>([
    [1, p.idPub],
    [2, p.xPub],
    [3, p.nonce],
    [4, p.confirm],
    [5, p.wrapC],
  ]);
  if (p.name) fields.set(6, p.name);
  if (p.platform !== undefined && (p.platform !== 0 || Boolean(p.name))) fields.set(7, p.platform);
  return encodeCbor(fields);
}
export function decodePairAccept(data: Uint8Array): PairAccept {
  const m = asMap(decodeCbor(data));
  const p: PairAccept = {
    idPub: getBytes(m, 1),
    xPub: getBytes(m, 2),
    nonce: getBytes(m, 3),
    confirm: getBytes(m, 4),
    wrapC: getBytes(m, 5),
  };
  const name = m.get(6);
  if (typeof name === 'string') p.name = name;
  const platform = m.get(7);
  if (typeof platform === 'number') p.platform = platform;
  validatePairAccept(p);
  return p;
}

export function encodePairConfirm(p: PairConfirm): Uint8Array {
  validatePairConfirm(p);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, p.confirm],
      [2, p.ack],
    ]),
  );
}
export function decodePairConfirm(data: Uint8Array): PairConfirm {
  const m = asMap(decodeCbor(data));
  const p: PairConfirm = { confirm: getBytes(m, 1), ack: getBool(m, 2) };
  validatePairConfirm(p);
  return p;
}

function validatePairReject(p: PairReject): void {
  if (p.candidateDeviceId.length !== 16 || p.inviterDeviceId.length !== 16) {
    throw new PairingError('pairing: PairReject device ids must be 16 bytes');
  }
  if (
    !Number.isInteger(p.reason) ||
    (p.reason !== PairRejectReason.Canceled &&
      p.reason !== PairRejectReason.InvitationUsed &&
      p.reason !== PairRejectReason.InvitationExpired)
  ) {
    throw new PairingError('pairing: invalid PairReject reason');
  }
}

export function encodePairReject(p: PairReject): Uint8Array {
  validatePairReject(p);
  return encodeCbor(
    new Map<number, any>([
      [1, p.candidateDeviceId],
      [2, p.inviterDeviceId],
      [3, p.reason],
    ]),
  );
}

export function decodePairReject(data: Uint8Array): PairReject {
  const m = asMap(decodeCbor(data));
  const p: PairReject = {
    candidateDeviceId: getBytes(m, 1),
    inviterDeviceId: getBytes(m, 2),
    reason: getUint(m, 3) as PairRejectReason,
  };
  validatePairReject(p);
  return p;
}

export function joinTokenHash(token: Uint8Array): Uint8Array {
  return blake3(token);
}

export interface PairingTranscriptInput {
  groupId: Uint8Array;
  cDeviceId: Uint8Array;
  cIdPub: Uint8Array;
  cXPub: Uint8Array;
  tDeviceId: Uint8Array;
  tIdPub: Uint8Array;
  tXPub: Uint8Array;
  nonceC: Uint8Array;
  nonceS: Uint8Array;
  joinTokenHash: Uint8Array;
}

export function validatePairingTranscriptInput(inp: PairingTranscriptInput): void {
  const checks: [string, Uint8Array, number][] = [
    ['group_id', inp.groupId, 16],
    ['C.device_id', inp.cDeviceId, 16],
    ['C.id_pub', inp.cIdPub, 32],
    ['C.x_pub', inp.cXPub, 32],
    ['T.device_id', inp.tDeviceId, 16],
    ['T.id_pub', inp.tIdPub, 32],
    ['T.x_pub', inp.tXPub, 32],
    ['nonce_c', inp.nonceC, 32],
    ['nonce_s', inp.nonceS, 32],
    ['join_token_hash', inp.joinTokenHash, 32],
  ];
  for (const [name, bytes, want] of checks)
    if (bytes.length !== want) throw new PairingError(`pairing: ${name} must be ${want} bytes`);
  if (!equalBytes(blake3Parts(new TextEncoder().encode('necto/1/device'), inp.cIdPub).slice(0, 16), inp.cDeviceId)) {
    throw new PairingError('pairing: C.device_id does not derive from C.id_pub');
  }
  if (!equalBytes(blake3Parts(new TextEncoder().encode('necto/1/device'), inp.tIdPub).slice(0, 16), inp.tDeviceId)) {
    throw new PairingError('pairing: T.device_id does not derive from T.id_pub');
  }
}

export function pairingTranscript(inp: PairingTranscriptInput): Uint8Array {
  validatePairingTranscriptInput(inp);
  return blake3Parts(
    new TextEncoder().encode('necto/1/pair'),
    inp.groupId,
    inp.cDeviceId,
    inp.cIdPub,
    inp.cXPub,
    inp.tDeviceId,
    inp.tIdPub,
    inp.tXPub,
    inp.nonceC,
    inp.nonceS,
    inp.joinTokenHash,
  );
}

export function pairingSAS(transcript: Uint8Array): string {
  return computeSAS(transcript);
}

export function confirmTranscript(identity: DeviceIdentity, transcript: Uint8Array): Uint8Array {
  return signEd25519(identity, transcript);
}

export function verifyPairConfirm(pub: Uint8Array, transcript: Uint8Array, sig: Uint8Array): boolean {
  return verifyEd25519(pub, transcript, sig);
}

/** Type numbers for the three pairing Controls (protocol.md §7.10). */
export const PairingControlTypes = {
  PairHello: 0x0005,
  PairAccept: 0x0006,
  PairConfirm: 0x0007,
} as const;
