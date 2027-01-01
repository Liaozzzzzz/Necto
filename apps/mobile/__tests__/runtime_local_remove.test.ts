import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64, generateIdentity } from '@necto/core-ts';
import { toHex } from '@/services/serialization';

const mockNative = {
  updateStatus: jest.fn(async () => undefined),
  historyReplaceAll: jest.fn(async () => undefined),
};
jest.mock('@/services/native', () => ({
  nectoNative: mockNative,
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('local-only removal dissolves the two-device pair', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: { url: string; deviceId: string; ed25519Public: string; groupId: string };
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
      revokedPeerIds?: string[];
    };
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
    deviceId: p.deviceId,
    name,
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: p.ed25519Public,
    xPub: p.x25519Public,
  });
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer(target, 'PC')],
  };
  const session = (p: ReturnType<typeof generateIdentity>) => ({
    hub: { deviceId: p.deviceId },
    sendKeyGrantPayload: jest.fn(),
    sendLocalGroupLeave: jest.fn(),
    mergeKeys: jest.fn(),
    mergePeers: jest.fn(),
    markPeerRevoked: jest.fn(),
    sendLocalRosterNow: jest.fn(),
    stop: jest.fn(async () => undefined),
  });
  const targetSession = session(target);
  internal.directSessions = new Set([targetSession]);
  internal.directOnlineIds = new Set([toHex(target.deviceId)]);

  const removed = await runtime.revokeDevice(toHex(target.deviceId));

  expect(removed).toBe(1);
  expect(runtime.getSnapshot().devices).toEqual([]);
  expect(targetSession.sendLocalGroupLeave).toHaveBeenCalled();
  expect(targetSession.sendKeyGrantPayload).not.toHaveBeenCalled();
  expect(targetSession.stop).toHaveBeenCalled();
});

test('unpairing the last local device brings back the unpaired LAN listener', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: target.deviceId,
        name: 'PC',
        online: true,
        platform: 1,
        capabilities: 1,
        idPub: target.ed25519Public,
        xPub: target.x25519Public,
      },
    ],
  };
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  const stopDirectServer = jest.spyOn(internal, 'stopDirectServer');
  const restore = jest.spyOn(internal, 'startUnpairedPairServer').mockResolvedValue(undefined);

  await runtime.unpairLocalDevice(toHex(target.deviceId));

  expect(runtime.getSnapshot().phase).toBe('unpaired');
  expect(runtime.getSnapshot().paired).toBe(false);
  expect(stopDirectServer).toHaveBeenCalled();
  expect(restore).toHaveBeenCalledTimes(1);
});

