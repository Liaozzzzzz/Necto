import {
  asBytes,
  asMap,
  decodeCbor,
  encodeCbor,
  getBool,
  getBytes,
  getInt,
  getText,
  getUint,
  type CborMap,
  type CborValue,
} from './cbor';
import { blobId, contentId } from './ids';
import { openEnvelope, type Envelope } from './envelope';

export const CLIP_PUT_SCHEMA = 1;
export const INLINE_THRESHOLD = 256 << 10;
export const MAX_PREVIEW_RUNES = 200;

export const ClipKind = {
  Text: 0,
  HTML: 1,
  RTF: 2,
  ImagePNG: 3,
  FileList: 4,
  Binary: 5,
} as const;

export class ClipboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClipboardError';
  }
}

export interface PayloadRef {
  inline?: Uint8Array;
  blobId?: Uint8Array;
  len: number | bigint;
  mime?: string;
}

function getOptionalBytes(map: CborMap, key: number): Uint8Array | undefined {
  const value = map.get(key);
  if (value === undefined || value === null) return undefined;
  if (!(value instanceof Uint8Array)) throw new ClipboardError(`clipboard: field ${key} is not bytes`);
  return value;
}

function getOptionalText(map: CborMap, key: number): string | undefined {
  const value = map.get(key);
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ClipboardError(`clipboard: field ${key} is not text`);
  return value;
}

function getBigUint(map: CborMap, key: number): number | bigint {
  const v = map.get(key);
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'bigint' && v >= 0n) return v;
  throw new ClipboardError(`clipboard: field ${key} is not an unsigned integer`);
}

function validatePayload(p: PayloadRef): void {
  const hasInline = p.inline !== undefined;
  const hasBlob = p.blobId !== undefined;
  if (hasInline === hasBlob) throw new ClipboardError('clipboard: payload must have exactly one of inline or blob_id');
  const len = BigInt(p.len);
  if (hasInline) {
    if (len !== BigInt(p.inline!.length))
      throw new ClipboardError('clipboard: payload.len does not match inline length');
    if (len > BigInt(INLINE_THRESHOLD)) throw new ClipboardError('clipboard: inline payload exceeds 256 KiB');
  } else if (p.blobId!.length !== 32) {
    throw new ClipboardError('clipboard: blob_id must be 32 bytes');
  }
}

function payloadToMap(p: PayloadRef): CborMap {
  validatePayload(p);
  return new Map<number, CborValue>([
    [1, p.inline ?? null],
    [2, p.blobId ?? null],
    [3, p.len],
    [4, p.mime ?? null],
  ]);
}

function decodePayloadRefMap(map: CborMap): PayloadRef {
  const p: PayloadRef = {
    inline: getOptionalBytes(map, 1),
    blobId: getOptionalBytes(map, 2),
    len: getBigUint(map, 3),
    mime: getOptionalText(map, 4),
  };
  validatePayload(p);
  return p;
}

export interface ClipPut {
  eventId: Uint8Array;
  origin: Uint8Array;
  originId: Uint8Array;
  seq: number | bigint;
  createdAtMs: number;
  contentId: Uint8Array;
  kind: number;
  payload: PayloadRef;
  sensitive: boolean;
  degradedFrom?: number;
  preview?: string;
  mime?: string;
  blob?: PayloadRef;
  pinned: boolean;
  ttlMs: number | bigint;
  ts: number;
  schema: number;
}

