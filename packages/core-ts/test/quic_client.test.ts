import { describe, expect, it } from 'vitest';
import {
  BindingMethod,
  FrameType,
  HandshakeKind,
  MessageTypes,
  PeerClosedError,
  QUIC_EXPORTER_LABEL,
  QuicClient,
  QuicError,
  QuicFrameReader,
  QuicServer,
  SealedKind,
  Session,
  decodeControl,
  decodeFrame,
  decodeHandshakeMessage,
  deriveSessionKeys,
  encodeFrame,
  encodeHandshakeMessage,
  encodeHelloAckBody,
  isPeerClosedError,
  parseQuicEndpoint,
  signEd25519,
  transcriptHash,
  verifyEd25519,
  sealPayload,
  openPayload,
  type Frame,
  type Hello,
  type HelloAck,
  type NativeFrameReadResult,
  type QuicBridgePort,
} from '../src';
import { generateIdentity, type DeviceIdentity } from '../src/identity';

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function record(frame: Frame): Uint8Array {
  const bytes = encodeFrame(frame);
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length, false);
  out.set(bytes, 4);
  return out;
}

async function readExact(bridge: QuicBridgePort, stream: number, n: number): Promise<Uint8Array> {
  const out = new Uint8Array(n);
  let offset = 0;
  while (offset < n) {
    const chunk = await bridge.read(stream, n - offset);
    if (chunk.length === 0) throw new Error('unexpected EOF');
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function nextFrame(bridge: QuicBridgePort, stream: number): Promise<Frame> {
  const prefix = await readExact(bridge, stream, 4);
  const length = new DataView(prefix.buffer, prefix.byteOffset, 4).getUint32(0, false);
  return decodeFrame(await readExact(bridge, stream, length));
}

interface Waiter<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface FakeListener {
  address: string;
  queue: number[];
  waiters: Waiter<number>[];
  closed: boolean;
}

interface FakeConn {
  peer: number;
  exporter: Uint8Array;
  pendingStreams: number[];
  streamWaiters: Waiter<number>[];
  streams: number[];
  closed: boolean;
}

interface FakeStream {
  peer: number;
  inbox: Uint8Array;
  eof: boolean;
  closed: boolean;
  waiters: { resolve: () => void; reject: (err: Error) => void }[];
}

/**
 * In-memory stand-in for the native QUIC bridge. It models two connected
 * handles and one bidirectional stream pair, plus a per-connection exporter
 * shared by both sides. It is intentionally dumb about necto: the test
 * server runs the real QUIC-binding handshake itself.
 */
class FakeQuicBridge implements QuicBridgePort {
  private nextHandle = 1;
  private readonly listeners = new Map<number, FakeListener>();
  private readonly conns = new Map<number, FakeConn>();
  private readonly streams = new Map<number, FakeStream>();

  private waiter<T>(waiters: Waiter<T>[], timeoutMs: number | undefined, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter<T> = { resolve, reject };
      if (timeoutMs !== undefined && timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`fake bridge: timeout waiting for ${what}`));
        }, timeoutMs);
      }
      waiters.push(waiter);
    });
  }

  async listen(addr: string, _alpn: string): Promise<{ handle: number; address: string }> {
    const handle = this.nextHandle++;
    this.listeners.set(handle, { address: addr, queue: [], waiters: [], closed: false });
    return { handle, address: addr };
  }

  async dial(addr: string, _alpn: string, timeoutMs?: number): Promise<number> {
    let listener: FakeListener | undefined;
    let listenerHandle = 0;
    for (const [handle, candidate] of this.listeners) {
      if (!candidate.closed && candidate.address === addr) {
        listener = candidate;
        listenerHandle = handle;
        break;
      }
    }
    if (!listener) throw new Error(`fake bridge: no listener at ${addr}`);
    void listenerHandle;
    const client = this.nextHandle++;
    const server = this.nextHandle++;
    const exporter = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 7) & 0xff);
    this.conns.set(client, {
      peer: server,
      exporter,
      pendingStreams: [],
      streamWaiters: [],
      streams: [],
      closed: false,
    });
    this.conns.set(server, {
      peer: client,
      exporter,
      pendingStreams: [],
      streamWaiters: [],
      streams: [],
      closed: false,
    });
    const waiter = listener.waiters.shift();
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(server);
    } else {
      listener.queue.push(server);
    }
    void timeoutMs;
    return client;
  }

  async accept(listenerHandle: number, timeoutMs?: number): Promise<number> {
    const listener = this.listeners.get(listenerHandle);
    if (!listener || listener.closed) throw new Error('fake bridge: bad listener');
    const queued = listener.queue.shift();
    if (queued !== undefined) return queued;
    return this.waiter(listener.waiters, timeoutMs, 'connection');
  }

  async openStream(connHandle: number): Promise<number> {
    const conn = this.conns.get(connHandle);
    if (!conn || conn.closed) throw new Error('fake bridge: bad connection');
    const local = this.nextHandle++;
    const remote = this.nextHandle++;
    this.streams.set(local, { peer: remote, inbox: new Uint8Array(0), eof: false, closed: false, waiters: [] });
    this.streams.set(remote, { peer: local, inbox: new Uint8Array(0), eof: false, closed: false, waiters: [] });
    conn.streams.push(local);
    const peerConn = this.conns.get(conn.peer)!;
    peerConn.streams.push(remote);
    const waiter = peerConn.streamWaiters.shift();
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(remote);
    } else {
      peerConn.pendingStreams.push(remote);
    }
    return local;
  }

  async acceptStream(connHandle: number, timeoutMs?: number): Promise<number> {
    const conn = this.conns.get(connHandle);
    if (!conn || conn.closed) throw new Error('fake bridge: bad connection');
    const queued = conn.pendingStreams.shift();
    if (queued !== undefined) return queued;
    return this.waiter(conn.streamWaiters, timeoutMs, 'stream');
  }

  async read(streamHandle: number, maxLen: number): Promise<Uint8Array> {
    for (;;) {
      const stream = this.streams.get(streamHandle);
      if (!stream || stream.closed) throw new Error('fake bridge: bad stream');
      if (stream.inbox.length > 0) {
        const n = Math.min(maxLen, stream.inbox.length);
        const out = stream.inbox.slice(0, n);
        stream.inbox = stream.inbox.slice(n);
        return out;
      }
      if (stream.eof) return new Uint8Array(0);
      await new Promise<void>((resolve, reject) => {
        stream.waiters.push({ resolve, reject });
      });
    }
  }

  async write(streamHandle: number, data: Uint8Array): Promise<void> {
    const stream = this.streams.get(streamHandle);
    if (!stream || stream.closed) throw new Error('fake bridge: bad stream');
    const peer = this.streams.get(stream.peer);
    if (!peer || peer.closed || peer.eof) throw new Error('fake bridge: peer stream is closed');
    peer.inbox = concat(peer.inbox, data.slice());
    const waiters = peer.waiters.splice(0);
    for (const waiter of waiters) waiter.resolve();
  }

  async exportKeyingMaterial(connHandle: number, label: string, length: number): Promise<Uint8Array> {
    const conn = this.conns.get(connHandle);
    if (!conn || conn.closed) throw new Error('fake bridge: bad connection');
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = conn.exporter[i % 32] ^ (label.charCodeAt(i % label.length) & 0xff);
    return out;
  }

  async close(handle: number): Promise<void> {
    const listener = this.listeners.get(handle);
    if (listener) {
      listener.closed = true;
      for (const waiter of listener.waiters.splice(0)) {
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.reject(new Error('fake bridge: listener closed'));
      }
      return;
    }
    const conn = this.conns.get(handle);
    if (conn) {
      conn.closed = true;
      for (const waiter of conn.streamWaiters.splice(0)) {
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.reject(new Error('fake bridge: connection closed'));
      }
      for (const streamHandle of conn.streams) {
        const stream = this.streams.get(streamHandle);
        if (stream) {
          stream.closed = true;
          for (const waiter of stream.waiters.splice(0)) waiter.reject(new Error('fake bridge: connection closed'));
        }
      }
      return;
    }
    const stream = this.streams.get(handle);
    if (stream) {
      stream.closed = true;
      for (const waiter of stream.waiters.splice(0)) waiter.reject(new Error('fake bridge: stream closed'));
      const peer = this.streams.get(stream.peer);
      if (peer) {
        peer.eof = true;
        for (const waiter of peer.waiters.splice(0)) waiter.resolve();
      }
    }
  }
}

