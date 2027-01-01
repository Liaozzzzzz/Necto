import AsyncStorage from '@react-native-async-storage/async-storage';
import { createInvitation, encodeBase64, generateIdentity } from '@necto/core-ts';

jest.mock('@/services/native', () => ({
  nectoNative: { updateStatus: jest.fn(async () => undefined) },
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

function sharedGroup(id: string, identity: ReturnType<typeof generateIdentity>) {
  return {
    id,
    kind: 'shared' as const,
    binding: {
      url: 'wss://nas.example/ws/v1',
      deviceId: encodeBase64(identity.deviceId),
      ed25519Public: encodeBase64(identity.ed25519Public),
      groupId: id,
    },
    state: {
      nextSeq: 1,
      keys: [{ epoch: 1, key: new Uint8Array(32).fill(3) }],
      seenMessageIds: [],
      seenEventIds: [],
      peers: [],
    },
  };
}

test('leaving the shared group keeps local groups and makes the device local-only', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  const sharedId = encodeBase64(new Uint8Array(16).fill(0x51));
  const localId = encodeBase64(new Uint8Array(16).fill(0x52));
  internal.groups = [
    sharedGroup(sharedId, identity),
    {
      id: localId,
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId: localId,
      },
      state: {
        nextSeq: 1,
        keys: [{ epoch: 1, key: new Uint8Array(32).fill(4) }],
        seenMessageIds: [],
        seenEventIds: [],
        peers: [],
      },
    },
  ];
  internal.primaryGroupId = sharedId;
  internal.phase = 'online';
  const session = {
    hub: { deviceId: new Uint8Array(16) },
    leaveSharedGroup: jest.fn(async () => 2),
    stop: jest.fn(async () => undefined),
  };
  internal.session = session;

  await runtime.leaveSharedGroup();

  expect(session.leaveSharedGroup).toHaveBeenCalledTimes(1);
  expect(internal.groups.map((group: any) => group.kind)).toEqual(['local']);
  expect(internal.primaryGroupId).toBe(localId);
  expect(internal.phase).toBe('offline');
});

test('joining another shared group is blocked until the current one is left', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  const currentId = encodeBase64(new Uint8Array(16).fill(0x61));
  internal.groups = [sharedGroup(currentId, identity)];

  const inviter = generateIdentity();
  const targetId = new Uint8Array(16).fill(0x62);
  const { invitation, token } = createInvitation({
    identity: inviter,
    groupId: targetId,
    keyEntries: [{ epoch: 1, key: new Uint8Array(32).fill(5) }],
    epoch: 1,
    nowMs: Date.now() - 1000,
    ttlMs: 300_000,
  });
  const uri = invitation.uri(token, {
    hubUrl: 'wss://other.example/ws/v1',
    hubDeviceId: inviter.deviceId,
    hubEd25519Public: inviter.ed25519Public,
  });

  await expect(runtime.pair(uri, () => false)).rejects.toThrow('请先退出当前服务器设备网络');
  expect(internal.groups[0].id).toBe(currentId);
});
