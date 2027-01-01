import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';
import { deviceId } from './ids';
import type { DeviceIdentity, RandomBytes } from './identity';
import { validateIdentity } from './identity';
import {
  PairingError,
  confirmTranscript,
  decodePairAccept,
  decodePairConfirm,
  decodePairHello,
  encodePairAccept,
  encodePairConfirm,
  encodePairHello,
  joinTokenHash,
  pairingSAS,
  pairingTranscript,
  validatePairHello,
  verifyPairConfirm,
  type PairAccept,
  type PairConfirm,
  type PairHello,
} from './pairing';
import {
  decodePairWrap,
  encodePairWrap,
  encodeKeyMaterial,
  openPairWrap,
  sealPairWrap,
  type KeyEntry,
  type PairWrap,
} from './pairwrap';
import { encodePairingURI, type PairingURI } from './pairing_uri';

export const DEFAULT_INVITATION_TTL_MS = 5 * 60 * 1000;
export const MAX_INVITATION_TTL_MS = 5 * 60 * 1000;

export class PairingStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingStateError';
  }
}

/** A relayed PairAccept belongs to another inviter, so this candidate ignores it. */
export class PairingInviterMismatchError extends PairingError {
  constructor(message = 'pairing: PairAccept is not from the invited device') {
    super(message);
    this.name = 'PairingInviterMismatchError';
  }
}

export interface PairingResult {
  groupId: Uint8Array;
  peerDeviceId: Uint8Array;
  peerEd25519Public: Uint8Array;
  peerX25519Public: Uint8Array;
  /** Optional display metadata advertised by the peer during pairing. */
  peerName?: string;
  peerPlatform?: number;
  keyEpoch: number;
  keys: KeyEntry[];
  /** Original wrap_C ciphertext; persist this (not plaintext keys) for unlock. */
  wrapC: Uint8Array;
  issuedAtMs: number;
  transcript: Uint8Array;
}

function copyEntries(entries: KeyEntry[]): KeyEntry[] {
  return entries.map((e) => ({ epoch: e.epoch, key: e.key.slice() }));
}
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export interface InvitationConfig {
  identity: DeviceIdentity;
  groupId: Uint8Array;
  keyEntries: KeyEntry[];
  epoch: number;
  ttlMs?: number;
  nowMs?: number;
  random?: RandomBytes;
}

export interface InvitationURIOptions {
  host?: string;
  webPort?: number;
  quicPort?: number;
  fingerprint?: Uint8Array;
  hubUrl?: string;
  hubQuicUrl?: string;
  hubDeviceId?: Uint8Array;
  hubEd25519Public?: Uint8Array;
}

/** Inviter-side one-time pairing credential. Stores only BLAKE3(join_token). */
export class Invitation {
  private used = false;
  private claimedBy?: Uint8Array;
  private readonly tokenHash: Uint8Array;
  private readonly identity: DeviceIdentity;
  private readonly _groupId: Uint8Array;
  private readonly _entries: KeyEntry[];
  private readonly _epoch: number;
  private readonly _issuedAtMs: number;
  private readonly _expiresAtMs: number;

  constructor(cfg: InvitationConfig, token: Uint8Array) {
    if (!cfg.keyEntries.length) throw new PairingError('pairing: empty key entries');
    encodeKeyMaterial(cfg.keyEntries);
    if (!cfg.keyEntries.some((e) => e.epoch === cfg.epoch))
      throw new PairingError('pairing: key entries do not include epoch');
    this.identity = cfg.identity;
    this._groupId = cfg.groupId.slice();
    this._entries = copyEntries(cfg.keyEntries);
    this._epoch = cfg.epoch;
    this._issuedAtMs = cfg.nowMs ?? Date.now();
    this._expiresAtMs = this._issuedAtMs + (cfg.ttlMs ?? DEFAULT_INVITATION_TTL_MS);
    this.tokenHash = joinTokenHash(token);
  }

  get groupId(): Uint8Array {
    return this._groupId.slice();
  }
  get epoch(): number {
    return this._epoch;
  }
  get issuedAtMs(): number {
    return this._issuedAtMs;
  }
  get expiresAtMs(): number {
    return this._expiresAtMs;
  }

  eligible(nowMs: number): boolean {
    return !this.used && nowMs < this._expiresAtMs;
  }

