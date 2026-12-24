import AsyncStorage from '@react-native-async-storage/async-storage';
import {encodeBase64, encodeKeyGrant, generateIdentity, sealKeyGrant} from '@necto/core-ts';
import {toHex} from '@/services/serialization';

const mockNative = {
  updateStatus: jest.fn(async () => undefined),
  historyReplaceAll: jest.fn(async () => undefined),
};
jest.mock('@/services/native', () => ({
  nectoNative: mockNative, quicBridge: null,
}));

import {MobileRuntime} from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('local-only removal drops the target from the operator snapshot', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const other = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: {url: string; deviceId: string; ed25519Public: string; groupId: string};
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]; revokedPeerIds?: string[]};
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
  };
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const peer = (p: ReturnType<typeof generateIdentity>, name: string) => ({
    deviceId: p.deviceId, name, online: true, platform: 1, capabilities: 1,
    idPub: p.ed25519Public, xPub: p.x25519Public,
  });
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [],
    peers: [peer(target, 'PC'), peer(other, 'Phone')],
  };
  const session = (p: ReturnType<typeof generateIdentity>) => ({
    hub: {deviceId: p.deviceId},
    sendKeyGrantPayload: jest.fn(),
    sendRevokeNotice: jest.fn(),
    mergeKeys: jest.fn(), mergePeers: jest.fn(), markPeerRevoked: jest.fn(),
    sendLocalRosterNow: jest.fn(),
    stop: jest.fn(async () => undefined),
  });
  const targetSession = session(target);
  const otherSession = session(other);
  internal.directSessions = new Set([targetSession, otherSession]);
  internal.directOnlineIds = new Set([toHex(target.deviceId), toHex(other.deviceId)]);

  const epoch = await runtime.revokeDevice(toHex(target.deviceId));

  expect(epoch).toBe(2);
  expect(runtime.getSnapshot().devices.map(device => toHex(device.deviceId))).toEqual([toHex(other.deviceId)]);
  expect(targetSession.sendRevokeNotice).toHaveBeenCalled();
  expect(otherSession.sendKeyGrantPayload).toHaveBeenCalled();
  expect(targetSession.stop).toHaveBeenCalled();
});

test('hub removal drops a peer that applySessionState briefly re-added from pending admits', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: unknown;
    phase: string;
    session: unknown;
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]; outbox?: any[]};
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
    handleStateChange(state: any): void;
  };
  internal.identity = identity;
  internal.binding = {url: 'ws://nas:8080/ws/v1'};
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId, name: 'Removed', online: true, platform: 1, capabilities: 1,
    idPub: target.ed25519Public, xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [], peers: [peer],
  };
  internal.pendingAdmits = [{
    deviceId: toHex(target.deviceId), idPub: encodeBase64(target.ed25519Public),
    xPub: encodeBase64(target.x25519Public), name: 'Removed', platform: 1,
    capabilities: 1, joinedAtMs: 1,
  }];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  const hubState = {
    nextSeq: 2, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [], peers: [], outbox: [],
  };
  internal.session = {
    devices: () => [],
    mergeSeenIds: jest.fn(), bumpNextSeq: jest.fn(), mergeOriginSeqs: jest.fn(),
    revokePeer: jest.fn(async () => {
      // This is what a hub DevList does before onDevicesChanged has filtered
      // pending admits: applySessionState re-adds target from pendingAdmits.
      internal.handleStateChange(hubState);
      return 2;
    }),
  };

  const epoch = await runtime.revokeDevice(toHex(target.deviceId));

  expect(epoch).toBe(2);
  expect(runtime.getSnapshot().devices).toEqual([]);
  expect(internal.pendingAdmits).toEqual([]);
});

