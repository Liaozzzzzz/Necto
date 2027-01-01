it('adding a local LAN peer keeps the existing server session and phase alive', async () => {
  jest.resetModules();
  const native = {
    updateStatus: jest.fn(async () => undefined),
    startService: jest.fn(async () => true),
    discoverHubQuic: jest.fn(async () => null),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native,
    quicBridge: {},
    requireNectoNative: () => native,
  }));
  const { MobileRuntime } = require('@/services/runtime');
  const { createInvitation, encodeBase64, generateIdentity } = require('@necto/core-ts');
  const { toHex } = require('@/services/serialization');

  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    identity: ReturnType<typeof generateIdentity>;
    groups: unknown[];
    primaryGroupId: string;
    phase: string;
    error: string | null;
    session: unknown;
    stopSession: jest.Mock;
    stopDirectServer: jest.Mock;
    startDirectServer: jest.Mock;
    emit(): void;
  };
  const identity = generateIdentity();
  const hub = generateIdentity();
  const sharedGroupId = encodeBase64(new Uint8Array(16).fill(1));
  const sharedState = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(7) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const liveSession = {
    stop: jest.fn(async () => undefined),
    devices: jest.fn(() => []),
  };
  internal.identity = identity;
  internal.groups = [
    {
      id: sharedGroupId,
      kind: 'shared',
      binding: {
        url: 'wss://nas.example/ws/v1',
        deviceId: encodeBase64(hub.deviceId),
        ed25519Public: encodeBase64(hub.ed25519Public),
        groupId: sharedGroupId,
      },
      state: sharedState,
    },
  ];
  internal.primaryGroupId = sharedGroupId;
  internal.phase = 'online';
  internal.error = null;
  internal.session = liveSession;
  internal.stopSession = jest.fn(async () => {
    throw new Error('stopSession must not be called while adding a local group');
  });
  internal.stopDirectServer = jest.fn(async () => {
    throw new Error('stopDirectServer must not be called while adding a local group');
  });
  internal.startDirectServer = jest.fn(async () => undefined);
  internal.emit();
  expect(runtime.getSnapshot().phase).toBe('online');

  const inviter = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x55);
  const keys = [{ epoch: 1, key: new Uint8Array(32).fill(0x66) }];
  const { invitation, token } = createInvitation({
    identity: inviter,
    groupId,
    keyEntries: keys,
    epoch: 1,
    nowMs: Date.now() - 1000,
    ttlMs: 300_000,
  });

  await expect(
    runtime.pair(invitation.uri(token, {}), () => true, {
      allowLocalGroup: true,
    }),
  ).rejects.toThrow('本地网络中没有找到该设备');

  expect(native.discoverHubQuic).toHaveBeenCalledWith(toHex(inviter.deviceId), 2000);
  expect(internal.stopSession).not.toHaveBeenCalled();
  expect(internal.stopDirectServer).not.toHaveBeenCalled();
  expect(liveSession.stop).not.toHaveBeenCalled();
  expect(internal.session).toBe(liveSession);
  expect(internal.phase).toBe('online');
  expect(internal.primaryGroupId).toBe(sharedGroupId);
  expect(runtime.getSnapshot().phase).toBe('online');
  expect(runtime.getSnapshot().error).toBeNull();

  // Showing a QR for another local peer is equally additive.
  await runtime.createLocalGroup();
  expect(internal.phase).toBe('online');
  expect(internal.primaryGroupId).toBe(sharedGroupId);
  runtime.cancelPairingInvitation(false);
});
