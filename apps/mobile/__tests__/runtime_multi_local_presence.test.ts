import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64, generateIdentity } from '@necto/core-ts';
import { toHex } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    startService: jest.fn(async () => true),
    updateStatus: jest.fn(async () => undefined),
    encodeQr: jest.fn(async () => ''),
    historyReplaceAll: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

/**
 * A direct session is device-level: it carries envelopes for every group the
 * device belongs to. State emitted by that session is merged through the
 * primary group's `state`, but the other groups' peers remain authoritative
 * for this session's liveness. Regression: using the primary group's peer
 * list here immediately stopped a second local-pair session and made its
 * online indicator flap.
 */
test('a direct session for a non-primary local pair survives a state merge', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const firstPeer = generateIdentity();
  const secondPeer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;

  const groupBinding = (groupId: Uint8Array) => ({
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(groupId),
  });
  const peer = (p: ReturnType<typeof generateIdentity>, name: string) => ({
    deviceId: p.deviceId,
    name,
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: p.ed25519Public,
    xPub: p.x25519Public,
  });
  const groupState = (p: ReturnType<typeof generateIdentity>, name: string) => ({
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer(p, name)],
  });

  const firstBinding = groupBinding(new Uint8Array(16).fill(1));
  const secondBinding = groupBinding(new Uint8Array(16).fill(2));
  internal.groups = [
    { id: firstBinding.groupId, kind: 'local', binding: firstBinding, state: groupState(firstPeer, 'First PC') },
    { id: secondBinding.groupId, kind: 'local', binding: secondBinding, state: groupState(secondPeer, 'MacBookPro') },
  ];
  internal.primaryGroupId = firstBinding.groupId;
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set([toHex(secondPeer.deviceId)]);

  const session = {
    isRunning: true,
    hub: { deviceId: secondPeer.deviceId },
    mergeSeenIds: jest.fn(),
    bumpNextSeq: jest.fn(),
    mergeOriginSeqs: jest.fn(),
    mergeKeys: jest.fn(),
    mergePeers: jest.fn(),
    stop: jest.fn(async () => undefined),
  };
  internal.directSessions.add(session);

  // This is the shape of DeviceSession.stateSnapshot(): the session knows
  // every active group's peers, while runtime.state is only group #1.
  internal.handleDirectStateChange({
    nextSeq: 2,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [...internal.allPeers()],
  });

  expect(session.stop).not.toHaveBeenCalled();
  expect(internal.directSessions.has(session)).toBe(true);
  expect(internal.directOnlineIds.has(toHex(secondPeer.deviceId))).toBe(true);
  expect(session.mergePeers).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ deviceId: firstPeer.deviceId }),
      expect.objectContaining({ deviceId: secondPeer.deviceId }),
    ]),
  );

  const second = runtime.getSnapshot().devices.find((device) => toHex(device.deviceId) === toHex(secondPeer.deviceId));
  expect(second?.online).toBe(true);
  internal.clearLocalPresenceTimer?.();
});
