import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createConnection, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageTypes, RelayClient, SealedKind, decodeControl, type QuicBridgePort } from '../src';
import { identityFromSecrets } from '../src/identity';

function fromHex(value: string): Uint8Array {
  if (value.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(value)) throw new Error('invalid hex');
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

interface RpcRequest {
  id?: number;
  op: string;
  [key: string]: unknown;
}

interface RpcResponse {
  id: number;
  ok: boolean;
  handle?: number;
  data?: string;
  error?: string;
}

/**
 * QuicBridgePort over the localhost JSON-line TCP server in
 * tests/interop/relaybridge. This keeps the TypeScript relay code untouched:
 * it sees the same asynchronous byte-stream contract as the Android bridge,
 * but every QUIC operation runs in the real Go binary.
 */
class GoRpcQuicBridge implements QuicBridgePort {
  private readonly socket: Socket;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: RpcResponse) => void; reject: (err: Error) => void }>();
  private buffer = '';

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      for (;;) {
        const nl = this.buffer.indexOf('\n');
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const response = JSON.parse(line) as RpcResponse;
        const waiter = this.pending.get(response.id);
        if (!waiter) continue;
        this.pending.delete(response.id);
        if (response.ok) waiter.resolve(response);
        else waiter.reject(new Error(response.error ?? 'bridge RPC failed'));
      }
    });
    socket.on('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('bridge RPC socket closed'));
      this.pending.clear();
    });
    socket.on('error', () => undefined);
  }

  static async connect(port: number): Promise<GoRpcQuicBridge> {
    const socket = createConnection({ host: '127.0.0.1', port });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('error', reject);
    });
    return new GoRpcQuicBridge(socket);
  }

  private request(req: RpcRequest): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise<RpcResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ ...req, id })}\n`);
    });
  }

  private unsupported(operation: string): Promise<never> {
    return Promise.reject(new Error(`bridge RPC fixture does not implement ${operation}`));
  }

  listen(): Promise<{ handle: number; address: string }> {
    return this.unsupported('listen');
  }
  accept(): Promise<number> {
    return this.unsupported('accept');
  }
  acceptStream(): Promise<number> {
    return this.unsupported('acceptStream');
  }

  async dial(addr: string, alpn: string, timeoutMs?: number): Promise<number> {
    const res = await this.request({ op: 'dial', addr, alpn, timeoutMs });
    return res.handle!;
  }

  async openStream(conn: number): Promise<number> {
    return (await this.request({ op: 'openStream', handle: conn })).handle!;
  }

  async read(stream: number, maxLen: number): Promise<Uint8Array> {
    const res = await this.request({ op: 'read', handle: stream, maxLen });
    return res.data ? new Uint8Array(Buffer.from(res.data, 'base64')) : new Uint8Array(0);
  }

  async write(stream: number, data: Uint8Array): Promise<void> {
    await this.request({ op: 'write', handle: stream, data: Buffer.from(data).toString('base64') });
  }

  async exportKeyingMaterial(conn: number, label: string, length: number): Promise<Uint8Array> {
    const res = await this.request({ op: 'export', handle: conn, label, length });
    return new Uint8Array(Buffer.from(res.data ?? '', 'base64'));
  }

  async close(handle: number): Promise<void> {
    await this.request({ op: 'close', handle }).catch(() => undefined);
  }
}

interface HelperInfo {
  port: number;
  quicAddr: string;
  nasId: string;
  nasPublic: string;
  groupId: string;
  targetId: string;
  targetPublic: string;
  clientEdSeed: string;
  clientXPriv: string;
}

function firstLine(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('go relaybridge did not print its info line')), timeoutMs);
    child.stdout.setEncoding('utf8');
    const onData = (chunk: string) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      resolve(buffer.slice(0, nl));
    };
    child.stdout.on('data', onData);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (process.env.NECTO_INTEROP_DEBUG) process.stderr.write(chunk);
    });
    child.once('exit', (code) => {
      if (code !== 0) reject(new Error(`go relaybridge exited with ${code}`));
    });
  });
}

describe('Go ↔ TypeScript relay interop', () => {
  let child: ChildProcessWithoutNullStreams | null = null;

  afterEach(() => {
    child?.kill('SIGTERM');
    child = null;
  });

  it('TS RelayClient reaches a Go listener through the Go NAS relay', async () => {
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    child = spawn('go', ['run', './tests/interop/relaybridge'], {
      cwd: repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // `go run` may need to compile the bridge from a cold cache (CI runners
    // start empty), which can take longer than the relay handshake itself.
    const parsed = JSON.parse(await firstLine(child, 120_000)) as HelperInfo;
    const bridge = await GoRpcQuicBridge.connect(parsed.port);
    const identity = identityFromSecrets(fromHex(parsed.clientEdSeed), fromHex(parsed.clientXPriv));
    const targetId = fromHex(parsed.targetId);
    const targetPublic = fromHex(parsed.targetPublic);
    const client = await RelayClient.connect(bridge, `quic://${parsed.quicAddr}`, {
      identity,
      capabilities: 57,
      peerLookup: (id) => (sameBytes(id, targetId) ? targetPublic : undefined),
      serverDeviceId: fromHex(parsed.nasId),
      serverPublicKey: fromHex(parsed.nasPublic),
      targetDeviceId: targetId,
      handshakeTimeoutMs: 5000,
      dialTimeoutMs: 5000,
    });
    expect(client.result.peerDeviceId).toEqual(targetId);

    const nonce = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
    client.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, nonce],
        [2, 123],
      ]),
    );
    const reply = await client.receiveMessage();
    expect(reply.kind).toBe(SealedKind.Control);
    const pong = decodeControl(reply.payload);
    expect(pong.type).toBe(MessageTypes.Pong);
    expect(pong.msg.get(1)).toEqual(nonce);
    client.close();
  }, 40_000);
});
