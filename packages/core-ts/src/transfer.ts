import {
  asBytes,
  asMap,
  decodeCbor,
  encodeCbor,
  getArray,
  getBool,
  getBytes,
  getInt,
  getText,
  getUint,
  type CborMap,
  type CborValue,
} from './cbor';
import { decodeManifest, computeManifestId, validateChunkRef, validateFileName, type ChunkRef } from './manifest';
import { CHUNK_MAX_SIZE } from './chunker';

export const TRANSFER_MAX_CHUNK = CHUNK_MAX_SIZE;
export const TRANSFER_TAG_SIZE = 16;

export enum CancelReason {
  Unknown = 0,
  ChecksumMismatch = 1,
  StorageFull = 2,
  Timeout = 3,
  Rejected = 4,
  Cancelled = 5,
}

export enum TransferMode {
  Drop = 0,
  Sync = 1,
  Backup = 2,
}

export class TransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransferError';
  }
}

export interface FileOffer {
  transferId: Uint8Array;
  name: string;
  size: number;
  mime?: string;
  manifestDigest: Uint8Array;
  chunkCount: number;
  chunks?: ChunkRef[];
  manifest?: Uint8Array;
  compress: number;
  mode: number;
  keepSeed: boolean;
  ttlMs: number;
  folderId?: Uint8Array;
  relPath?: string;
  baseHash?: Uint8Array;
  fileHash?: Uint8Array;
  vector?: Uint8Array;
  mtimeMs?: number;
  /** Item identity shared by every group's copy (field 19). */
  originId?: Uint8Array;
  /** Stable plaintext item content hash (field 20). */
  contentId?: Uint8Array;
  /** Random 32-byte per-item content key (field 21, inside the encrypted body). */
  fileKey?: Uint8Array;
}

export interface FileAccept {
  transferId: Uint8Array;
  accept: boolean;
  needManifest: boolean;
  have: Uint8Array[];
  reason?: string;
  concurrency: number;
}

export interface FileDone {
  transferId: Uint8Array;
  blobId: Uint8Array;
  size: number;
  chunkCount: number;
  ok: boolean;
  reason?: string;
}

