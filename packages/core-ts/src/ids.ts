import { blake3 } from '@noble/hashes/blake3.js';
import { concatBytes } from '@noble/hashes/utils.js';

export const DEVICE_ID_SIZE = 16;
export const GROUP_ID_SIZE = 16;
export const MSG_ID_SIZE = 16;
export const TRANSFER_ID_SIZE = 16;
export const CONTENT_ID_SIZE = 32;
export const CID_SIZE = 32;
export const CHUNK_ID_SIZE = 32;
export const BLOB_ID_SIZE = 32;
export const MANIFEST_ID_SIZE = 32;

const encoder = new TextEncoder();

/** BLAKE3 over the concatenation of parts. */
export function blake3Parts(...parts: Uint8Array[]): Uint8Array {
  return blake3(concatBytes(...parts));
}

/** BLAKE3("necto/1/device" || ed25519_pub)[0..16]. */
export function deviceId(ed25519Pub: Uint8Array): Uint8Array {
  if (ed25519Pub.length !== 32) throw new Error('deviceId: Ed25519 public key must be 32 bytes');
  return blake3Parts(encoder.encode('necto/1/device'), ed25519Pub).slice(0, DEVICE_ID_SIZE);
}

/** ContentId = BLAKE3("necto/1/content" || kind || 0x00 || canonical_payload)[0..32]. */
export function contentId(kind: number, canonicalPayload: Uint8Array): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 255) throw new Error('contentId: invalid kind');
  return blake3Parts(encoder.encode('necto/1/content'), new Uint8Array([kind, 0]), canonicalPayload);
}

/** CID = BLAKE3("necto/1/cid" || LE32(plain_len) || encoded_chunk). */
export function cid(plainLen: number, encodedChunk: Uint8Array): Uint8Array {
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, plainLen, true);
  return blake3Parts(encoder.encode('necto/1/cid'), prefix, encodedChunk);
}

export function chunkId(ciphertext: Uint8Array): Uint8Array {
  return blake3(ciphertext);
}

export function blobId(plaintext: Uint8Array): Uint8Array {
  return blake3(plaintext);
}

/** Incremental BLAKE3 hasher for streaming file plaintext. */
export function blobIdHasher(): { update(chunk: Uint8Array): void; digest(): Uint8Array } {
  const hash = blake3.create();
  return {
    update(chunk) {
      hash.update(chunk);
    },
    digest() {
      return hash.digest();
    },
  };
}

export function manifestId(canonicalManifest: Uint8Array): Uint8Array {
  return blake3(canonicalManifest);
}

/** UUIDv7: 48-bit timestamp, version 7, RFC4122 variant, 74 random bits. */
export function uuidV7(nowMs: number, entropy: Uint8Array): Uint8Array {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 0xffffffffffff) {
    throw new Error('uuidV7: timestamp does not fit in 48 bits');
  }
  if (entropy.length < 10) throw new Error('uuidV7: at least 10 entropy bytes are required');
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setUint32(0, Math.floor(nowMs / 0x10000), false);
  view.setUint16(4, nowMs % 0x10000, false);
  out.set(entropy.slice(0, 10), 6);
  out[6] = (out[6] & 0x0f) | 0x70;
  out[8] = (out[8] & 0x3f) | 0x80;
  return out;
}
