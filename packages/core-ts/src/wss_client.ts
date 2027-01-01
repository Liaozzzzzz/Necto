import { decodeFrame, encodeFrame, FrameType, isKnownFrameType, type Frame } from './frame';
import { HandshakeClient, type HandshakeResult, type HandshakeClientConfig } from './handshake_messages';
import { HandshakeKind } from './handshake_messages';
import { BindingMethod } from './handshake';
import { Session, checkPairingPolicy } from './session';
import { MessageTypes, SealedKind, encodeControl, type Control, type SealedMessage } from './message';

// RFC 6455 token (a slash is rejected by browser WebSocket APIs).
export const WSS_SUBPROTOCOL = 'necto.v1';
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;

export class WssError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WssError';
  }
}

type FrameWaiter = {
  resolve: (frame: Frame) => void;
  reject: (error: Error) => void;
};

const WSS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Minimal queued reader around a browser-compatible WebSocket. */
class FrameSocket {
  private queue: Uint8Array[] = [];
  private waiters: FrameWaiter[] = [];
  private failure: Error | null = null;
  private isClosed = false;
  private openPromise: Promise<void>;
  private dataChain: Promise<void> = Promise.resolve();

  constructor(private readonly ws: WebSocket) {
    ws.binaryType = 'arraybuffer';
    this.openPromise = new Promise<void>((resolve, reject) => {
      let opened = false;
      ws.addEventListener(
        'open',
        () => {
          opened = true;
          resolve();
        },
        { once: true },
      );
      ws.addEventListener('error', () => {
        const err = new WssError('websocket transport error');
        if (!opened) reject(err);
        this.fail(err);
      });
      ws.addEventListener('close', (ev: CloseEvent) => {
        this.isClosed = true;
        const err = new WssError(`websocket closed (${ev.code})`);
        this.fail(err);
        if (!opened) reject(err);
      });
    });
    ws.addEventListener('message', (ev: MessageEvent) => {
      this.dataChain = this.dataChain.then(async () => {
        try {
          const data = ev.data;
          let bytes: Uint8Array;
          if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
          else if (ArrayBuffer.isView(data))
            bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
          else if (typeof Blob !== 'undefined' && data instanceof Blob)
            bytes = new Uint8Array(await data.arrayBuffer());
          else throw new WssError('websocket received non-binary message');
          this.push(bytes);
        } catch (err) {
          this.fail(err instanceof Error ? err : new WssError(String(err)));
        }
      });
    });
  }

  async waitOpen(): Promise<void> {
    await this.openPromise;
  }

  private push(bytes: Uint8Array): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      try {
        waiter.resolve(decodeFrame(bytes));
      } catch (err) {
        waiter.reject(err instanceof Error ? err : new WssError(String(err)));
      }
      return;
    }
    try {
      this.queue.push(bytes);
    } catch (err) {
      this.fail(err instanceof Error ? err : new WssError(String(err)));
    }
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    const waiters = this.waiters.splice(0);
    for (const w of waiters) w.reject(error);
  }

  send(frame: Frame): void {
    if (this.isClosed) throw new WssError('websocket is closed');
    this.ws.send(encodeFrame(frame));
  }

  async waitForWritable(): Promise<void> {
    if (this.isClosed) throw new WssError('websocket is closed');
    const buffered = this.ws.bufferedAmount;
    if (typeof buffered !== 'number') return;
    while (this.ws.bufferedAmount > WSS_MAX_BUFFERED_BYTES) {
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => setTimeout(resolve, 8));
    }
    if (this.failure) throw this.failure;
  }

  nextFrame(): Promise<Frame> {
    if (this.queue.length > 0) {
      const bytes = this.queue.shift()!;
      try {
        return Promise.resolve(decodeFrame(bytes));
      } catch (err) {
        return Promise.reject(err);
      }
    }
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<Frame>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    try {
      this.ws.close(1000, 'bye');
    } catch {
      /* already closing */
    }
    const err = new WssError('websocket client closed');
    this.failure = err;
    for (const w of this.waiters.splice(0)) w.reject(err);
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, what: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new WssError(`timeout waiting for ${what}`)), timeoutMs);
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

export interface WssClientConfig extends Omit<HandshakeClientConfig, 'binding' | 'bindingData'> {
  handshakeTimeoutMs?: number;
}

