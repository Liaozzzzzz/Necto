import { x25519 } from '@noble/curves/ed25519.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { BindingMethod, bindingDataWSS, bindingMethodValid, deriveSessionKeys, transcriptHash } from './handshake';
import {
  HandshakeError,
  HandshakeKind,
  RemoteHandshakeError,
  UnknownPeerError,
  HandshakeResult,
  decodeHandshakeMessage,
  encodeHandshakeMessage,
  encodeHelloAckBody,
  validatePairForBinding,
  type Auth,
  type AuthOk,
  type HandshakeFailureBody,
  type Hello,
  type HelloAck,
  PROTOCOL_VERSION,
} from './handshake_messages';
import {
  signEd25519,
  validateIdentity,
  verifyEd25519,
  x25519SharedSecret,
  type DeviceIdentity,
  type RandomBytes,
} from './identity';
import { deviceId } from './ids';

export interface HandshakeServerConfig {
  identity: DeviceIdentity;
  binding: BindingMethod;
  bindingData?: Uint8Array;
  capabilities: number | bigint;
  groupId?: Uint8Array;
  keyEpoch: number;
  peerLookup: (deviceId: Uint8Array) => Uint8Array | undefined | null;
  allowPairing?: boolean;
  random?: RandomBytes;
  nowMs?: () => number;
}

/**
 * Responder half of the necto/1 four-message handshake. It mirrors Go's
 * handshake.Server and is independent of the transport: callers feed Hello and
 * Auth message bodies and send back the returned wire messages.
 */
export class HandshakeServer {
  private readonly cfg: HandshakeServerConfig;
  private readonly bindingData: Uint8Array;
  private readonly random: RandomBytes;
  private readonly nowMs: () => number;
  private hello?: Hello;
  private ack?: HelloAck;
  private clientPublic?: Uint8Array;
  private ephPrivate?: Uint8Array;
  private transcript?: Uint8Array;
  private keys?: { c2s: Uint8Array; s2c: Uint8Array };
  private state: 'waitHello' | 'waitAuth' | 'ready' = 'waitHello';

  constructor(cfg: HandshakeServerConfig) {
    validateIdentity(cfg.identity);
    if (!bindingMethodValid(cfg.binding)) throw new HandshakeError('handshake: unknown binding method');
    if (cfg.binding === BindingMethod.QUIC) {
      if (cfg.bindingData?.length !== 32) throw new HandshakeError('handshake: QUIC binding data must be 32 bytes');
      this.bindingData = cfg.bindingData.slice();
    } else {
      this.bindingData = bindingDataWSS();
    }
    if (cfg.groupId !== undefined && cfg.groupId.length !== 16) {
      throw new HandshakeError('handshake: group_id must be 16 bytes');
    }
    this.cfg = cfg;
    this.random = cfg.random ?? randomBytes;
    this.nowMs = cfg.nowMs ?? (() => Date.now());
  }