export function validateClipPut(c: ClipPut): void {
  if (c.eventId.length !== 16) throw new ClipboardError('clipboard: event_id must be 16 bytes');
  if (c.origin.length !== 16) throw new ClipboardError('clipboard: origin must be 16 bytes');
  if (!c.originId || c.originId.length !== 16) throw new ClipboardError('clipboard: origin_id must be 16 bytes');
  if (c.contentId.length !== 32) throw new ClipboardError('clipboard: content_id must be 32 bytes');
  validatePayload(c.payload);
  if (c.blob) {
    if (c.kind !== ClipKind.FileList && c.payload.inline !== undefined) {
      throw new ClipboardError('clipboard: blob manifest is only valid when payload is a blob');
    }
    validatePayload(c.blob);
  }
  if (c.kind === ClipKind.FileList) {
    if (!c.blob || c.blob.inline === undefined) {
      throw new ClipboardError('clipboard: file-list requires an inline blob manifest');
    }
    if (c.payload.inline !== undefined) {
      throw new ClipboardError('clipboard: file-list payload must use blob_id, not inline');
    }
    let logicalMatch = false;
    try {
      const root = asMap(decodeCbor(c.blob.inline));
      const version = getUint(root, 1);
      const rawEntries = root.get(2);
      if (!Array.isArray(rawEntries)) throw new Error('entries');
      const entries = rawEntries.map((raw): CborValue => {
        const entry = asMap(raw as CborValue);
        return new Map<number, CborValue>([
          [1, getText(entry, 1)],
          [2, getUint(entry, 2)],
          [3, entry.get(3) ?? null],
          [4, getBytes(entry, 4)],
        ]);
      });
      const logical = contentId(
        ClipKind.FileList,
        encodeCbor(
          new Map<number, CborValue>([
            [1, version],
            [2, entries],
          ]),
        ),
      );
      logicalMatch = equalBytes(c.contentId, logical);
    } catch {
      // The legacy single-group manifest hash is still accepted below.
    }
    if (!logicalMatch && !equalBytes(c.contentId, blobId(c.blob.inline))) {
      throw new ClipboardError('clipboard: file-list content_id is not the logical list id or manifest BLAKE3');
    }
    if (
      !c.payload.blobId ||
      !equalBytes(c.payload.blobId, c.contentId) ||
      BigInt(c.payload.len) !== BigInt(c.blob.inline.length)
    ) {
      throw new ClipboardError('clipboard: file-list payload reference does not match blob manifest');
    }
  } else if (c.payload.inline === undefined) {
    if (!c.blob || c.blob.inline === undefined) {
      throw new ClipboardError('clipboard: blob payload requires an inline manifest');
    }
  }
  if (c.schema !== CLIP_PUT_SCHEMA) throw new ClipboardError('clipboard: unsupported ClipPut schema');
  if (c.ts !== c.createdAtMs) throw new ClipboardError('clipboard: ts must equal created_at_ms');
  if (c.preview !== undefined && [...c.preview].length > MAX_PREVIEW_RUNES) {
    throw new ClipboardError('clipboard: preview exceeds 200 characters');
  }
  if (c.kind !== ClipKind.FileList && c.payload.inline !== undefined) {
    const expected = contentId(c.kind, c.payload.inline);
    if (!equalBytes(expected, c.contentId))
      throw new ClipboardError('clipboard: content_id does not match inline payload');
  }
}

export function encodeClipPut(c: ClipPut): Uint8Array {
  validateClipPut(c);
  const map: CborMap = new Map<number, CborValue>([
    [1, c.eventId],
    [2, c.origin],
    [3, c.seq],
    [4, c.createdAtMs],
    [5, c.contentId],
    [6, c.kind],
    [7, payloadToMap(c.payload)],
    [8, c.sensitive],
    [9, c.degradedFrom ?? null],
    [10, c.preview ?? null],
    [11, c.mime ?? null],
    [12, c.blob ? payloadToMap(c.blob) : null],
    [13, c.pinned],
    [14, c.ttlMs],
    [15, c.ts],
    [16, c.schema],
    [17, c.originId],
  ]);
  return encodeCbor(map);
}

