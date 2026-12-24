import { asBytes, asMap, decodeCbor, encodeCbor, getBytes, getUint, type CborMap, type CborValue } from "./cbor";
import { FRAME_MAX_PAYLOAD, type Frame } from "./frame";
import { NONCE_SIZE, TAG_SIZE } from "./crypto";

export enum SealedKind {
  Envelope = 1,
  Control = 2,
  KeyGrant = 3,
}

export const MAX_MESSAGE_PAYLOAD = FRAME_MAX_PAYLOAD - NONCE_SIZE - TAG_SIZE - 16;

export interface SealedMessage {
  kind: number;
  payload: Uint8Array;
}

export function encodeSealedMessage(message: SealedMessage): Uint8Array {
  if (!Number.isInteger(message.kind) || message.kind < 1 || message.kind > 255) {
    throw new Error("frame: invalid sealed message kind");
  }
  if (message.payload.length > MAX_MESSAGE_PAYLOAD) throw new Error("frame: message payload is too large");
  const body: CborMap = new Map<number, CborValue>([
    [1, message.kind],
    [2, message.payload],
  ]);
  return encodeCbor(body);
}

export function decodeSealedMessage(data: Uint8Array): SealedMessage {
  const body = asMap(decodeCbor(data));
  const kind = getUint(body, 1);
  const payload = getBytes(body, 2);
  if (kind < 1 || kind > 255) throw new Error("frame: invalid sealed message kind");
  if (payload.length > MAX_MESSAGE_PAYLOAD) throw new Error("frame: message payload is too large");
  return { kind, payload };
}

export interface Control {
  type: number;
  msg: CborMap;
}

export function encodeControl(control: Control): Uint8Array {
  if (!Number.isInteger(control.type) || control.type <= 0 || control.type > 0xffff) {
    throw new Error("frame: invalid control type");
  }
  if (!(control.msg instanceof Map)) throw new Error("frame: control msg must be a CBOR map");
  const body: CborMap = new Map<number, CborValue>([
    [1, control.type],
    [2, control.msg],
  ]);
  return encodeCbor(body);
}

export function decodeControl(data: Uint8Array): Control {
  const body = asMap(decodeCbor(data));
  const type = getUint(body, 1);
  if (type <= 0 || type > 0xffff) throw new Error("frame: invalid control type");
  const raw = body.get(2);
  if (!(raw instanceof Map)) throw new Error("frame: control msg is not a map");
  return { type, msg: raw as CborMap };
}

/** Apply a SEALED message wrapper to a Frame payload (after session open). */
export function parseSealedMessage(frame: Frame, open: (frame: Frame) => Uint8Array): SealedMessage {
  const plain = open(frame);
  return decodeSealedMessage(plain);
}

export const MessageTypes = {
  PairHello: 0x0005,
  PairAccept: 0x0006,
  PairConfirm: 0x0007,
  PairReject: 0x0008,
  Bye: 0x0009,
  PairRequest: 0x000a,
  PairOffer: 0x000b,
  ClipPut: 0x0010,
  ClipAck: 0x0011,
  ClipFetch: 0x0012,
  ClipFetchResult: 0x0013,
  ChunkFetch: 0x0014,
  EnvelopeAck: 0x001a,
  EnvelopeReject: 0x001b,
  FileOffer: 0x0020,
  FileAccept: 0x0021,
  FileDone: 0x0023,
  FileCancel: 0x0024,
  DevList: 0x0030,
  Ping: 0x0031,
  Pong: 0x0032,
  DeliveredAck: 0x0034,
  Error: 0x0040,
  KeyGrant: 0x0050,
  KeyRotate: 0x0051,
  Revoke: 0x0052,
  KeyAck: 0x0053,
  MemberAdmit: 0x0054,
  MemberProfile: 0x0055,
  ClipPin: 0x0060,
  ClipDelete: 0x0061,
  ItemState: 0x0062,
  NotifyPut: 0x0080,
  NotifyReply: 0x0081,
  PeerPolicy: 0x00a0,
} as const;

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export { asBytes };
