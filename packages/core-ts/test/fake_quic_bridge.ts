import { decodeFrame, type Frame, type QuicBridgePort } from '../src';

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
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

export async function nextFrame(bridge: QuicBridgePort, stream: number): Promise<Frame> {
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
export class FakeQuicBridge implements QuicBridgePort {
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
