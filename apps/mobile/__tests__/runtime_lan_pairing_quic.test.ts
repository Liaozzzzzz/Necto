import {
  createInvitation,
  encodeBase64,
  generateIdentity,
  joinPairingViaLan,
  type DeviceIdentity,
  type DeviceSessionState,
} from '@necto/core-ts';
import { FakeQuicBridge } from '../../../packages/core-ts/test/fake_quic_bridge';
import { serializeSyncState, type StoredBinding } from '@/services/serialization';

it('completes LAN pairing through the real QUIC server/accept loop', async () => {
  jest.resetModules();
  const bridge = new FakeQuicBridge();
  const native = {
    updateStatus: jest.fn(async () => undefined),
    advertiseQuic: jest.fn(async () => true),
    stopAdvertiseQuic: jest.fn(async () => true),
    startService: jest.fn(async () => true),
    stopService: jest.fn(async () => true),
    encodeQr: jest.fn(async () => ''),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: bridge,
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const inviter = generateIdentity();
  const candidate = generateIdentity();
  const hub = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x37);
  const keys = [{ epoch: 1, key: new Uint8Array(32).fill(0x44) }];
  const { invitation, token } = createInvitation({
    identity: inviter,
    groupId,
    keyEntries: keys,
    epoch: 1,
    nowMs: Date.now() - 1000,
    ttlMs: 300_000,
  });
  const uriText = invitation.uri(token, {
    hubUrl: 'ws://nas.local:8080/ws/v1',
    hubQuicUrl: 'quic://nas.local:4433',
    hubDeviceId: hub.deviceId,
    hubEd25519Public: hub.ed25519Public,
  });

  const runtime = new MobileRuntime();
  const binding: StoredBinding = {
    url: 'ws://nas.local:8080/ws/v1',
    quicUrl: 'quic://nas.local:4433',
    deviceId: encodeBase64(hub.deviceId),
    ed25519Public: encodeBase64(hub.ed25519Public),
    groupId: encodeBase64(groupId),
  };
  const state: DeviceSessionState = { nextSeq: 1, keys, seenMessageIds: [], seenEventIds: [], peers: [] };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    invitations: unknown[];
    pendingAdmits: unknown[];
    directServer: { address: string } | null;
    startDirectServer(): Promise<void>;
    stopDirectServer(): Promise<void>;
  };
  internal.identity = inviter;
  internal.binding = binding;
  internal.state = state;
  internal.settings = { deviceName: 'Phone', paused: false, lanNetworks: ['wlan0'] };
  internal.invitations = [invitation];
  internal.pendingAdmits = [];
  await internal.startDirectServer();
  const address = internal.directServer!.address;
  expect(address).toBeTruthy();

  let sasSeen = '';
  const joined = await joinPairingViaLan(uriText, candidate, {
    bridge,
    endpoint: address,
    timeoutMs: 2000,
    capabilities: 0x1b,
    deviceName: 'Test PC',
    platform: 0,
    confirmSAS: (sas) => {
      sasSeen = sas;
      return true;
    },
  });
  // No post-join sleep: the candidate must not tear QUIC down before the
  // inviter has processed PairConfirm and persisted this peer.

  expect(sasSeen).toMatch(/^\d{6}$/);
  expect(joined.inviterName).toBe('Phone');
  expect(internal.state.peers).toHaveLength(1);
  expect(internal.state.peers[0].name).toBe('Test PC');
  expect(internal.state.peers[0].idPub).toEqual(candidate.ed25519Public);
  expect(JSON.parse(serializeSyncState(internal.state)).peers).toHaveLength(1);
  await internal.stopDirectServer();
});

it('restores the unpaired LAN listener after a failed join attempt', async () => {
  jest.resetModules();
  class AdvertisedBridge extends FakeQuicBridge {
    async listen(addr: string, alpn: string) {
      const listener = await super.listen(addr, alpn);
      return { ...listener, address: '127.0.0.1:45678' };
    }
  }
  const bridge = new AdvertisedBridge();
  const native = {
    updateStatus: jest.fn(async () => undefined),
    advertiseQuic: jest.fn(async () => true),
    stopAdvertiseQuic: jest.fn(async () => true),
    startService: jest.fn(async () => true),
    stopService: jest.fn(async () => true),
    encodeQr: jest.fn(async () => ''),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: bridge,
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const candidate = generateIdentity();
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: null;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    unpairedServer: { address: string } | null;
    startUnpairedPairServer(): Promise<void>;
    stopUnpairedPairServer(): Promise<void>;
  };
  internal.identity = candidate;
  internal.binding = null;
  internal.settings = { deviceName: 'Phone', paused: false, lanNetworks: ['wlan0'] };
  await internal.startUnpairedPairServer();
  expect(native.advertiseQuic).toHaveBeenCalledTimes(1);

  // Joining starts by tearing down the unpaired listener. The failure path
  // (the invitee cancelling the SAS is one example) must bring it back so the
  // device can still be discovered and invited again over the LAN.
  await expect(runtime.pair('not-a-valid-pairing-uri', () => false)).rejects.toThrow();
  expect(native.advertiseQuic).toHaveBeenCalledTimes(2);
  expect(internal.unpairedServer).not.toBeNull();
  expect(runtime.getSnapshot().phase).toBe('unpaired');
  await internal.stopUnpairedPairServer();
});

