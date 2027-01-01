import { describe, expect, it } from 'vitest';
import {
  BindingMethod,
  FrameType,
  HandshakeServer,
  MessageTypes,
  QUIC_EXPORTER_LABEL,
  RelayClient,
  RelayListener,
  SealedKind,
  decodeControl,
  decodeRelayOpened,
  decodeRelayOpen,
  encodeFrame,
  encodeRelayOpen,
  encodeRelayOpened,
  type Frame,
  type QuicBridgePort,
} from '../src';
import { generateIdentity, type DeviceIdentity } from '../src/identity';
import { FakeQuicBridge, nextFrame } from './fake_quic_bridge';

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function debug(...args: unknown[]): void {
  if (process.env.NECTO_RELAY_DEBUG) console.error('[relay-test]', ...args);
}

function record(frame: Frame): Uint8Array {
  const bytes = encodeFrame(frame);
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length, false);
  out.set(bytes, 4);
  return out;
}

async function sendFrame(bridge: QuicBridgePort, stream: number, frame: Frame): Promise<void> {
  await bridge.write(stream, record(frame));
}

async function sendRelayOpened(bridge: QuicBridgePort, stream: number, streamId: number, ok: boolean, reason?: string) {
  await sendFrame(bridge, stream, {
    type: FrameType.RelayOpened,
    flags: 0,
    payload: encodeRelayOpened({ streamId, ok, reason }),
  });
}

interface ListenerEntry {
  conn: number;
  stream: number;
  accept(from: Uint8Array, streamId: number): Promise<boolean>;
}

/**
 * Minimal NAS relay for the in-memory QUIC bridge. It runs the real outer
 * QUIC-bound handshake for every connection and then implements only the
 * RELAY_OPEN / RELAY_OPENED / forwarding behavior the client sees on the wire.
 */
function serveNasRelay(
  bridge: FakeQuicBridge,
  listenerHandle: number,
  nas: DeviceIdentity,
  members: DeviceIdentity[],
  groupId: Uint8Array,
) {
  const listeners = new Map<string, ListenerEntry>();
  void (async () => {
    for (;;) {
      let conn: number;
      try {
        conn = await bridge.accept(listenerHandle, 0);
      } catch {
        return;
      }
      const stream = await bridge.acceptStream(conn, 1000).catch(() => 0);
      if (!stream) continue;
      void handle(conn, stream).catch((error) => debug('handler failed', error));
    }
  })();

  async function handle(conn: number, stream: number): Promise<void> {
    const hs = new HandshakeServer({
      identity: nas,
      binding: BindingMethod.QUIC,
      bindingData: await bridge.exportKeyingMaterial(conn, QUIC_EXPORTER_LABEL, 32),
      capabilities: 57,
      groupId,
      keyEpoch: 1,
      peerLookup: (id) => members.find((m) => same(m.deviceId, id))?.ed25519Public,
      allowPairing: false,
    });
    const hello = await nextFrame(bridge, stream);
    if (hello.type !== FrameType.Handshake) throw new Error('expected outer Hello');
    await sendFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: hs.handleHello(hello.payload) });
    const auth = await nextFrame(bridge, stream);
    if (auth.type !== FrameType.Handshake) throw new Error('expected outer Auth');
    const { authOk, result } = hs.handleAuth(auth.payload);
    await sendFrame(bridge, stream, { type: FrameType.Handshake, flags: 0, payload: authOk });
    const clientId = result.peerDeviceId;

    const openFrame = await nextFrame(bridge, stream);
    if (openFrame.type !== FrameType.RelayOpen) return;
    const open = decodeRelayOpen(openFrame.payload);
    debug(
      'open',
      Buffer.from(clientId).toString('hex').slice(0, 8),
      Buffer.from(open.targetDevice).toString('hex').slice(0, 8),
      open.streamId,
    );
    if (same(open.targetDevice, clientId) && open.streamId === 0) {
      // Listener registration. A real listener accepts one offer and is then
      // consumed, so keep the offer resolver in this connection's closure.
      await sendRelayOpened(bridge, stream, 0, true);
      listeners.set(Buffer.from(clientId).toString('hex'), {
        conn,
        stream,
        async accept(from: Uint8Array, streamId: number): Promise<boolean> {
          debug('listener send offer', streamId);
          await sendFrame(bridge, stream, {
            type: FrameType.RelayOpen,
            flags: 0,
            payload: encodeRelayOpen({ targetDevice: from, streamId }),
          });
          const reply = await nextFrame(bridge, stream);
          debug('listener reply', reply.type);
          if (reply.type !== FrameType.RelayOpened) return false;
          const opened = decodeRelayOpened(reply.payload);
          return opened.ok && opened.streamId === streamId;
        },
      });
      return;
    }
    const targetKey = Buffer.from(open.targetDevice).toString('hex');
    const listener = listeners.get(targetKey);
    debug('requester lookup', targetKey.slice(0, 8), Boolean(listener));
    listeners.delete(targetKey);
    if (!listener) {
      await sendRelayOpened(bridge, stream, open.streamId, false, 'no relay listener for target');
      return;
    }
    const accepted = await listener.accept(clientId, open.streamId);
    if (!accepted) {
      await sendRelayOpened(bridge, stream, open.streamId, false, 'relay target rejected');
      return;
    }
    await sendRelayOpened(bridge, stream, open.streamId, true);
    void pump(stream, listener.stream);
  }

  async function pump(aStream: number, bStream: number): Promise<void> {
    const forward = async (from: number, to: number) => {
      try {
        for (;;) {
          const frame = await nextFrame(bridge, from);
          await sendFrame(bridge, to, frame);
        }
      } catch {
        /* one side closed */
      }
    };
    await Promise.race([forward(aStream, bStream), forward(bStream, aStream)]);
  }
}

