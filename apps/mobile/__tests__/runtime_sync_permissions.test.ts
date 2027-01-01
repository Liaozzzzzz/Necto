import { ContentMaskAll, ContentType, MemoryTransferLedger, encodeBase64, generateIdentity } from '@necto/core-ts';
import { DEFAULT_SYNC_PERMISSIONS, MobileRuntime, fileRetryDelayMs, type SyncPermissions } from '@/services/runtime';
import { toHex } from '@/services/serialization';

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
    deviceName: 'Phone',
    paused: false,
    maxConcurrentIncomingFiles: 3,
    fileRetryCount: 5,
    autoApplyMaxAgeMinutes: 10,
    reconnectPausedUntilMs: 0,
    catchUpEnabled: true,
    peerPermissions: {},
    syncPermissions: { ...DEFAULT_SYNC_PERMISSIONS },
    lanEnabled: true,
    lanNetworks: null,
  };
  internal.state = {
    nextSeq: 1,
    keys: [],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Laptop',
        online: false,
        platform: 1,
        capabilities: 1,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  return { runtime, internal, peerId: toHex(peer.deviceId) };
}

test('file retry setting defaults to five and uses growing intervals', async () => {
  const { runtime } = setup();
  (runtime as unknown as { emit(): void }).emit();
  expect(runtime.getSnapshot().fileRetryCount).toBe(5);
  await runtime.setFileRetryCount(7);
  expect(runtime.getSnapshot().fileRetryCount).toBe(7);
  await runtime.setFileRetryCount(99);
  expect(runtime.getSnapshot().fileRetryCount).toBe(20);
  expect([0, 1, 2, 3, 4].map(fileRetryDelayMs)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000]);
});

test('file retry counters and exhaustion are kept per recipient in the ledger', async () => {
  const { runtime, internal } = setup();
  internal.settings.fileRetryCount = 1;
  // A failed hub attempt counts against the budget only while the hub
  // transport is actually online; see the hub_offline wait test below.
  (runtime as unknown as { phase: string; session: unknown }).phase = 'online';
  (runtime as unknown as { phase: string; session: unknown }).session = {};
  const originHex = '01'.repeat(16);
  const transferId = encodeBase64(Uint8Array.from({ length: 16 }, () => 1));
  const ledger = new MemoryTransferLedger();
  (runtime as unknown as { transferLedger: MemoryTransferLedger }).transferLedger = ledger;
  const now = Date.now();
  await ledger.saveTransfer({
    transferId,
    direction: 'out',
    state: 'active',
    name: 'retry.bin',
    size: 10,
    offer: '',
    createdAtMs: now,
    updatedAtMs: now,
    bytesDone: 0,
    acceptedAtMs: 0,
    originId: encodeBase64(Uint8Array.from({ length: 16 }, () => 1)),
    originDevice: encodeBase64(new Uint8Array(16).fill(2)),
    groupId: encodeBase64(new Uint8Array(16).fill(3)),
  });
  const peers = ['02'.repeat(16), '03'.repeat(16), '04'.repeat(16)];
  await ledger.addTargets(
    transferId,
    peers.map((peer) =>
      encodeBase64(
        Uint8Array.from({ length: 16 }, (_, index) => Number.parseInt(peer.slice(index * 2, index * 2 + 2), 16)),
      ),
    ),
    now,
  );
  const rows = await ledger.listTargets(transferId);
  for (const row of rows) {
    await ledger.setTargetRoute({ ...row, route: 'hub', routeEpoch: 1, nextTryMs: 0, updatedAtMs: now });
    if (row.peerId === encodeBase64(Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? 0x04 : 0)))) {
      // The third recipient declined explicitly and stays terminal.
    }
  }
  const targetRow = (hex: string) =>
    rows.find(
      (row) =>
        row.peerId ===
        encodeBase64(
          Uint8Array.from({ length: 16 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)),
        ),
    )!;
  await ledger.setTargetState(transferId, targetRow(peers[2]).peerId, 'rejected', 'recipient_declined', now);
  await ledger.setTargetState(transferId, targetRow(peers[0]).peerId, 'sending', '', now);
  await ledger.setTargetState(transferId, targetRow(peers[1]).peerId, 'sending', '', now);

  const schedule = runtime as unknown as {
    scheduleLedgerFileRetry(originHex: string, error: unknown): Promise<boolean>;
  };
  expect(await schedule.scheduleLedgerFileRetry(originHex, new Error('offline'))).toBe(true);
  let targets = await ledger.listTargets(transferId);
  const first = targets.find((row) => row.peerId === targetRow(peers[0]).peerId)!;
  const second = targets.find((row) => row.peerId === targetRow(peers[1]).peerId)!;
  const declined = targets.find((row) => row.peerId === targetRow(peers[2]).peerId)!;
  expect(first.retryCount).toBe(1);
  expect(second.retryCount).toBe(1);
  expect(first.nextTryMs).toBeGreaterThan(now);
  expect(declined).toMatchObject({ state: 'rejected', reason: 'recipient_declined' });

  await ledger.setTargetState(transferId, first.peerId, 'delivered', '', now);
  expect(await schedule.scheduleLedgerFileRetry(originHex, new Error('offline'))).toBe(false);
  targets = await ledger.listTargets(transferId);
  expect(targets.find((row) => row.peerId === first.peerId)!.state).toBe('delivered');
  expect(targets.find((row) => row.peerId === second.peerId)).toMatchObject({
    state: 'failed',
    reason: 'retry_limit',
  });
});

