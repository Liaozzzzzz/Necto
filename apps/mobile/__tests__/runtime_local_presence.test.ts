import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateIdentity } from '@necto/core-ts';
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

test('a local-group peer is probed over an authenticated LAN connection', async () => {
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
  // handleLanPaired schedules the first probe; this test invokes it explicitly.
  internal.clearLocalPresenceTimer();

  const connectPeer = jest.fn(async () => ({ session: {}, origin: 'lan' }));
  internal.connectPeer = connectPeer;
  await internal.probeLocalGroupPresence();

  expect(connectPeer).toHaveBeenCalledWith(toHex(peer.deviceId), undefined, false);
  internal.clearLocalPresenceTimer();
});

test('a live LAN session is reused without sending an application heartbeat', async () => {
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

  const peerId = toHex(peer.deviceId);
  const session = {
    isRunning: true,
    hub: { deviceId: peer.deviceId },
    ping: jest.fn(async () => {
      throw new Error('ping timeout');
    }),
    stop: jest.fn(async () => undefined),
  };
  internal.directSessions.add(session);
  internal.directSessionOrigins.set(session, 'lan');
  internal.directOnlineIds.add(peerId);
  const connectPeer = jest.fn(async () => ({ session: {}, origin: 'lan' }));
  internal.connectPeer = connectPeer;

  await internal.probeLocalGroupPresence();

  expect(session.ping).not.toHaveBeenCalled();
  expect(session.stop).not.toHaveBeenCalled();
  expect(internal.directOnlineIds.has(peerId)).toBe(true);
  expect(connectPeer).not.toHaveBeenCalled();
  internal.clearLocalPresenceTimer();
});

test('failed local reconnects back off before trying the peer again', async () => {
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

  const peerId = toHex(peer.deviceId);
  const connectPeer = jest.fn(async () => {
    throw new Error('peer offline');
  });
  internal.connectPeer = connectPeer;

  await internal.probeLocalGroupPresence();
  expect(connectPeer).toHaveBeenCalledTimes(1);
  expect(internal.localConnectAttempts.get(peerId)).toBe(1);
  const firstDue = internal.localConnectNextTry.get(peerId) as number;
  expect(firstDue).toBeGreaterThan(Date.now());

  await internal.probeLocalGroupPresence();
  expect(connectPeer).toHaveBeenCalledTimes(1);

  // Pretend the backoff elapsed; the next failure must use a longer delay.
  internal.localConnectNextTry.set(peerId, Date.now() - 1);
  await internal.probeLocalGroupPresence();
  expect(connectPeer).toHaveBeenCalledTimes(2);
  expect(internal.localConnectAttempts.get(peerId)).toBe(2);
  const secondDue = internal.localConnectNextTry.get(peerId) as number;
  expect(secondDue - Date.now()).toBeGreaterThan(firstDue - Date.now());
  internal.clearLocalPresenceTimer();
});

test('an in-flight file upload leaves its reused LAN session untouched', async () => {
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

  const peerId = toHex(peer.deviceId);
  const session = {
    isRunning: true,
    isSendingFile: true,
    hub: { deviceId: peer.deviceId },
    ping: jest.fn(async () => {
      throw new Error('ping timeout');
    }),
    stop: jest.fn(async () => undefined),
  };
  internal.directSessions.add(session);
  internal.directSessionOrigins.set(session, 'lan');
  internal.directOnlineIds.add(peerId);
  const connectPeer = jest.fn(async () => ({ session: {}, origin: 'lan' }));
  internal.connectPeer = connectPeer;

  await internal.probeLocalGroupPresence();

  expect(session.ping).not.toHaveBeenCalled();
  expect(session.stop).not.toHaveBeenCalled();
  expect(internal.directOnlineIds.has(peerId)).toBe(true);
  expect(connectPeer).not.toHaveBeenCalled();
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
    hub: { deviceId: peer.deviceId },
    ping: jest.fn(async () => undefined),
    stop: jest.fn(async () => undefined),
    mergePeers: jest.fn(),
    mergeGroupKeySet: jest.fn(),
    mergeLocalGroupIds: jest.fn(),
  };
  internal.directSessions.add(existing);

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

  expect(existing.mergePeers).toHaveBeenCalled();
  expect(existing.mergeGroupKeySet).toHaveBeenCalled();
  expect(existing.mergeLocalGroupIds).toHaveBeenCalledWith([groupId]);
  internal.clearLocalPresenceTimer();
  internal.directSessions.clear();
});
