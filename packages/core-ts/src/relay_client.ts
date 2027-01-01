import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';
import { FRAME_MAX_PAYLOAD, FrameType, decodeFrame, encodeFrame, type Frame } from './frame';
import { HandshakeClient, type HandshakeResult } from './handshake_messages';
import { BindingMethod } from './handshake';
import { HandshakeServer } from './handshake_server';
import {
  PeerClosedError,
  QuicError,
  QuicFrameReader,
  writeFrame,
  withTimeout,
  parseQuicEndpoint,
  QUIC_EXPORTER_LABEL,
  type QuicBridgePort,
} from './quic_client';
import { Session, checkPairingPolicy } from './session';
import { MessageTypes, SealedKind, encodeControl, type Control, type SealedMessage } from './message';
import { decodeRelayOpen, decodeRelayOpened, encodeRelayOpen, encodeRelayOpened } from './relay_frame';
import type { DeviceIdentity, RandomBytes } from './identity';
import type { MemberTransport } from './member_session';

/** QUIC ALPN of a dedicated NAS relay connection (protocol.md §2.2). */
export const RELAY_ALPN = 'necto/1-relay';
export const DEFAULT_RELAY_TIMEOUT_MS = 5000;

type RelayOuterConfig = {
  identity: DeviceIdentity;
  capabilities: number | bigint;
  random: RandomBytes;
  serverDeviceId: Uint8Array;
  serverPublicKey: Uint8Array;
  dialTimeoutMs?: number;
  handshakeTimeoutMs?: number;
};

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function randomStreamId(random: RandomBytes): number {
  const bytes = random(4);
  if (bytes.length < 4) throw new QuicError('relay: random source returned too few bytes');
  const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false);
  return value === 0 ? 1 : value;
}

/**
 * One dedicated QUIC connection to the NAS. After the ordinary NAS handshake,
 * the connection is repurposed as a relay pipe for one stream.
 */
class RelayEdge {
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly bridge: QuicBridgePort,
    private readonly conn: number,
    private readonly stream: number,
    private readonly reader: QuicFrameReader,
  ) {}

  static async connect(bridge: QuicBridgePort, endpoint: string, cfg: RelayOuterConfig): Promise<RelayEdge> {
    const address = parseQuicEndpoint(endpoint);
    const timeoutMs = cfg.handshakeTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;
    let conn = 0;
    let stream = 0;
    try {
      conn = await bridge.dial(address, RELAY_ALPN, cfg.dialTimeoutMs ?? timeoutMs);
      stream = await bridge.openStream(conn);
      const exporter = await bridge.exportKeyingMaterial(conn, QUIC_EXPORTER_LABEL, 32);
      if (exporter.length !== 32) throw new QuicError('relay: exporter must be 32 bytes');
      const hs = new HandshakeClient({
        identity: cfg.identity,
        binding: BindingMethod.QUIC,
        bindingData: exporter,
        capabilities: cfg.capabilities,
        peerLookup: (id) => (bytesEqual(id, cfg.serverDeviceId) ? cfg.serverPublicKey : undefined),
        expectedServerId: cfg.serverDeviceId,
        allowUnpaired: false,
        random: cfg.random,
      });
      const reader = new QuicFrameReader(bridge, stream);
      await writeFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: hs.helloPayload() });
      const ack = await withTimeout(reader.nextFrame(), timeoutMs, 'relay HelloAck');
      if (ack.type !== FrameType.Handshake) throw new QuicError(`relay: expected HANDSHAKE(HelloAck), got ${ack.type}`);
      const auth = hs.handleHelloAck(ack.payload);
      await writeFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: auth });
      const ok = await withTimeout(reader.nextFrame(), timeoutMs, 'relay AuthOk');
      if (ok.type !== FrameType.Handshake) throw new QuicError(`relay: expected HANDSHAKE(AuthOk), got ${ok.type}`);
      hs.handleAuthOk(ok.payload);
      return new RelayEdge(bridge, conn, stream, reader);
    } catch (err) {
      if (stream !== 0) await bridge.close(stream).catch(() => undefined);
      if (conn !== 0) await bridge.close(conn).catch(() => undefined);
      throw err;
    }
  }

  sendFrame(frame: Frame): Promise<void> {
    if (this.closed) return Promise.reject(new QuicError('relay: connection is closed'));
    this.writeChain = this.writeChain.then(() => writeFrame(this.bridge, this.stream, frame));
    return this.writeChain;
  }

  nextFrame(): Promise<Frame> {
    return this.reader.nextFrame();
  }

  /** Wrap one complete inner necto frame in RELAY_DATA. */
  async sendData(frame: Frame): Promise<void> {
    const inner = encodeFrame(frame);
    if (inner.length > FRAME_MAX_PAYLOAD) throw new QuicError('relay: inner frame does not fit in RELAY_DATA');
    await this.sendFrame({ type: FrameType.RelayData, flags: 0, payload: inner });
  }

  async nextData(): Promise<Frame> {
    for (;;) {
      const outer = await this.nextFrame();
      if (outer.type === FrameType.RelayData) return decodeFrame(outer.payload);
      if (outer.type === FrameType.Close) throw new PeerClosedError('relay: peer closed the relay stream');
      // PING/PONG and future control frames are not part of the inner stream.
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.writeChain;
    } catch {
      /* preserve the first failure */
    }
    await this.bridge.close(this.stream).catch(() => undefined);
    await this.bridge.close(this.conn).catch(() => undefined);
  }
}