test('global category masks apply to every peer', async () => {
  const { runtime, internal, peerId } = setup();
  const sendMask = ContentMaskAll & ~(1 << ContentType.Text);
  const recvMask = ContentMaskAll & ~(1 << ContentType.File);
  await runtime.setSyncPermissions({ sendMask, recvMask });

  expect(runtime.getSnapshot().syncPermissions).toEqual({ sendMask, recvMask });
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
  await runtime.setSyncPermissions({ recvMask });
  expect(runtime.getSnapshot().syncPermissions).toEqual({ sendMask, recvMask });
  expect(internal.settings.syncPermissions.recvMask).toBe(recvMask);
});

test('per-device direction switches narrow global category masks', async () => {
  const { runtime, peerId } = setup();
  await runtime.setPeerSyncControl(peerId, { sendEnabled: false, recvEnabled: false });
  let policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: false,
    recvEnabled: false,
    sendMask: 0,
    recvMask: 0,
  });
  const checks = runtime as unknown as {
    peerAllowsSend(id: string, contentType: number): boolean;
    peerAllowsReceive(id: string, contentType: number): boolean;
  };
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(false);
  expect(checks.peerAllowsReceive(peerId, ContentType.Text)).toBe(false);

  await runtime.setPeerSyncControl(peerId, { sendEnabled: true });
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: true,
    recvEnabled: false,
    sendMask: ContentMaskAll,
    recvMask: 0,
  });
  expect(policy!.revision).toBe(2);
  expect(checks.peerAllowsSend(peerId, ContentType.Text)).toBe(true);
  expect(checks.peerAllowsReceive(peerId, ContentType.Text)).toBe(false);
});

test('a direction master switch toggles every category and follows the category mask', async () => {
  const { runtime, peerId } = setup();
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Image, false);
  expect(runtime.getSnapshot().peerPermissions?.[peerId].sendMask).toBe(ContentMaskAll & ~(1 << ContentType.Image));

  await runtime.setPeerSyncControl(peerId, { sendEnabled: false });
  let policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({ sendEnabled: false, sendMask: 0 });
  await runtime.setPeerSyncControl(peerId, { sendEnabled: true });
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({ sendEnabled: true, sendMask: ContentMaskAll });

  await runtime.setPeerSyncControl(peerId, { sendEnabled: false });
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Text, true);
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({
    sendEnabled: true,
    sendMask: 1 << ContentType.Text,
  });
  await runtime.setPeerContentPermission(peerId, 'send', ContentType.Text, false);
  policy = runtime.getSnapshot().peerPermissions?.[peerId];
  expect(policy).toMatchObject({ sendEnabled: false, sendMask: 0 });
});

test('per-device category switches are independent by direction and class', async () => {
  const { runtime, peerId } = setup();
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

  await expect(local.runtime.sendText('hello')).rejects.toThrow('本机没有允许向已配对设备发送文本');

  const remote = setup();
  const peer = remote.internal.state.peers[0];
  const policy = remote.runtime as unknown as {
    handleRemotePeerPolicy(
      sender: Uint8Array,
      snapshot: { version: number; revision: number; sendMask: number; recvMask: number },
    ): void;
  };
  policy.handleRemotePeerPolicy(peer.deviceId, {
    version: 1,
    revision: 1,
    sendMask: ContentMaskAll,
    recvMask: ContentMaskAll & ~(1 << ContentType.HTML),
  });

  await expect(
    remote.runtime.sendClipboardSnapshot({
      hasText: true,
      sensitive: false,
      text: 'preview',
      html: '<b>preview</b>',
    }),
  ).rejects.toThrow('没有已配对设备允许接收HTML');
});

test('an ACK arriving before the direct send records history still settles it', async () => {
  const { runtime, internal, peerId } = setup();
  const peer = internal.state.peers[0];
  const eventId = Uint8Array.from({ length: 16 }, (_, index) => index + 0xab);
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
    ): Promise<{ origin: 'lan'; eventId: string }>;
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
    return { origin: 'lan' as const, eventId: toHex(eventId) };
  });

  await internals.sendTextToLANPeers('already received', [peer]);

  const entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('delivered');
  expect(entry.deliveryPeers?.[peerId]?.state).toBe('delivered');
});