test('a sent leave notice is given time to flush before the session teardown', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: { url: string; deviceId: string; ed25519Public: string; groupId: string };
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
    };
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
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: target.deviceId,
        name: 'PC',
        online: true,
        platform: 1,
        capabilities: 1,
        idPub: target.ed25519Public,
        xPub: target.x25519Public,
      },
    ],
  };
  const targetSession = {
    hub: { deviceId: target.deviceId },
    sendKeyGrantPayload: jest.fn(),
    sendLocalGroupLeave: jest.fn(() => true),
    mergeKeys: jest.fn(),
    mergePeers: jest.fn(),
    markPeerRevoked: jest.fn(),
    sendLocalRosterNow: jest.fn(),
    stop: jest.fn(async () => undefined),
  };
  internal.directSessions = new Set([targetSession]);
  internal.directOnlineIds = new Set([toHex(target.deviceId)]);

  const startedAt = Date.now();
  await runtime.revokeDevice(toHex(target.deviceId));
  const elapsed = Date.now() - startedAt;

  // The abrupt native close can drop a merely buffered frame; the removal
  // must wait for the notice to reach the wire before stopping the session.
  expect(elapsed).toBeGreaterThanOrEqual(250);
  expect(targetSession.sendLocalGroupLeave).toHaveBeenCalled();
  expect(targetSession.stop).toHaveBeenCalled();
  expect(runtime.getSnapshot().devices).toEqual([]);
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
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
      outbox?: any[];
    };
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
    handleStateChange(state: any): void;
  };
  internal.identity = identity;
  internal.binding = { url: 'ws://nas:8080/ws/v1' };
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId,
    name: 'Removed',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: target.ed25519Public,
    xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer],
  };
  internal.pendingAdmits = [
    {
      deviceId: toHex(target.deviceId),
      idPub: encodeBase64(target.ed25519Public),
      xPub: encodeBase64(target.x25519Public),
      name: 'Removed',
      platform: 1,
      capabilities: 1,
      joinedAtMs: 1,
    },
  ];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  const hubState = {
    nextSeq: 2,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
    outbox: [],
  };
  internal.session = {
    devices: () => [],
    mergeSeenIds: jest.fn(),
    bumpNextSeq: jest.fn(),
    mergeOriginSeqs: jest.fn(),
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

test('a stale local roster cannot resurrect a dissolved pair in the operator list', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: { url: string; deviceId: string; ed25519Public: string; groupId: string };
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
    };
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
    deviceId: p.deviceId,
    name,
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: p.ed25519Public,
    xPub: p.x25519Public,
  });
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer(target, 'PC')],
  };
  const session = (p: ReturnType<typeof generateIdentity>) => ({
    hub: { deviceId: p.deviceId },
    sendKeyGrantPayload: jest.fn(),
    sendLocalGroupLeave: jest.fn(),
    mergeKeys: jest.fn(),
    mergePeers: jest.fn(),
    markPeerRevoked: jest.fn(),
    sendLocalRosterNow: jest.fn(),
    mergeSeenIds: jest.fn(),
    bumpNextSeq: jest.fn(),
    mergeOriginSeqs: jest.fn(),
    stop: jest.fn(async () => undefined),
  });
  internal.directSessions = new Set([session(target)]);
  internal.directOnlineIds = new Set([toHex(target.deviceId)]);

  await runtime.revokeDevice(toHex(target.deviceId));
  expect(runtime.getSnapshot().devices).toEqual([]);

  // An in-flight roster from a remaining member still names the removed PC.
  internal.handleDirectStateChange({
    nextSeq: 2,
    keys: [{ epoch: 2, key: new Uint8Array(32).fill(3) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer(target, 'PC')],
  });
  expect(runtime.getSnapshot().devices).toEqual([]);
});

test('a direct roster tombstone removes and persists a local-group peer', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    binding: { url: string; deviceId: string; ed25519Public: string; groupId: string };
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
      revokedPeerIds?: string[];
    };
    handleDirectStateChange(state: any): void;
  };
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(6)),
  };
  const targetRecord = {
    deviceId: target.deviceId,
    name: 'Removed',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: target.ed25519Public,
    xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(8) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [targetRecord],
  };
  internal.handleDirectStateChange({
    nextSeq: 2,
    keys: [{ epoch: 2, key: new Uint8Array(32).fill(9) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [targetRecord],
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
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
      outbox?: any[];
    };
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
  };
  internal.identity = identity;
  internal.binding = { url: 'ws://nas:8080/ws/v1' };
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId,
    name: 'PC',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: target.ed25519Public,
    xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer],
  };
  internal.pendingAdmits = [];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  internal.session = {
    // Simulate a stale hub view that still names the removed peer.
    devices: () => [peer],
    mergeSeenIds: jest.fn(),
    bumpNextSeq: jest.fn(),
    mergeOriginSeqs: jest.fn(),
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
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: any[];
      outbox?: any[];
    };
    pendingAdmits: any[];
    directSessions: Set<any>;
    directOnlineIds: Set<string>;
  };
  internal.identity = identity;
  internal.binding = { url: 'ws://nas:8080/ws/v1' };
  internal.phase = 'online';
  const peer = {
    deviceId: target.deviceId,
    name: 'PC',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: target.ed25519Public,
    xPub: target.x25519Public,
  };
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer],
  };
  internal.pendingAdmits = [];
  internal.directSessions = new Set();
  internal.directOnlineIds = new Set();
  internal.session = {
    devices: () => [peer],
    mergeSeenIds: jest.fn(),
    bumpNextSeq: jest.fn(),
    mergeOriginSeqs: jest.fn(),
    revokePeer: jest.fn(async () => {
      throw new Error('device: waiting for server confirmation timed out');
    }),
  };

  const epoch = await runtime.revokeDevice(toHex(target.deviceId));

  expect(epoch).toBe(2);
  expect(runtime.getSnapshot().devices).toEqual([]);
});