export interface RelayClientConfig {
  identity: DeviceIdentity;
  capabilities: number | bigint;
  /** Resolves the target device public key (and any trusted peer). */
  peerLookup: (deviceId: Uint8Array) => Uint8Array | undefined | null;
  serverDeviceId: Uint8Array;
  serverPublicKey: Uint8Array;
  targetDeviceId: Uint8Array;
  random?: RandomBytes;
  dialTimeoutMs?: number;
  handshakeTimeoutMs?: number;
}

/**
 * An end-to-end peer connection relayed through the NAS. It implements the
 * same MemberTransport as QuicClient, so DeviceSession can use it with
 * directPeer: true. The inner handshake uses the ephemeral-X25519 binding
 * (BindingWSS, 0x02), because the two devices have no shared TLS exporter.
 */
export class RelayClient implements MemberTransport {
  private chunkHandler?: (payload: Uint8Array) => void | Promise<void>;
  private writeFailure: Error | null = null;
  private closed = false;

  private constructor(
    private readonly edge: RelayEdge,
    private readonly session: Session,
    readonly result: HandshakeResult,
    readonly selfDeviceId: Uint8Array,
  ) {}

  private static async handshake(
    edge: RelayEdge,
    cfg: RelayClientConfig,
    random: RandomBytes,
    timeoutMs: number,
  ): Promise<{ session: Session; result: HandshakeResult }> {
    const hs = new HandshakeClient({
      identity: cfg.identity,
      binding: BindingMethod.WSS,
      capabilities: cfg.capabilities,
      peerLookup: cfg.peerLookup,
      expectedServerId: cfg.targetDeviceId,
      allowUnpaired: false,
      random,
    });
    await edge.sendData({ type: FrameType.Handshake, flags: 0, payload: hs.helloPayload() });
    const ack = await withTimeout(edge.nextData(), timeoutMs, 'relay peer HelloAck');
    if (ack.type !== FrameType.Handshake)
      throw new QuicError(`relay: expected inner HANDSHAKE(HelloAck), got ${ack.type}`);
    const auth = hs.handleHelloAck(ack.payload);
    await edge.sendData({ type: FrameType.Handshake, flags: 0, payload: auth });
    const ok = await withTimeout(edge.nextData(), timeoutMs, 'relay peer AuthOk');
    if (ok.type !== FrameType.Handshake) throw new QuicError(`relay: expected inner HANDSHAKE(AuthOk), got ${ok.type}`);
    const result = hs.handleAuthOk(ok.payload);
    if (!bytesEqual(result.peerDeviceId, cfg.targetDeviceId)) {
      throw new QuicError('relay: inner peer identity differs from the requested target');
    }
    return { session: Session.client(result.c2s, result.s2c), result };
  }

