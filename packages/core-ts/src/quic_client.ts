import {
  FRAME_HEADER_SIZE,
  FRAME_MAX_PAYLOAD,
  FrameType,
  decodeFrame,
  encodeFrame,
  isKnownFrameType,
  type Frame,
} from './frame';
import { HandshakeClient, type HandshakeClientConfig, type HandshakeResult } from './handshake_messages';
import { HandshakeServer } from './handshake_server';
import type { DeviceIdentity, RandomBytes } from './identity';
import { BindingMethod } from './handshake';
import { Session, checkPairingPolicy } from './session';
import { MessageTypes, SealedKind, encodeControl, type Control, type SealedMessage } from './message';

/** ALPN token shared with the desktop/hub QUIC binding. */
export const QUIC_ALPN = 'necto/1';
/** TLS exporter label from docs/protocol.md §2 / §4. */
export const QUIC_EXPORTER_LABEL = 'necto/1/bind';
export const DEFAULT_QUIC_HANDSHAKE_TIMEOUT_MS = 5000;
// One native bridge read can carry multiple small frames or one maximum
// payload frame. 64 KB reads made a 350 KB chunk cost six RPC round trips;
// asking for the complete frame size cuts that to one in the common case.
export const QUIC_FRAME_READ_SIZE = 1024 * 1024;

export class QuicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuicError';
  }
}

/**
 * A graceful peer-initiated close. This is expected at the end of a one-shot
 * probe or a direct session and should not be surfaced as a connection error.
 */
export class PeerClosedError extends QuicError {
  constructor(message = 'quic: peer closed the session') {
    super(message);
    this.name = 'PeerClosedError';
  }
}

/** Native receiver session returned when a direct file manifest is accepted. */
export interface NativeIncomingFileOpenResult {
  handle: number;
  size: number;
  path: string;
  /** Chunks already restored from the persistent CAS spool. */
  have?: Uint8Array[];
  /** True when the spool already contained every chunk and native staged it fully. */
  complete?: boolean;
  blobId?: Uint8Array;
}

/** Metadata returned after one native receiver chunk was stored. */
export interface NativeIncomingChunkProgress {
  transferId: string;
  index?: number;
  receivedBytes: number;
  receivedChunks: number;
  chunkCount: number;
  complete: boolean;
  blobId?: Uint8Array;
}

/** Outcome of opening one outer BLOB_CHUNK frame with a combined native call. */
export type NativeBlobChunkOutcome =
  { handled: true; progress: NativeIncomingChunkProgress } | { handled: false; plaintext: Uint8Array };

/** One processed incoming frame from the persistent native frame reader. */
export type NativeFrameReadResult =
  | { kind: 'frame'; type: number; flags: number; payload: Uint8Array }
  | { kind: 'blob'; chunkFrame: Uint8Array }
  | { kind: 'progress'; progress: NativeIncomingChunkProgress };

export function isPeerClosedError(value: unknown): value is PeerClosedError {
  return value instanceof PeerClosedError;
}

/**
 * The native QUIC bridge boundary. A Kotlin/JNI implementation wraps
 * cmd/quicbridge on Android; tests use an in-memory pair. Handles are opaque
 * numbers. read() returns an empty array at EOF and must reject if the handle
 * is closed or the stream fails.
 */