test('removing server access keeps a simultaneous local pair with the same peer', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as {
    identity: unknown;
    phase: string;
    session: unknown;
    groups: any[];
    primaryGroupId: string;
    state: unknown;
    removedPeerIds: Set<string>;
  };
  const peer = {
    deviceId: target.deviceId,
    name: 'PC',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: target.ed25519Public,
    xPub: target.x25519Public,
  };
  const sharedBinding = {
    url: 'ws://nas:8080/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const localBinding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(2)),
  };
  const state = () => ({
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [peer],
  });
  internal.identity = identity;
  internal.phase = 'online';
  internal.groups = [
    { id: sharedBinding.groupId, kind: 'shared', binding: sharedBinding, state: state() },
    { id: localBinding.groupId, kind: 'local', binding: localBinding, state: state() },
  ];
  internal.primaryGroupId = sharedBinding.groupId;
  internal.session = {
    devices: () => [],
    revokePeer: jest.fn(async () => 2),
  };
  internal.removedPeerIds = new Set();

  const epoch = await runtime.revokeDevice(toHex(target.deviceId));

  expect(epoch).toBe(2);
  expect(internal.groups.map((group) => group.kind)).toEqual(['shared', 'local']);
  expect(internal.groups[0].state.peers).toEqual([]);
  expect(internal.groups[1].state.peers).toHaveLength(1);
  expect(internal.removedPeerIds.has(toHex(target.deviceId))).toBe(false);
  expect(runtime.getSnapshot().deviceConnections?.[toHex(target.deviceId)]).toEqual({ shared: false, local: true });

  await runtime.revokeDevice(toHex(target.deviceId));
  expect(internal.groups.map((group) => group.kind)).toEqual(['shared']);
  expect(runtime.getSnapshot().deviceConnections?.[toHex(target.deviceId)]).toBeUndefined();
});

test('local leave notices are only sent over connected LAN sessions', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const target = generateIdentity();
  const internal = runtime as unknown as any;
  internal.identity = identity;
  internal.groups = [
    {
      id: encodeBase64(new Uint8Array(16).fill(9)),
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId: encodeBase64(new Uint8Array(16).fill(9)),
      },
      state: {
        nextSeq: 1,
        keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
        seenMessageIds: [],
        seenEventIds: [],
        peers: [
          {
            deviceId: target.deviceId,
            name: 'PC',
            online: true,
            platform: 1,
            capabilities: 1,
            idPub: target.ed25519Public,
            xPub: target.x25519Public,
          },
        ],
      },
    },
  ];
  internal.primaryGroupId = internal.groups[0].id;
  const session = (origin: string) => {
    const value = {
      hub: { deviceId: target.deviceId },
      sendLocalGroupLeave: jest.fn(),
      stop: jest.fn(async () => undefined),
    };
    internal.directSessionOrigins.set(value, origin);
    return value;
  };
  const relay = session('relay');
  const lan = session('lan');
  internal.directSessions = new Set([relay, lan]);
  internal.directOnlineIds = new Set([toHex(target.deviceId)]);

  await runtime.unpairLocalDevice(toHex(target.deviceId));

  expect(lan.sendLocalGroupLeave).toHaveBeenCalled();
  expect(relay.sendLocalGroupLeave).not.toHaveBeenCalled();
});
