import { asMap, decodeCbor, encodeCbor, getArray, getBytes, getInt, getText, getUint, type CborValue } from './cbor';
import { manifestId as hashManifest } from './ids';
import { CHUNK_MAX_SIZE } from './chunker';

export const MANIFEST_VERSION = 1;
export const CHUNKER_FASTCDC = 0;
export const CHUNKER_WHOLE_FILE = 1;
export const COMPRESS_NONE = 0;
export const COMPRESS_ZSTD = 1;

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

export interface ChunkRef {
  offset: number;
  len: number;
  chunkId: Uint8Array;
  plainLen: number;
  cid: Uint8Array;
}

export interface Manifest {
  version: number;
  name: string;
  size: number;
  chunker: number;
  epoch: number;
  chunks: ChunkRef[];
  mime?: string;
  createdAtMs: number;
  compress: number;
}

const WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export function validateFileName(name: string): void {
  if (!name) throw new ManifestError('manifest: empty file name');
  if (name === '.' || name === '..') throw new ManifestError('manifest: invalid file name');
  if (/[\/\\\0]/.test(name)) throw new ManifestError('manifest: file name contains a path separator or NUL');
  if (name.endsWith(' ') || name.endsWith('.')) throw new ManifestError('manifest: file name ends with a space or dot');
  const dot = name.indexOf('.');
  const base = dot >= 0 ? name.slice(0, dot) : name;
  if (WINDOWS_RESERVED.has(base.toUpperCase())) throw new ManifestError('manifest: Windows reserved file name');
}

export function validateChunkRef(ref: ChunkRef, compress: number): void {
  if (ref.chunkId.length !== 32) throw new ManifestError('manifest: chunk_id must be 32 bytes');
  if (ref.cid.length !== 32) throw new ManifestError('manifest: cid must be 32 bytes');
  if (!Number.isInteger(ref.plainLen) || ref.plainLen <= 0 || ref.plainLen > CHUNK_MAX_SIZE) {
    throw new ManifestError('manifest: plain_len out of range');
  }
  if (!Number.isInteger(ref.len) || ref.len <= 0 || ref.len > CHUNK_MAX_SIZE)
    throw new ManifestError('manifest: len out of range');
  if (compress === COMPRESS_NONE && ref.len !== ref.plainLen)
    throw new ManifestError('manifest: compress=none requires len == plain_len');
}

export function validateManifest(m: Manifest): void {
  if (m.version !== MANIFEST_VERSION) throw new ManifestError('manifest: unsupported version');
  validateFileName(m.name);
  if (m.chunker !== CHUNKER_FASTCDC && m.chunker !== CHUNKER_WHOLE_FILE)
    throw new ManifestError('manifest: unknown chunker');
  if (m.compress !== COMPRESS_NONE && m.compress !== COMPRESS_ZSTD)
    throw new ManifestError('manifest: unknown compress');
  if (m.chunker === CHUNKER_WHOLE_FILE && m.chunks.length > 1)
    throw new ManifestError('manifest: whole-file chunker has multiple chunks');
  if (m.size === 0 && m.chunks.length !== 0) throw new ManifestError('manifest: empty file has chunks');
  if (m.size > 0 && m.chunks.length === 0) throw new ManifestError('manifest: non-empty file has no chunks');
  let offset = 0;
  for (const ref of m.chunks) {
    validateChunkRef(ref, m.compress);
    if (ref.offset !== offset) throw new ManifestError(`manifest: chunk offset ${ref.offset}, want ${offset}`);
    offset += ref.plainLen;
  }
  if (offset !== m.size) throw new ManifestError('manifest: chunk lengths do not sum to size');
}

function encodeChunkRef(ref: ChunkRef): Map<number, CborValue> {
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

export function encodeManifest(m: Manifest): Uint8Array {
  validateManifest(m);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, m.version],
      [2, m.name],
      [3, m.size],
      [4, m.chunker],
      [5, m.epoch],
      [6, m.chunks.map(encodeChunkRef)],
      [7, m.mime ?? null],
      [8, m.createdAtMs],
      [9, m.compress],
    ]),
  );
}

export function decodeManifest(data: Uint8Array): Manifest {
  const m = asMap(decodeCbor(data));
  const chunks = getArray(m, 6).map(decodeChunkRef);
  const rawMime = m.get(7);
  if (rawMime !== undefined && rawMime !== null && typeof rawMime !== 'string')
    throw new ManifestError('manifest: mime must be text or null');
  const manifest: Manifest = {
    version: getUint(m, 1),
    name: getText(m, 2),
    size: getUint(m, 3),
    chunker: getUint(m, 4),
    epoch: getUint(m, 5),
    chunks,
    mime: typeof rawMime === 'string' ? rawMime : undefined,
    createdAtMs: getInt(m, 8),
    compress: getUint(m, 9),
  };
  validateManifest(manifest);
  return manifest;
}

export function computeManifestId(m: Manifest): Uint8Array {
  return hashManifest(encodeManifest(m));
}
