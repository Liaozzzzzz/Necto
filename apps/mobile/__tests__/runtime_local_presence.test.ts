import AsyncStorage from '@react-native-async-storage/async-storage';
import {generateIdentity} from '@necto/core-ts';
import {toHex} from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    startService: jest.fn(async () => true),
    updateStatus: jest.fn(async () => undefined),
    encodeQr: jest.fn(async () => ''),
    historyReplaceAll: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import {MobileRuntime} from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('a local-group peer is probed over an authenticated LAN connection', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.startDirectServer = async () => undefined;

  await runtime.createLocalGroup();
  await internal.handleLanPaired({
    peerDeviceId: peer.deviceId.slice(), peerName: 'PC', peerPlatform: 1,
    peerEd25519Public: peer.ed25519Public, peerX25519Public: peer.x25519Public,
  }, 3);
  // handleLanPaired schedules the first probe; this test invokes it explicitly.
  internal.clearLocalPresenceTimer();

  const connectPeer = jest.fn(async () => ({session: {}, origin: 'lan'}));
  internal.connectPeer = connectPeer;
  await internal.probeLocalGroupPresence();

  expect(connectPeer).toHaveBeenCalledWith(toHex(peer.deviceId), undefined, false);
  internal.clearLocalPresenceTimer();
});

test('a live LAN session that misses a heartbeat is removed without waiting for QUIC idle', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.startDirectServer = async () => undefined;

  await runtime.createLocalGroup();
  await internal.handleLanPaired({
    peerDeviceId: peer.deviceId.slice(), peerName: 'PC', peerPlatform: 1,
    peerEd25519Public: peer.ed25519Public, peerX25519Public: peer.x25519Public,
  }, 3);
  internal.clearLocalPresenceTimer();

  const peerId = toHex(peer.deviceId);
  const session = {
    isRunning: true,
    hub: {deviceId: peer.deviceId},
    ping: jest.fn(async () => { throw new Error('ping timeout'); }),
    stop: jest.fn(async () => undefined),
  };
  internal.directSessions.add(session);
  internal.directSessionOrigins.set(session, 'lan');
  internal.directOnlineIds.add(peerId);
  const connectPeer = jest.fn(async () => ({session: {}, origin: 'lan'}));
  internal.connectPeer = connectPeer;

  await internal.probeLocalGroupPresence();

  expect(session.ping).toHaveBeenCalledWith(3000);
  expect(session.stop).toHaveBeenCalled();
  expect(internal.directOnlineIds.has(peerId)).toBe(false);
  expect(connectPeer).toHaveBeenCalledWith(peerId, undefined, false);
  internal.clearLocalPresenceTimer();
});

test('activating a local group updates an already-open direct session', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const peer = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.startDirectServer = async () => undefined;

  await runtime.createLocalGroup();
  const localGroup = internal.groups.find((group: any) => group.kind === 'local');
  const groupId = internal.groupHex(localGroup);
  const existing = {
    isRunning: true,
    hub: {deviceId: peer.deviceId},
    ping: jest.fn(async () => undefined),
    stop: jest.fn(async () => undefined),
    mergePeers: jest.fn(),
    mergeGroupKeySet: jest.fn(),
    mergeLocalGroupIds: jest.fn(),
  };
  internal.directSessions.add(existing);

  await internal.handleLanPaired({
    peerDeviceId: peer.deviceId.slice(), peerName: 'PC', peerPlatform: 1,
    peerEd25519Public: peer.ed25519Public, peerX25519Public: peer.x25519Public,
  }, 3);

  expect(existing.mergePeers).toHaveBeenCalled();
  expect(existing.mergeGroupKeySet).toHaveBeenCalled();
  expect(existing.mergeLocalGroupIds).toHaveBeenCalledWith([groupId]);
  internal.clearLocalPresenceTimer();
  internal.directSessions.clear();
});