  /** Process Hello and return the encoded HelloAck wire message. */
  handleHello(data: Uint8Array): Uint8Array {
    if (this.state !== 'waitHello') throw new HandshakeError('handshake: unexpected state');
    const message = decodeHandshakeMessage(data);
    if (message.kind === HandshakeKind.Error) {
      const e = message.body as HandshakeFailureBody;
      throw new RemoteHandshakeError(e.code, e.reason, e.retryAfterMs);
    }
    if (message.kind !== HandshakeKind.Hello) throw new HandshakeError('handshake: expected Hello');
    const hello = message.body as Hello;
    if (hello.minVersion > PROTOCOL_VERSION || hello.maxVersion < PROTOCOL_VERSION) {
      throw new HandshakeError('handshake: no common protocol version');
    }
    if (this.cfg.binding === BindingMethod.QUIC && hello.ephPub !== undefined) {
      throw new HandshakeError('handshake: eph_pub must be absent for QUIC binding');
    }
    if (this.cfg.binding === BindingMethod.WSS && hello.ephPub?.length !== 32) {
      throw new HandshakeError('handshake: WSS Hello needs 32-byte eph_pub');
    }
    if (bytesEqual(hello.deviceId, this.cfg.identity.deviceId)) {
      throw new HandshakeError('handshake: client device_id equals our own');
    }

    let clientPublic: Uint8Array | undefined;
    let needsPairing = false;
    try {
      clientPublic = this.cfg.peerLookup(hello.deviceId) ?? undefined;
    } catch (err) {
      if (!(err instanceof UnknownPeerError)) throw err;
    }
    if (!clientPublic) {
      if (!(this.cfg.allowPairing && hello.idPub?.length === 32)) {
        throw new UnknownPeerError();
      }
      clientPublic = hello.idPub.slice();
      needsPairing = true;
    } else if (hello.idPub !== undefined && !bytesEqual(hello.idPub, clientPublic)) {
      throw new HandshakeError('handshake: Hello.id_pub does not match the trusted client key');
    }
    if (clientPublic.length !== 32 || !bytesEqual(deviceId(clientPublic), hello.deviceId)) {
      throw new HandshakeError('handshake: client public key does not match Hello.device_id');
    }

    const nonce = this.random(32);
    if (nonce.length < 32) throw new HandshakeError('handshake: random source returned too few bytes');
    let ephPublic: Uint8Array | undefined;
    if (this.cfg.binding === BindingMethod.WSS) {
      const privateBytes = this.random(32);
      if (privateBytes.length < 32) throw new HandshakeError('handshake: random source returned too few bytes');
      this.ephPrivate = privateBytes.slice(0, 32);
      ephPublic = x25519.getPublicKey(this.ephPrivate);
    }
    const ack: HelloAck = {
      deviceId: this.cfg.identity.deviceId.slice(),
      chosenVersion: PROTOCOL_VERSION,
      capabilities: this.cfg.capabilities,
      nonce: nonce.slice(0, 32),
      serverTimeMs: Math.trunc(this.nowMs()),
      needsPairing,
      groupId: this.cfg.groupId?.slice(),
      ephPub: ephPublic,
      idPub: needsPairing ? this.cfg.identity.ed25519Public.slice() : undefined,
    };
    validatePairForBinding(this.cfg.binding, hello, ack);
    const ackBody = encodeHelloAckBody(ack);
    const ackWire = encodeHandshakeMessage(HandshakeKind.HelloAck, ack);
    const transcript = transcriptHash(this.cfg.binding, message.bodyBytes, ackBody, this.bindingData);
    let ikm: Uint8Array;
    if (this.cfg.binding === BindingMethod.QUIC) {
      ikm = this.bindingData;
    } else {
      if (!this.ephPrivate || !hello.ephPub) throw new HandshakeError('handshake: WSS binding lacks ephemeral keys');
      ikm = x25519SharedSecret(this.ephPrivate, hello.ephPub);
      this.ephPrivate.fill(0);
      this.ephPrivate = undefined;
    }
    const keys = deriveSessionKeys(ikm, transcript, hello.nonce, ack.nonce);
    this.hello = hello;
    this.ack = ack;
    this.clientPublic = clientPublic.slice();
    this.transcript = transcript;
    this.keys = keys;
    this.state = 'waitAuth';
    return ackWire;
  }

  /** Verify Auth and return AuthOk wire plus established session material. */
  handleAuth(data: Uint8Array): { authOk: Uint8Array; result: HandshakeResult } {
    if (this.state !== 'waitAuth') throw new HandshakeError('handshake: unexpected state');
    const message = decodeHandshakeMessage(data);
    if (message.kind === HandshakeKind.Error) {
      const e = message.body as HandshakeFailureBody;
      throw new RemoteHandshakeError(e.code, e.reason, e.retryAfterMs);
    }
    if (message.kind !== HandshakeKind.Auth) throw new HandshakeError('handshake: expected Auth');
    const auth = message.body as Auth;
    if (!this.clientPublic || !this.transcript || !this.hello || !this.ack || !this.keys) {
      throw new HandshakeError('handshake: missing state');
    }
    if (!verifyEd25519(this.clientPublic, this.transcript, auth.sig)) {
      throw new HandshakeError('handshake: Auth signature verification failed');
    }
    const sessionId = this.random(16);
    if (sessionId.length < 16) throw new HandshakeError('handshake: random source returned too few bytes');
    const ok: AuthOk = {
      sig: signEd25519(this.cfg.identity, this.transcript),
      sessionId: sessionId.slice(0, 16),
      keyEpoch: this.cfg.keyEpoch,
    };
    const authOk = encodeHandshakeMessage(HandshakeKind.AuthOk, ok);
    const result: HandshakeResult = {
      peerDeviceId: this.hello.deviceId.slice(),
      peerEd25519Public: this.clientPublic.slice(),
      sessionId: ok.sessionId.slice(),
      keyEpoch: this.cfg.keyEpoch,
      capabilities: this.hello.capabilities,
      needsPairing: this.ack.needsPairing,
      binding: this.cfg.binding,
      transcript: this.transcript.slice(),
      c2s: this.keys.c2s.slice(),
      s2c: this.keys.s2c.slice(),
    };
    this.state = 'ready';
    return { authOk, result };
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
