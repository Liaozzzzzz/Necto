import {
  ClipKind,
  PeerClosedError,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
  type MemberTransport,
} from '@necto/core-ts';
import {MobileRuntime} from '@/services/runtime';
import {toHex, type StoredBinding} from '@/services/serialization';

function directTransport(
  peer: DeviceIdentity,
  failure: Error,
): MemberTransport & {close(): void} {
  return {
    result: {
      peerDeviceId: peer.deviceId,
      peerEd25519Public: peer.ed25519Public,
      capabilities: 0x1f,
    },
    sendControl: () => undefined,
    sendEnvelope: () => undefined,
    sendChunkFrame: () => undefined,
    sendDeliveredAck: () => undefined,
    receiveMessage: () => Promise.reject(failure),
    close: () => undefined,
    setChunkHandler: () => undefined,
  };
}

function runtimeWithDirectPeer(peer: DeviceIdentity): {
  runtime: MobileRuntime;
  attach: (transport: MemberTransport) => Promise<DeviceSession>;
} {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const binding: StoredBinding = {
    url: '',
    deviceId: encodeBase64(peer.deviceId),
    ed25519Public: encodeBase64(peer.ed25519Public),
    knotId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    attachDirectTransport(transport: MemberTransport): Promise<DeviceSession>;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = state;
  return {
    runtime,
    attach: transport => internal.attachDirectTransport(transport),
  };
}

test('a peer closing a direct session does not surface a connection error', async () => {
  const peer = generateIdentity();
  const {runtime, attach} = runtimeWithDirectPeer(peer);
  const session = await attach(
    directTransport(peer, new PeerClosedError('quic: peer closed the session')),
  );

  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBeNull();
  await session.stop();
});

test('an actual direct session failure still shows a readable error', async () => {
  const peer = generateIdentity();
  const {runtime, attach} = runtimeWithDirectPeer(peer);
  const session = await attach(
    directTransport(peer, new Error('quic: stream reset by transport')),
  );

  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBe('本地直连出错，请稍后重试。');
  await session.stop();
});

test('sending text while the server is offline tries paired LAN peers', async () => {
  const peer = generateIdentity();
  const {runtime} = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as {
    phase: string;
    session: DeviceSession | null;
    state: DeviceSessionState;
  };
  internal.phase = 'offline';
  internal.session = null;
  internal.state = {
    ...internal.state,
    peers: [{
      deviceId: peer.deviceId,
      name: 'Office PC',
      online: true,
      platform: 1,
      capabilities: 0x1f,
      idPub: peer.ed25519Public,
      xPub: peer.x25519Public,
    }],
  };
  const internal_ = runtime as unknown as {
    sendClipToPeer(
      deviceIdHex: string,
      kind: number,
      payload: Uint8Array,
      options: {historyText: string},
      directEndpoint?: string,
    ): Promise<{origin: 'lan'; eventId: string}>;
  };
  const sendToPeer = jest
    .spyOn(internal_, 'sendClipToPeer')
    .mockResolvedValue({origin: 'lan', eventId: 'a'.repeat(32)});

  await expect(runtime.sendText('send over the LAN')).resolves.toBe('lan');
  expect(sendToPeer).toHaveBeenCalledTimes(1);
  expect(sendToPeer.mock.calls[0][0]).toBe(toHex(peer.deviceId));
  expect(sendToPeer.mock.calls[0][1]).toBe(ClipKind.Text);
  expect(new TextDecoder().decode(sendToPeer.mock.calls[0][2])).toBe('send over the LAN');
  sendToPeer.mockRestore();
});

test('sending while both the server and LAN are unavailable explains what to check', async () => {
  const peer = generateIdentity();
  const {runtime} = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as {phase: string; session: DeviceSession | null};
  internal.phase = 'offline';
  internal.session = null;

  await expect(runtime.sendText('nowhere to send')).rejects.toThrow(
    '未连接服务器，且没有可用的局域网设备。请确认电脑端 Necto 已打开，并与手机连接到同一个 Wi-Fi。',
  );
});
