import { asMap, decodeCbor, encodeCbor, getBytes, getText, getUint, type CborValue } from './cbor';
import { blobId } from './ids';
import { decodeManifest, validateFileName } from './manifest';
import { INLINE_THRESHOLD } from './clipboard';

export const FILE_LIST_VERSION = 1;

export class FileListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileListError';
  }
}

export interface FileListEntry {
  name: string;
  size: number;
  mime?: string;
  blobId: Uint8Array;
  transferId: Uint8Array;
  manifestBytes: Uint8Array;
}

export interface FileList {
  version: number;
  entries: FileListEntry[];
}

function optionalText(value: CborValue | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new FileListError('filelist: mime is not text');
  return value;
}

export function validateFileList(list: FileList): void {
  if (list.version !== FILE_LIST_VERSION) throw new FileListError('filelist: unsupported version');
  if (!Array.isArray(list.entries) || list.entries.length === 0 || list.entries.length > 4096) {
    throw new FileListError('filelist: entries must be a non-empty bounded array');
  }
  for (const entry of list.entries) {
    validateFileName(entry.name);
    if (entry.blobId.length !== 32) throw new FileListError('filelist: blob_id must be 32 bytes');
    if (entry.transferId.length !== 16) throw new FileListError('filelist: transfer_id must be 16 bytes');
    const manifest = decodeManifest(entry.manifestBytes);
    if (manifest.name !== entry.name) throw new FileListError('filelist: manifest name mismatch');
    if (manifest.size !== entry.size) throw new FileListError('filelist: manifest size mismatch');
    if (manifest.compress !== 0) throw new FileListError('filelist: compressed manifests unsupported');
  }
}

export function encodeFileList(list: FileList): Uint8Array {
  validateFileList(list);
  const entries: CborValue[] = list.entries.map(
    (entry) =>
      new Map<number, CborValue>([
        [1, entry.name],
        [2, entry.size],
        [3, entry.mime ?? null],
        [4, entry.blobId],
        [5, entry.transferId],
        [6, entry.manifestBytes],
      ]),
  );
  const out = encodeCbor(
    new Map<number, CborValue>([
      [1, list.version],
      [2, entries],
    ]),
  );
  if (out.length > INLINE_THRESHOLD) throw new FileListError('filelist: manifest exceeds 256 KiB');
  return out;
}

export function decodeFileList(data: Uint8Array): FileList {
  if (data.length === 0 || data.length > INLINE_THRESHOLD) throw new FileListError('filelist: invalid manifest length');
  const map = asMap(decodeCbor(data));
  const version = getUint(map, 1);
  const rawEntries = map.get(2);
  if (!Array.isArray(rawEntries)) throw new FileListError('filelist: entries is not an array');
  const entries: FileListEntry[] = rawEntries.map((raw) => {
    const e = asMap(raw as CborValue);
    const value: FileListEntry = {
      name: getText(e, 1),
      size: getUint(e, 2),
      mime: optionalText(e.get(3)),
      blobId: getBytes(e, 4),
      transferId: getBytes(e, 5),
      manifestBytes: getBytes(e, 6),
    };
    return value;
  });
  const list: FileList = { version, entries };
  validateFileList(list);
  return list;
}

export function fileListBlobId(list: FileList): Uint8Array {
  return blobId(encodeFileList(list));
}