export interface FileCancel {
  transferId: Uint8Array;
  reason: number;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function validateFileOffer(o: FileOffer): void {
  if (o.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  validateFileName(o.name);
  if (o.manifestDigest.length !== 32) throw new TransferError('transfer: manifest_digest must be 32 bytes');
  if (o.size === 0 && o.chunkCount !== 0) throw new TransferError('transfer: empty file has chunk_count');
  if (o.size > 0 && o.chunkCount === 0) throw new TransferError('transfer: non-empty file has chunk_count 0');
  if (o.chunks !== undefined) {
    if (o.chunks.length !== o.chunkCount) throw new TransferError('transfer: chunks does not match chunk_count');
    let offset = 0;
    for (const ref of o.chunks) {
      validateChunkRef(ref, o.compress);
      if (ref.offset !== offset) throw new TransferError('transfer: chunk offset is not contiguous');
      offset += ref.plainLen;
    }
    if (o.size > 0 && offset !== o.size) throw new TransferError('transfer: chunk sizes do not sum to size');
  }
  if (o.originId !== undefined && o.originId.length !== 16)
    throw new TransferError('transfer: origin_id must be 16 bytes');
  if (o.contentId !== undefined && o.contentId.length !== 32)
    throw new TransferError('transfer: content_id must be 32 bytes');
  if (o.fileKey !== undefined && o.fileKey.length !== 32)
    throw new TransferError('transfer: file_key must be 32 bytes');
  if (o.folderId !== undefined && o.folderId.length !== 16)
    throw new TransferError('transfer: folder_id must be 16 bytes');
  if (o.manifest !== undefined) {
    const m = decodeManifest(o.manifest);
    if (m.name !== o.name || m.size !== o.size || m.chunks.length !== o.chunkCount || m.compress !== o.compress) {
      throw new TransferError('transfer: manifest metadata does not match FileOffer');
    }
    if (!equalBytes(computeManifestId(m), o.manifestDigest))
      throw new TransferError('transfer: manifest_digest does not match inline manifest');
  }
}

function encodeChunkRef(ref: ChunkRef): CborMap {
  return new Map<number, CborValue>([
    [1, ref.offset],
    [2, ref.len],
    [3, ref.chunkId],
    [4, ref.plainLen],
    [5, ref.cid],
  ]);
}
function decodeChunkRef(value: CborValue): ChunkRef {
  const m = asMap(value);
  return {
    offset: getUint(m, 1),
    len: getUint(m, 2),
    chunkId: getBytes(m, 3),
    plainLen: getUint(m, 4),
    cid: getBytes(m, 5),
  };
}

export function encodeFileOffer(o: FileOffer): Uint8Array {
  validateFileOffer(o);
  const chunks = o.chunks === undefined ? null : o.chunks.map(encodeChunkRef);
  const manifest = o.manifest ?? null;
  const map: CborMap = new Map<number, CborValue>([
    [1, o.transferId],
    [2, o.name],
    [3, o.size],
    [4, o.mime ?? null],
    [5, o.manifestDigest],
    [6, o.chunkCount],
    [7, chunks],
    [8, manifest],
    [9, o.compress],
    [10, o.mode],
    [11, o.keepSeed],
    [12, o.ttlMs],
  ]);
  if (o.folderId !== undefined && o.folderId.length > 0) map.set(13, o.folderId);
  if (o.relPath !== undefined && o.relPath !== '') map.set(14, o.relPath);
  if (o.baseHash !== undefined && o.baseHash.length > 0) map.set(15, o.baseHash);
  if (o.fileHash !== undefined && o.fileHash.length > 0) map.set(16, o.fileHash);
  if (o.vector !== undefined && o.vector.length > 0) map.set(17, o.vector);
  if (o.mtimeMs !== undefined && o.mtimeMs !== 0) map.set(18, o.mtimeMs);
  if (o.originId !== undefined && o.originId.length > 0) map.set(19, o.originId);
  if (o.contentId !== undefined && o.contentId.length > 0) map.set(20, o.contentId);
  if (o.fileKey !== undefined && o.fileKey.length > 0) map.set(21, o.fileKey);
  return encodeCbor(map);
}

export function decodeFileOffer(data: Uint8Array): FileOffer {
  const m = asMap(decodeCbor(data));
  let chunks: ChunkRef[] | undefined;
  const rawChunks = m.get(7);
  if (rawChunks !== undefined && rawChunks !== null) {
    if (!Array.isArray(rawChunks)) throw new TransferError('transfer: chunks must be an array or null');
    chunks = rawChunks.map(decodeChunkRef);
  }
  let manifest: Uint8Array | undefined;
  const rawManifest = m.get(8);
  if (rawManifest !== undefined && rawManifest !== null) {
    if (!(rawManifest instanceof Uint8Array)) throw new TransferError('transfer: manifest must be bytes or null');
    manifest = rawManifest;
  }
  const rawMime = m.get(4);
  if (rawMime !== undefined && rawMime !== null && typeof rawMime !== 'string')
    throw new TransferError('transfer: mime must be text or null');
  const optionalBytes = (key: number): Uint8Array | undefined => {
    const v = m.get(key);
    if (v === undefined || v === null) return undefined;
    if (!(v instanceof Uint8Array)) throw new TransferError(`transfer: field ${key} must be bytes`);
    return v;
  };
  const rawRelPath = m.get(14);
  const rawMtime = m.get(18);
  const o: FileOffer = {
    transferId: getBytes(m, 1),
    name: getText(m, 2),
    size: getUint(m, 3),
    mime: typeof rawMime === 'string' ? rawMime : undefined,
    manifestDigest: getBytes(m, 5),
    chunkCount: getUint(m, 6),
    chunks,
    manifest,
    compress: getUint(m, 9),
    mode: getUint(m, 10),
    keepSeed: getBool(m, 11),
    ttlMs: getUint(m, 12),
    folderId: optionalBytes(13),
    baseHash: optionalBytes(15),
    fileHash: optionalBytes(16),
    vector: optionalBytes(17),
    originId: optionalBytes(19),
    contentId: optionalBytes(20),
    fileKey: optionalBytes(21),
    relPath: rawRelPath === undefined || rawRelPath === null ? undefined : getText(m, 14),
    mtimeMs: rawMtime === undefined || rawMtime === null ? undefined : getInt(m, 18),
  };
  validateFileOffer(o);
  return o;
}

export function validateFileAccept(a: FileAccept): void {
  if (a.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  for (const id of a.have) if (id.length !== 32) throw new TransferError('transfer: have entry must be 32 bytes');
  if (a.concurrency > 16) throw new TransferError('transfer: concurrency exceeds 16');
  if (!a.accept && a.reason === undefined) throw new TransferError('transfer: rejection has no reason');
}

export function encodeFileAccept(a: FileAccept): Uint8Array {
  validateFileAccept(a);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, a.transferId],
      [2, a.accept],
      [3, a.needManifest],
      [4, a.have],
      [5, a.reason ?? null],
      [6, a.concurrency],
    ]),
  );
}

export function decodeFileAccept(data: Uint8Array): FileAccept {
  const m = asMap(decodeCbor(data));
  const rawHave = getArray(m, 4).map(asBytes);
  const rawReason = m.get(5);
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string')
    throw new TransferError('transfer: reason must be text or null');
  const a: FileAccept = {
    transferId: getBytes(m, 1),
    accept: getBool(m, 2),
    needManifest: getBool(m, 3),
    have: rawHave,
    reason: typeof rawReason === 'string' ? rawReason : undefined,
    concurrency: getUint(m, 6),
  };
  validateFileAccept(a);
  return a;
}

