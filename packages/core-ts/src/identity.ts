import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { deviceId } from './ids';

/** Long-term necto device identity. The 32-byte Ed25519 seed and X25519
 * private key must be independent (never derived from one another). */
export interface DeviceIdentity {
  deviceId: Uint8Array;
  ed25519Seed: Uint8Array;
  ed25519Public: Uint8Array;
  x25519Private: Uint8Array;
  x25519Public: Uint8Array;
}

export type RandomBytes = (length: number) => Uint8Array;

export function identityFromSecrets(ed25519Seed: Uint8Array, x25519Private: Uint8Array): DeviceIdentity {
  if (ed25519Seed.length !== 32) throw new Error('identity: Ed25519 seed must be 32 bytes');
  if (x25519Private.length !== 32) throw new Error('identity: X25519 private key must be 32 bytes');
  const ed25519Public = ed25519.getPublicKey(ed25519Seed);
  return {
    deviceId: deviceId(ed25519Public),
    ed25519Seed: ed25519Seed.slice(),
    ed25519Public,
    x25519Private: x25519Private.slice(),
    x25519Public: x25519.getPublicKey(x25519Private),
  };
}

export function generateIdentity(random: RandomBytes = randomBytes): DeviceIdentity {
  const stream = random(64);
  if (stream.length < 64) throw new Error('identity: random source returned too few bytes');
  return identityFromSecrets(stream.slice(0, 32), stream.slice(32, 64));
}

/** Cryptographically secure bytes for callers that need ids or group keys. */
export function secureRandomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new Error('identity: invalid random byte length');
  }
  return randomBytes(length);
}

export function validateIdentity(identity: DeviceIdentity): void {
  const expected = identityFromSecrets(identity.ed25519Seed, identity.x25519Private);
  if (
    !equalBytes(identity.deviceId, expected.deviceId) ||
    !equalBytes(identity.ed25519Public, expected.ed25519Public) ||
    !equalBytes(identity.x25519Public, expected.x25519Public)
  ) {
    throw new Error('identity: public keys or device id do not match private secrets');
  }
}

export function signEd25519(identity: DeviceIdentity, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, identity.ed25519Seed);
}

export function verifyEd25519(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

export function x25519PublicFromPrivate(privateKey: Uint8Array): Uint8Array {
  if (privateKey.length !== 32) throw new Error('identity: X25519 private key must be 32 bytes');
  return x25519.getPublicKey(privateKey);
}

export function x25519SharedSecret(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
  if (privateKey.length !== 32 || peerPublicKey.length !== 32)
    throw new Error('identity: X25519 inputs must be 32 bytes');
  return x25519.getSharedSecret(privateKey, peerPublicKey);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Lower-level helpers for tests and protocols that only have an Ed25519 seed. */
export function ed25519PublicFromSeed(seed: Uint8Array): Uint8Array {
  if (seed.length !== 32) throw new Error('identity: Ed25519 seed must be 32 bytes');
  return ed25519.getPublicKey(seed);
}

export function signEd25519Seed(seed: Uint8Array, message: Uint8Array): Uint8Array {
  if (seed.length !== 32) throw new Error('identity: Ed25519 seed must be 32 bytes');
  return ed25519.sign(message, seed);
}