export interface QuicBridgePort {
  listen(addr: string, alpn: string): Promise<{ handle: number; address: string }>;
  accept(listener: number, timeoutMs?: number): Promise<number>;
  dial(addr: string, alpn: string, timeoutMs?: number): Promise<number>;
  openStream(conn: number): Promise<number>;
  acceptStream(conn: number, timeoutMs?: number): Promise<number>;
  read(stream: number, maxLen: number): Promise<Uint8Array>;
  write(stream: number, data: Uint8Array): Promise<void>;
  exportKeyingMaterial(conn: number, label: string, length: number): Promise<Uint8Array>;
  close(handle: number): Promise<void>;
  /**
   * Optional Android fast path: consume a Go-core prepared file, seal its
   * BLOB_CHUNK frames with the session send key and write them on one stream.
   * The session state machine and FileOffer still live in TypeScript.
   */
  uploadPreparedFile?(
    fileHandle: number,
    stream: number,
    sendKey: Uint8Array,
    direction: number,
  ): Promise<{ chunkCount: number; uploadedBytes: number }>;
  cancelPreparedFileUpload?(fileHandle: number): Promise<void>;
  /**
   * Optional native fast path for received file chunks. Decrypts the chunk,
   * verifies its CID and returns the plaintext without doing BLAKE3 and
   * XChaCha20-Poly1305 on the JavaScript thread.
   */
  openPreparedChunk?(
    fileKey: Uint8Array,
    contentId: Uint8Array,
    index: number,
    offset: number,
    ciphertext: Uint8Array,
    cid: Uint8Array,
    plainLen: number,
  ): Promise<Uint8Array>;
  /** Optional native fast path for a session-sealed BLOB_CHUNK frame. */
  openBlobPayload?(
    key: Uint8Array,
    direction: number,
    type: number,
    flags: number,
    payload: Uint8Array,
  ): Promise<Uint8Array>;
  /**
   * Optional Android fast path: create a receive session that decrypts,
   * verifies and writes chunks to a temp file natively. JS keeps only the
   * protocol state machine and presentation.
   */
  openIncomingFile?(
    manifest: Uint8Array,
    fileKey: Uint8Array,
    contentId: Uint8Array,
    transferId: Uint8Array,
  ): Promise<NativeIncomingFileOpenResult>;
  consumeIncomingFileChunk?(chunkFrame: Uint8Array): Promise<NativeIncomingChunkProgress | null>;
  closeIncomingFile?(handle: number): Promise<void>;
  /**
   * Optional Android fast path combining outer-frame decrypt and (when a
   * native receive session owns the transfer) chunk decrypt + temp-file write.
   * Non-staged hub chunks return their inner ChunkFrame bytes for JS fallback.
   */
  receiveBlobChunkFrame?(
    key: Uint8Array,
    direction: number,
    type: number,
    flags: number,
    payload: Uint8Array,
  ): Promise<NativeBlobChunkOutcome>;
  initNativeFrameReader?(stream: number, initialBytes: Uint8Array): Promise<void>;
  readNativeFrame?(stream: number, key: Uint8Array, direction: number): Promise<NativeFrameReadResult>;
  closeNativeFrameReader?(stream: number): Promise<void>;
  /** Native persistent transfer ledger/spool bridge, when available. */
  transferRequest?(method: string, payload: string): Promise<unknown>;
  /** Open the app-private transfers directory using the platform's filesDir. */
  openTransferStore?(): Promise<unknown>;
}

export interface QuicClientConfig extends Omit<HandshakeClientConfig, 'binding' | 'bindingData'> {
  handshakeTimeoutMs?: number;
  /** How long the native dial may wait for the QUIC/TLS handshake. */
  dialTimeoutMs?: number;
}

