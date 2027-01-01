import {
  asMap,
  decodeCbor,
  encodeCbor,
  getBool,
  getBytes,
  getInt,
  getText,
  getUint,
  type CborMap,
  type CborValue,
} from './cbor';
import { deviceId } from './ids';
import { bindingDataWSS, bindingMethodValid, deriveSessionKeys, transcriptHash, BindingMethod } from './handshake';
import {
  signEd25519,
  validateIdentity,
  verifyEd25519,
  x25519SharedSecret,
  type DeviceIdentity,
  type RandomBytes,
} from './identity';
import { randomBytes } from '@noble/hashes/utils.js';
import { x25519 } from '@noble/curves/ed25519.js';

export enum HandshakeKind {
  Hello = 1,
  HelloAck = 2,
  Auth = 3,
  AuthOk = 4,
  Error = 5,
}
export const PROTOCOL_VERSION = 1;

export interface Hello {
  deviceId: Uint8Array;
  minVersion: number;
  maxVersion: number;
  capabilities: number | bigint;
  nonce: Uint8Array;
  payloadForS?: Uint8Array;
  ephPub?: Uint8Array;
  idPub?: Uint8Array;
}

export interface HelloAck {
  deviceId: Uint8Array;
  chosenVersion: number;
  capabilities: number | bigint;
  nonce: Uint8Array;
  serverTimeMs: number;
  needsPairing: boolean;
  groupId?: Uint8Array;
  ephPub?: Uint8Array;
  idPub?: Uint8Array;
}

export interface Auth {
  sig: Uint8Array;
  sigScheme: number;
}

export interface AuthOk {
  sig: Uint8Array;
  sessionId: Uint8Array;
  keyEpoch: number;
}

export interface HandshakeFailureBody {
  code: number;
  reason: string;
  retryAfterMs?: number | bigint;
}

export class HandshakeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HandshakeError';
  }
}

export class RemoteHandshakeError extends HandshakeError {
  constructor(
    readonly code: number,
    readonly reason: string,
    readonly retryAfterMs?: number | bigint,
  ) {
    super(`handshake rejected (${code}): ${reason}`);
    this.name = 'RemoteHandshakeError';
  }
}

function optionalBytes(map: CborMap, key: number): Uint8Array | undefined {
  const value = map.get(key);
  if (value === undefined || value === null) return undefined;
  if (!(value instanceof Uint8Array)) throw new HandshakeError(`handshake: field ${key} is not bytes`);
  return value;
}

function requireU8(map: CborMap, key: number): number {
  const value = getUint(map, key);
  if (value > 0xff) throw new HandshakeError(`handshake: field ${key} does not fit u8`);
  return value;
}

function getU64(map: CborMap, key: number): number | bigint {
  const value = map.get(key);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'bigint' && value >= 0n && value <= (1n << 64n) - 1n) return value;
  throw new HandshakeError(`handshake: field ${key} is not an unsigned integer`);
}

function nullable(value: Uint8Array | undefined): Uint8Array | null {
  return value === undefined ? null : value;
}

export function validateHello(h: Hello): void {
  if (h.deviceId.length !== 16) throw new HandshakeError('handshake: Hello.device_id must be 16 bytes');
  if (h.nonce.length !== 32) throw new HandshakeError('handshake: Hello.nonce must be 32 bytes');
  if (h.minVersion === 0 || h.maxVersion === 0 || h.minVersion > h.maxVersion) {
    throw new HandshakeError('handshake: invalid Hello version range');
  }
  if (h.ephPub !== undefined && h.ephPub.length !== 32)
    throw new HandshakeError('handshake: Hello.eph_pub must be 32 bytes or absent');
  if (h.idPub !== undefined && h.idPub.length !== 32)
    throw new HandshakeError('handshake: Hello.id_pub must be 32 bytes or absent');
}

