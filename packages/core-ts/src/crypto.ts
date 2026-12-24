import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { expand } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { blake3Parts, cid, chunkId } from "./ids";

const encoder = new TextEncoder();

export const KEY_SIZE = 32;
export const NONCE_SIZE = 24;
export const TAG_SIZE = 16;

export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length = KEY_SIZE): Uint8Array {
  if (prk.length !== KEY_SIZE) throw new Error("hkdfExpand: PRK must be 32 bytes");
  return expand(sha256, prk, info, length);
}

export function deriveEnvKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode("necto/1/env"));
}
export function deriveManifestKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode("necto/1/manifest"));
}
export function deriveMetaKey(groupKey: Uint8Array): Uint8Array {
  return hkdfExpand(groupKey, encoder.encode("necto/1/meta"));
}
export function deriveChunkKey(groupKey: Uint8Array, cidBytes: Uint8Array): Uint8Array {
  if (cidBytes.length !== 32) throw new Error("deriveChunkKey: cid must be 32 bytes");
  return hkdfExpand(groupKey, new Uint8Array([...encoder.encode("necto/1/chunk"), ...cidBytes]));
}

/** SAS = (BE32(BLAKE3("necto/1/sas" || transcript)[0..4]) % 1_000_000), zero-padded. */
export function sas(transcript: Uint8Array): string {
  const digest = blake3Parts(encoder.encode("necto/1/sas"), transcript);
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0, false);
  return String(value % 1_000_000).padStart(6, "0");
}

/** necto/1 chunk AAD: transfer_id || index(LE8) || offset(LE8) || chunk_len(LE4). */
export function chunkAad(
  transferId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  chunkLen: number,
): Uint8Array {
  if (transferId.length !== 16) throw new Error("chunkAad: transfer_id must be 16 bytes");
  const out = new Uint8Array(16 + 8 + 8 + 4);
  out.set(transferId, 0);
  const view = new DataView(out.buffer);
  view.setBigUint64(16, BigInt(index), true);
  view.setBigUint64(24, BigInt(offset), true);
  view.setUint32(32, chunkLen, true);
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
  groupKey: Uint8Array,
  transferId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  plaintext: Uint8Array,
): SealedChunk {
  const cidBytes = cid(plaintext.length, plaintext);
  const chunkKey = deriveChunkKey(groupKey, cidBytes);
  // chunk_len is the ciphertext length (plaintext + 16-byte Poly1305 tag), not
  // the plaintext length. Go chunk.Seal uses the same convention.
  const aad = chunkAad(transferId, index, offset, plaintext.length + TAG_SIZE);
  const ciphertext = xchacha20poly1305(chunkKey, new Uint8Array(NONCE_SIZE), aad).encrypt(plaintext);
  return { cid: cidBytes, chunkKey, aad, ciphertext, chunkId: chunkId(ciphertext) };
}

/** Open a convergent chunk and verify both its plaintext length and CID. */
export function openChunk(
  groupKey: Uint8Array,
  transferId: Uint8Array,
  index: number | bigint,
  offset: number | bigint,
  ciphertext: Uint8Array,
  cidBytes: Uint8Array,
  plainLen: number,
): Uint8Array {
  if (cidBytes.length !== 32) throw new Error("openChunk: cid must be 32 bytes");
  if (ciphertext.length <= TAG_SIZE || ciphertext.length > (512 << 10) + TAG_SIZE) throw new Error("openChunk: ciphertext length out of range");
  if (!Number.isInteger(plainLen) || plainLen <= 0 || plainLen > (512 << 10)) throw new Error("openChunk: plainLen out of range");
  const chunkKey = deriveChunkKey(groupKey, cidBytes);
  const aad = chunkAad(transferId, index, offset, ciphertext.length);
  let plain: Uint8Array;
  try { plain = xchacha20poly1305(chunkKey, new Uint8Array(NONCE_SIZE), aad).decrypt(ciphertext); }
  catch { throw new Error("openChunk: decryption failed"); }
  if (plain.length !== plainLen) throw new Error("openChunk: plaintext length mismatch");
  const expected = cid(plain.length, plain);
  for (let i = 0; i < 32; i++) if (expected[i] !== cidBytes[i]) throw new Error("openChunk: cid mismatch");
  return plain;
}
