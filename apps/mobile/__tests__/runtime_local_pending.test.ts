import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateIdentity } from '@necto/core-ts';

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

test('a new local group is pending, persisted only after pairing and dropped on cancel', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as any;
  internal.identity = generateIdentity();
  internal.startDirectServer = async () => undefined;

  await runtime.createLocalGroup();
  expect(internal.groups).toHaveLength(1);
  expect(internal.groups[0].pending).toBe(true);
  expect(runtime.getSnapshot().paired).toBe(false);
  // Pending invitation targets must not survive an app restart.
  expect(await AsyncStorage.getItem('necto.groups.v1')).toBeNull();

  await internal.issuePairingInvitation(internal.groups[0]);
  expect(internal.groups[0].pending).toBe(true);
  runtime.cancelPairingInvitation();
  expect(internal.groups).toHaveLength(0);
  expect(await AsyncStorage.getItem('necto.groups.v1')).toBeNull();
});

test('the pending local group becomes durable only when the peer confirms', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.startDirectServer = async () => undefined;

  await runtime.createLocalGroup();
  expect(internal.groups[0].pending).toBe(true);
  expect(runtime.getSnapshot().paired).toBe(false);
  await internal.handleLanPaired(
    {
      peerDeviceId: peer.deviceId.slice(),
      peerName: 'PC',
      peerPlatform: 1,
      peerEd25519Public: peer.ed25519Public,
      peerX25519Public: peer.x25519Public,
    },
    3,
  );
  expect(internal.groups[0].pending).toBe(false);
  expect(internal.groups[0].state.peers).toHaveLength(1);
  expect(runtime.getSnapshot().paired).toBe(true);
  expect(await AsyncStorage.getItem('necto.groups.v1')).not.toBeNull();
});
