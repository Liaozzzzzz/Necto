import {
  MessageTypes,
  QuicServer,
  SealedKind,
  decodeControl,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSessionState,
} from '@necto/core-ts';
import { FakeQuicBridge } from '../../../packages/core-ts/test/fake_quic_bridge';
import { toHex } from '@/services/serialization';
import type { StoredBinding } from '@/services/serialization';

it('refreshes a stale LAN address before sending a pairing invitation', async () => {
  jest.resetModules();
  const bridge = new FakeQuicBridge();
  const inviter = generateIdentity();
  const target = generateIdentity();
  const targetId = toHex(target.deviceId);
  const groupId = new Uint8Array(16).fill(0x37);
  const keys = [{ epoch: 1, key: new Uint8Array(32).fill(0x44) }];
  const discoverHubQuic = jest.fn(async () => ({
    address: 'target.test:5555',
    host: 'target.test',
    port: 5555,
    deviceId: targetId,
  }));
  const native = {
    discoverHubQuic,
    discoverLanDevices: jest.fn(async () => []),
    encodeQr: jest.fn(async () => ''),
    updateStatus: jest.fn(async () => undefined),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: bridge,
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');
  const runtime = new MobileRuntime();
  const binding: StoredBinding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(inviter.deviceId),
    ed25519Public: encodeBase64(inviter.ed25519Public),
    groupId: encodeBase64(groupId),
  };
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys,
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    lanAddressCache: Map<string, { address: string; seenAt: number }>;
  };
  internal.identity = inviter;
  internal.binding = binding;
  internal.state = state;
  // The device page still holds the address from an older scan. The target's
  // temporary unpaired listener has since moved to port 5555.
  internal.lanAddressCache.set(targetId, {
    address: 'target.test:4444',
    seenAt: Date.now(),
  });

  const targetServer = await QuicServer.listen(bridge, 'target.test:5555', {
    identity: target,
    capabilities: 0x1b,
    groupId: new Uint8Array(16),
    keyEpoch: 0,
    allowPairing: true,
    peerLookup: () => undefined,
  });
  const acceptedPromise = targetServer.accept(1000);
  try {
    const inviting = runtime.inviteLanDiscovered(targetId).then(
      () => null,
      (error: unknown) => error,
    );
    const accepted = await acceptedPromise;
    const message = await accepted.receiveMessage();
    expect(message.kind).toBe(SealedKind.Control);
    expect(decodeControl(message.payload).type).toBe(MessageTypes.PairOffer);
    // The inviter waits for the target to read PairOffer and close before it
    // tears its QUIC connection down.
    accepted.close();
    const inviteError = await inviting;
    if (inviteError) throw inviteError;
    expect(discoverHubQuic).toHaveBeenCalledWith(targetId, 2000);
    expect(internal.lanAddressCache.get(targetId)?.address).toBe('target.test:5555');
    expect(runtime.getSnapshot().pairingInviteExpiresAtMs).not.toBeNull();
  } finally {
    await targetServer.close();
  }
});
