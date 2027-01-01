import { describe, expect, it } from 'vitest';
import { fastCdcSplit } from '../src/chunker';
import {
  encodeManifest,
  decodeManifest,
  computeManifestId,
  CHUNKER_FASTCDC,
  COMPRESS_NONE,
  type Manifest,
} from '../src/manifest';
import { sealChunk } from '../src/crypto';
import {
  encodeFileOffer,
  decodeFileOffer,
  encodeFileAccept,
  decodeFileAccept,
  encodeFileDone,
  decodeFileDone,
  encodeFileCancel,
  decodeFileCancel,
  encodeChunkFetch,
  decodeChunkFetch,
  encodeChunkFrame,
  decodeChunkFrame,
  CancelReason,
  type FileOffer,
} from '../src/transfer';
import { blake3 } from '@noble/hashes/blake3.js';

function makeOffer() {
  const data = new TextEncoder().encode('hello file-drop '.repeat(10000));
  const chunks = fastCdcSplit(data);
  const transferId = new Uint8Array(16).fill(0x44);
  const fileKey = new Uint8Array(32).fill(0x55);
  const contentId = new Uint8Array(32).fill(0x77);
  const refs = chunks.map((chunk, i) => {
    const sealed = sealChunk(fileKey, contentId, i, i, chunk);
    return { offset: i, len: chunk.length, chunkId: sealed.chunkId, plainLen: chunk.length, cid: sealed.cid };
  });
  // offsets must be contiguous in the manifest
  let offset = 0;
  for (const r of refs) {
    r.offset = offset;
    offset += r.plainLen;
  }
  const manifest: Manifest = {
    version: 1,
    name: 'notes.txt',
    size: data.length,
    chunker: CHUNKER_FASTCDC,
    epoch: 3,
    chunks: refs,
    createdAtMs: 1_766_000_000_000,
    compress: COMPRESS_NONE,
  };
  const manifestBytes = encodeManifest(manifest);
  const offer: FileOffer = {
    transferId,
    name: manifest.name,
    size: manifest.size,
    mime: 'text/plain',
    manifestDigest: computeManifestId(manifest),
    chunkCount: refs.length,
    chunks: refs,
    manifest: manifestBytes,
    compress: manifest.compress,
    mode: 0,
    keepSeed: true,
    ttlMs: 0,
    contentId,
    fileKey,
  };
  return { offer, manifest, manifestBytes };
}

describe('manifest and file-drop messages', () => {
  it('round-trips manifest, FileOffer, accept, done, cancel, ChunkFetch and ChunkFrame', () => {
    const { offer, manifestBytes } = makeOffer();
    const decodedManifest = decodeManifest(manifestBytes);
    expect(decodedManifest.name).toBe('notes.txt');
    expect(encodeManifest(decodedManifest)).toEqual(manifestBytes);
    const offerBytes = encodeFileOffer(offer);
    const decoded = decodeFileOffer(offerBytes);
    expect(decoded.transferId).toEqual(offer.transferId);
    expect(decoded.chunkCount).toBe(offer.chunkCount);
    expect(decoded.chunks?.length).toBe(offer.chunkCount);
    expect(decoded.manifest).toEqual(offer.manifest);

    const accept = {
      transferId: offer.transferId,
      accept: true,
      needManifest: false,
      have: [new Uint8Array(32)],
      concurrency: 4,
    };
    expect(decodeFileAccept(encodeFileAccept(accept))).toEqual(accept);
    const done = {
      transferId: offer.transferId,
      blobId: blake3(new Uint8Array([1])),
      size: offer.size,
      chunkCount: offer.chunkCount,
      ok: true,
    };
    expect(decodeFileDone(encodeFileDone(done))).toEqual(done);
    const cancel = { transferId: offer.transferId, reason: CancelReason.Rejected };
    expect(decodeFileCancel(encodeFileCancel(cancel))).toEqual(cancel);
    const fetch = {
      transferId: offer.transferId,
      want: [{ chunkId: new Uint8Array(32).fill(1), index: 0, offset: 0, chunkLen: 100 }],
    };
    expect(decodeChunkFetch(encodeChunkFetch(fetch))).toEqual(fetch);
    const frame = {
      transferId: offer.transferId,
      index: 0,
      offset: 0,
      chunkLen: 20,
      chunk: new Uint8Array(20).fill(3),
    };
    expect(decodeChunkFrame(encodeChunkFrame(frame))).toEqual(frame);
  });

  it('rejects non-contiguous chunks and bad manifest digest', () => {
    const { offer } = makeOffer();
    const bad = { ...offer, chunks: offer.chunks!.map((c, i) => ({ ...c, offset: i === 0 ? 1 : c.offset })) };
    expect(() => encodeFileOffer(bad)).toThrow();
    expect(() => encodeFileOffer({ ...offer, manifestDigest: new Uint8Array(32) })).toThrow();
  });
});