export function validateHelloAck(a: HelloAck): void {
  if (a.deviceId.length !== 16) throw new HandshakeError('handshake: HelloAck.device_id must be 16 bytes');
  if (a.nonce.length !== 32) throw new HandshakeError('handshake: HelloAck.nonce must be 32 bytes');
  if (a.chosenVersion === 0) throw new HandshakeError('handshake: HelloAck.chosen_version is 0');
  if (a.groupId !== undefined && a.groupId.length !== 16)
    throw new HandshakeError('handshake: HelloAck.group_id must be 16 bytes or absent');
  if (a.ephPub !== undefined && a.ephPub.length !== 32)
    throw new HandshakeError('handshake: HelloAck.eph_pub must be 32 bytes or absent');
  if (a.idPub !== undefined && a.idPub.length !== 32)
    throw new HandshakeError('handshake: HelloAck.id_pub must be 32 bytes or absent');
}

export function encodeHelloBody(h: Hello): Uint8Array {
  validateHello(h);
  const map: CborMap = new Map<number, CborValue>([
    [1, h.deviceId],
    [2, h.minVersion],
    [3, h.maxVersion],
    [4, h.capabilities],
    [5, h.nonce],
    [6, nullable(h.payloadForS)],
    [7, nullable(h.ephPub)],
  ]);
  if (h.idPub !== undefined) map.set(8, h.idPub);
  return encodeCbor(map);
}

export function decodeHelloBody(data: Uint8Array): Hello {
  const map = asMap(decodeCbor(data));
  const h: Hello = {
    deviceId: getBytes(map, 1),
    minVersion: requireU8(map, 2),
    maxVersion: requireU8(map, 3),
    capabilities: getU64(map, 4),
    nonce: getBytes(map, 5),
    payloadForS: optionalBytes(map, 6),
    ephPub: optionalBytes(map, 7),
    idPub: optionalBytes(map, 8),
  };
  validateHello(h);
  return h;
}

export function encodeHelloAckBody(a: HelloAck): Uint8Array {
  validateHelloAck(a);
  const map: CborMap = new Map<number, CborValue>([
    [1, a.deviceId],
    [2, a.chosenVersion],
    [3, a.capabilities],
    [4, a.nonce],
    [5, a.serverTimeMs],
    [6, a.needsPairing],
    [7, nullable(a.groupId)],
    [8, nullable(a.ephPub)],
  ]);
  if (a.idPub !== undefined) map.set(9, a.idPub);
  return encodeCbor(map);
}

export function decodeHelloAckBody(data: Uint8Array): HelloAck {
  const map = asMap(decodeCbor(data));
  const a: HelloAck = {
    deviceId: getBytes(map, 1),
    chosenVersion: requireU8(map, 2),
    capabilities: getU64(map, 3),
    nonce: getBytes(map, 4),
    serverTimeMs: getInt(map, 5),
    needsPairing: getBool(map, 6),
    groupId: optionalBytes(map, 7),
    ephPub: optionalBytes(map, 8),
    idPub: optionalBytes(map, 9),
  };
  validateHelloAck(a);
  return a;
}

export function encodeAuthBody(a: Auth): Uint8Array {
  if (a.sig.length !== 64) throw new HandshakeError('handshake: Auth.sig must be 64 bytes');
  if (a.sigScheme !== 0) throw new HandshakeError('handshake: unsupported Auth.sig_scheme');
  return encodeCbor(
    new Map<number, CborValue>([
      [1, a.sig],
      [2, a.sigScheme],
    ]),
  );
}
export function decodeAuthBody(data: Uint8Array): Auth {
  const map = asMap(decodeCbor(data));
  const a = { sig: getBytes(map, 1), sigScheme: requireU8(map, 2) };
  if (a.sig.length !== 64) throw new HandshakeError('handshake: Auth.sig must be 64 bytes');
  if (a.sigScheme !== 0) throw new HandshakeError('handshake: unsupported Auth.sig_scheme');
  return a;
}
export function encodeAuthOkBody(a: AuthOk): Uint8Array {
  if (a.sig.length !== 64) throw new HandshakeError('handshake: AuthOk.sig must be 64 bytes');
  if (a.sessionId.length !== 16) throw new HandshakeError('handshake: AuthOk.session_id must be 16 bytes');
  return encodeCbor(
    new Map<number, CborValue>([
      [1, a.sig],
      [2, a.sessionId],
      [3, a.keyEpoch],
    ]),
  );
}
export function decodeAuthOkBody(data: Uint8Array): AuthOk {
  const map = asMap(decodeCbor(data));
  const a = { sig: getBytes(map, 1), sessionId: getBytes(map, 2), keyEpoch: getUint(map, 3) };
  if (a.sig.length !== 64) throw new HandshakeError('handshake: AuthOk.sig must be 64 bytes');
  if (a.sessionId.length !== 16) throw new HandshakeError('handshake: AuthOk.session_id must be 16 bytes');
  if (a.keyEpoch > 0xffffffff) throw new HandshakeError('handshake: AuthOk.key_epoch does not fit u32');
  return a;
}
export function encodeHandshakeErrorBody(e: HandshakeFailureBody): Uint8Array {
  if (e.code === 0) throw new HandshakeError('handshake: HandshakeError.code is 0');
  const retry = e.retryAfterMs === undefined ? null : e.retryAfterMs;
  return encodeCbor(
    new Map<number, CborValue>([
      [1, e.code],
      [2, e.reason],
      [3, retry],
    ]),
  );
}
export function decodeHandshakeErrorBody(data: Uint8Array): HandshakeFailureBody {
  const map = asMap(decodeCbor(data));
  const code = getUint(map, 1);
  if (code === 0 || code > 0xffff) throw new HandshakeError('handshake: invalid HandshakeError.code');
  const reason = getText(map, 2);
  const raw = map.get(3);
  let retryAfterMs: number | bigint | undefined;
  if (raw !== undefined && raw !== null) {
    if (typeof raw === 'number' || typeof raw === 'bigint') retryAfterMs = raw;
    else throw new HandshakeError('handshake: HandshakeError.retry_after_ms is not an integer');
  }
  return { code, reason, retryAfterMs };
}