export function decodeClipPut(data: Uint8Array): ClipPut {
  const map = asMap(decodeCbor(data));
  const rawPayload = map.get(7);
  if (!(rawPayload instanceof Map)) throw new ClipboardError('clipboard: payload must be a map');
  const payload = decodePayloadRefMap(rawPayload as CborMap);
  let blob: PayloadRef | undefined;
  if (map.get(12) !== undefined && map.get(12) !== null) {
    const rawBlob = map.get(12);
    if (!(rawBlob instanceof Map)) throw new ClipboardError('clipboard: blob must be a map or null');
    blob = decodePayloadRefMap(rawBlob as CborMap);
  }
  const c: ClipPut = {
    eventId: getBytes(map, 1),
    origin: getBytes(map, 2),
    originId: getBytes(map, 17),
    seq: getBigUint(map, 3),
    createdAtMs: getInt(map, 4),
    contentId: getBytes(map, 5),
    kind: getUint(map, 6),
    payload,
    sensitive: getBool(map, 8),
    degradedFrom: map.get(9) === null || map.get(9) === undefined ? undefined : getUint(map, 9),
    preview: getOptionalText(map, 10),
    mime: getOptionalText(map, 11),
    blob,
    pinned: getBool(map, 13),
    ttlMs: getBigUint(map, 14),
    ts: getInt(map, 15),
    schema: getUint(map, 16),
  };
  validateClipPut(c);
  return c;
}

/** Open an Envelope carrying body_type ClipPut, verify its signature and decode the body. */
export function openClipPut(env: Envelope, groupKey: Uint8Array, senderPub: Uint8Array): ClipPut {
  if (env.bodyType !== 0x0010) throw new ClipboardError('clipboard: envelope body_type is not ClipPut');
  const opened = openEnvelope(env, groupKey, senderPub);
  return decodeClipPut(opened.msgBytes);
}

export const ClipAckResult = {
  Applied: 0,
  Skipped: 1,
  Failed: 2,
  /** Receiver stored a sensitive clip for manual confirmation, without applying it. */
  Stored: 3,
  /** Receiver deliberately refused the clip (permission/catch-up policy). */
  Rejected: 4,
} as const;

/** 0x0011 ClipAck: one device's application-level acknowledgement. */
export interface ClipAck {
  eventId: Uint8Array;
  origin: Uint8Array;
  originId?: Uint8Array;
  seq: number | bigint;
  result: number;
  reason?: string;
  appliedAtMs: number;
}

export function validateClipAck(a: ClipAck): void {
  if (a.eventId.length !== 16) throw new ClipboardError('clipboard: ack event_id must be 16 bytes');
  if (a.origin.length !== 16) throw new ClipboardError('clipboard: ack origin must be 16 bytes');
  if (
    a.result !== ClipAckResult.Applied &&
    a.result !== ClipAckResult.Skipped &&
    a.result !== ClipAckResult.Failed &&
    a.result !== ClipAckResult.Stored &&
    a.result !== ClipAckResult.Rejected
  ) {
    throw new ClipboardError('clipboard: unknown ClipAck result');
  }
  if (!Number.isSafeInteger(a.appliedAtMs)) throw new ClipboardError('clipboard: invalid applied_at_ms');
}

export function encodeClipAck(a: ClipAck): Uint8Array {
  validateClipAck(a);
  const map: CborMap = new Map<number, CborValue>([
    [1, a.eventId],
    [2, a.origin],
    [3, a.seq],
    [4, a.result],
    [5, a.reason ?? null],
    [6, a.appliedAtMs],
  ]);
  if (a.originId && a.originId.length > 0) map.set(7, a.originId);
  return encodeCbor(map);
}

export function decodeClipAck(data: Uint8Array): ClipAck {
  const map = asMap(decodeCbor(data));
  const a: ClipAck = {
    eventId: getBytes(map, 1),
    origin: getBytes(map, 2),
    seq: getBigUint(map, 3),
    result: getUint(map, 4),
    reason: getOptionalText(map, 5),
    appliedAtMs: getInt(map, 6),
    originId: getOptionalBytes(map, 7),
  };
  validateClipAck(a);
  return a;
}

export function openClipAck(env: Envelope, groupKey: Uint8Array, senderPub: Uint8Array): ClipAck {
  if (env.bodyType !== 0x0011) throw new ClipboardError('clipboard: envelope body_type is not ClipAck');
  const opened = openEnvelope(env, groupKey, senderPub);
  return decodeClipAck(opened.msgBytes);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export { asBytes, asMap };
