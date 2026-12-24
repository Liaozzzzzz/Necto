import {
  createInvitation,
  encodeBase64,
  generateIdentity,
  joinPairingViaLan,
  type DeviceIdentity,
  type DeviceSessionState,
} from '@necto/core-ts';
import { FakeQuicBridge } from '../../../packages/core-ts/test/fake_quic_bridge';
import {serializeSyncState, type StoredBinding} from '@/services/serialization';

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
    nectoNative: native, quicBridge: bridge, requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const inviter = generateIdentity();
  const candidate = generateIdentity();
  const hub = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x37);
  const keys = [{epoch: 1, key: new Uint8Array(32).fill(0x44)}];
  const { invitation, token } = createInvitation({
    identity: inviter, groupId, keyEntries: keys, epoch: 1,
    nowMs: Date.now() - 1000, ttlMs: 300_000,
  });
  const uriText = invitation.uri(token, {
    hubUrl: 'ws://nas.local:8080/ws/v1', hubQuicUrl: 'quic://nas.local:4433',
    hubDeviceId: hub.deviceId, hubEd25519Public: hub.ed25519Public,
  });

  const runtime = new MobileRuntime();
  const binding: StoredBinding = {
    url: 'ws://nas.local:8080/ws/v1', quicUrl: 'quic://nas.local:4433',
    deviceId: encodeBase64(hub.deviceId), ed25519Public: encodeBase64(hub.ed25519Public),
    groupId: encodeBase64(groupId),
  };
  const state: DeviceSessionState = { nextSeq: 1, keys, seenMessageIds: [], seenEventIds: [], peers: [] };
  const internal = runtime as unknown as {
    identity: DeviceIdentity; binding: StoredBinding; state: DeviceSessionState;
    settings: {deviceName: string; paused: boolean; lanNetworks?: string[]};
    invitations: unknown[]; pendingAdmits: unknown[]; directServer: {address: string} | null;
    startDirectServer(): Promise<void>;
    stopDirectServer(): Promise<void>;
  };
  internal.identity = inviter;
  internal.binding = binding;
  internal.state = state;
  internal.settings = {deviceName: 'Phone', paused: false, lanNetworks: ['wlan0']};
  internal.invitations = [invitation];
  internal.pendingAdmits = [];
  await internal.startDirectServer();
  const address = internal.directServer!.address;
  expect(address).toBeTruthy();

  let sasSeen = '';
  const joined = await joinPairingViaLan(uriText, candidate, {
    bridge, endpoint: address, timeoutMs: 2000, capabilities: 0x1b,
    deviceName: 'Test PC', platform: 0,
    confirmSAS: (sas) => { sasSeen = sas; return true; },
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
      return {...listener, address: '127.0.0.1:45678'};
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
    nectoNative: native, quicBridge: bridge, requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');

  const candidate = generateIdentity();
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    identity: DeviceIdentity; binding: null;
    settings: {deviceName: string; paused: boolean; lanNetworks?: string[]};
    unpairedServer: {address: string} | null;
    startUnpairedPairServer(): Promise<void>;
    stopUnpairedPairServer(): Promise<void>;
  };
  internal.identity = candidate;
  internal.binding = null;
  internal.settings = {deviceName: 'Phone', paused: false, lanNetworks: ['wlan0']};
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
