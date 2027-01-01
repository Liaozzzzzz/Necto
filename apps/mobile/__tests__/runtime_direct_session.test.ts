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
import { MobileRuntime } from '@/services/runtime';
import { toHex, type StoredBinding } from '@/services/serialization';

function directTransport(peer: DeviceIdentity, failure: Error): MemberTransport & { close(): void } {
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
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const binding: StoredBinding = {
    url: '',
    deviceId: encodeBase64(peer.deviceId),
    ed25519Public: encodeBase64(peer.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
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
    attach: (transport) => internal.attachDirectTransport(transport),
  };
}

test('a peer closing a direct session does not surface a connection error', async () => {
  const peer = generateIdentity();
  const { runtime, attach } = runtimeWithDirectPeer(peer);
  const session = await attach(directTransport(peer, new PeerClosedError('quic: peer closed the session')));

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBeNull();
  await session.stop();
});

test('an actual direct session failure still shows a readable error', async () => {
  const peer = generateIdentity();
  const { runtime, attach } = runtimeWithDirectPeer(peer);
  const session = await attach(directTransport(peer, new Error('quic: stream reset by transport')));

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBe('本地直连出错，请稍后重试。');
  await session.stop();
});

test('a live direct session resumes local-pair files with no saved retry deadline', async () => {
  const peer = generateIdentity();
  const { runtime, attach } = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as {
    resumeLedgerOutgoingTransfers(
      session: DeviceSession | null,
      dueOnly?: boolean,
      freshLANOnly?: boolean,
    ): Promise<void>;
  };
  const resume = jest.spyOn(internal, 'resumeLedgerOutgoingTransfers').mockResolvedValue(undefined);

  const session = await attach(directTransport(peer, new PeerClosedError('quic: peer closed the session')));

  expect(resume).toHaveBeenCalledWith(null, false, true);
  await session.stop();
  resume.mockRestore();
});

test('a direct handshake refreshes stale peer capabilities', async () => {
  const peer = generateIdentity();
  const { runtime, attach } = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as { state: DeviceSessionState };
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 0,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  expect(internal.state.peers[0].capabilities).toBe(0);

  const session = await attach(directTransport(peer, new PeerClosedError('quic: peer closed the session')));

  expect(internal.state.peers[0].capabilities).toBe(0x1f);
  await session.stop();
});

test('sending text while the server is offline tries paired LAN peers', async () => {
  const peer = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as {
    phase: string;
    session: DeviceSession | null;
    state: DeviceSessionState;
  };
  internal.phase = 'offline';
  internal.session = null;
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  const internal_ = runtime as unknown as {
    sendClipToPeer(
      deviceIdHex: string,
      kind: number,
      payload: Uint8Array,
      options: { historyText: string },
      directEndpoint?: string,
    ): Promise<{ origin: 'lan'; eventId: string }>;
  };
  const sendToPeer = jest
    .spyOn(internal_, 'sendClipToPeer')
    .mockResolvedValue({ origin: 'lan', eventId: 'a'.repeat(32) });

  await expect(runtime.sendText('send over the LAN')).resolves.toBe('queued');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sendToPeer).toHaveBeenCalledTimes(1);
  expect(sendToPeer.mock.calls[0][0]).toBe(toHex(peer.deviceId));
  expect(sendToPeer.mock.calls[0][1]).toBe(ClipKind.Text);
  expect(new TextDecoder().decode(sendToPeer.mock.calls[0][2])).toBe('send over the LAN');
  sendToPeer.mockRestore();
});

test('sending text while online still tries LAN peers before the hub', async () => {
  const peer = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(peer);
  const sendHub = jest.fn(async () => ({ eventId: new Uint8Array(16).fill(3) }));
  const internal = runtime as unknown as {
    phase: string;
    session: { sendText: jest.Mock; devices: () => never[] } | null;
    state: DeviceSessionState;
  };
  internal.phase = 'online';
  internal.session = { sendText: sendHub, devices: () => [] };
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: false,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  const sendToPeer = jest
    .spyOn(
      runtime as unknown as {
        sendClipToPeer(
          deviceIdHex: string,
          kind: number,
          payload: Uint8Array,
          options: { historyText?: string },
        ): Promise<{ origin: 'lan'; eventId: string }>;
      },
      'sendClipToPeer',
    )
    .mockResolvedValue({ origin: 'lan', eventId: 'b'.repeat(32) });

  await expect(runtime.sendText('desktop paused its reconnect')).resolves.toBe('queued');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sendToPeer).toHaveBeenCalledTimes(1);
  expect(sendToPeer.mock.calls[0][0]).toBe(toHex(peer.deviceId));
  expect(sendHub).not.toHaveBeenCalled();
  sendToPeer.mockRestore();
});