  static async connect(bridge: QuicBridgePort, endpoint: string, cfg: RelayClientConfig): Promise<RelayClient> {
    const random = cfg.random ?? nobleRandomBytes;
    const timeoutMs = cfg.handshakeTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;
    const edge = await RelayEdge.connect(bridge, endpoint, {
      identity: cfg.identity,
      capabilities: cfg.capabilities,
      random,
      serverDeviceId: cfg.serverDeviceId,
      serverPublicKey: cfg.serverPublicKey,
      dialTimeoutMs: cfg.dialTimeoutMs,
      handshakeTimeoutMs: timeoutMs,
    });
    try {
      const streamId = randomStreamId(random);
      await edge.sendFrame({
        type: FrameType.RelayOpen,
        flags: 0,
        payload: encodeRelayOpen({ targetDevice: cfg.targetDeviceId, streamId }),
      });
      let accepted = false;
      while (!accepted) {
        const f = await withTimeout(edge.nextFrame(), timeoutMs, 'RELAY_OPENED');
        if (f.type !== FrameType.RelayOpened) continue;
        const opened = decodeRelayOpened(f.payload);
        if (opened.streamId !== streamId) continue;
        if (!opened.ok) throw new QuicError(`relay: NAS rejected relay: ${opened.reason ?? 'unknown'}`);
        accepted = true;
      }
      const { session, result } = await RelayClient.handshake(edge, cfg, random, timeoutMs);
      return new RelayClient(edge, session, result, cfg.identity.deviceId.slice());
    } catch (err) {
      await edge.close();
      throw err;
    }
  }

  /** @internal Build the responder side after the listener completed the handshake. */
  static fromAccepted(
    edge: RelayEdge,
    session: Session,
    result: HandshakeResult,
    selfDeviceId: Uint8Array,
  ): RelayClient {
    return new RelayClient(edge, session, result, selfDeviceId);
  }

  private enqueueData(frame: Frame): void {
    if (this.closed) throw new QuicError('relay: connection is closed');
    void this.edge.sendData(frame).catch((err) => {
      this.writeFailure = err instanceof Error ? err : new QuicError(String(err));
      this.closed = true;
    });
  }

  sendMessage(message: SealedMessage): void {
    this.enqueueData(this.session.sealMessage(message));
  }

  sendEnvelope(envelopeBytes: Uint8Array): void {
    this.sendMessage({ kind: SealedKind.Envelope, payload: envelopeBytes });
  }

  sendControl(type: number, msg: Map<number, any>): void {
    const control: Control = { type, msg };
    this.sendMessage({ kind: SealedKind.Control, payload: encodeControl(control) });
  }

  sendDeliveredAck(msgIds: Uint8Array[]): void {
    this.sendControl(
      MessageTypes.DeliveredAck,
      new Map<number, any>([
        [1, this.selfDeviceId],
        [2, msgIds],
      ]),
    );
  }

  sendChunkFrame(payload: Uint8Array): void {
    this.enqueueData(this.session.sealPayload(FrameType.BlobChunk, 0, payload));
  }

  sendTransportPing(payload: Uint8Array): void {
    if (payload.length !== 8) throw new QuicError('relay: PING payload must be 8 bytes');
    this.enqueueData({ type: FrameType.Ping, flags: 0, payload: payload.slice() });
  }

  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {
    this.chunkHandler = handler;
  }

  async receiveMessage(): Promise<SealedMessage> {
    for (;;) {
      if (this.writeFailure) throw this.writeFailure;
      const frame = await this.edge.nextData();
      switch (frame.type) {
        case FrameType.Ping:
          if (frame.payload.length !== 8) throw new QuicError('relay: PING payload must be 8 bytes');
          this.enqueueData({ type: FrameType.Pong, flags: 0, payload: frame.payload.slice() });
          continue;
        case FrameType.Pong:
          continue;
        case FrameType.Close:
          throw new PeerClosedError('relay: peer closed the session');
        case FrameType.Sealed: {
          const message = this.session.openMessage(frame);
          checkPairingPolicy(message, this.result.needsPairing);
          return message;
        }
        case FrameType.BlobChunk: {
          const plaintext = this.session.openPayload(frame);
          if (!this.chunkHandler) throw new QuicError('relay: BLOB_CHUNK requires a chunk handler');
          await this.chunkHandler(plaintext);
          continue;
        }
        case FrameType.Handshake:
          throw new QuicError('relay: unexpected inner HANDSHAKE after ready');
        default:
          throw new QuicError(`relay: unexpected inner frame type ${frame.type}`);
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.session.close();
    } catch {
      /* best effort */
    }
    void this.edge.close();
  }
}

export interface RelayListenerConfig {
  identity: DeviceIdentity;
  capabilities: number | bigint;
  peerLookup: (deviceId: Uint8Array) => Uint8Array | undefined | null;
  serverDeviceId: Uint8Array;
  serverPublicKey: Uint8Array;
  /** Direct/relay sessions are device-level; appendix A.1 leaves this unset. */
  groupId?: Uint8Array;
  keyEpoch: number;
  random?: RandomBytes;
  nowMs?: () => number;
  dialTimeoutMs?: number;
  handshakeTimeoutMs?: number;
}

/**
 * Registers this device as reachable through the NAS relay. One listener owns
 * one dedicated relay connection and accepts at most one initiator; callers
 * should create a new listener after accept() to remain reachable.
 */
export class RelayListener {
  private consumed = false;