async function serveQuicHandshake(
  bridge: FakeQuicBridge,
  conn: number,
  stream: number,
  serverIdentity: DeviceIdentity,
  clientIdentity: DeviceIdentity,
  groupId: Uint8Array,
): Promise<{ session: Session; transcript: Uint8Array; bindingData: Uint8Array }> {
  const helloFrame = await nextFrame(bridge, stream);
  expect(helloFrame.type).toBe(FrameType.Handshake);
  const helloMsg = decodeHandshakeMessage(helloFrame.payload);
  expect(helloMsg.kind).toBe(HandshakeKind.Hello);
  const hello = helloMsg.body as Hello;
  expect(hello.ephPub).toBeUndefined();
  expect(hello.idPub).toBeUndefined();

  const bindingData = await bridge.exportKeyingMaterial(conn, QUIC_EXPORTER_LABEL, 32);
  const serverNonce = Uint8Array.from({ length: 32 }, (_, i) => (0x80 + i) & 0xff);
  const ack: HelloAck = {
    deviceId: serverIdentity.deviceId,
    chosenVersion: 1,
    capabilities: 0x1b,
    nonce: serverNonce,
    serverTimeMs: 1_766_000_000_000,
    needsPairing: false,
    groupId,
    idPub: serverIdentity.ed25519Public,
  };
  const ackBody = encodeHelloAckBody(ack);
  await bridge.write(
    stream,
    record({
      type: FrameType.Handshake,
      flags: 0,
      payload: encodeHandshakeMessage(HandshakeKind.HelloAck, ack),
    }),
  );
  const transcript = transcriptHash(BindingMethod.QUIC, helloMsg.bodyBytes, ackBody, bindingData);
  const keys = deriveSessionKeys(bindingData, transcript, hello.nonce, serverNonce);

  const authFrame = await nextFrame(bridge, stream);
  expect(authFrame.type).toBe(FrameType.Handshake);
  const authMsg = decodeHandshakeMessage(authFrame.payload);
  expect(authMsg.kind).toBe(HandshakeKind.Auth);
  const auth = authMsg.body as { sig: Uint8Array; sigScheme: number };
  expect(verifyEd25519(clientIdentity.ed25519Public, transcript, auth.sig)).toBe(true);

  const okBody = {
    sig: signEd25519(serverIdentity, transcript),
    sessionId: Uint8Array.from({ length: 16 }, (_, i) => i + 0x50),
    keyEpoch: 3,
  };
  await bridge.write(
    stream,
    record({
      type: FrameType.Handshake,
      flags: 0,
      payload: encodeHandshakeMessage(HandshakeKind.AuthOk, okBody),
    }),
  );
  return { session: Session.server(keys.c2s, keys.s2c), transcript, bindingData };
}