export type HandshakeBody = Hello | HelloAck | Auth | AuthOk | HandshakeFailureBody;

export function encodeHandshakeBody(kind: HandshakeKind, body: HandshakeBody): Uint8Array {
  switch (kind) {
    case HandshakeKind.Hello:
      return encodeHelloBody(body as Hello);
    case HandshakeKind.HelloAck:
      return encodeHelloAckBody(body as HelloAck);
    case HandshakeKind.Auth:
      return encodeAuthBody(body as Auth);
    case HandshakeKind.AuthOk:
      return encodeAuthOkBody(body as AuthOk);
    case HandshakeKind.Error:
      return encodeHandshakeErrorBody(body as HandshakeFailureBody);
    default:
      throw new HandshakeError(`handshake: unknown kind ${kind}`);
  }
}

export function decodeHandshakeBody(kind: HandshakeKind, body: Uint8Array): HandshakeBody {
  switch (kind) {
    case HandshakeKind.Hello:
      return decodeHelloBody(body);
    case HandshakeKind.HelloAck:
      return decodeHelloAckBody(body);
    case HandshakeKind.Auth:
      return decodeAuthBody(body);
    case HandshakeKind.AuthOk:
      return decodeAuthOkBody(body);
    case HandshakeKind.Error:
      return decodeHandshakeErrorBody(body);
    default:
      throw new HandshakeError(`handshake: unknown kind ${kind}`);
  }
}

export function encodeHandshakeMessage(kind: HandshakeKind, body: HandshakeBody): Uint8Array {
  const bodyBytes = encodeHandshakeBody(kind, body);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, kind],
      [2, bodyBytes],
    ]),
  );
}

export interface DecodedHandshakeMessage {
  kind: HandshakeKind;
  bodyBytes: Uint8Array;
  body: HandshakeBody;
}

export function decodeHandshakeMessage(data: Uint8Array): DecodedHandshakeMessage {
  const map = asMap(decodeCbor(data));
  const kindValue = getUint(map, 1);
  if (kindValue < 1 || kindValue > 5) throw new HandshakeError(`handshake: unknown kind ${kindValue}`);
  const kind = kindValue as HandshakeKind;
  const bodyBytes = getBytes(map, 2);
  return { kind, bodyBytes, body: decodeHandshakeBody(kind, bodyBytes) };
}