  /** Token check used by a LAN inviter to find the invitation a PairHello names. */
  matchesToken(token: Uint8Array): boolean {
    return token.length === 32 && equalBytes(joinTokenHash(token), this.tokenHash);
  }

  // Public token check for URI generation; PairHello claiming happens in claim().
  uri(token: Uint8Array, opts: InvitationURIOptions = {}): string {
    if (this.used) throw new PairingError('pairing: invitation already used');
    if (!equalBytes(joinTokenHash(token), this.tokenHash))
      throw new PairingError('pairing: join token does not match the invitation');
    const u: PairingURI = {
      groupId: this._groupId.slice(),
      inviterDeviceId: this.identity.deviceId.slice(),
      token: token.slice(),
      expiresAtMs: this._expiresAtMs,
    };
    if (opts.host !== undefined) u.host = opts.host;
    if (opts.webPort !== undefined) u.webPort = opts.webPort;
    if (opts.quicPort !== undefined) u.quicPort = opts.quicPort;
    if (opts.fingerprint !== undefined) u.fingerprint = opts.fingerprint.slice();
    if (opts.hubUrl !== undefined) u.hubUrl = opts.hubUrl;
    if (opts.hubQuicUrl !== undefined) u.hubQuicUrl = opts.hubQuicUrl;
    if (opts.hubDeviceId !== undefined) u.hubDeviceId = opts.hubDeviceId.slice();
    if (opts.hubEd25519Public !== undefined) u.hubEd25519Public = opts.hubEd25519Public.slice();
    return encodePairingURI(u);
  }

  claim(nowMs: number, tokenHash: Uint8Array, peerDeviceId?: Uint8Array): void {
    if (this.used) throw new PairingError('pairing: invitation already used');
    if (nowMs >= this._expiresAtMs) throw new PairingError('pairing: invitation expired');
    if (!equalBytes(tokenHash, this.tokenHash))
      throw new PairingError('pairing: join token does not match the invitation');
    this.used = true;
    if (peerDeviceId) this.claimedBy = peerDeviceId.slice();
  }

  /**
   * The service may reissue PairAccept to the same authenticated candidate
   * after its first connection dropped while the pending server is still
   * alive. The normal one-time claim rules then apply again.
   */
  reopenForRetry(peerDeviceId: Uint8Array, nowMs: number): boolean {
    if (!this.used || nowMs >= this._expiresAtMs || !this.claimedBy || !equalBytes(this.claimedBy, peerDeviceId))
      return false;
    this.used = false;
    this.claimedBy = undefined;
    return true;
  }

  /** Roll back reopenForRetry if building the replacement server failed. */
  restoreClaim(peerDeviceId: Uint8Array): void {
    if (this.used) return;
    this.used = true;
    this.claimedBy = peerDeviceId.slice();
  }

  get keyEntries(): KeyEntry[] {
    return copyEntries(this._entries);
  }
}

/** Create a fresh 256-bit join token and invitation state. */
export function createInvitation(
  cfg: InvitationConfig,
  random: RandomBytes = cfg.random ?? nobleRandomBytes,
): { invitation: Invitation; token: Uint8Array } {
  validateIdentity(cfg.identity);
  if (cfg.groupId.length !== 16) throw new PairingError('pairing: group_id must be 16 bytes');
  const ttl = cfg.ttlMs ?? DEFAULT_INVITATION_TTL_MS;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_INVITATION_TTL_MS)
    throw new PairingError('pairing: invalid invitation ttl');
  const now = cfg.nowMs ?? Date.now();
  encodeKeyMaterial(cfg.keyEntries);
  const token = random(32);
  if (token.length !== 32) throw new PairingError('pairing: random source returned too few bytes');
  const invitation = new Invitation({ ...cfg, ttlMs: ttl, nowMs: now }, token.slice());
  if (invitation.expiresAtMs <= invitation.issuedAtMs) throw new PairingError('pairing: invitation ttl is too short');
  return { invitation, token: token.slice() };
}

export interface PairingServerConfig {
  identity: DeviceIdentity;
  invitation: Invitation;
  peerEd25519Public: Uint8Array;
  /** This inviter's display name/platform, sent in PairAccept (optional). */
  name?: string;
  platform?: number;
  nowMs?: () => number;
  random?: RandomBytes;
}

