import type { RuntimeSnapshot } from '@/services/runtime';
import type { ProjectedFileTransfer } from '@necto/core-ts';
import { buildSyncTasks, DEFAULT_SYNC_TASK_FILTERS, SYNC_TASK_BUCKETS } from '@/utils/sync-tasks';

const PEER = '22'.repeat(16);
const PEER_BYTES = Uint8Array.from({ length: 16 }, () => 0x22);

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: '11'.repeat(16),
    model: 'Test phone',
    deviceName: 'Test phone',
    devices: [
      {
        deviceId: PEER_BYTES,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 1,
      },
    ],
    history: [],
    fileTransfers: [],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    ...overrides,
  };
}

function fileTransfer(
  id: string,
  state: ProjectedFileTransfer['deliveryState'],
  targetOverrides: Partial<ProjectedFileTransfer['targets'][number]> = {},
): ProjectedFileTransfer {
  return {
    transferId: id,
    transferIds: [id],
    direction: 'out',
    state: 'active',
    originId: id,
    name: `${id}.bin`,
    size: 100,
    bytesDone: 0,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    targets: [
      {
        peerId: PEER,
        peerName: 'Office PC',
        state: state ?? 'pending',
        retryCount: 0,
        retryLimit: 5,
        updatedAtMs: 1000,
        bytesDone: 0,
        nextTryMs: 0,
        route: 'lan',
        transferIds: [id],
        ...targetOverrides,
      },
    ],
    ...(state ? { deliveryState: state } : {}),
    deliveryPeers: {
      [PEER]: {
        state: state ?? 'pending',
        updatedAtMs: 1000,
        copies: { [id]: { state: state ?? 'pending', updatedAtMs: 1000 } },
      },
    },
  };
}

test('builds default active and retrying filters from the file ledger projection', () => {
  const tasks = buildSyncTasks(
    snapshot({
      fileTransfers: [
        fileTransfer('active', 'sending'),
        fileTransfer('retrying', 'pending', {
          retryCount: 2,
          nextTryMs: 90_000,
          updatedAtMs: 5_000,
        }),
        fileTransfer('delivered', 'delivered', { retryCount: 5 }),
        fileTransfer('failed', 'failed', {
          reason: 'retry_limit',
          retryCount: 5,
        }),
        {
          transferId: 'incoming',
          transferIds: ['incoming'],
          direction: 'in',
          state: 'done',
          originId: 'incoming',
          name: 'received.bin',
          size: 100,
          bytesDone: 100,
          createdAtMs: 1000,
          updatedAtMs: 1000,
          targets: [],
          deliveryPeers: {},
          receiveState: 'received',
        },
      ],
      history: [
        {
          id: 'sent-text',
          direction: 'out',
          kind: 'text',
          text: 'already sent',
          atMs: 1000,
          deliveryState: 'delivered',
        },
      ],
      incomingTransfers: [
        {
          id: 'live-incoming',
          senderId: PEER,
          senderName: 'Office PC',
          name: 'incoming.bin',
          size: 200,
          receivedBytes: 100,
          receivedChunks: 2,
          chunkCount: 4,
          phase: 'receiving',
          source: 'lan',
        },
      ],
      fileRetryCount: 5,
    }),
  );

  expect(DEFAULT_SYNC_TASK_FILTERS).toEqual(['active', 'retrying']);
  expect(SYNC_TASK_BUCKETS).toEqual(['active', 'retrying', 'completed', 'failed', 'cancelled']);
  const byName = new Map(tasks.map((task) => [task.name, task]));
  expect(byName.get('active.bin')).toMatchObject({
    bucket: 'active',
    state: 'sending',
    peerName: 'Office PC',
    retryLimit: 5,
  });
  expect(byName.get('retrying.bin')).toMatchObject({
    bucket: 'retrying',
    state: 'pending',
    retryCount: 2,
    nextAttemptAtMs: 90_000,
    updatedAtMs: 5_000,
  });
  expect(byName.get('delivered.bin')).toMatchObject({ bucket: 'completed' });
  expect(byName.get('failed.bin')).toMatchObject({ bucket: 'failed' });
  expect(byName.get('received.bin')).toMatchObject({
    bucket: 'completed',
    direction: 'in',
  });
  expect(byName.get('already sent')).toMatchObject({
    bucket: 'completed',
    contentKind: 'text',
  });
  expect(byName.get('incoming.bin')).toMatchObject({
    bucket: 'active',
    state: 'receiving',
    transferredBytes: 100,
    size: 200,
  });
});

test('one recipient target keeps independent retry state and byte progress', () => {
  const transfer = fileTransfer('retry-live', 'sending', {
    retryCount: 2,
    bytesDone: 40,
    nextTryMs: 0,
    state: 'sending',
  });
  const tasks = buildSyncTasks(snapshot({ fileTransfers: [transfer] }));
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({
    bucket: 'active',
    state: 'sending',
    retryCount: 2,
    transferredBytes: 40,
  });
});

test('shows the scheduled retry and the last per-peer send time', () => {
  const transfer = fileTransfer('retry-time', 'pending', {
    retryCount: 2,
    updatedAtMs: 5000,
    nextTryMs: 90000,
  });
  const tasks = buildSyncTasks(snapshot({ fileTransfers: [transfer] }));
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({
    bucket: 'retrying',
    updatedAtMs: 5000,
    nextAttemptAtMs: 90000,
    category: 'file',
  });
});