export function validatePairForBinding(method: BindingMethod, hello: Hello, ack: HelloAck): void {
  if (!bindingMethodValid(method)) throw new HandshakeError('handshake: unknown binding method');
  validateHello(hello);
  validateHelloAck(ack);
  if (hello.minVersion > PROTOCOL_VERSION || hello.maxVersion < PROTOCOL_VERSION) {
    throw new HandshakeError('handshake: no common protocol version');
  }
  if (ack.chosenVersion !== PROTOCOL_VERSION) throw new HandshakeError('handshake: server chose unsupported version');
  if (ack.chosenVersion < hello.minVersion || ack.chosenVersion > hello.maxVersion) {
    throw new HandshakeError('handshake: chosen version is outside client range');
  }
  if (method === BindingMethod.QUIC) {
    if (hello.ephPub !== undefined || ack.ephPub !== undefined) {
      throw new HandshakeError('handshake: eph_pub must be absent for QUIC binding');
    }
  } else {
    if (hello.ephPub?.length !== 32 || ack.ephPub?.length !== 32) {
      throw new HandshakeError('handshake: eph_pub must be 32 bytes for WSS binding');
    }
  }
}

export class UnknownPeerError extends HandshakeError {
  constructor() {
    super('handshake: unknown peer');
    this.name = 'UnknownPeerError';
  }
}

export interface HandshakeClientConfig {
  identity: DeviceIdentity;
  binding: BindingMethod;
  bindingData?: Uint8Array;
  capabilities: number | bigint;
  peerLookup: (deviceId: Uint8Array) => Uint8Array | undefined | null;
  allowUnpaired?: boolean;
  /**
   * Include Hello.id_pub even though a needs-pairing result will not be
   * accepted. A server that dropped this device can then answer
   * HelloAck{needs_pairing:true} instead of killing the handshake, which
   * gives the client durable evidence that the pairing was dissolved.
   */
  advertiseIdentity?: boolean;
  expectedServerId?: Uint8Array;
  random?: RandomBytes;
}

export interface HandshakeResult {
  peerDeviceId: Uint8Array;
  peerEd25519Public: Uint8Array;
  sessionId: Uint8Array;
  keyEpoch: number;
  capabilities: number | bigint;
  needsPairing: boolean;
  binding: BindingMethod;
  transcript: Uint8Array;
  c2s: Uint8Array;
  s2c: Uint8Array;
}

export class HandshakeClient {
  private readonly cfg: HandshakeClientConfig;
  private readonly bindingData: Uint8Array;
  readonly hello: Hello;
  readonly helloBody: Uint8Array;
  readonly helloWire: Uint8Array;
  private ephPrivate?: Uint8Array;
  private ack?: HelloAck;
  private serverPub?: Uint8Array;
  private transcript?: Uint8Array;
  private keys?: { c2s: Uint8Array; s2c: Uint8Array };
  private state: 'waitHelloAck' | 'waitAuthOk' | 'ready' = 'waitHelloAck';

  constructor(cfg: HandshakeClientConfig) {
    validateIdentity(cfg.identity);
    if (!bindingMethodValid(cfg.binding)) throw new HandshakeError('handshake: unknown binding method');
    if (cfg.binding === BindingMethod.QUIC) {
      if (cfg.bindingData?.length !== 32) throw new HandshakeError('handshake: QUIC binding data must be 32 bytes');
      this.bindingData = cfg.bindingData.slice();
    } else {
      this.bindingData = bindingDataWSS();
    }
    const random = cfg.random ?? randomBytes;
    const nonce = random(32);
    if (nonce.length < 32) throw new HandshakeError('handshake: random source returned too few bytes');
    let ephPub: Uint8Array | undefined;
    if (cfg.binding === BindingMethod.WSS) {
      const eph = random(32);
      if (eph.length < 32) throw new HandshakeError('handshake: random source returned too few bytes');
      const ephPrivate = eph.slice(0, 32);
      this.ephPrivate = ephPrivate;
      ephPub = x25519.getPublicKey(ephPrivate);
    }
    this.cfg = cfg;
    this.hello = {
      deviceId: cfg.identity.deviceId,
      minVersion: PROTOCOL_VERSION,
      maxVersion: PROTOCOL_VERSION,
      capabilities: cfg.capabilities,
      nonce,
      ephPub,
      idPub: cfg.allowUnpaired || cfg.advertiseIdentity ? cfg.identity.ed25519Public : undefined,
    };
    this.helloBody = encodeHelloBody(this.hello);
    this.helloWire = encodeHandshakeMessage(HandshakeKind.Hello, this.hello);
  }

  helloPayload(): Uint8Array {
    return this.helloWire.slice();
  }

