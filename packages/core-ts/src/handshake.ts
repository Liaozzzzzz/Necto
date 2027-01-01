import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { blake3Parts } from './ids';
import { KEY_SIZE } from './crypto';

export enum BindingMethod {
  QUIC = 0x01,
  WSS = 0x02,
}

export function bindingMethodValid(method: BindingMethod): boolean {
  return method === BindingMethod.QUIC || method === BindingMethod.WSS;
}

/** All-zero 32-byte binding data required for WSS handshakes. */
export function bindingDataWSS(): Uint8Array {
  return new Uint8Array(32);
}

export const BINDING_DATA_WSS = new Uint8Array(32);

const encoder = new TextEncoder();
const magic = {
  protocol: encoder.encode('necto/1/hs'),
  c: encoder.encode('C'),
  s: encoder.encode('S'),
  b: encoder.encode('B'),
  c2s: encoder.encode('necto/1/session/c2s'),
  s2c: encoder.encode('necto/1/session/s2c'),
};

/**
 * BLAKE3("necto/1/hs" || method || "C" || Hello || "S" || HelloAck || "B" || bindingData).
 * helloBody/helloAckBody are the canonical CBOR body bytes, not wrapper bytes.
 */
export function transcriptHash(
  method: BindingMethod,
  helloBody: Uint8Array,
  helloAckBody: Uint8Array,
  bindingData: Uint8Array,
): Uint8Array {
  if (method !== BindingMethod.QUIC && method !== BindingMethod.WSS) {
    throw new Error('handshake: unknown binding method');
  }
  if (bindingData.length !== 32) throw new Error('handshake: binding data must be 32 bytes');
  if (method === BindingMethod.WSS && bindingData.some((b) => b !== 0)) {
    throw new Error('handshake: WSS binding data must be all zero');
  }
  return blake3Parts(
    magic.protocol,
    new Uint8Array([method]),
    magic.c,
    helloBody,
    magic.s,
    helloAckBody,
    magic.b,
    bindingData,
  );
}

export interface SessionKeys {
  c2s: Uint8Array;
  s2c: Uint8Array;
}

/** Derive directional session keys from transcript and IKM (QUIC exporter or WSS X25519). */
export function deriveSessionKeys(
  ikm: Uint8Array,
  transcript: Uint8Array,
  nonceC: Uint8Array,
  nonceS: Uint8Array,
): SessionKeys {
  if (ikm.length !== 32) throw new Error('handshake: IKM must be 32 bytes');
  if (transcript.length !== 32) throw new Error('handshake: transcript must be 32 bytes');
  if (nonceC.length !== 32 || nonceS.length !== 32) throw new Error('handshake: nonces must be 32 bytes');
  const prk = extract(sha256, ikm, transcript);
  const infoC = new Uint8Array([...magic.c2s, ...nonceC, ...nonceS]);
  const infoS = new Uint8Array([...magic.s2c, ...nonceC, ...nonceS]);
  return {
    c2s: expand(sha256, prk, infoC, KEY_SIZE),
    s2c: expand(sha256, prk, infoS, KEY_SIZE),
  };
}

/** Verify the canonical transcript hash is the expected 32-byte value. */
export function transcriptEquals(got: Uint8Array, want: Uint8Array): boolean {
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
