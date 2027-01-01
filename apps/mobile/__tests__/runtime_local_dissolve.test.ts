import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateIdentity, QuicClient } from '@necto/core-ts';
import { fromHex, toHex } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    startService: jest.fn(async () => true),
    updateStatus: jest.fn(async () => undefined),
    encodeQr: jest.fn(async () => ''),
    historyReplaceAll: jest.fn(async () => undefined),
    discoverLanDevices: jest.fn(async () => []),
    discoverHubQuic: jest.fn(async () => ({ address: '192.168.1.9:4433' })),
  },
  // Non-null bridge so the runtime treats LAN transports as supported.
  quicBridge: {},
}));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

async function pairedRuntime() {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.startDirectServer = async () => undefined;
  await runtime.createLocalGroup();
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
  internal.clearLocalPresenceTimer();
  return { runtime, internal, peerHex: toHex(peer.deviceId) };
}

test('a needs-pairing probe result dissolves the stale local pair', async () => {
  const { runtime, internal, peerHex } = await pairedRuntime();
  expect(runtime.getSnapshot().paired).toBe(true);

  // The peer removed this device: its pinned handshake now completes in
  // pairing mode instead of listing us as a member.
  const close = jest.fn();
  jest.spyOn(QuicClient, 'connect').mockResolvedValue({ needsPairing: true, close } as never);

  await expect(internal.connectPeer(peerHex, undefined, false)).rejects.toThrow();
  expect(close).toHaveBeenCalled();

  await new Promise((resolve) => setTimeout(resolve, 20));
  internal.clearLocalPresenceTimer();
  const snapshot = runtime.getSnapshot();
  expect(snapshot.paired).toBe(false);
  expect(snapshot.devices).toEqual([]);
  (QuicClient.connect as jest.Mock).mockRestore();
});

test('dissolution evidence only removes local pairs with that peer', async () => {
  const { runtime, internal, peerHex } = await pairedRuntime();
  // Evidence for an unrelated device must not touch the existing pair.
  internal.handlePeerDissolvedEvidence('f'.repeat(32));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(runtime.getSnapshot().paired).toBe(true);

  internal.handlePeerDissolvedEvidence(peerHex);
  await new Promise((resolve) => setTimeout(resolve, 20));
  internal.clearLocalPresenceTimer();
  expect(runtime.getSnapshot().paired).toBe(false);
});

test('leaving the last local pair restores the discoverable unpaired listener', async () => {
  const { runtime, internal } = await pairedRuntime();
  const restore = jest.spyOn(internal, 'startUnpairedPairServer').mockResolvedValue(undefined);
  const group = internal.groups[0];

  await internal.handleLocalGroupLeave(fromHex(internal.groupHex(group)));

  expect(runtime.getSnapshot().phase).toBe('unpaired');
  expect(runtime.getSnapshot().paired).toBe(false);
  expect(restore).toHaveBeenCalledTimes(1);
});
