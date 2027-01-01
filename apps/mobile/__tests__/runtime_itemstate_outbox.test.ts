import AsyncStorage from '@react-native-async-storage/async-storage';
import { ItemStateOp, encodeBase64, generateIdentity } from '@necto/core-ts';
import { toHex } from '@/services/serialization';

const mockNative = {
  updateStatus: jest.fn(async () => undefined),
  historyReplaceAll: jest.fn(async () => undefined),
};
jest.mock('@/services/native', () => ({ nectoNative: mockNative, quicBridge: null }));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('ItemState copies are queued with TTL and retried through the durable outbox', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  const groupIdHex = '61'.repeat(16);
  const groupId = encodeBase64(new Uint8Array(16).fill(0x61));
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
      state: { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [] },
    },
  ];
  internal.primaryGroupId = groupId;
  const entry = {
    id: '63'.repeat(16),
    direction: 'out',
    kind: 'text',
    clipKind: 'text',
    text: 'outbox',
    originId: '62'.repeat(16),
    originDevice: toHex(identity.deviceId),
    contentId: '64'.repeat(32),
    groupIds: [groupIdHex],
    atMs: Date.now(),
    pinned: false,
  };
  internal.history = [entry];

  // No session is online: the copy stays in the outbox instead of being lost.
  expect(await internal.broadcastItemState(entry, ItemStateOp.Pin)).toBe(false);
  const itemState = internal.itemStates[`${entry.originDevice}:${entry.originId}`];
  expect(itemState.outbox).toHaveLength(1);
  expect(itemState.outbox[0]).toMatchObject({ groupId: groupIdHex, op: ItemStateOp.Pin, lamport: 1 });
  expect(itemState.outbox[0].expiresAtMs).toBeGreaterThan(Date.now());

  // A later reconnect drains the same copy after a successful ack.
  const flushSpy = jest.fn(async () => true);
  internal.sendItemStateToGroup = flushSpy;
  expect(await internal.flushItemStateOutbox()).toBe(true);
  expect(flushSpy).toHaveBeenCalledTimes(1);
  expect(itemState.outbox).toHaveLength(0);

  // Expired copies are dropped without another send attempt.
  itemState.outbox = [
    {
      ...itemState.outbox[0],
      groupId: groupIdHex,
      actionId: '65'.repeat(16),
      op: ItemStateOp.Pin,
      lamport: 1,
      actor: entry.originDevice,
      expiresAtMs: Date.now() - 1,
    },
  ];
  const expiredSend = jest.fn(async () => true);
  internal.sendItemStateToGroup = expiredSend;
  expect(await internal.flushItemStateOutbox()).toBe(false);
  expect(expiredSend).not.toHaveBeenCalled();
  expect(itemState.outbox).toHaveLength(0);
});