/** A browser-compatible authenticated necto/1 WSS connection. */
export class WssClient {
  private closed = false;
  private chunkHandler?: (payload: Uint8Array) => void | Promise<void>;
  private constructor(
    private readonly socket: FrameSocket,
    private readonly session: Session,
    readonly result: HandshakeResult,
    readonly handshake: HandshakeClient,
    readonly selfDeviceId: Uint8Array,
  ) {}

  static async connect(url: string, config: WssClientConfig): Promise<WssClient> {
    const ws = new WebSocket(url, [WSS_SUBPROTOCOL]);
    const socket = new FrameSocket(ws);
    const timeoutMs = config.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    try {
      await withTimeout(socket.waitOpen(), timeoutMs, 'WebSocket open');
      const handshakeConfig: HandshakeClientConfig = {
        ...config,
        binding: BindingMethod.WSS,
      };
      const hs = new HandshakeClient(handshakeConfig);
      socket.send({ type: FrameType.Handshake, flags: 0, payload: hs.helloPayload() });
      const ackFrame = await withTimeout(socket.nextFrame(), timeoutMs, 'HelloAck');
      if (ackFrame.type !== FrameType.Handshake)
        throw new WssError(`expected HANDSHAKE(HelloAck), got frame ${ackFrame.type}`);
      const auth = hs.handleHelloAck(ackFrame.payload);
      socket.send({ type: FrameType.Handshake, flags: 0, payload: auth });
      const okFrame = await withTimeout(socket.nextFrame(), timeoutMs, 'AuthOk');
      if (okFrame.type !== FrameType.Handshake)
        throw new WssError(`expected HANDSHAKE(AuthOk), got frame ${okFrame.type}`);
      const result = hs.handleAuthOk(okFrame.payload);
      const session = Session.client(result.c2s, result.s2c);
      return new WssClient(socket, session, result, hs, config.identity.deviceId.slice());
    } catch (err) {
      socket.close();
      throw err;
    }
  }

  get needsPairing(): boolean {
    return this.result.needsPairing;
  }

  sendMessage(message: SealedMessage): void {
    if (this.closed) throw new WssError('connection is closed');
    this.socket.send(this.session.sealMessage(message));
  }

  sendEnvelope(envelopeBytes: Uint8Array): void {
    this.sendMessage({ kind: SealedKind.Envelope, payload: envelopeBytes });
  }

  sendControl(type: number, msg: Map<number, any>): void {
    const control: Control = { type, msg };
    const payload = encodeControl(control);
    this.sendMessage({ kind: SealedKind.Control, payload });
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
    this.sendPlainFrame(this.session.sealPayload(FrameType.BlobChunk, 0, payload));
    return this.socket.waitForWritable();
  }

  sendTransportPing(payload: Uint8Array): void {
    if (payload.length !== 8) throw new WssError('PING payload must be 8 bytes');
    this.sendPlainFrame({ type: FrameType.Ping, flags: 0, payload });
  }

  private sendPlainFrame(frame: Frame): void {
    if (this.closed) throw new WssError('connection is closed');
    this.socket.send(frame);
  }

  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {
    this.chunkHandler = handler;
  }

  async receiveMessage(): Promise<SealedMessage> {
    for (;;) {
      const frame = await this.socket.nextFrame();
      if (!isKnownFrameType(frame.type)) continue;
      switch (frame.type) {
        case FrameType.Ping:
          if (frame.payload.length !== 8) throw new WssError('PING payload must be 8 bytes');
          this.sendPlainFrame({ type: FrameType.Pong, flags: 0, payload: frame.payload });
          continue;
        case FrameType.Pong:
          continue;
        case FrameType.Close:
          throw new WssError('peer closed the WebSocket session');
        case FrameType.Sealed: {
          const message = this.session.openMessage(frame);
          checkPairingPolicy(message, this.result.needsPairing);
          return message;
        }
        case FrameType.BlobChunk: {
          const plaintext = this.session.openPayload(frame);
          if (!this.chunkHandler) throw new WssError('BLOB_CHUNK requires a chunk handler');
          await this.chunkHandler(plaintext);
          continue;
        }
        case FrameType.Handshake:
          throw new WssError('unexpected HANDSHAKE after ready');
        default:
          throw new WssError(`unexpected frame type ${frame.type}`);
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.session.close();
    } finally {
      this.socket.close();
    }
  }
}

export { HandshakeKind };