it('stores the inviter capabilities when joining a local LAN group', async () => {
  jest.resetModules();
  const bridge = new FakeQuicBridge();
  const native = {
    updateStatus: jest.fn(async () => undefined),
    advertiseQuic: jest.fn(async () => true),
    stopAdvertiseQuic: jest.fn(async () => true),
    startService: jest.fn(async () => true),
    stopService: jest.fn(async () => true),
    encodeQr: jest.fn(async () => ''),
    discoverHubQuic: jest.fn(),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: bridge,
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const inviterRuntime = new MobileRuntime();
  const inviterInternal = inviterRuntime as unknown as {
    identity: DeviceIdentity;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    directServer: { address: string } | null;
    stopDirectServer(): Promise<void>;
  };
  inviterInternal.identity = generateIdentity();
  inviterInternal.settings.deviceName = 'Inviter phone';
  inviterInternal.settings.lanNetworks = ['wlan0'];
  const invitation = await inviterRuntime.createLocalPairingInvitation();
  expect(inviterInternal.directServer?.address).toBeTruthy();
  native.discoverHubQuic.mockResolvedValue({
    address: inviterInternal.directServer!.address,
  });

  const candidateRuntime = new MobileRuntime();
  const candidateInternal = candidateRuntime as unknown as {
    identity: DeviceIdentity;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    stopDirectServer(): Promise<void>;
  };
  candidateInternal.identity = generateIdentity();
  candidateInternal.settings.deviceName = 'Candidate phone';
  candidateInternal.settings.lanNetworks = ['wlan0'];

  await candidateRuntime.pair(invitation.uri, () => true, {
    allowLocalGroup: true,
  });

  const peer = candidateRuntime.getSnapshot().devices[0];
  expect(peer).toBeDefined();
  // CAPABILITIES includes FileDrop (8), so it must not regress to stored 0.
  expect(Number(peer!.capabilities) & 8).toBe(8);

  await inviterInternal.stopDirectServer();
  await candidateInternal.stopDirectServer();
});

it('adds a local LAN group without stopping an existing shared connection', async () => {
  jest.resetModules();
  const bridge = new FakeQuicBridge();
  const native = {
    updateStatus: jest.fn(async () => undefined),
    advertiseQuic: jest.fn(async () => true),
    stopAdvertiseQuic: jest.fn(async () => true),
    startService: jest.fn(async () => true),
    stopService: jest.fn(async () => true),
    encodeQr: jest.fn(async () => ''),
    discoverHubQuic: jest.fn(),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: bridge,
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const inviterRuntime = new MobileRuntime();
  const inviterInternal = inviterRuntime as unknown as {
    identity: DeviceIdentity;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    directServer: { address: string } | null;
    stopDirectServer(): Promise<void>;
  };
  inviterInternal.identity = generateIdentity();
  inviterInternal.settings.deviceName = 'Inviter phone';
  inviterInternal.settings.lanNetworks = ['wlan0'];
  const invitation = await inviterRuntime.createLocalPairingInvitation();
  native.discoverHubQuic.mockResolvedValue({
    address: inviterInternal.directServer!.address,
  });

  const candidateRuntime = new MobileRuntime();
  const candidate = candidateRuntime as unknown as {
    identity: DeviceIdentity;
    settings: { deviceName: string; paused: boolean; lanNetworks?: string[] };
    groups: Array<{ id: string; kind: string; pending?: boolean; [key: string]: unknown }>;
    primaryGroupId: string;
    phase: string;
    session: { devices(): []; mergeGroupKeySet: jest.Mock; stop: jest.Mock } | null;
    stopSession(): Promise<void>;
    stopDirectServer(): Promise<void>;
    startDirectServer(): Promise<void>;
  };
  candidate.identity = generateIdentity();
  candidate.settings.deviceName = 'Candidate phone';
  candidate.settings.lanNetworks = ['wlan0'];
  const hub = generateIdentity();
  const sharedGroupId = encodeBase64(new Uint8Array(16).fill(0x25));
  candidate.groups = [
    {
      id: sharedGroupId,
      kind: 'shared',
      binding: {
        url: 'wss://nas.example/ws/v1',
        deviceId: encodeBase64(hub.deviceId),
        ed25519Public: encodeBase64(hub.ed25519Public),
        groupId: sharedGroupId,
      },
      state: {
        nextSeq: 1,
        keys: [{ epoch: 1, key: new Uint8Array(32).fill(0x26) }],
        seenMessageIds: [],
        seenEventIds: [],
        peers: [],
      },
    },
  ];
  candidate.primaryGroupId = sharedGroupId;
  candidate.phase = 'online';
  const session = {
    devices: jest.fn(() => [] as []),
    mergeGroupKeySet: jest.fn(),
    stop: jest.fn(async () => undefined),
  };
  candidate.session = session;
  const stopSession = jest.spyOn(candidate, 'stopSession');
  const stopDirectServer = jest.spyOn(candidate, 'stopDirectServer');

  await candidateRuntime.pair(invitation.uri, () => true, {
    allowLocalGroup: true,
  });

  expect(stopSession).not.toHaveBeenCalled();
  expect(stopDirectServer).not.toHaveBeenCalled();
  expect(session.stop).not.toHaveBeenCalled();
  expect(candidate.session).toBe(session);
  expect(candidate.phase).toBe('online');
  expect(candidate.primaryGroupId).toBe(sharedGroupId);
  expect(candidate.groups).toHaveLength(2);
  expect(candidate.groups.some((group) => group.kind === 'local' && !group.pending)).toBe(true);
  expect(candidateRuntime.getSnapshot().phase).toBe('online');

  await inviterInternal.stopDirectServer();
  await candidate.stopDirectServer();
});
