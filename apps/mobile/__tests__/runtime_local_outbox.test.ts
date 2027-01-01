import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64, generateIdentity } from '@necto/core-ts';

const mockNative = { updateStatus: jest.fn(async () => undefined) };
jest.mock('@/services/native', () => ({ nectoNative: mockNative, quicBridge: null }));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('a durable local-group text copy is retried and removed after delivery', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peerId = generateIdentity();
  const groupId = encodeBase64(new Uint8Array(16).fill(7));
  const internal = runtime as unknown as any;
  internal.identity = identity;
  const peer = {
    deviceId: peerId.deviceId,
    name: 'PC',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: peerId.ed25519Public,
    xPub: peerId.x25519Public,
  };
  internal.groups = [
    {
      id: groupId,
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId,
      },
      state: { nextSeq: 8, keys: [], seenMessageIds: [], seenEventIds: [], peers: [peer] },
    },
  ];
  internal.primaryGroupId = groupId;
  const eventId = '01'.repeat(16);
  const originId = '02'.repeat(16);
  internal.pendingLocalText = [
    {
      id: 'aa',
      groupId,
      eventId,
      originId,
      seq: 7,
      text: 'queued offline',
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    },
  ];
  const send = jest.fn(async () => ({ origin: 'lan', eventId, failed: [] }));
  internal.sendTextToLANPeers = send;

  await internal.flushPendingLocalText();

  expect(send).toHaveBeenCalledWith(
    'queued offline',
    [peer],
    expect.objectContaining({
      groupId: expect.any(Uint8Array),
      seq: 7,
    }),
  );
  expect(internal.pendingLocalText).toEqual([]);
});

test('expired local outbox copies are dropped without a send attempt', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as any;
  const send = jest.fn();
  internal.sendTextToLANPeers = send;
  internal.pendingLocalText = [
    {
      id: 'aa',
      groupId: 'missing',
      eventId: '01'.repeat(16),
      originId: '02'.repeat(16),
      seq: 1,
      text: 'expired',
      createdAtMs: 1,
      expiresAtMs: Date.now() - 1,
    },
  ];

  await internal.flushPendingLocalText();

  expect(send).not.toHaveBeenCalled();
  expect(internal.pendingLocalText).toEqual([]);
});

test('sendText queues the primary local-pair copy when the peer is offline', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peerId = generateIdentity();
  const groupId = encodeBase64(new Uint8Array(16).fill(7));
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.groups = [
    {
      id: groupId,
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId,
      },
      state: {
        nextSeq: 1,
        keys: [],
        seenMessageIds: [],
        seenEventIds: [],
        peers: [
          {
            deviceId: peerId.deviceId,
            name: 'PC',
            online: true,
            platform: 1,
            capabilities: 1,
            idPub: peerId.ed25519Public,
            xPub: peerId.x25519Public,
          },
        ],
      },
    },
  ];
  internal.primaryGroupId = groupId;
  internal.phase = 'offline';
  internal.sendTextPrimary = jest.fn(async () => {
    throw new Error('未连接到服务器，也没有找到已配对的局域网设备。');
  });

  const via = await runtime.sendText('offline primary text');

  expect(via).toBe('queued');
  expect(internal.pendingLocalText).toHaveLength(1);
  expect(internal.pendingLocalText[0]).toMatchObject({
    groupId,
    seq: 1,
    text: 'offline primary text',
  });
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'text',
    text: 'offline primary text',
  });
});

test('a queued rich clipboard copy is retried through the clip path', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peerId = generateIdentity();
  const groupId = encodeBase64(new Uint8Array(16).fill(7));
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.groups = [
    {
      id: groupId,
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId,
      },
      state: {
        nextSeq: 3,
        keys: [],
        seenMessageIds: [],
        seenEventIds: [],
        peers: [
          {
            deviceId: peerId.deviceId,
            name: 'PC',
            online: true,
            platform: 1,
            capabilities: 1,
            idPub: peerId.ed25519Public,
            xPub: peerId.x25519Public,
          },
        ],
      },
    },
  ];
  internal.primaryGroupId = groupId;
  await internal.queueLocalClip(
    internal.groups[0],
    2,
    new TextEncoder().encode('<b>offline rich</b>'),
    'text/html',
    'offline rich',
    '01'.repeat(16),
    '02'.repeat(16),
    2,
  );
  const send = jest.fn(async () => ({ origin: 'lan', eventId: '01'.repeat(16), failed: [], deliveries: [] }));
  internal.sendClipToLANPeers = send;

  await internal.flushPendingLocalText();

  expect(send).toHaveBeenCalledWith(
    2,
    expect.any(Uint8Array),
    expect.objectContaining({
      mime: 'text/html',
      preview: 'offline rich',
      seq: 2,
    }),
  );
  expect(internal.pendingLocalText).toEqual([]);
});

test('a queued shared-group copy is replayed through the hub after reconnect', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const groupId = encodeBase64(new Uint8Array(16).fill(9));
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.groups = [
    {
      id: groupId,
      kind: 'shared',
      binding: {
        url: 'wss://nas/ws/v1',
        quicUrl: 'quic://nas:4433',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId,
      },
      state: { nextSeq: 3, keys: [], seenMessageIds: [], seenEventIds: [], peers: [] },
    },
  ];
  internal.primaryGroupId = groupId;
  internal.phase = 'online';
  internal.session = {};
  internal.pendingLocalText = [
    {
      id: 'bb',
      groupId,
      eventId: '01'.repeat(16),
      originId: '02'.repeat(16),
      seq: 2,
      text: 'queued for shared group',
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    },
  ];
  const send = jest.fn(async () => 'hub');
  internal.sendTextThroughHub = send;

  await internal.flushPendingLocalText();

  expect(send).toHaveBeenCalledWith(
    'queued for shared group',
    undefined,
    false,
    expect.objectContaining({ eventId: expect.any(Uint8Array), originId: expect.any(Uint8Array), seq: 2 }),
  );
  expect(internal.pendingLocalText).toEqual([]);
});
