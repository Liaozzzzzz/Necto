import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { blake3Parts, cid, chunkId } from './ids';

const encoder = new TextEncoder();

export const KEY_SIZE = 32;
export const NONCE_SIZE = 24;
export const TAG_SIZE = 16;

export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length = KEY_SIZE): Uint8Array {
  if (prk.length !== KEY_SIZE) throw new Error('hkdfExpand: PRK must be 32 bytes');
  return expand(sha256, prk, info, length);
}

export function deriveEnvKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode('necto/1/env'));
}
export function deriveManifestKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode('necto/1/manifest'));
}
export function deriveMetaKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode('necto/1/meta'));
}
export function deriveChunkKey(fileKey: Uint8Array, cidBytes: Uint8Array): Uint8Array {
  if (cidBytes.length !== 32) throw new Error('deriveChunkKey: cid must be 32 bytes');
  return hkdfExpand(fileKey, new Uint8Array([...encoder.encode('necto/2/chunk'), ...cidBytes]));
}

/** SAS = (BE32(BLAKE3("necto/1/sas" || transcript)[0..4]) % 1_000_000), zero-padded. */
export function sas(transcript: Uint8Array): string {
  const digest = blake3Parts(encoder.encode('necto/1/sas'), transcript);
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0, false);
  return String(value % 1_000_000).padStart(6, '0');
}

/**
 * v2 file-level chunk AAD:
 * "necto/2/chunk-aad" || content_id(32) || index(LE8) || offset(LE8) || chunk_len(LE4).
 * The resulting fixed length is 69 bytes (17 + 32 + 8 + 8 + 4).
 */
export function chunkAad(
  contentId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  chunkLen: number,
): Uint8Array {
  if (contentId.length !== 32) throw new Error('chunkAad: content_id must be 32 bytes');
  const domain = encoder.encode('necto/2/chunk-aad');
  const out = new Uint8Array(domain.length + 32 + 8 + 8 + 4);
  out.set(domain, 0);
  out.set(contentId, domain.length);
  const view = new DataView(out.buffer);
  view.setBigUint64(domain.length + 32, BigInt(index), true);
  view.setBigUint64(domain.length + 40, BigInt(offset), true);
  view.setUint32(domain.length + 48, chunkLen, true);
  return out;
}

export interface SealedChunk {
  cid: Uint8Array;
  chunkKey: Uint8Array;
  aad: Uint8Array;
  ciphertext: Uint8Array;
  chunkId: Uint8Array;
}

/** Deterministic convergent chunk sealing with a fixed all-zero 24-byte nonce. */
export function sealChunk(
  fileKey: Uint8Array,
  contentId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  plaintext: Uint8Array,
): SealedChunk {
  const cidBytes = cid(plaintext.length, plaintext);
  const chunkKey = deriveChunkKey(fileKey, cidBytes);
  // chunk_len is the ciphertext length (plaintext + 16-byte Poly1305 tag), not
  // the plaintext length. Go chunk.Seal uses the same convention.
  const aad = chunkAad(contentId, index, offset, plaintext.length + TAG_SIZE);
  const ciphertext = xchacha20poly1305(chunkKey, new Uint8Array(NONCE_SIZE), aad).encrypt(plaintext);
  return { cid: cidBytes, chunkKey, aad, ciphertext, chunkId: chunkId(ciphertext) };
}

/** Open a convergent chunk and verify both its plaintext length and CID. */
export function openChunk(
  fileKey: Uint8Array,
  contentId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  ciphertext: Uint8Array,
  cidBytes: Uint8Array,
  plainLen: number,
): Uint8Array {
  if (cidBytes.length !== 32) throw new Error('openChunk: cid must be 32 bytes');
  if (ciphertext.length <= TAG_SIZE || ciphertext.length > (512 << 10) + TAG_SIZE)
    throw new Error('openChunk: ciphertext length out of range');
  if (!Number.isInteger(plainLen) || plainLen <= 0 || plainLen > 512 << 10)
    throw new Error('openChunk: plainLen out of range');
  const chunkKey = deriveChunkKey(fileKey, cidBytes);
  const aad = chunkAad(contentId, index, offset, ciphertext.length);
  let plain: Uint8Array;
  try {
    plain = xchacha20poly1305(chunkKey, new Uint8Array(NONCE_SIZE), aad).decrypt(ciphertext);
  } catch {
    throw new Error('openChunk: decryption failed');
  }
  if (plain.length !== plainLen) throw new Error('openChunk: plaintext length mismatch');
  const expected = cid(plain.length, plain);
  for (let i = 0; i < 32; i++) if (expected[i] !== cidBytes[i]) throw new Error('openChunk: cid mismatch');
  return plain;
}