test('an online sender falls back to the hub when no LAN peer answers', async () => {
  const peer = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(peer);
  const sendHub = jest.fn(async () => ({ eventId: new Uint8Array(16).fill(4) }));
  const internal = runtime as unknown as {
    phase: string;
    session: { sendText: jest.Mock; devices: () => never[] } | null;
    state: DeviceSessionState;
  };
  internal.phase = 'online';
  internal.session = { sendText: sendHub, devices: () => [] };
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  const sendToPeer = jest
    .spyOn(
      runtime as unknown as {
        sendClipToPeer(
          deviceIdHex: string,
          kind: number,
          payload: Uint8Array,
          options: { historyText?: string },
        ): Promise<{ origin: 'lan'; eventId: string }>;
      },
      'sendClipToPeer',
    )
    .mockRejectedValue(new Error('no route'));

  await expect(runtime.sendText('hub fallback')).resolves.toBe('queued');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sendToPeer).toHaveBeenCalledTimes(1);
  expect(sendHub).toHaveBeenCalledWith(
    'hub fallback',
    expect.objectContaining({
      timeoutMs: 15_000,
      recipients: [peer.deviceId.slice()],
    }),
  );
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'text',
    text: 'hub fallback',
  });
  sendToPeer.mockRestore();
});

test('sending while both the server and LAN are unavailable explains what to check', async () => {
  const peer = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as { phase: string; session: DeviceSession | null };
  internal.phase = 'offline';
  internal.session = null;

  await expect(runtime.sendText('nowhere to send')).rejects.toThrow(
    '未连接到服务器，也没有找到已配对的局域网设备。请确认对方已配对并打开 Necto，并与手机连接同一个 Wi-Fi；可在“设备”页扫描局域网设备。',
  );
});

test('an online group sends text over LAN to every allowed peer before the hub', async () => {
  const first = generateIdentity();
  const second = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(first);
  const sendHub = jest.fn(async () => ({ eventId: new Uint8Array(16).fill(7) }));
  const internal = runtime as unknown as {
    phase: string;
    session: { sendText: jest.Mock; devices: () => never[] } | null;
    state: DeviceSessionState;
    sendClipToPeer(
      deviceIdHex: string,
      kind: number,
      payload: Uint8Array,
      options: unknown,
    ): Promise<{ origin: 'lan'; eventId: string }>;
  };
  internal.phase = 'online';
  internal.session = { sendText: sendHub, devices: () => [] };
  internal.state = {
    ...internal.state,
    peers: [first, second].map((peer) => ({
      deviceId: peer.deviceId,
      name: 'Peer',
      online: true,
      platform: 1,
      capabilities: 0x1f,
      idPub: peer.ed25519Public,
      xPub: peer.x25519Public,
    })),
  };
  const sendToPeer = jest.spyOn(internal, 'sendClipToPeer').mockImplementation(async (deviceIdHex) => ({
    origin: 'lan',
    eventId: deviceIdHex,
  }));

  await expect(runtime.sendText('fast LAN broadcast')).resolves.toBe('queued');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sendToPeer).toHaveBeenCalledTimes(2);
  expect(sendHub).not.toHaveBeenCalled();
  sendToPeer.mockRestore();
});

test('a partial LAN failure falls back to the hub only for the missed peer', async () => {
  const missed = generateIdentity();
  const reached = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(missed);
  const sendHub = jest.fn(async () => ({ eventId: new Uint8Array(16).fill(8) }));
  const internal = runtime as unknown as {
    phase: string;
    session: { sendText: jest.Mock; devices: () => never[] } | null;
    state: DeviceSessionState;
    sendClipToPeer(
      deviceIdHex: string,
      kind: number,
      payload: Uint8Array,
      options: unknown,
    ): Promise<{ origin: 'lan'; eventId: string }>;
  };
  internal.phase = 'online';
  internal.session = { sendText: sendHub, devices: () => [] };
  internal.state = {
    ...internal.state,
    peers: [missed, reached].map((peer) => ({
      deviceId: peer.deviceId,
      name: 'Peer',
      online: true,
      platform: 1,
      capabilities: 0x1f,
      idPub: peer.ed25519Public,
      xPub: peer.x25519Public,
    })),
  };
  const sendToPeer = jest.spyOn(internal, 'sendClipToPeer').mockImplementation(async (deviceIdHex) => {
    if (deviceIdHex === toHex(missed.deviceId)) throw new Error('no route');
    return { origin: 'lan', eventId: 'd'.repeat(32) };
  });

  await expect(runtime.sendText('partial LAN delivery')).resolves.toBe('queued');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sendToPeer).toHaveBeenCalledTimes(2);
  expect(sendHub).toHaveBeenCalledWith(
    'partial LAN delivery',
    expect.objectContaining({
      timeoutMs: 15_000,
      recipients: [missed.deviceId.slice()],
    }),
  );
  expect(runtime.getSnapshot().history).toHaveLength(1);
  sendToPeer.mockRestore();
});

test('connectPeer reuses an already authenticated direct session', async () => {
  const peer = generateIdentity();
  const { runtime } = runtimeWithDirectPeer(peer);
  const internal = runtime as unknown as {
    state: DeviceSessionState;
    directSessions: Set<DeviceSession>;
    connectPeer(deviceIdHex: string): Promise<{ session: DeviceSession; origin: string }>;
  };
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Peer',
        online: true,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  const live = {
    isRunning: true,
    hub: { deviceId: peer.deviceId },
  } as unknown as DeviceSession;
  internal.directSessions.add(live);

  const connected = await internal.connectPeer(toHex(peer.deviceId));
  expect(connected.session).toBe(live);
  expect(connected.origin).toBe('lan');
  internal.directSessions.delete(live);
});