export function validateFileDone(d: FileDone): void {
  if (d.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  if (d.blobId.length !== 32) throw new TransferError('transfer: blob_id must be 32 bytes');
  if (d.size === 0 && d.chunkCount !== 0) throw new TransferError('transfer: empty file has chunk_count');
  if (d.size > 0 && d.chunkCount === 0) throw new TransferError('transfer: non-empty file has chunk_count 0');
}

export function encodeFileDone(d: FileDone): Uint8Array {
  validateFileDone(d);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, d.transferId],
      [2, d.blobId],
      [3, d.size],
      [4, d.chunkCount],
      [5, d.ok],
      [6, d.reason ?? null],
    ]),
  );
}

export function decodeFileDone(data: Uint8Array): FileDone {
  const m = asMap(decodeCbor(data));
  const rawReason = m.get(6);
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string')
    throw new TransferError('transfer: reason must be text or null');
  const d: FileDone = {
    transferId: getBytes(m, 1),
    blobId: getBytes(m, 2),
    size: getUint(m, 3),
    chunkCount: getUint(m, 4),
    ok: getBool(m, 5),
    reason: typeof rawReason === 'string' ? rawReason : undefined,
  };
  validateFileDone(d);
  return d;
}

export function encodeFileCancel(c: FileCancel): Uint8Array {
  if (c.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  return encodeCbor(
    new Map<number, CborValue>([
      [1, c.transferId],
      [2, c.reason],
    ]),
  );
}

export function decodeFileCancel(data: Uint8Array): FileCancel {
  const m = asMap(decodeCbor(data));
  const c: FileCancel = { transferId: getBytes(m, 1), reason: getUint(m, 2) };
  if (c.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  return c;
}

export interface ChunkWant {
  chunkId: Uint8Array;
  index: number;
  offset: number;
  chunkLen: number;
}
export interface ChunkFetch {
  transferId: Uint8Array;
  want: ChunkWant[];
}
export interface ChunkFrame {
  transferId: Uint8Array;
  index: number;
  offset: number;
  chunkLen: number;
  chunk: Uint8Array;
}

export function validateChunkWant(w: ChunkWant): void {
  if (w.chunkId.length !== 32) throw new TransferError('transfer: chunk_id must be 32 bytes');
  if (w.chunkLen <= TRANSFER_TAG_SIZE || w.chunkLen > TRANSFER_MAX_CHUNK + TRANSFER_TAG_SIZE)
    throw new TransferError('transfer: chunk_len out of range');
}

export function encodeChunkFetch(f: ChunkFetch): Uint8Array {
  if (f.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  if (f.want.length > 256) throw new TransferError('transfer: ChunkFetch want exceeds 256');
  for (const w of f.want) validateChunkWant(w);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, f.transferId],
      [
        2,
        f.want.map(
          (w) =>
            new Map<number, CborValue>([
              [1, w.chunkId],
              [2, w.index],
              [3, w.offset],
              [4, w.chunkLen],
            ]),
        ),
      ],
    ]),
  );
}

export function decodeChunkFetch(data: Uint8Array): ChunkFetch {
  const m = asMap(decodeCbor(data));
  const want = getArray(m, 2).map((raw) => {
    const wm = asMap(raw);
    return { chunkId: getBytes(wm, 1), index: getUint(wm, 2), offset: getUint(wm, 3), chunkLen: getUint(wm, 4) };
  });
  const f: ChunkFetch = { transferId: getBytes(m, 1), want };
  if (f.transferId.length !== 16 || f.want.length > 256) throw new TransferError('transfer: invalid ChunkFetch');
  for (const w of f.want) validateChunkWant(w);
  return f;
}

export function validateChunkFrame(f: ChunkFrame): void {
  if (f.transferId.length !== 16) throw new TransferError('transfer: transfer_id must be 16 bytes');
  if (f.chunk.length !== f.chunkLen) throw new TransferError('transfer: chunk_len does not match chunk bytes');
  if (f.chunkLen <= TRANSFER_TAG_SIZE || f.chunkLen > TRANSFER_MAX_CHUNK + TRANSFER_TAG_SIZE)
    throw new TransferError('transfer: chunk_len out of range');
}

export function encodeChunkFrame(f: ChunkFrame): Uint8Array {
  validateChunkFrame(f);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, f.transferId],
      [2, f.index],
      [3, f.offset],
      [4, f.chunkLen],
      [5, f.chunk],
    ]),
  );
}

export function decodeChunkFrame(data: Uint8Array): ChunkFrame {
  const m = asMap(decodeCbor(data));
  const f: ChunkFrame = {
    transferId: getBytes(m, 1),
    index: getUint(m, 2),
    offset: getUint(m, 3),
    chunkLen: getUint(m, 4),
    chunk: getBytes(m, 5),
  };
  validateChunkFrame(f);
  return f;
}
