import {encodeBase64, generateIdentity, parsePairingURI} from '@necto/core-ts';
import type {RuntimeSnapshot} from '@/services/runtime';

it('creates a shared-group pairing code with server coordinates', async () => {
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
  const hub = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x42);
  const internal = runtime as unknown as {
    identity: unknown;
    phase?: string;
    binding: unknown;
    state: unknown;
  };
  internal.identity = identity;
  internal.phase = 'online';
  internal.binding = {
    url: 'ws://nas.example:8080/ws/v1',
    deviceId: encodeBase64(hub.deviceId),
    ed25519Public: encodeBase64(hub.ed25519Public),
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
  expect(parsed.hubUrl).toBe('ws://nas.example:8080/ws/v1');
  expect(parsed.hubDeviceId).toEqual(hub.deviceId);
  expect(parsed.hubEd25519Public).toEqual(hub.ed25519Public);
});

it('a local group has no copyable pairing code and cannot be joined by pasting its URI', async () => {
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
  const internal = runtime as unknown as any;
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

  await expect(runtime.createPairingInvitation()).rejects.toThrow('当前未连接服务器');
  const invitation = await internal.issuePairingInvitation(internal.groups[0]);
  const parsed = parsePairingURI(invitation.uri);
  // The internal LAN invitation carries no hub identity and is not a
  // user-facing pairing code for sharing.
  expect(parsed.hubUrl).toBeUndefined();
  expect(parsed.hubDeviceId).toBeUndefined();
  expect(parsed.hubEd25519Public).toBeUndefined();
  await expect(runtime.pair(invitation.uri, () => false)).rejects.toThrow(
    '局域网配对只能通过扫描附近设备发起',
  );
});

test('creating a local-only group stays pending and does not mount the home shell', async () => {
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
  internal.startDirectServer = async () => {
    internal.emit();
  };
  let prematureHomeMount = false;
  runtime.subscribe((snapshot: RuntimeSnapshot) => {
    if (snapshot.paired) prematureHomeMount = true;
  });

  await runtime.createLocalGroup();

  const snapshot = runtime.getSnapshot();
  // An invitation-only local group is not an active pairing: the candidate
  // still has to compare the SAS and send PairConfirm before the home shell
  // may open.
  expect(snapshot.paired).toBe(false);
  expect(snapshot.localOnly).toBe(false);
  expect(snapshot.pairingOutcome ?? null).toBeNull();
  expect(prematureHomeMount).toBe(false);
});
