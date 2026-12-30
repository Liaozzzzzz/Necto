import {ContentMaskAll, ContentType, generateIdentity} from '@necto/core-ts';
import {
  DEFAULT_SYNC_PERMISSIONS,
  MobileRuntime,
  shareRetryDelayMs,
  type SyncPermissions,
} from '@/services/runtime';
import {toHex} from '@/services/serialization';

type InternalRuntime = {
  identity: ReturnType<typeof generateIdentity>;
  settings: {
    deviceName: string;
    paused: boolean;
    maxConcurrentIncomingFiles: number;
    fileRetryCount: number;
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
      idPub?: Uint8Array;
      xPub?: Uint8Array;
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
    maxConcurrentIncomingFiles: 3, fileRetryCount: 5, autoApplyMaxAgeMinutes: 10,
    reconnectPausedUntilMs: 0, catchUpEnabled: true,
    peerPermissions: {}, syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
    lanEnabled: true, lanNetworks: null,
  };
  internal.state = {
    nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [],
    peers: [{
      deviceId: peer.deviceId, name: 'Laptop', online: false,
      platform: 1, capabilities: 1,
      idPub: peer.ed25519Public, xPub: peer.x25519Public,
    }],
  };
  return {runtime, internal, peerId: toHex(peer.deviceId)};
}

test('file retry setting defaults to five and uses growing intervals', async () => {
  const {runtime} = setup();
  (runtime as unknown as {emit(): void}).emit();
  expect(runtime.getSnapshot().fileRetryCount).toBe(5);
  await runtime.setFileRetryCount(7);
  expect(runtime.getSnapshot().fileRetryCount).toBe(7);
  await runtime.setFileRetryCount(99);
  expect(runtime.getSnapshot().fileRetryCount).toBe(20);
  expect([0, 1, 2, 3].map(shareRetryDelayMs)).toEqual([
    30_000,
    60_000,
    120_000,
    240_000,
  ]);
});

test('file retry counters and exhaustion are kept per recipient', () => {
  const {runtime, internal} = setup();
  internal.settings.fileRetryCount = 1;
  (runtime as unknown as {history: unknown[]}).history = [{
    id: 'retry-share', direction: 'out', kind: 'file', name: 'retry.bin',
    atMs: 1, originId: '01'.repeat(16), deliveryState: 'pending',
    deliveryPeers: {
      ['02'.repeat(16)]: {state: 'pending'},
      ['03'.repeat(16)]: {state: 'pending'},
      ['04'.repeat(16)]: {state: 'declined', reason: 'recipient_declined'},
    },
  }];
  const advance = runtime as unknown as {
    advancePendingFileRetries(originHex: string): {
      remaining: number; delayMs: number; exhausted: number;
    };
  };
  const first = advance.advancePendingFileRetries('01'.repeat(16));
  expect(first).toEqual({remaining: 2, delayMs: 30_000, exhausted: 0});
  let peers = (runtime as unknown as {
    history: {deliveryPeers: Record<string, {state: string; retryCount?: number}>}[];
  }).history[0].deliveryPeers;
  expect(peers['02'.repeat(16)].retryCount).toBe(1);
  expect(peers['03'.repeat(16)].retryCount).toBe(1);
  expect(peers['04'.repeat(16)]).toEqual({
    state: 'declined', reason: 'recipient_declined',
  });
  peers['02'.repeat(16)].state = 'delivered';
  const second = advance.advancePendingFileRetries('01'.repeat(16));
  expect(second).toEqual({remaining: 0, delayMs: 0, exhausted: 1});
  peers = (runtime as unknown as {
    history: {deliveryPeers: Record<string, {state: string; retryCount?: number}>}[];
  }).history[0].deliveryPeers;
  expect(peers['02'.repeat(16)].state).toBe('delivered');
  expect(peers['03'.repeat(16)].state).toBe('failed');
  // The failed attempt after the budget is exhausted must not push the
  // displayed retry count above the configured limit.
  expect(peers['03'.repeat(16)].retryCount).toBe(1);
});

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

test('a direction master switch toggles every category and follows the category mask', async () => {
  const {runtime, peerId} = setup();
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Image, false);
  expect(runtime.getSnapshot().peerPermissions?.[peerId].sendMask).toBe(
    ContentMaskAll & ~(1 << ContentType.Image),
  );

  await runtime.setPeerSyncControl(peerId, {sendEnabled: false});
  let policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({sendEnabled: false, sendMask: 0});
  await runtime.setPeerSyncControl(peerId, {sendEnabled: true});
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({sendEnabled: true, sendMask: ContentMaskAll});

  await runtime.setPeerSyncControl(peerId, {sendEnabled: false});
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Text, true);
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: true,
    sendMask: 1 << ContentType.Text,
  });
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Text, false);
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({sendEnabled: false, sendMask: 0});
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

test('a blocked send names the content type and which side blocks it', async () => {
  const local = setup();
  await local.runtime.setSyncPermissions({
    sendMask: ContentMaskAll & ~(1 << ContentType.Text),
    recvMask: ContentMaskAll,
  });

  await expect(local.runtime.sendText('hello')).rejects.toThrow(
    '本机没有允许向已配对设备发送文本',
  );

  const remote = setup();
  const peer = remote.internal.state.peers[0];
  const policy = remote.runtime as unknown as {
    handleRemotePeerPolicy(
      sender: Uint8Array,
      snapshot: {version: number; revision: number; sendMask: number; recvMask: number},
    ): void;
  };
  policy.handleRemotePeerPolicy(peer.deviceId, {
    version: 1,
    revision: 1,
    sendMask: ContentMaskAll,
    recvMask: ContentMaskAll & ~(1 << ContentType.HTML),
  });

  await expect(remote.runtime.sendClipboardSnapshot({
    hasText: true,
    sensitive: false,
    text: 'preview',
    html: '<b>preview</b>',
  })).rejects.toThrow('没有已配对设备允许接收HTML');
});

test('an ACK arriving before the direct send records history still settles it', async () => {
  const {runtime, internal, peerId} = setup();
  const peer = internal.state.peers[0];
  const eventId = Uint8Array.from({length: 16}, (_, index) => index + 0xab);
  const internals = runtime as unknown as {
    handleRemoteClipAck(record: {
      sender: Uint8Array;
      eventId: Uint8Array;
      seq: number;
      result: number;
      appliedAtMs: number;
    }): void;
    sendClipToPeer(
      deviceId: string,
      kind: number,
      payload: Uint8Array,
      options: unknown,
    ): Promise<{origin: 'lan'; eventId: string}>;
    sendTextToLANPeers(text: string, peers?: unknown[]): Promise<unknown>;
  };
  internals.sendClipToPeer = jest.fn(async () => {
    internals.handleRemoteClipAck({
      sender: peer.deviceId,
      eventId,
      seq: 1,
      result: 0,
      appliedAtMs: Date.now(),
    });
    return {origin: 'lan' as const, eventId: toHex(eventId)};
  });

  await internals.sendTextToLANPeers('already received', [peer]);

  const entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('delivered');
  expect(entry.deliveryPeers?.[peerId]?.state).toBe('delivered');
});