describe('QuicClient over the native bridge boundary', () => {
  it('runs the QUIC-bound four-message handshake and exchanges sealed messages', async () => {
    const bridge = new FakeQuicBridge();
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const groupId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x20);
    const { handle: listener, address } = await bridge.listen('hub.test:4433', 'necto/1');

    const serverPromise = (async () => {
      const serverConn = await bridge.accept(listener);
      const serverStream = await bridge.acceptStream(serverConn);
      const handshake = await serveQuicHandshake(
        bridge,
        serverConn,
        serverStream,
        serverIdentity,
        clientIdentity,
        groupId,
      );
      return { serverConn, serverStream, ...handshake };
    })();

    const client = await QuicClient.connect(bridge, `quic://${address}`, {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    const server = await serverPromise;

    expect(client.needsPairing).toBe(false);
    expect(client.result.peerDeviceId).toEqual(serverIdentity.deviceId);
    expect(client.result.peerEd25519Public).toEqual(serverIdentity.ed25519Public);
    expect(client.result.binding).toBe(BindingMethod.QUIC);
    expect(client.result.keyEpoch).toBe(3);

    const nonce = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
    client.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, nonce],
        [2, 123],
      ]),
    );
    const received = await nextFrame(bridge, server.serverStream);
    expect(received.type).toBe(FrameType.Sealed);
    const sealed = server.session.openMessage(received);
    expect(sealed.kind).toBe(SealedKind.Control);
    const control = decodeControl(sealed.payload);
    expect(control.type).toBe(MessageTypes.Ping);
    expect(control.msg.get(1)).toEqual(nonce);

    await bridge.write(
      server.serverStream,
      record(
        server.session.sealControl({
          type: MessageTypes.Pong,
          msg: new Map<number, any>([
            [1, nonce],
            [2, 123],
          ]),
        }),
      ),
    );
    const pong = await client.receiveMessage();
    expect(pong.kind).toBe(SealedKind.Control);
    expect(decodeControl(pong.payload).type).toBe(MessageTypes.Pong);

    const chunks: Uint8Array[] = [];
    client.setChunkHandler((payload) => {
      chunks.push(payload);
    });
    let nativeOpened = 0;
    (bridge as QuicBridgePort).openBlobPayload = async (key, direction, type, flags, payload) => {
      nativeOpened += 1;
      return openPayload(key, { type, flags, payload }, direction);
    };
    const chunk = new Uint8Array([9, 8, 7, 6]);
    await bridge.write(server.serverStream, record(server.session.sealPayload(FrameType.BlobChunk, 0, chunk)));
    await bridge.write(
      server.serverStream,
      record(
        server.session.sealControl({
          type: MessageTypes.Pong,
          msg: new Map<number, any>([
            [1, nonce],
            [2, 456],
          ]),
        }),
      ),
    );
    const afterChunk = await client.receiveMessage();
    expect(afterChunk.kind).toBe(SealedKind.Control);
    expect(chunks).toEqual([chunk]);
    expect(nativeOpened).toBe(1);

    const nativeProgress: unknown[] = [];
    client.setNativeChunkHandler((progress) => {
      nativeProgress.push(progress);
    });
    (bridge as QuicBridgePort).receiveBlobChunkFrame = async () => ({
      handled: true,
      progress: {
        transferId: 'ab'.repeat(16),
        receivedBytes: 4,
        receivedChunks: 1,
        chunkCount: 1,
        complete: false,
      },
    });
    await bridge.write(
      server.serverStream,
      record(server.session.sealPayload(FrameType.BlobChunk, 0, new Uint8Array([7, 7, 7, 7]))),
    );
    await bridge.write(
      server.serverStream,
      record(
        server.session.sealControl({
          type: MessageTypes.Pong,
          msg: new Map<number, any>([
            [1, nonce],
            [2, 457],
          ]),
        }),
      ),
    );
    const afterNativeChunk = await client.receiveMessage();
    expect(afterNativeChunk.kind).toBe(SealedKind.Control);
    expect(chunks).toEqual([chunk]);
    expect(nativeProgress).toEqual([
      {
        transferId: 'ab'.repeat(16),
        receivedBytes: 4,
        receivedChunks: 1,
        chunkCount: 1,
        complete: false,
      },
    ]);

    // A graceful close ends a direct session normally. Callers distinguish it
    // from a real transport failure via PeerClosedError.
    await bridge.write(server.serverStream, record({ type: FrameType.Close, flags: 0, payload: new Uint8Array() }));
    const closed = await client.receiveMessage().catch((error) => error);
    expect(closed).toBeInstanceOf(PeerClosedError);
    expect(isPeerClosedError(closed)).toBe(true);
    expect(isPeerClosedError(new QuicError('quic: actual failure'))).toBe(false);

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });

  it('hands the post-handshake stream to the persistent native frame reader', async () => {
    const bridge = new FakeQuicBridge();
    const port = bridge as QuicBridgePort;
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const groupId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x24);
    const { handle: listener, address } = await bridge.listen('hub.test:4433', 'necto/1');
    const serverPromise = (async () => {
      const serverConn = await bridge.accept(listener);
      const serverStream = await bridge.acceptStream(serverConn);
      return {
        serverConn,
        serverStream,
        ...(await serveQuicHandshake(bridge, serverConn, serverStream, serverIdentity, clientIdentity, groupId)),
      };
    })();
    const pingPayload = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const outcomes: NativeFrameReadResult[] = [
      { kind: 'frame', type: FrameType.Ping, flags: 0, payload: pingPayload },
      {
        kind: 'progress',
        progress: {
          transferId: 'ab'.repeat(16),
          receivedBytes: 4,
          receivedChunks: 1,
          chunkCount: 1,
          complete: false,
        },
      },
      { kind: 'frame', type: FrameType.Close, flags: 0, payload: new Uint8Array() },
    ];
    let initializedWith: Uint8Array | undefined;
    port.initNativeFrameReader = async (_stream, initial) => {
      initializedWith = initial.slice();
    };
    port.readNativeFrame = async () => outcomes.shift()!;
    port.closeNativeFrameReader = async () => undefined;

    const client = await QuicClient.connect(bridge, `quic://${address}`, {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    const server = await serverPromise;

    expect(initializedWith).toBeInstanceOf(Uint8Array);
    const progress: unknown[] = [];
    client.setNativeChunkHandler((value) => {
      progress.push(value);
    });
    const ended = await client.receiveMessage().catch((error) => error);
    expect(ended).toBeInstanceOf(PeerClosedError);
    expect(progress).toEqual([
      {
        transferId: 'ab'.repeat(16),
        receivedBytes: 4,
        receivedChunks: 1,
        chunkCount: 1,
        complete: false,
      },
    ]);
    const pong = await nextFrame(bridge, server.serverStream);
    expect(pong.type).toBe(FrameType.Pong);
    expect(pong.payload).toEqual(pingPayload);
    client.close();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });

  it('uploads a prepared file through the native bridge with the session key', async () => {
    const bridge = new FakeQuicBridge();
    const port = bridge as QuicBridgePort;
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const groupId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x40);
    let observedHandle = -1;
    let observedStream = -1;
    let observedKey = new Uint8Array(0);
    let observedDirection = -1;
    port.uploadPreparedFile = async (fileHandle, stream, sendKey, direction) => {
      observedHandle = fileHandle;
      observedStream = stream;
      observedKey = sendKey.slice();
      observedDirection = direction;
      const payload = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
      const outer = sealPayload(sendKey, FrameType.BlobChunk, 0, payload, direction).frame;
      await bridge.write(stream, record(outer));
      return { chunkCount: 1, uploadedBytes: payload.length };
    };
    const { handle: listener, address } = await bridge.listen('hub.test:4433', 'necto/1');
    const serverPromise = (async () => {
      const serverConn = await bridge.accept(listener);
      const serverStream = await bridge.acceptStream(serverConn);
      const handshake = await serveQuicHandshake(
        bridge,
        serverConn,
        serverStream,
        serverIdentity,
        clientIdentity,
        groupId,
      );
      return { serverStream, ...handshake };
    })();
    const client = await QuicClient.connect(bridge, `quic://${address}`, {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    const server = await serverPromise;

    client.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, new Uint8Array(8)],
        [2, 1],
      ]),
    );
    const uploadPromise = client.uploadPreparedFile(123);
    const first = await nextFrame(bridge, server.serverStream);
    expect(first.type).toBe(FrameType.Sealed);
    expect(server.session.openMessage(first).kind).toBe(SealedKind.Control);
    const second = await nextFrame(bridge, server.serverStream);
    expect(second.type).toBe(FrameType.BlobChunk);
    expect(server.session.openPayload(second)).toEqual(Uint8Array.from([0xde, 0xad, 0xbe, 0xef]));
    expect(await uploadPromise).toEqual({ chunkCount: 1, uploadedBytes: 4 });
    expect(observedHandle).toBe(123);
    expect(observedStream).toBeGreaterThan(0);
    expect(observedKey).toHaveLength(32);
    expect(observedKey.some((byte) => byte !== 0)).toBe(true);
    expect(observedDirection).toBe(0);

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });

  it('cancels a native prepared-file upload when its signal aborts', async () => {
    const bridge = new FakeQuicBridge();
    const port = bridge as QuicBridgePort;
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const groupId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x60);
    let rejectUpload!: (err: Error) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let canceledHandle = -1;
    port.uploadPreparedFile = async () =>
      new Promise((_, reject) => {
        rejectUpload = reject;
        markStarted();
      });
    port.cancelPreparedFileUpload = async (fileHandle) => {
      canceledHandle = fileHandle;
      rejectUpload(new Error('native upload cancelled'));
    };
    const { handle: listener, address } = await bridge.listen('hub.test:4433', 'necto/1');
    const serverPromise = (async () => {
      const serverConn = await bridge.accept(listener);
      const serverStream = await bridge.acceptStream(serverConn);
      await serveQuicHandshake(bridge, serverConn, serverStream, serverIdentity, clientIdentity, groupId);
      return { serverStream };
    })();
    const client = await QuicClient.connect(bridge, `quic://${address}`, {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    await serverPromise;
    const controller = new AbortController();
    const uploadPromise = client.uploadPreparedFile(456, { signal: controller.signal });
    await started;
    controller.abort();
    await expect(uploadPromise).rejects.toThrow('native upload cancelled');
    expect(canceledHandle).toBe(456);

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });

  it('marks a closed inbound stream as a peer close', async () => {
    const bridge = {
      read: async () => new Uint8Array(0),
    } as unknown as QuicBridgePort;
    const reader = new QuicFrameReader(bridge, 1);
    const closed = await reader.nextFrame().catch((error) => error);
    expect(closed).toBeInstanceOf(PeerClosedError);
    expect(isPeerClosedError(closed)).toBe(true);
  });

  it('rejects a server that is not in the pinned peer lookup', async () => {
    const bridge = new FakeQuicBridge();
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const { handle: listener, address } = await bridge.listen('hub.test:4434', 'necto/1');
    const serverPromise = (async () => {
      const serverConn = await bridge.accept(listener);
      const serverStream = await bridge.acceptStream(serverConn);
      try {
        await serveQuicHandshake(bridge, serverConn, serverStream, serverIdentity, clientIdentity, new Uint8Array(16));
      } catch {
        /* the client aborts and closes the connection */
      }
    })();
    await expect(
      QuicClient.connect(bridge, `quic://${address}`, {
        identity: clientIdentity,
        capabilities: 0x1b,
        peerLookup: () => undefined,
      }),
    ).rejects.toThrow(/unknown server|did not provide pairing identity/);
    await serverPromise;
  });

  it('parses endpoints and rejects unsupported schemes', () => {
    expect(parseQuicEndpoint('quic://192.0.2.1:4433')).toBe('192.0.2.1:4433');
    expect(parseQuicEndpoint(' [2001:db8::1]:4433 ')).toBe('[2001:db8::1]:4433');
    expect(() => parseQuicEndpoint('wss://example/ws/v1')).toThrow(/unsupported endpoint scheme/);
    expect(() => parseQuicEndpoint('example')).toThrow(/needs host:port/);
    expect(() => parseQuicEndpoint('')).toThrow(/empty endpoint/);
  });
});