describe('RelayClient / RelayListener', () => {
  it('authenticates through the NAS relay and carries sealed peer messages', async () => {
    const bridge = new FakeQuicBridge();
    const nas = generateIdentity();
    const a = generateIdentity();
    const b = generateIdentity();
    const groupId = new Uint8Array(16).fill(0x51);
    const address = 'nas.relay.test:4433';
    const { handle } = await bridge.listen(address, 'necto/1-relay');
    serveNasRelay(bridge, handle, nas, [a, b], groupId);

    const listener = await RelayListener.connect(bridge, `quic://${address}`, {
      identity: b,
      capabilities: 57,
      groupId,
      keyEpoch: 1,
      peerLookup: (id) => (id.every((byte, i) => byte === a.deviceId[i]) ? a.ed25519Public : undefined),
      serverDeviceId: nas.deviceId,
      serverPublicKey: nas.ed25519Public,
      handshakeTimeoutMs: 10_000,
      dialTimeoutMs: 10_000,
    });
    const acceptedPromise = listener.accept(10_000);
    acceptedPromise.catch((error) => debug('listener.accept failed', error));
    const client = await RelayClient.connect(bridge, `quic://${address}`, {
      identity: a,
      capabilities: 57,
      peerLookup: (id) => (id.every((byte, i) => byte === b.deviceId[i]) ? b.ed25519Public : undefined),
      serverDeviceId: nas.deviceId,
      serverPublicKey: nas.ed25519Public,
      targetDeviceId: b.deviceId,
      handshakeTimeoutMs: 10_000,
      dialTimeoutMs: 10_000,
    });
    const accepted = await acceptedPromise;

    expect(client.result.peerDeviceId).toEqual(b.deviceId);
    expect(accepted.result.peerDeviceId).toEqual(a.deviceId);
    expect(client.result.binding).toBe(BindingMethod.WSS);
    expect(accepted.result.binding).toBe(BindingMethod.WSS);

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
    const ping = decodeControl(received.payload);
    expect(ping.type).toBe(MessageTypes.Ping);
    expect(ping.msg.get(1)).toEqual(nonce);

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
  }, 30_000);

  it('reports a clear error when no relay listener is registered', async () => {
    const bridge = new FakeQuicBridge();
    const nas = generateIdentity();
    const a = generateIdentity();
    const b = generateIdentity();
    const address = 'nas.relay-empty.test:4433';
    const { handle } = await bridge.listen(address, 'necto/1-relay');
    serveNasRelay(bridge, handle, nas, [a, b], new Uint8Array(16).fill(0x52));
    await expect(
      RelayClient.connect(bridge, `quic://${address}`, {
        identity: a,
        capabilities: 57,
        peerLookup: (id) => (id.every((byte, i) => byte === b.deviceId[i]) ? b.ed25519Public : undefined),
        serverDeviceId: nas.deviceId,
        serverPublicKey: nas.ed25519Public,
        targetDeviceId: b.deviceId,
        handshakeTimeoutMs: 1000,
        dialTimeoutMs: 1000,
      }),
    ).rejects.toThrow(/no relay listener/);
  });
});
