import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { x25519 } from '@noble/curves/ed25519.js';
import {
  BindingMethod,
  HandshakeKind,
  FrameType,
  MessageTypes,
  Session,
  SealedKind,
  WssClient,
  bindingDataWSS,
  decodeFrame,
  decodeHandshakeMessage,
  deriveSessionKeys,
  encodeFrame,
  encodeHandshakeMessage,
  encodeHelloAckBody,
  transcriptHash,
  type Frame,
  type Hello,
  type HelloAck,
  type SealedMessage,
} from '../src';
import { generateIdentity, signEd25519, verifyEd25519, x25519SharedSecret, type DeviceIdentity } from '../src/identity';

function seq(start: number, n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
}

class ServerConnection {
  private queue: Frame[] = [];
  private waiters: ((f: Frame) => void)[] = [];
  private error: Error | null = null;
  session?: Session;
  transcript?: Uint8Array;
  readonly done: Promise<void>;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      try {
        const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer);
        const f = decodeFrame(bytes);
        const waiter = this.waiters.shift();
        if (waiter) waiter(f);
        else this.queue.push(f);
      } catch (err) {
        this.error = err instanceof Error ? err : new Error(String(err));
      }
    });
    ws.on('error', (err) => {
      this.error = err;
    });
    this.done = this.handshake();
  }

  nextFrame(): Promise<Frame> {
    if (this.error) return Promise.reject(this.error);
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
    return new Promise((resolve, reject) => {
      this.waiters.push((f) => {
        if (f instanceof Error) reject(f);
        else resolve(f);
      });
    });
  }

  send(frame: Frame): void {
    this.ws.send(encodeFrame(frame));
  }

  sendControl(type: number, msg: Map<number, any>): void {
    if (!this.session) throw new Error('not ready');
    this.send(this.session.sealControl({ type, msg }));
  }

  async nextMessage(): Promise<SealedMessage> {
    const f = await this.nextFrame();
    if (f.type !== FrameType.Sealed) throw new Error(`expected SEALED, got ${f.type}`);
    if (!this.session) throw new Error('not ready');
    return this.session.openMessage(f);
  }

  private async handshake(): Promise<void> {
    const helloFrame = await this.nextFrame();
    expect(helloFrame.type).toBe(FrameType.Handshake);
    const helloMsg = decodeHandshakeMessage(helloFrame.payload);
    expect(helloMsg.kind).toBe(HandshakeKind.Hello);
    const hello = helloMsg.body as Hello;
    expect(hello.ephPub?.length).toBe(32);
    const serverIdentity = testIdentities.server;
    const serverNonce = seq(0x80, 32);
    const serverEphPrivate = seq(0xa0, 32);
    const serverEphPublic = x25519.getPublicKey(serverEphPrivate);
    const ack: HelloAck = {
      deviceId: serverIdentity.deviceId,
      chosenVersion: 1,
      capabilities: 15,
      nonce: serverNonce,
      serverTimeMs: 1766000000000,
      needsPairing: false,
      groupId: seq(0x30, 16),
      ephPub: serverEphPublic,
      idPub: serverIdentity.ed25519Public,
    };
    const ackBody = encodeHelloAckBody(ack);
    this.send({ type: FrameType.Handshake, flags: 0, payload: encodeHandshakeMessage(HandshakeKind.HelloAck, ack) });
    const transcript = transcriptHash(BindingMethod.WSS, helloMsg.bodyBytes, ackBody, bindingDataWSS());
    const shared = x25519SharedSecret(serverEphPrivate, hello.ephPub!);
    const keys = deriveSessionKeys(shared, transcript, hello.nonce, serverNonce);
    const authFrame = await this.nextFrame();
    expect(authFrame.type).toBe(FrameType.Handshake);
    const authMsg = decodeHandshakeMessage(authFrame.payload);
    expect(authMsg.kind).toBe(HandshakeKind.Auth);
    const auth = authMsg.body as { sig: Uint8Array; sigScheme: number };
    expect(verifyEd25519(testIdentities.client.ed25519Public, transcript, auth.sig)).toBe(true);
    const ok = {
      sig: signEd25519(serverIdentity, transcript),
      sessionId: seq(0x77, 16),
      keyEpoch: 3,
    };
    this.send({ type: FrameType.Handshake, flags: 0, payload: encodeHandshakeMessage(HandshakeKind.AuthOk, ok) });
    this.transcript = transcript;
    this.session = Session.server(keys.c2s, keys.s2c);
  }
}

function makeHub(): Promise<{ wss: WebSocketServer; url: string; nextConnection: () => Promise<ServerConnection> }> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({
      port: 0,
      handleProtocols: (protocols) => (protocols.has('necto.v1') ? 'necto.v1' : false),
    });
    const connections: ServerConnection[] = [];
    const waiters: ((c: ServerConnection) => void)[] = [];
    wss.on('connection', (ws) => {
      const c = new ServerConnection(ws);
      const waiter = waiters.shift();
      if (waiter) waiter(c);
      else connections.push(c);
    });
    wss.on('listening', () => {
      const port = (wss.address() as AddressInfo).port;
      resolve({
        wss,
        url: `ws://127.0.0.1:${port}/ws/v1`,
        nextConnection: () =>
          connections.length ? Promise.resolve(connections.shift()!) : new Promise((r) => waiters.push(r)),
      });
    });
  });
}

let testIdentities: { client: DeviceIdentity; server: DeviceIdentity };

describe('WssClient over a real WebSocket', () => {
  let hub: WebSocketServer | null = null;
  afterEach(() => {
    hub?.close();
    hub = null;
  });

  it('runs the WSS handshake, exchanges controls and dispatches BLOB_CHUNK', async () => {
    testIdentities = { client: generateIdentity(), server: generateIdentity() };
    const h = await makeHub();
    hub = h.wss;
    const clientPromise = WssClient.connect(h.url, {
      identity: testIdentities.client,
      capabilities: 27,
      peerLookup: (id) =>
        id.every((b, i) => b === testIdentities.server.deviceId[i]) ? testIdentities.server.ed25519Public : undefined,
    });
    const serverConn = await h.nextConnection();
    await serverConn.done;
    const client = await clientPromise;
    expect(client.needsPairing).toBe(false);
    expect(client.result.peerDeviceId).toEqual(testIdentities.server.deviceId);
    expect(client.result.sessionId).toEqual(seq(0x77, 16));
    expect(client.result.keyEpoch).toBe(3);

    client.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, seq(1, 8)],
        [2, 123],
      ]),
    );
    const ping = await serverConn.nextMessage();
    expect(ping.kind).toBe(SealedKind.Control);

    serverConn.sendControl(
      MessageTypes.Pong,
      new Map<number, any>([
        [1, seq(1, 8)],
        [2, 123],
      ]),
    );
    const pong = await client.receiveMessage();
    expect(pong.kind).toBe(SealedKind.Control);

    const chunks: Uint8Array[] = [];
    client.setChunkHandler((p) => {
      chunks.push(p);
    });
    const chunk = new Uint8Array([9, 8, 7, 6]);
    serverConn.send(serverConn.session!.sealPayload(FrameType.BlobChunk, 0, chunk));
    serverConn.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, seq(2, 8)],
        [2, 456],
      ]),
    );
    const msg = await client.receiveMessage();
    expect(chunks).toEqual([chunk]);
    expect(msg.kind).toBe(SealedKind.Control);

    client.close();
    serverConn.ws.close();
    await new Promise<void>((resolve) => h.wss.close(() => resolve()));
  });
});
