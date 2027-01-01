import { describe, expect, it } from 'vitest';
import { FILE_LIST_VERSION, FileListError, decodeFileList, encodeFileList, encodeManifest } from '../src';

function manifestBytes(): Uint8Array {
  const bytes = new Uint8Array(32).fill(3);
  return encodeManifest({
    version: 1,
    name: 'a.txt',
    size: 12,
    chunker: 0,
    epoch: 1,
    chunks: [{ offset: 0, len: 12, chunkId: bytes, plainLen: 12, cid: bytes }],
    createdAtMs: 1,
    compress: 0,
  });
}

function list() {
  const manifest = manifestBytes();
  return {
    version: FILE_LIST_VERSION,
    entries: [
      {
        name: 'a.txt',
        size: 12,
        mime: 'text/plain',
        blobId: new Uint8Array(32).fill(4),
        transferId: new Uint8Array(16).fill(5),
        manifestBytes: manifest,
      },
    ],
    manifest,
  };
}

describe('file-list clipboard manifest', () => {
  it('round-trips the canonical FileList and keeps the transfer manifest', () => {
    const source = list();
    const encoded = encodeFileList(source);
    const decoded = decodeFileList(encoded);
    expect(decoded.version).toBe(1);
    expect(decoded.entries[0].name).toBe('a.txt');
    expect(decoded.entries[0].mime).toBe('text/plain');
    expect(decoded.entries[0].manifestBytes).toEqual(source.manifest);
  });

  it('rejects invalid names and versions', () => {
    const source = list();
    expect(() => encodeFileList({ ...source, version: 2 })).toThrow(FileListError);
    expect(() =>
      encodeFileList({
        ...source,
        entries: [{ ...source.entries[0], name: '../escape' }],
      }),
    ).toThrow();
    expect(() => encodeFileList({ ...source, entries: [] })).toThrow(FileListError);
  });
});
