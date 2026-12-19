import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { randomBytes } from "@noble/ciphers/utils.js";
import { NONCE_SIZE, TAG_SIZE } from "./crypto";

export const FRAME_MAGIC = "NCTO";
export const FRAME_VERSION = 1;
export const FRAME_HEADER_SIZE = 13;
export const FRAME_MAX_PAYLOAD = 1 << 20;
export const FLAG_MORE = 1 << 0;
export const FLAG_ACK_REQ = 1 << 1;
const ALLOWED_FLAGS = FLAG_ACK_REQ;
export const DIRECTION_C2S = 0x00;
export const DIRECTION_S2C = 0x01;

export enum FrameType {
  Handshake = 0x0001,
  Sealed = 0x0002,
  BlobChunk = 0x0003,
  RelayOpen = 0x0004,
  RelayOpened = 0x0005,
  Ping = 0x0006,
  Pong = 0x0007,
  Close = 0x0008,
  Error = 0x0009,
  /** One complete necto frame wrapped for a NAS relay channel. */
  RelayData = 0x000a,
}

export interface Frame {
  type: number;
  flags: number;
  payload: Uint8Array;
}

export function isKnownFrameType(type: number): boolean {
  return (type >= FrameType.Handshake && type <= FrameType.Error) || type === FrameType.RelayData;
}

function validateFlags(flags: number): void {
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff) throw new Error("frame: invalid flags");
  if ((flags & ~ALLOWED_FLAGS) !== 0) throw new Error("frame: reserved flags set");
}

export function encodeFrame(frame: Frame): Uint8Array {
  validateFlags(frame.flags);
  if (!Number.isInteger(frame.type) || frame.type < 0 || frame.type > 0xffff) throw new Error("frame: invalid type");
  if (frame.payload.length > FRAME_MAX_PAYLOAD) throw new Error("frame: payload exceeds 1 MiB");
  const out = new Uint8Array(FRAME_HEADER_SIZE + frame.payload.length);
  out.set(new TextEncoder().encode(FRAME_MAGIC), 0);
  out[4] = FRAME_VERSION;
  const view = new DataView(out.buffer);
  view.setUint16(5, frame.type, false);
  view.setUint16(7, frame.flags, false);
  view.setUint32(9, frame.payload.length, false);
  out.set(frame.payload, FRAME_HEADER_SIZE);
  return out;
}

export function decodeFrame(data: Uint8Array): Frame {
  if (data.length < FRAME_HEADER_SIZE) throw new Error("frame: truncated");
  if (new TextDecoder().decode(data.slice(0, 4)) !== FRAME_MAGIC) throw new Error("frame: bad magic");
  if (data[4] !== FRAME_VERSION) throw new Error("frame: unsupported version");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = view.getUint16(5, false);
  const flags = view.getUint16(7, false);
  const payloadLen = view.getUint32(9, false);
  validateFlags(flags);
  if (payloadLen > FRAME_MAX_PAYLOAD) throw new Error("frame: payload exceeds 1 MiB");
  if (data.length !== FRAME_HEADER_SIZE + payloadLen) throw new Error("frame: payload length mismatch");
  return { type, flags, payload: data.slice(FRAME_HEADER_SIZE) };
}

/** SealPayload: nonce || ciphertext || tag, AAD=frame header || direction. */
export function sealPayload(
  key: Uint8Array,
  type: number,
  flags: number,
  plaintext: Uint8Array,
  direction: number,
  nonce: Uint8Array = randomBytes(NONCE_SIZE),
): { frame: Frame; nonce: Uint8Array; payload: Uint8Array } {
  validateFlags(flags);
  if (direction !== DIRECTION_C2S && direction !== DIRECTION_S2C) throw new Error("frame: invalid direction tag");
  if (nonce.length !== NONCE_SIZE) throw new Error("frame: nonce must be 24 bytes");
  const payloadLen = NONCE_SIZE + plaintext.length + TAG_SIZE;
  if (payloadLen > FRAME_MAX_PAYLOAD) throw new Error("frame: sealed payload exceeds 1 MiB");
  const header = new Uint8Array(FRAME_HEADER_SIZE);
  header.set(new TextEncoder().encode(FRAME_MAGIC), 0);
  header[4] = FRAME_VERSION;
  const hv = new DataView(header.buffer);
  hv.setUint16(5, type, false);
  hv.setUint16(7, flags, false);
  hv.setUint32(9, payloadLen, false);
  const aad = new Uint8Array(FRAME_HEADER_SIZE + 1);
  aad.set(header, 0);
  aad[FRAME_HEADER_SIZE] = direction;
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  const payload = new Uint8Array(payloadLen);
  payload.set(nonce, 0);
  payload.set(ciphertext, NONCE_SIZE);
  return { frame: { type, flags, payload }, nonce, payload };
}

export function openPayload(key: Uint8Array, frame: Frame, direction: number): Uint8Array {
  if (direction !== DIRECTION_C2S && direction !== DIRECTION_S2C) throw new Error("frame: invalid direction tag");
  if (frame.payload.length < NONCE_SIZE + TAG_SIZE) throw new Error("frame: invalid sealed payload");
  if (frame.payload.length > FRAME_MAX_PAYLOAD) throw new Error("frame: payload exceeds 1 MiB");
  const header = new Uint8Array(FRAME_HEADER_SIZE);
  header.set(new TextEncoder().encode(FRAME_MAGIC), 0);
  header[4] = FRAME_VERSION;
  const hv = new DataView(header.buffer);
  hv.setUint16(5, frame.type, false);
  hv.setUint16(7, frame.flags, false);
  hv.setUint32(9, frame.payload.length, false);
  const aad = new Uint8Array(FRAME_HEADER_SIZE + 1);
  aad.set(header, 0);
  aad[FRAME_HEADER_SIZE] = direction;
  const nonce = frame.payload.slice(0, NONCE_SIZE);
  const ciphertext = frame.payload.slice(NONCE_SIZE);
  return xchacha20poly1305(key, nonce, aad).decrypt(ciphertext);
}