  handleHelloAck(data: Uint8Array): Uint8Array {
    if (this.state !== 'waitHelloAck') throw new HandshakeError('handshake: unexpected state');
    const m = decodeHandshakeMessage(data);
    if (m.kind === HandshakeKind.Error) {
      const e = m.body as HandshakeFailureBody;
      throw new RemoteHandshakeError(e.code, e.reason, e.retryAfterMs);
    }
    if (m.kind !== HandshakeKind.HelloAck) throw new HandshakeError('handshake: expected HelloAck');
    const ack = m.body as HelloAck;
    validatePairForBinding(this.cfg.binding, this.hello, ack);
    if (bytesEqual(ack.deviceId, this.cfg.identity.deviceId))
      throw new HandshakeError('handshake: server device_id equals our own');
    if (this.cfg.expectedServerId && !bytesEqual(this.cfg.expectedServerId, ack.deviceId)) {
      throw new HandshakeError('handshake: server device_id does not match the invitation');
    }
    let serverPub: Uint8Array | undefined;
    try {
      serverPub = this.cfg.peerLookup(ack.deviceId) ?? undefined;
    } catch (err) {
      if (!(err instanceof UnknownPeerError)) throw err;
    }
    if (!serverPub) {
      if (!(this.cfg.allowUnpaired && ack.needsPairing && ack.idPub?.length === 32)) {
        throw new HandshakeError('handshake: unknown server did not provide pairing identity');
      }
      serverPub = ack.idPub.slice();
    } else if (ack.idPub && !bytesEqual(ack.idPub, serverPub)) {
      throw new HandshakeError('handshake: HelloAck.id_pub does not match the trusted server key');
    }
    if (serverPub.length !== 32 || !bytesEqual(deviceId(serverPub), ack.deviceId)) {
      throw new HandshakeError('handshake: server identity key does not match device_id');
    }
    const transcript = transcriptHash(this.cfg.binding, this.helloBody, m.bodyBytes, this.bindingData);
    let ikm: Uint8Array;
    if (this.cfg.binding === BindingMethod.QUIC) {
      ikm = this.bindingData;
    } else {
      if (!this.ephPrivate || ack.ephPub?.length !== 32)
        throw new HandshakeError('handshake: WSS binding lacks ephemeral keys');
      ikm = x25519SharedSecret(this.ephPrivate, ack.ephPub);
      this.ephPrivate.fill(0);
      this.ephPrivate = undefined;
    }
    const keys = deriveSessionKeys(ikm, transcript, this.hello.nonce, ack.nonce);
    const sig = signEd25519(this.cfg.identity, transcript);
    const authWire = encodeHandshakeMessage(HandshakeKind.Auth, { sig, sigScheme: 0 });
    this.ack = ack;
    this.serverPub = serverPub;
    this.transcript = transcript;
    this.keys = keys;
    this.state = 'waitAuthOk';
    return authWire;
  }

  handleAuthOk(data: Uint8Array): HandshakeResult {
    if (this.state !== 'waitAuthOk') throw new HandshakeError('handshake: unexpected state');
    const m = decodeHandshakeMessage(data);
    if (m.kind === HandshakeKind.Error) {
      const e = m.body as HandshakeFailureBody;
      throw new RemoteHandshakeError(e.code, e.reason, e.retryAfterMs);
    }
    if (m.kind !== HandshakeKind.AuthOk) throw new HandshakeError('handshake: expected AuthOk');
    const ok = m.body as AuthOk;
    if (!this.serverPub || !this.transcript || !this.keys || !this.ack)
      throw new HandshakeError('handshake: missing state');
    if (!verifyEd25519(this.serverPub, this.transcript, ok.sig))
      throw new HandshakeError('handshake: AuthOk signature verification failed');
    this.state = 'ready';
    return {
      peerDeviceId: this.ack.deviceId.slice(),
      peerEd25519Public: this.serverPub.slice(),
      sessionId: ok.sessionId.slice(),
      keyEpoch: ok.keyEpoch,
      capabilities: this.ack.capabilities,
      needsPairing: this.ack.needsPairing,
      binding: this.cfg.binding,
      transcript: this.transcript.slice(),
      c2s: this.keys.c2s.slice(),
      s2c: this.keys.s2c.slice(),
    };
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