describe('QuicServer', () => {
  it('accepts a pinned QUIC client, completes the handshake and carries sealed controls', async () => {
    const bridge = new FakeQuicBridge();
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const groupId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x70);
    const server = await QuicServer.listen(bridge, 'hub.test:4444', {
      identity: serverIdentity,
      capabilities: 0x1b,
      groupId,
      keyEpoch: 3,
      peerLookup: (id) =>
        id.every((b, i) => b === clientIdentity.deviceId[i]) ? clientIdentity.ed25519Public : undefined,
    });
    const acceptedPromise = server.accept(1000);
    const client = await QuicClient.connect(bridge, `quic://${server.address}`, {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    const accepted = await acceptedPromise;
    expect(accepted.result.peerDeviceId).toEqual(clientIdentity.deviceId);
    expect(client.result.peerDeviceId).toEqual(serverIdentity.deviceId);
    expect(accepted.result.keyEpoch).toBe(3);
    expect(accepted.result.needsPairing).toBe(false);
    expect(accepted.result.c2s).toEqual(client.result.c2s);
    expect(accepted.result.s2c).toEqual(client.result.s2c);
    expect(accepted.selfDeviceId).toEqual(serverIdentity.deviceId);

    const nonce = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
    client.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, nonce],
        [2, 123],
      ]),
    );
    const received = await accepted.receiveMessage();
    expect(received.kind).toBe(SealedKind.Control);
    expect(decodeControl(received.payload).type).toBe(MessageTypes.Ping);
    accepted.sendControl(
      MessageTypes.Pong,
      new Map<number, any>([
        [1, nonce],
        [2, 123],
      ]),
    );
    const pong = await client.receiveMessage();
    expect(pong.kind).toBe(SealedKind.Control);
    expect(decodeControl(pong.payload).type).toBe(MessageTypes.Pong);

    client.close();
    accepted.close();
    await server.close();
    await expect(server.accept(1)).rejects.toThrow(/server is closed/);
  });

  it('rejects an unknown client unless the server allows pairing', async () => {
    const bridge = new FakeQuicBridge();
    const clientIdentity = generateIdentity();
    const serverIdentity = generateIdentity();
    const server = await QuicServer.listen(bridge, 'hub.test:4445', {
      identity: serverIdentity,
      capabilities: 1,
      keyEpoch: 1,
      peerLookup: () => undefined,
      acceptTimeoutMs: 500,
      handshakeTimeoutMs: 500,
    });
    const acceptedPromise = server.accept(500);
    const clientPromise = QuicClient.connect(bridge, `quic://${server.address}`, {
      identity: clientIdentity,
      capabilities: 1,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    await expect(acceptedPromise).rejects.toThrow(/peer/);
    await expect(clientPromise).rejects.toThrow();
    await server.close();
  });
});
