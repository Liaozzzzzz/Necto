import {ContentMaskAll, ContentType, generateIdentity} from '@necto/core-ts';
import {
  DEFAULT_SYNC_PERMISSIONS,
  MobileRuntime,
  type SyncPermissions,
} from '@/services/runtime';
import {toHex} from '@/services/serialization';

type InternalRuntime = {
  identity: ReturnType<typeof generateIdentity>;
  settings: {
    deviceName: string;
    paused: boolean;
    maxConcurrentIncomingFiles: number;
    autoApplyMaxAgeMinutes: number;
    reconnectPausedUntilMs: number;
    catchUpEnabled: boolean;
    peerPermissions: Record<string, unknown>;
    syncPermissions: SyncPermissions;
    lanEnabled: boolean;
    lanNetworks: string[] | null;
  };
  state: {
    nextSeq: number;
    keys: never[];
    seenMessageIds: never[];
    seenEventIds: never[];
    peers: {
      deviceId: Uint8Array;
      name: string;
      online: boolean;
      platform: number;
      capabilities: number;
    }[];
  };
};

function setup() {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as InternalRuntime;
  const local = generateIdentity();
  const peer = generateIdentity();
  internal.identity = local;
  internal.settings = {
    deviceName: 'Phone', paused: false,
    maxConcurrentIncomingFiles: 3, autoApplyMaxAgeMinutes: 10,
    reconnectPausedUntilMs: 0, catchUpEnabled: true,
    peerPermissions: {}, syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
    lanEnabled: true, lanNetworks: null,
  };
  internal.state = {
    nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [],
    peers: [{
      deviceId: peer.deviceId, name: 'Laptop', online: false,
      platform: 1, capabilities: 1,
    }],
  };
  return {runtime, internal, peerId: toHex(peer.deviceId)};
}

test('global category masks apply to every peer', async () => {
  const {runtime, internal, peerId} = setup();
  const sendMask = ContentMaskAll & ~(1 << ContentType.Text);
  const recvMask = ContentMaskAll & ~(1 << ContentType.File);
  await runtime.setSyncPermissions({sendMask, recvMask});

  expect(runtime.getSnapshot().syncPermissions).toEqual({sendMask, recvMask});
  const policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toBeDefined();
  expect((policy!.sendMask >>> ContentType.Text) & 1).toBe(0);
  expect((policy!.sendMask >>> ContentType.File) & 1).toBe(1);
  expect((policy!.recvMask >>> ContentType.File) & 1).toBe(0);
  expect((policy!.recvMask >>> ContentType.Text) & 1).toBe(1);
  expect(policy!.revision).toBe(1);
  const checks = runtime as unknown as {
    peerAllowsSend(id: string, contentType: number): boolean;
    peerAllowsReceive(id: string, contentType: number): boolean;
  };
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(false);
  expect(checks.peerAllowsSend(peerId, ContentType.File)).toBe(true);
  expect(checks.peerAllowsReceive(peerId, ContentType.File)).toBe(false);

  // An unrelated global change keeps the already-saved mask bits.
  await runtime.setSyncPermissions({recvMask});
  expect(runtime.getSnapshot().syncPermissions).toEqual({sendMask, recvMask});
  expect(internal.settings.syncPermissions.recvMask).toBe(recvMask);
});

test('per-device direction switches narrow global category masks', async () => {
  const {runtime, peerId} = setup();
  await runtime.setPeerSyncControl(peerId, {sendEnabled: false, recvEnabled: false});
  let policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: false, recvEnabled: false, sendMask: 0, recvMask: 0,
  });
  const checks = runtime as unknown as {
    peerAllowsSend(id: string, contentType: number): boolean;
    peerAllowsReceive(id: string, contentType: number): boolean;
  };
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(false);
  expect(checks.peerAllowsReceive(peerId, ContentType.Text)).toBe(false);

  await runtime.setPeerSyncControl(peerId, {sendEnabled: true});
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: true, recvEnabled: false,
    sendMask: ContentMaskAll, recvMask: 0,
  });
  expect(policy!.revision).toBe(2);
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(true);
  expect(checks.peerAllowsReceive(peerId, ContentType.Text)).toBe(false);
});

test('per-device category switches are independent by direction and class', async () => {
  const {runtime, peerId} = setup();
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Image, false);
  const policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toBeDefined();
  expect((policy!.sendMask >>> ContentType.Image) & 1).toBe(0);
  expect((policy!.sendMask >>> ContentType.Text) & 1).toBe(1);
  expect((policy!.recvMask >>> ContentType.Image) & 1).toBe(1);

  await runtime.setPeerContentPermission(peerId, 'recv', ContentType.Text, false);
  const checks = runtime as unknown as {
    peerAllowsSend(id: string, contentType: number): boolean;
    peerAllowsReceive(id: string, contentType: number): boolean;
  };
  expect(checks.peerAllowsSend(peerId, ContentType.Image)).toBe(false);
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(true);
  expect(checks.peerAllowsReceive(peerId, ContentType.Text)).toBe(false);
  expect(checks.peerAllowsReceive(peerId, ContentType.Image)).toBe(true);

  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Image, true);
  expect(checks.peerAllowsSend(peerId, ContentType.Image)).toBe(true);
});