/** Inviter side of PairHello -> PairAccept -> PairConfirm. */
export class PairingServer {
  private readonly identity: DeviceIdentity;
  private readonly invitation: Invitation;
  private readonly peer: Uint8Array;
  private readonly name?: string;
  private readonly platform?: number;
  private readonly now: () => number;
  private readonly random: RandomBytes;
  private state: 'waitHello' | 'waitConfirm' | 'done' = 'waitHello';
  private hello?: PairHello;
  private transcript?: Uint8Array;
  private wrap?: PairWrap;

  constructor(cfg: PairingServerConfig) {
    validateIdentity(cfg.identity);
    if (cfg.peerEd25519Public.length !== 32) throw new PairingError('pairing: peer Ed25519 key must be 32 bytes');
    if (equalBytes(deviceId(cfg.peerEd25519Public), cfg.identity.deviceId))
      throw new PairingError('pairing: cannot pair with our own device_id');
    this.identity = cfg.identity;
    this.invitation = cfg.invitation;
    this.peer = cfg.peerEd25519Public.slice();
    this.name = cfg.name;
    this.platform = cfg.platform;
    this.now = cfg.nowMs ?? (() => Date.now());
    this.random = cfg.random ?? nobleRandomBytes;
  }

  handleHello(data: Uint8Array): Uint8Array {
    if (this.state !== 'waitHello') throw new PairingStateError('pairing: unexpected state');
    const hello = decodePairHello(data);
    this.validateHello(hello);
    const nowMs = this.now();
    this.invitation.claim(nowMs, joinTokenHash(hello.joinToken), hello.deviceId);
    if (equalBytes(hello.deviceId, this.identity.deviceId)) throw new PairingError('pairing: peer is self');
    const nonceS = this.random(32);
    if (nonceS.length !== 32) throw new PairingError('pairing: random source returned too few bytes');
    const transcript = pairingTranscript({
      groupId: this.invitation.groupId,
      cDeviceId: hello.deviceId,
      cIdPub: hello.idPub,
      cXPub: hello.xPub,
      tDeviceId: this.identity.deviceId,
      tIdPub: this.identity.ed25519Public,
      tXPub: this.identity.x25519Public,
      nonceC: hello.nonce,
      nonceS,
      joinTokenHash: joinTokenHash(hello.joinToken),
    });
    const confirm = confirmTranscript(this.identity, transcript);
    const wrap = sealPairWrap({
      groupId: this.invitation.groupId,
      cDeviceId: hello.deviceId,
      tDeviceId: this.identity.deviceId,
      cXPub: hello.xPub,
      tXPriv: this.identity.x25519Private,
      epoch: this.invitation.epoch,
      entries: this.invitation.keyEntries,
      issuedAtMs: nowMs,
      nonce: this.random(24),
    });
    const accept: PairAccept = {
      idPub: this.identity.ed25519Public.slice(),
      xPub: this.identity.x25519Public.slice(),
      nonce: nonceS,
      confirm,
      wrapC: encodePairWrap(wrap),
    };
    if (this.name) accept.name = this.name;
    if (this.platform !== undefined) accept.platform = this.platform;
    const body = encodePairAccept(accept);
    this.hello = hello;
    this.transcript = transcript;
    this.wrap = wrap;
    this.state = 'waitConfirm';
    return body;
  }

  usesInvitation(invitation: Invitation): boolean {
    return this.invitation === invitation;
  }

  private validateHello(hello: PairHello): void {
    validatePairHello(hello);
    if (!equalBytes(hello.idPub, this.peer) || !equalBytes(hello.deviceId, deviceId(this.peer))) {
      throw new PairingError('pairing: PairHello identity does not match the handshake peer');
    }
  }

  sas(): string {
    if (this.state !== 'waitConfirm' || !this.transcript) throw new PairingStateError('pairing: unexpected state');
    return pairingSAS(this.transcript);
  }

  handleConfirm(data: Uint8Array): PairingResult {
    if (this.state !== 'waitConfirm' || !this.hello || !this.transcript || !this.wrap) {
      throw new PairingStateError('pairing: unexpected state');
    }
    const confirm = decodePairConfirm(data);
    if (!verifyPairConfirm(this.peer, this.transcript, confirm.confirm))
      throw new PairingError('pairing: invalid confirmation');
    const res: PairingResult = {
      groupId: this.invitation.groupId,
      peerDeviceId: this.hello.deviceId.slice(),
      peerEd25519Public: this.hello.idPub.slice(),
      peerX25519Public: this.hello.xPub.slice(),
      peerName: this.hello.name,
      peerPlatform: this.hello.platform,
      keyEpoch: this.invitation.epoch,
      keys: this.invitation.keyEntries,
      wrapC: encodePairWrap(this.wrap),
      issuedAtMs: this.wrap.issuedAtMs,
      transcript: this.transcript.slice(),
    };
    this.state = 'done';
    return res;
  }
}

