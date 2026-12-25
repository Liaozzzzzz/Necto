import {encodeBase64, generateIdentity, parsePairingURI} from '@necto/core-ts';
import type {RuntimeSnapshot} from '@/services/runtime';

it('creates a valid LAN invitation without any hub identity', async () => {
  jest.resetModules();
  const native = {
    encodeQr: jest.fn(async () => ''),
    updateStatus: jest.fn(async () => undefined),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native, quicBridge: null, requireNectoNative: () => native,
  }));
  const {MobileRuntime} = require('@/services/runtime');
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x42);
  const internal = runtime as unknown as {
    identity: unknown;
    binding: unknown;
    state: unknown;
  };
  internal.identity = identity;
  internal.binding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(groupId),
  };
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(7)}],
    seenMessageIds: [], seenEventIds: [], peers: [],
  };

  const invitation = await runtime.createPairingInvitation();
  const parsed = parsePairingURI(invitation.uri);
  expect(parsed.inviterDeviceId).toEqual(identity.deviceId);
  expect(parsed.groupId).toEqual(groupId);
  // A local invite must not look like a hub invitation to the Go joiner:
  // no hub URL, hub device id or hub public key may appear on the wire.
  expect(parsed.hubUrl).toBeUndefined();
  expect(parsed.hubDeviceId).toBeUndefined();
  expect(parsed.hubEd25519Public).toBeUndefined();
  expect(invitation.uri).not.toContain('hub=');
  expect(invitation.uri).not.toContain('&hd=');
  expect(invitation.uri).not.toContain('&hp=');
});

test('creating a local-only group emits a successful transition for the home shell', async () => {
  jest.resetModules();
  const native = {
    startService: jest.fn(async () => true),
    updateStatus: jest.fn(async () => undefined),
  };
  jest.doMock('@/services/native', () => ({
    nectoNative: native, quicBridge: null, requireNectoNative: () => native,
  }));
  const {MobileRuntime} = require('@/services/runtime');
  const runtime = new MobileRuntime();
  (runtime as unknown as {identity: unknown}).identity = generateIdentity();
  const internal = runtime as unknown as {
    startDirectServer(): Promise<void>;
    emit(): void;
  };
  // startDirectServer emits a snapshot as soon as its listener is bound. The
  // clipboard prompt is gated on the pairing outcome at the first shell mount,
  // so that intermediate snapshot must already carry the success marker.
  let prematureHomeMount = false;
  runtime.subscribe((snapshot: RuntimeSnapshot) => {
    if (snapshot.localOnly && snapshot.pairingOutcome?.tone !== 'success') {
      prematureHomeMount = true;
    }
  });
  internal.startDirectServer = async () => {
    internal.emit();
  };

  await runtime.createLocalGroup();

  const snapshot = runtime.getSnapshot();
  expect(snapshot.localOnly).toBe(true);
  expect(snapshot.pairingOutcome?.tone).toBe('success');
  expect(prematureHomeMount).toBe(false);
});