/** Strip the optional quic:// scheme and validate host:port. */
export function parseQuicEndpoint(endpoint: string): string {
  const value = endpoint.trim();
  if (value === '') throw new QuicError('quic: empty endpoint');
  if (value.includes('://')) {
    if (!value.startsWith('quic://')) throw new QuicError(`quic: unsupported endpoint scheme: ${value}`);
    const address = value.slice('quic://'.length);
    if (address === '' || address.includes('/')) throw new QuicError(`quic: invalid endpoint ${value}`);
    return address;
  }
  if (!value.includes(':') || value.includes('/')) throw new QuicError(`quic: endpoint needs host:port: ${value}`);
  return value;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new QuicError(`quic: timeout waiting for ${what}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function recordFrame(frame: Frame): Uint8Array {
  const bytes = encodeFrame(frame);
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length, false);
  out.set(bytes, 4);
  return out;
}

export async function writeFrame(bridge: QuicBridgePort, stream: number, frame: Frame): Promise<void> {
  await bridge.write(stream, recordFrame(frame));
}

/**
 * Reads 4-byte big-endian length-prefixed necto frames from one QUIC
 * bidirectional stream. The bridge is byte-oriented and never frames.
 */
export class QuicFrameReader {
  // A large read can carry a complete frame plus leftover bytes of the next
  // one. Reusing this fixed buffer avoids reallocating and copying the growing
  // prefix on every native bridge read.
  private readonly buffer = new Uint8Array(2 * (4 + FRAME_HEADER_SIZE + FRAME_MAX_PAYLOAD));
  private length = 0;

  constructor(
    private readonly bridge: QuicBridgePort,
    private readonly stream: number,
  ) {}

  async nextFrame(): Promise<Frame> {
    for (;;) {
      if (this.length >= 4) {
        const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, 4);
        const frameLength = view.getUint32(0, false);
        if (frameLength < FRAME_HEADER_SIZE || frameLength > FRAME_HEADER_SIZE + FRAME_MAX_PAYLOAD) {
          throw new QuicError(`quic: invalid frame record length ${frameLength}`);
        }
        if (this.length >= 4 + frameLength) {
          const frameBytes = this.buffer.slice(4, 4 + frameLength);
          const consumed = 4 + frameLength;
          this.buffer.copyWithin(0, consumed, this.length);
          this.length -= consumed;
          return decodeFrame(frameBytes);
        }
      }
      const request = Math.min(QUIC_FRAME_READ_SIZE, this.buffer.length - this.length);
      if (request <= 0) throw new QuicError('quic: frame buffer overflow');
      const chunk = await this.bridge.read(this.stream, request);
      if (chunk.length === 0) throw new PeerClosedError('quic: stream closed by peer');
      if (this.length + chunk.length > this.buffer.length) {
        throw new QuicError('quic: frame buffer overflow');
      }
      this.buffer.set(chunk, this.length);
      this.length += chunk.length;
    }
  }

  /** Bytes already read past the last returned frame, for a native reader handoff. */
  bufferedBytes(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/**
 * A necto/1 client over the native QUIC bridge. The handshake binds the
 * necto transcript to the TLS exporter for this exact connection
 * (binding_method=0x01, no eph_pub). After the four-message handshake, it
 * mirrors WssClient's message/control/chunk API so MemberSession can use
 * either transport.
 */
export class QuicClient {
  private readonly reader: QuicFrameReader;
  private writeQueue: Promise<void> = Promise.resolve();
  private writeFailure: Error | null = null;
  private accepting = true;
  private shutdownRequested = false;
  private nativeFrames = false;
  private chunkHandler?: (payload: Uint8Array) => void | Promise<void>;
  private nativeChunkHandler?: (progress: NativeIncomingChunkProgress) => void | Promise<void>;

  private constructor(
    private readonly bridge: QuicBridgePort,
    private readonly conn: number,
    private readonly stream: number,
    readonly result: HandshakeResult,
    private readonly session: Session,
    readonly selfDeviceId: Uint8Array,
    reader: QuicFrameReader,
  ) {
    this.reader = reader;
  }

  /**
   * Hand the post-handshake byte stream to the persistent native frame reader.
   * The handshake reader's already-buffered bytes are passed as the initial
   * buffer so no frame boundary is lost during the handoff.
   */
  async enableNativeFrameReader(): Promise<void> {
    if (!this.bridge.initNativeFrameReader || !this.bridge.readNativeFrame) return;
    try {
      await this.bridge.initNativeFrameReader(this.stream, this.reader.bufferedBytes());
      this.nativeFrames = true;
    } catch {
      if (this.bridge.closeNativeFrameReader) {
        await this.bridge.closeNativeFrameReader(this.stream).catch(() => undefined);
      }
      this.nativeFrames = false;
    }
  }

  static async connect(bridge: QuicBridgePort, endpoint: string, config: QuicClientConfig): Promise<QuicClient> {
    const address = parseQuicEndpoint(endpoint);
    const timeoutMs = config.handshakeTimeoutMs ?? DEFAULT_QUIC_HANDSHAKE_TIMEOUT_MS;
    let conn = 0;
    let stream = 0;
    try {
      conn = await bridge.dial(address, QUIC_ALPN, config.dialTimeoutMs ?? timeoutMs);
      stream = await bridge.openStream(conn);
      const exporter = await bridge.exportKeyingMaterial(conn, QUIC_EXPORTER_LABEL, 32);
      if (exporter.length !== 32) throw new QuicError('quic: exporter must be 32 bytes');

      const hsConfig: HandshakeClientConfig = {
        identity: config.identity,
        binding: BindingMethod.QUIC,
        bindingData: exporter,
        capabilities: config.capabilities,
        peerLookup: config.peerLookup,
        allowUnpaired: config.allowUnpaired,
        advertiseIdentity: config.advertiseIdentity,
        expectedServerId: config.expectedServerId,
        random: config.random,
      };
      const hs = new HandshakeClient(hsConfig);
      const reader = new QuicFrameReader(bridge, stream);
      await writeFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: hs.helloPayload() });
      const ackFrame = await withTimeout(reader.nextFrame(), timeoutMs, 'HelloAck');
      if (ackFrame.type !== FrameType.Handshake) {
        throw new QuicError(`quic: expected HANDSHAKE(HelloAck), got frame ${ackFrame.type}`);
      }
      const auth = hs.handleHelloAck(ackFrame.payload);
      await writeFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: auth });
      const okFrame = await withTimeout(reader.nextFrame(), timeoutMs, 'AuthOk');
      if (okFrame.type !== FrameType.Handshake) {
        throw new QuicError(`quic: expected HANDSHAKE(AuthOk), got frame ${okFrame.type}`);
      }
      const result = hs.handleAuthOk(okFrame.payload);
      const session = Session.client(result.c2s, result.s2c);
      const client = new QuicClient(bridge, conn, stream, result, session, config.identity.deviceId.slice(), reader);
      await client.enableNativeFrameReader();
      return client;
    } catch (err) {
      if (stream !== 0) await bridge.close(stream).catch(() => undefined);
      if (conn !== 0) await bridge.close(conn).catch(() => undefined);
      throw err;
    }
  }

  /** @internal Build a server-side connection from an accepted QUIC stream. */
  static fromAccepted(
    bridge: QuicBridgePort,
    conn: number,
    stream: number,
    result: HandshakeResult,
    session: Session,
    selfDeviceId: Uint8Array,
    reader: QuicFrameReader,
  ): QuicClient {
    return new QuicClient(bridge, conn, stream, result, session, selfDeviceId, reader);
  }

  get needsPairing(): boolean {
    return this.result.needsPairing;
  }

  private enqueue(frame: Frame): void {
    if (!this.accepting) throw new QuicError('quic: connection is closed');
    const record = recordFrame(frame);
    this.writeQueue = this.writeQueue
      .then(async () => {
        await this.bridge.write(this.stream, record);
      })
      .catch((err) => {
        this.writeFailure = err instanceof Error ? err : new QuicError(String(err));
        this.accepting = false;
        this.shutdownRequested = true;
        try {
          this.session.close();
        } catch {
          /* best effort */
        }
        void this.releaseHandles();
      });
  }

  private async releaseHandles(): Promise<void> {
    if (this.bridge.closeNativeFrameReader) {
      await this.bridge.closeNativeFrameReader(this.stream).catch(() => undefined);
    }
    await this.bridge.close(this.stream).catch(() => undefined);
    await this.bridge.close(this.conn).catch(() => undefined);
  }

  sendMessage(message: SealedMessage): void {
    this.enqueue(this.session.sealMessage(message));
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

  sendChunkFrame(payload: Uint8Array): Promise<void> {
    this.enqueue(this.session.sealPayload(FrameType.BlobChunk, 0, payload));
    return this.writeQueue;
  }

  /**
   * Upload already-sealed file chunks straight from a native preparer. Returns
   * null when the installed native bridge does not implement the fast path so
   * callers can fall back to the JS frame loop. The native side shares the
   * per-stream write lock with bridge.write(), so control frames may interleave
   * between MESSAGE records but never inside one.
   */
  async uploadPreparedFile(
    fileHandle: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ chunkCount: number; uploadedBytes: number } | null> {
    const upload = this.bridge.uploadPreparedFile;
    if (typeof upload !== 'function') return null;
    if (!this.accepting) throw new QuicError('quic: connection is closed');
    if (options.signal?.aborted) throw new QuicError('quic: prepared file upload cancelled');
    await this.writeQueue;
    if (this.writeFailure) throw this.writeFailure;
    if (options.signal?.aborted) throw new QuicError('quic: prepared file upload cancelled');
    const context = this.session.sendContextForNative();
    let aborted = false;
    const onAbort = (): void => {
      aborted = true;
      void this.bridge.cancelPreparedFileUpload?.(fileHandle).catch(() => undefined);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await upload.call(this.bridge, fileHandle, this.stream, context.key, context.direction);
      if (aborted || options.signal?.aborted) {
        throw new QuicError('quic: prepared file upload cancelled');
      }
      if (
        !Number.isSafeInteger(result.chunkCount) ||
        result.chunkCount < 0 ||
        !Number.isSafeInteger(result.uploadedBytes) ||
        result.uploadedBytes < 0
      ) {
        throw new QuicError('quic: native prepared file returned invalid counts');
      }
      return result;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      context.key.fill(0);
    }
  }

  sendTransportPing(payload: Uint8Array): void {
    if (payload.length !== 8) throw new QuicError('quic: PING payload must be 8 bytes');
    this.enqueue({ type: FrameType.Ping, flags: 0, payload: payload.slice() });
  }

  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {
    this.chunkHandler = handler;
  }

  setNativeChunkHandler(handler: ((progress: NativeIncomingChunkProgress) => void | Promise<void>) | undefined): void {
    this.nativeChunkHandler = handler;
  }

  private async nextIncomingFrame(): Promise<Frame | undefined> {
    if (!this.nativeFrames || !this.bridge.readNativeFrame) {
      return this.reader.nextFrame();
    }
    const context = this.session.receiveContextForNative();
    let result;
    try {
      result = await this.bridge.readNativeFrame(this.stream, context.key, context.direction);
    } finally {
      context.key.fill(0);
    }
    if (result.kind === 'progress') {
      if (!this.nativeChunkHandler) {
        throw new QuicError('quic: native BLOB_CHUNK requires a native chunk handler');
      }
      await this.nativeChunkHandler(result.progress);
      return undefined;
    }
    if (result.kind === 'blob') {
      if (!this.chunkHandler) throw new QuicError('quic: BLOB_CHUNK requires a chunk handler');
      await this.chunkHandler(result.chunkFrame);
      return undefined;
    }
    return {
      type: result.type as Frame['type'],
      flags: result.flags,
      payload: result.payload,
    };
  }

  async receiveMessage(): Promise<SealedMessage> {
    for (;;) {
      if (this.writeFailure) throw this.writeFailure;
      const frame = await this.nextIncomingFrame();
      if (!frame) continue;
      if (!isKnownFrameType(frame.type)) continue;
      switch (frame.type) {
        case FrameType.Ping:
          if (frame.payload.length !== 8) throw new QuicError('quic: PING payload must be 8 bytes');
          this.enqueue({ type: FrameType.Pong, flags: 0, payload: frame.payload.slice() });
          continue;
        case FrameType.Pong:
          continue;
        case FrameType.Close:
          throw new PeerClosedError();
        case FrameType.Sealed: {
          const message = this.session.openMessage(frame);
          checkPairingPolicy(message, this.result.needsPairing);
          return message;
        }
        case FrameType.BlobChunk: {
          if (this.bridge.receiveBlobChunkFrame) {
            const context = this.session.receiveContextForNative();
            let outcome;
            try {
              outcome = await this.bridge.receiveBlobChunkFrame(
                context.key,
                context.direction,
                frame.type,
                frame.flags,
                frame.payload,
              );
            } finally {
              context.key.fill(0);
            }
            if (outcome.handled) {
              if (!this.nativeChunkHandler) {
                throw new QuicError('quic: native BLOB_CHUNK requires a native chunk handler');
              }
              await this.nativeChunkHandler(outcome.progress);
              continue;
            }
            if (!this.chunkHandler) throw new QuicError('quic: BLOB_CHUNK requires a chunk handler');
            await this.chunkHandler(outcome.plaintext);
            continue;
          }
          let plaintext: Uint8Array;
          if (this.bridge.openBlobPayload) {
            const context = this.session.receiveContextForNative();
            try {
              plaintext = await this.bridge.openBlobPayload(
                context.key,
                context.direction,
                frame.type,
                frame.flags,
                frame.payload,
              );
            } finally {
              context.key.fill(0);
            }
          } else {
            plaintext = this.session.openPayload(frame);
          }
          if (!this.chunkHandler) throw new QuicError('quic: BLOB_CHUNK requires a chunk handler');
          await this.chunkHandler(plaintext);
          continue;
        }
        case FrameType.Handshake:
          throw new QuicError('quic: unexpected HANDSHAKE after ready');
        default:
          throw new QuicError(`quic: unexpected frame type ${frame.type}`);
      }
    }
  }

  /**
   * Stop accepting new sends and close the QUIC connection after queued
   * writes have been flushed. The synchronous close() mirrors WssClient for
   * callers that do not need to await shutdown.
   */
  async closeGracefully(): Promise<void> {
    if (this.shutdownRequested) return;
    this.shutdownRequested = true;
    this.accepting = false;
    try {
      await this.writeQueue;
    } catch {
      /* writeFailure already records the real error */
    }
    try {
      this.session.close();
    } finally {
      await this.releaseHandles();
    }
  }

  close(): void {
    if (this.shutdownRequested) return;
    this.shutdownRequested = true;
    this.accepting = false;
    void this.writeQueue
      .then(async () => {
        try {
          this.session.close();
        } catch {
          /* best effort */
        }
        await this.releaseHandles();
      })
      .catch(() => undefined);
  }

  /**
   * Tear the connection down immediately without waiting for queued writes.
   * A stuck native upload blocks one of those writes (it holds the stream
   * write lock while waiting for flow control), so close() would never reach
   * the handle release that unblocks it.
   */
  abort(): void {
    this.shutdownRequested = true;
    this.accepting = false;
    try {
      this.session.close();
    } catch {
      /* best effort */
    }
    void this.releaseHandles();
  }
}

export interface QuicServerConfig {
  identity: DeviceIdentity;
  capabilities: number | bigint;
  groupId?: Uint8Array;
  keyEpoch: number;
  peerLookup: (deviceId: Uint8Array) => Uint8Array | undefined | null;
  allowPairing?: boolean;
  random?: RandomBytes;
  nowMs?: () => number;
  /** 0 waits until a client connects; a positive value bounds accept(). */
  acceptTimeoutMs?: number;
  handshakeTimeoutMs?: number;
}

/**
 * Accepts inbound necto/1 QUIC connections on the native bridge. The listener
 * certificate is ephemeral; the caller authenticates the peer via the necto
 * four-message handshake (HandshakeServer) and the TLS exporter binding.
 */
export class QuicServer {
  private closed = false;

  private constructor(
    private readonly bridge: QuicBridgePort,
    private readonly listener: number,
    readonly address: string,
    private readonly config: QuicServerConfig,
  ) {}

  static async listen(bridge: QuicBridgePort, addr: string, config: QuicServerConfig): Promise<QuicServer> {
    const { handle, address } = await bridge.listen(addr, QUIC_ALPN);
    return new QuicServer(bridge, handle, address, config);
  }

  async accept(timeoutMs?: number): Promise<QuicClient> {
    if (this.closed) throw new QuicError('quic: server is closed');
    const handshakeTimeout = timeoutMs ?? this.config.handshakeTimeoutMs ?? DEFAULT_QUIC_HANDSHAKE_TIMEOUT_MS;
    const acceptTimeout = this.config.acceptTimeoutMs ?? 0;
    let conn = 0;
    let stream = 0;
    try {
      conn = await this.bridge.accept(this.listener, acceptTimeout);
      stream = await withTimeout(this.bridge.acceptStream(conn, handshakeTimeout), handshakeTimeout, 'inbound stream');
      const exporter = await this.bridge.exportKeyingMaterial(conn, QUIC_EXPORTER_LABEL, 32);
      if (exporter.length !== 32) throw new QuicError('quic: exporter must be 32 bytes');
      const hs = new HandshakeServer({
        identity: this.config.identity,
        binding: BindingMethod.QUIC,
        bindingData: exporter,
        capabilities: this.config.capabilities,
        groupId: this.config.groupId,
        keyEpoch: this.config.keyEpoch,
        peerLookup: this.config.peerLookup,
        allowPairing: this.config.allowPairing,
        random: this.config.random,
        nowMs: this.config.nowMs,
      });
      const reader = new QuicFrameReader(this.bridge, stream);
      const helloFrame = await withTimeout(reader.nextFrame(), handshakeTimeout, 'Hello');
      if (helloFrame.type !== FrameType.Handshake) {
        throw new QuicError(`quic: expected HANDSHAKE(Hello), got frame ${helloFrame.type}`);
      }
      const ack = hs.handleHello(helloFrame.payload);
      await writeFrame(this.bridge, stream, { type: FrameType.Handshake, flags: 0, payload: ack });
      const authFrame = await withTimeout(reader.nextFrame(), handshakeTimeout, 'Auth');
      if (authFrame.type !== FrameType.Handshake) {
        throw new QuicError(`quic: expected HANDSHAKE(Auth), got frame ${authFrame.type}`);
      }
      const { authOk, result } = hs.handleAuth(authFrame.payload);
      await writeFrame(this.bridge, stream, { type: FrameType.Handshake, flags: 0, payload: authOk });
      const session = Session.server(result.c2s, result.s2c);
      const client = QuicClient.fromAccepted(
        this.bridge,
        conn,
        stream,
        result,
        session,
        this.config.identity.deviceId.slice(),
        reader,
      );
      await client.enableNativeFrameReader();
      return client;
    } catch (err) {
      if (stream !== 0) await this.bridge.close(stream).catch(() => undefined);
      if (conn !== 0) await this.bridge.close(conn).catch(() => undefined);
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.bridge.close(this.listener);
  }
}