export interface PairingClientConfig {
  identity: DeviceIdentity;
  groupId: Uint8Array;
  inviterDeviceId: Uint8Array;
  joinToken: Uint8Array;
  /** This candidate's display name/platform, sent in PairHello (optional). */
  name?: string;
  platform?: number;
  random?: RandomBytes;
}

/** Joiner side of PairHello -> PairAccept -> PairConfirm. */
export class PairingClient {
  private readonly config: PairingClientConfig;
  private readonly helloBody: Uint8Array;
  private readonly helloValue: PairHello;
  private readonly tokenHash: Uint8Array;
  private state: 'waitAccept' | 'ready' = 'waitAccept';

  constructor(cfg: PairingClientConfig) {
    validateIdentity(cfg.identity);
    if (cfg.groupId.length !== 16) throw new PairingError('pairing: group_id must be 16 bytes');
    if (cfg.inviterDeviceId.length !== 16) throw new PairingError('pairing: inviter device_id must be 16 bytes');
    if (cfg.joinToken.length !== 32) throw new PairingError('pairing: join_token must be 32 bytes');
    const random = cfg.random ?? nobleRandomBytes;
    const nonce = random(32);
    if (nonce.length !== 32) throw new PairingError('pairing: random source returned too few bytes');
    this.config = cfg;
    this.helloValue = {
      joinToken: cfg.joinToken.slice(),
      deviceId: cfg.identity.deviceId.slice(),
      idPub: cfg.identity.ed25519Public.slice(),
      xPub: cfg.identity.x25519Public.slice(),
      nonce,
    };
    if (cfg.name) this.helloValue.name = cfg.name;
    if (cfg.platform !== undefined) this.helloValue.platform = cfg.platform;
    this.helloBody = encodePairHello(this.helloValue);
    this.tokenHash = joinTokenHash(cfg.joinToken);
  }

  hello(): Uint8Array {
    return this.helloBody.slice();
  }

  handleAccept(data: Uint8Array): { confirm: Uint8Array; result: PairingResult } {
    if (this.state !== 'waitAccept') throw new PairingStateError('pairing: unexpected state');
    const accept = decodePairAccept(data);
    const tID = deviceId(accept.idPub);
    if (!equalBytes(tID, this.config.inviterDeviceId)) throw new PairingInviterMismatchError();
    if (equalBytes(tID, this.config.identity.deviceId)) throw new PairingError('pairing: PairAccept identity is self');
    const transcript = pairingTranscript({
      groupId: this.config.groupId,
      cDeviceId: this.helloValue.deviceId,
      cIdPub: this.helloValue.idPub,
      cXPub: this.helloValue.xPub,
      tDeviceId: tID,
      tIdPub: accept.idPub,
      tXPub: accept.xPub,
      nonceC: this.helloValue.nonce,
      nonceS: accept.nonce,
      joinTokenHash: this.tokenHash,
    });
    if (!verifyPairConfirm(accept.idPub, transcript, accept.confirm))
      throw new PairingError('pairing: invalid confirm_T');
    const wrap = decodePairWrap(accept.wrapC);
    const entries = openPairWrap(
      wrap,
      this.config.groupId,
      this.config.identity.deviceId,
      tID,
      this.config.identity.x25519Private,
      accept.xPub,
    );
    const confirm: PairConfirm = { confirm: confirmTranscript(this.config.identity, transcript), ack: true };
    const confirmBody = encodePairConfirm(confirm);
    this.state = 'ready';
    return {
      confirm: confirmBody,
      result: {
        groupId: this.config.groupId.slice(),
        peerDeviceId: tID,
        peerEd25519Public: accept.idPub.slice(),
        peerX25519Public: accept.xPub.slice(),
        peerName: accept.name,
        peerPlatform: accept.platform,
        keyEpoch: wrap.epoch,
        keys: entries,
        wrapC: accept.wrapC.slice(),
        issuedAtMs: wrap.issuedAtMs,
        transcript: transcript.slice(),
      },
    };
  }
}