  private constructor(
    private readonly edge: RelayEdge,
    private readonly cfg: RelayListenerConfig,
    private readonly random: RandomBytes,
  ) {}

  static async connect(bridge: QuicBridgePort, endpoint: string, cfg: RelayListenerConfig): Promise<RelayListener> {
    const random = cfg.random ?? nobleRandomBytes;
    const timeoutMs = cfg.handshakeTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;
    const edge = await RelayEdge.connect(bridge, endpoint, {
      identity: cfg.identity,
      capabilities: cfg.capabilities,
      random,
      serverDeviceId: cfg.serverDeviceId,
      serverPublicKey: cfg.serverPublicKey,
      dialTimeoutMs: cfg.dialTimeoutMs,
      handshakeTimeoutMs: timeoutMs,
    });
    try {
      await edge.sendFrame({
        type: FrameType.RelayOpen,
        flags: 0,
        payload: encodeRelayOpen({ targetDevice: cfg.identity.deviceId, streamId: 0 }),
      });
      const f = await withTimeout(edge.nextFrame(), timeoutMs, 'relay listener registration');
      if (f.type !== FrameType.RelayOpened) throw new QuicError('relay: listener registration was not acknowledged');
      const opened = decodeRelayOpened(f.payload);
      if (!opened.ok || opened.streamId !== 0) throw new QuicError('relay: NAS rejected listener registration');
      return new RelayListener(edge, cfg, random);
    } catch (err) {
      await edge.close();
      throw err;
    }
  }

  /** Wait for one relayed peer and complete its end-to-end handshake. */
  async accept(timeoutMs = 0): Promise<RelayClient> {
    if (this.consumed) throw new QuicError('relay: listener is already consumed');
    const timeout = timeoutMs > 0 ? timeoutMs : (this.cfg.handshakeTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS);
    const wait = (p: Promise<Frame>) => (timeoutMs > 0 ? withTimeout(p, timeoutMs, 'relay offer') : p);
    let offer: { targetDevice: Uint8Array; streamId: number };
    for (;;) {
      const f = await wait(this.edge.nextFrame());
      if (f.type === FrameType.RelayOpen) {
        offer = decodeRelayOpen(f.payload);
        break;
      }
    }
    if (bytesEqual(offer.targetDevice, this.cfg.identity.deviceId) || offer.streamId === 0) {
      throw new QuicError('relay: malformed relay offer');
    }
    await this.edge.sendFrame({
      type: FrameType.RelayOpened,
      flags: 0,
      payload: encodeRelayOpened({ streamId: offer.streamId, ok: true }),
    });
    this.consumed = true;
    const hs = new HandshakeServer({
      identity: this.cfg.identity,
      binding: BindingMethod.WSS,
      capabilities: this.cfg.capabilities,
      groupId: this.cfg.groupId,
      keyEpoch: this.cfg.keyEpoch,
      peerLookup: this.cfg.peerLookup,
      allowPairing: false,
      random: this.random,
      nowMs: this.cfg.nowMs,
    });
    const hello = await withTimeout(this.edge.nextData(), timeout, 'relay peer Hello');
    if (hello.type !== FrameType.Handshake) throw new QuicError('relay: inner first frame must be HANDSHAKE');
    const ack = hs.handleHello(hello.payload);
    await this.edge.sendData({ type: FrameType.Handshake, flags: 0, payload: ack });
    const auth = await withTimeout(this.edge.nextData(), timeout, 'relay peer Auth');
    if (auth.type !== FrameType.Handshake) throw new QuicError('relay: inner second frame must be HANDSHAKE(Auth)');
    const { authOk, result } = hs.handleAuth(auth.payload);
    await this.edge.sendData({ type: FrameType.Handshake, flags: 0, payload: authOk });
    if (!bytesEqual(result.peerDeviceId, offer.targetDevice)) {
      throw new QuicError('relay: inner peer identity differs from the relay offer');
    }
    const session = Session.server(result.c2s, result.s2c);
    return RelayClient.fromAccepted(this.edge, session, result, this.cfg.identity.deviceId.slice());
  }

  close(): void {
    if (this.consumed) return;
    this.consumed = true;
    void this.edge.close();
  }
}
