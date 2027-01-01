import { randomBytes } from '@noble/hashes/utils.js';
import {
  decodeControl,
  decodeSealedMessage,
  encodeControl,
  encodeSealedMessage,
  MessageTypes,
  SealedKind,
  type Control,
  type SealedMessage,
} from './message';
import {
  DIRECTION_C2S,
  DIRECTION_S2C,
  FRAME_MAX_PAYLOAD,
  FrameType,
  openPayload,
  sealPayload,
  type Frame,
} from './frame';
import { NONCE_SIZE } from './crypto';

export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionError';
  }
}

type RandomBytes = (length: number) => Uint8Array;

export class Session {
  private sendKey: Uint8Array;
  private recvKey: Uint8Array;
  private sendDir: number;
  private recvDir: number;
  private closed = false;

  private constructor(c2s: Uint8Array, s2c: Uint8Array, server: boolean) {
    if (c2s.length !== 32 || s2c.length !== 32) throw new SessionError('session: c2s/s2c keys must be 32 bytes');
    this.sendKey = server ? s2c.slice() : c2s.slice();
    this.recvKey = server ? c2s.slice() : s2c.slice();
    this.sendDir = server ? DIRECTION_S2C : DIRECTION_C2S;
    this.recvDir = server ? DIRECTION_C2S : DIRECTION_S2C;
  }

  static client(c2s: Uint8Array, s2c: Uint8Array): Session {
    return new Session(c2s, s2c, false);
  }
  static server(c2s: Uint8Array, s2c: Uint8Array): Session {
    return new Session(c2s, s2c, true);
  }

  private ensureOpen(): void {
    if (this.closed) throw new SessionError('session: session is closed');
  }

  sealMessage(message: SealedMessage, flags = 0, nonce?: Uint8Array, random: RandomBytes = randomBytes): Frame {
    this.ensureOpen();
    const plaintext = encodeSealedMessage(message);
    const n = nonce ?? random(NONCE_SIZE);
    if (n.length !== NONCE_SIZE) throw new SessionError('session: nonce must be 24 bytes');
    const sealed = sealPayload(this.sendKey, FrameType.Sealed, flags, plaintext, this.sendDir, n);
    return sealed.frame;
  }

  openMessage(frame: Frame): SealedMessage {
    this.ensureOpen();
    if (frame.type !== FrameType.Sealed) throw new SessionError('session: frame type is not SEALED');
    const plain = openPayload(this.recvKey, frame, this.recvDir);
    return decodeSealedMessage(plain);
  }

  sealPayload(
    frameType: number,
    flags: number,
    plaintext: Uint8Array,
    nonce?: Uint8Array,
    random: RandomBytes = randomBytes,
  ): Frame {
    this.ensureOpen();
    if (plaintext.length + NONCE_SIZE + 16 > FRAME_MAX_PAYLOAD) throw new SessionError('session: payload too large');
    const n = nonce ?? random(NONCE_SIZE);
    if (n.length !== NONCE_SIZE) throw new SessionError('session: nonce must be 24 bytes');
    return sealPayload(this.sendKey, frameType, flags, plaintext, this.sendDir, n).frame;
  }

  /**
   * Copy of the outbound key and direction for a transport-native sealing
   * helper. Callers must zero the returned copy after handing it off. Only the
   * Android QUIC bridge uses this; normal session frames stay in this class.
   */
  sendContextForNative(): { key: Uint8Array; direction: number } {
    this.ensureOpen();
    return { key: this.sendKey.slice(), direction: this.sendDir };
  }

  /**
   * Copy of the inbound key and direction for a transport-native open helper.
   * Callers must zero the returned copy after handing it off.
   */
  receiveContextForNative(): { key: Uint8Array; direction: number } {
    this.ensureOpen();
    return { key: this.recvKey.slice(), direction: this.recvDir };
  }

  openPayload(frame: Frame): Uint8Array {
    this.ensureOpen();
    return openPayload(this.recvKey, frame, this.recvDir);
  }

  sealControl(control: Control, flags = 0, nonce?: Uint8Array, random: RandomBytes = randomBytes): Frame {
    return this.sealMessage({ kind: SealedKind.Control, payload: encodeControl(control) }, flags, nonce, random);
  }

  openControl(frame: Frame): Control {
    const m = this.openMessage(frame);
    if (m.kind !== SealedKind.Control) throw new SessionError('session: message kind is not Control');
    return decodeControl(m.payload);
  }

  close(): void {
    this.sendKey.fill(0);
    this.recvKey.fill(0);
    this.closed = true;
  }
}

const UNPAIRED_ALLOWED = new Set<number>([
  MessageTypes.PairHello,
  MessageTypes.PairAccept,
  MessageTypes.PairConfirm,
  MessageTypes.PairReject,
  MessageTypes.PairRequest,
  MessageTypes.PairOffer,
  MessageTypes.DevList,
]);

/** Enforce the needs_pairing rule: only Pair* or DevList Control messages. */
export function checkPairingPolicy(message: SealedMessage, needsPairing: boolean): void {
  if (!needsPairing) return;
  if (message.kind !== SealedKind.Control) {
    throw new SessionError('session: peer is not paired; only Control Pair*/DevList is allowed');
  }
  const control = decodeControl(message.payload);
  if (!UNPAIRED_ALLOWED.has(control.type)) {
    throw new SessionError(`session: control 0x${control.type.toString(16)} is not allowed before pairing`);
  }
}