test('a stale local roster cannot resurrect a removed peer in the operator list', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const other = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: {url: string; deviceId: string; ed25519Public: string; groupId: string};
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]};
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
    handleDirectStateChange(state: any): void;
  };
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const peer = (p: ReturnType<typeof generateIdentity>, name: string) => ({
    deviceId: p.deviceId, name, online: true, platform: 1, capabilities: 1,
    idPub: p.ed25519Public, xPub: p.x25519Public,
  });
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [],
    peers: [peer(target, 'PC'), peer(other, 'Phone')],
  };
  const session = (p: ReturnType<typeof generateIdentity>) => ({
    hub: {deviceId: p.deviceId},
    sendKeyGrantPayload: jest.fn(), sendRevokeNotice: jest.fn(),
    mergeKeys: jest.fn(), mergePeers: jest.fn(), markPeerRevoked: jest.fn(),
    sendLocalRosterNow: jest.fn(),
    mergeSeenIds: jest.fn(), bumpNextSeq: jest.fn(), mergeOriginSeqs: jest.fn(),
    stop: jest.fn(async () => undefined),
  });
  internal.directSessions = new Set([session(target), session(other)]);
  internal.directOnlineIds = new Set([toHex(target.deviceId), toHex(other.deviceId)]);

  await runtime.revokeDevice(toHex(target.deviceId));
  expect(runtime.getSnapshot().devices.map(d => toHex(d.deviceId))).toEqual([toHex(other.deviceId)]);

  // An in-flight roster from a remaining member still names the removed PC.
  internal.handleDirectStateChange({
    nextSeq: 2, keys: [{epoch: 2, key: new Uint8Array(32).fill(3)}],
    seenMessageIds: [], seenEventIds: [],
    peers: [peer(target, 'PC'), peer(other, 'Phone')],
  });
  expect(runtime.getSnapshot().devices.map(d => toHex(d.deviceId))).toEqual([toHex(other.deviceId)]);
});

test('a direct roster tombstone removes and persists a local-group peer', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: {url: string; deviceId: string; ed25519Public: string; groupId: string};
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]; revokedPeerIds?: string[]};
    handleDirectStateChange(state: any): void;
  };
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1', deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public), groupId: encodeBase64(new Uint8Array(16).fill(6)),
  };
  const targetRecord = {
    deviceId: target.deviceId, name: 'Removed', online: true, platform: 1, capabilities: 1,
    idPub: target.ed25519Public, xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(8)}],
    seenMessageIds: [], seenEventIds: [], peers: [targetRecord],
  };
  internal.handleDirectStateChange({
    nextSeq: 2, keys: [{epoch: 2, key: new Uint8Array(32).fill(9)}],
    seenMessageIds: [], seenEventIds: [], peers: [targetRecord],
    revokedPeerIds: [toHex(target.deviceId)],
  });
  expect(runtime.getSnapshot().devices).toEqual([]);
  expect(internal.state.revokedPeerIds).toContain(toHex(target.deviceId));
});

test('a hub session still listing the removed peer does not resurrect it', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: unknown;
    phase: string;
    session: unknown;
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]; outbox?: any[]};
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
  };
  internal.identity = identity;
  internal.binding = {url: 'ws://nas:8080/ws/v1'};
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId, name: 'PC', online: true, platform: 1, capabilities: 1,
    idPub: target.ed25519Public, xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [], peers: [peer],
  };
  internal.pendingAdmits = [];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  internal.session = {
    // Simulate a stale hub view that still names the removed peer.
    devices: () => [peer],
    mergeSeenIds: jest.fn(), bumpNextSeq: jest.fn(), mergeOriginSeqs: jest.fn(),
    revokePeer: jest.fn(async () => 2),
  };

  await runtime.revokeDevice(toHex(target.deviceId));

  expect(runtime.getSnapshot().devices).toEqual([]);
});

test('a lagging hub confirmation still removes the peer locally', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: unknown;
    phase: string;
    session: unknown;
    state: {nextSeq: number; keys: {epoch: number; key: Uint8Array}[]; seenMessageIds: string[]; seenEventIds: string[]; peers: any[]; outbox?: any[]};
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
  };
  internal.identity = identity;
  internal.binding = {url: 'ws://nas:8080/ws/v1'};
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId, name: 'PC', online: true, platform: 1, capabilities: 1,
    idPub: target.ed25519Public, xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [], seenEventIds: [], peers: [peer],
  };
  internal.pendingAdmits = [];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  internal.session = {
    devices: () => [peer],
    mergeSeenIds: jest.fn(), bumpNextSeq: jest.fn(), mergeOriginSeqs: jest.fn(),
    revokePeer: jest.fn(async () => {
      throw new Error('device: waiting for server confirmation timed out');
    }),
  };

  const epoch = await runtime.revokeDevice(toHex(target.deviceId));

  expect(epoch).toBe(2);
  expect(runtime.getSnapshot().devices).toEqual([]);
});
