import type {RuntimeSnapshot} from '@/services/runtime';
import type {HistoryEntry} from '@/services/serialization';
import {
  buildSyncTasks,
  DEFAULT_SYNC_TASK_FILTERS,
  SYNC_TASK_BUCKETS,
} from '@/utils/sync-tasks';

const PEER = '22'.repeat(16);
const PEER_BYTES = Uint8Array.from({length: 16}, () => 0x22);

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
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    ...overrides,
  };
}

function outgoingFile(
  id: string,
  state: HistoryEntry['deliveryState'],
  overrides: Partial<HistoryEntry> = {},
): HistoryEntry {
  return {
    id,
    originId: id,
    direction: 'out',
    kind: 'file',
    name: `${id}.bin`,
    size: 100,
    atMs: 1000,
    deliveryState: state,
    deliveryPeers: {
      [PEER]: {state},
    },
    ...overrides,
  };
}

test('builds default active and retrying filters from history and live transfers', () => {
  const tasks = buildSyncTasks(snapshot({
    history: [
      outgoingFile('active', 'sending'),
      outgoingFile('retrying', 'pending', {
        deliveryPeers: {[PEER]: {state: 'pending', retryCount: 2}},
      }),
      outgoingFile('delivered', 'delivered', {
        deliveryPeers: {[PEER]: {state: 'delivered', retryCount: 5}},
      }),
      outgoingFile('failed', 'failed', {
        deliveryReason: 'retry_limit',
        deliveryPeers: {[PEER]: {
          state: 'failed', reason: 'retry_limit', retryCount: 5,
        }},
      }),
      {
        id: 'received',
        direction: 'in',
        kind: 'file',
        name: 'received.bin',
        size: 100,
        atMs: 1000,
        receiveState: 'received',
      },
      {
        id: 'sent-text',
        direction: 'out',
        kind: 'text',
        text: 'already sent',
        atMs: 1000,
        deliveryState: 'delivered',
      },
    ],
    incomingTransfers: [{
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
    }],
    fileRetryCount: 5,
  }));

  expect(DEFAULT_SYNC_TASK_FILTERS).toEqual(['active', 'retrying']);
  expect(SYNC_TASK_BUCKETS).toEqual([
    'active', 'retrying', 'completed', 'failed', 'cancelled',
  ]);
  const byName = new Map(tasks.map(task => [task.name, task]));
  expect(byName.get('active.bin')).toMatchObject({
    bucket: 'active', state: 'sending', peerName: 'Office PC', retryLimit: 5,
  });
  expect(byName.get('retrying.bin')).toMatchObject({
    bucket: 'retrying', state: 'pending', retryCount: 2,
  });
  expect(byName.get('delivered.bin')).toMatchObject({bucket: 'completed'});
  expect(byName.get('failed.bin')).toMatchObject({bucket: 'failed'});
  expect(byName.get('received.bin')).toMatchObject({
    bucket: 'completed', direction: 'in',
  });
  expect(byName.get('already sent')).toMatchObject({
    bucket: 'completed', contentKind: 'text',
  });
  expect(byName.get('incoming.bin')).toMatchObject({
    bucket: 'active',
    state: 'receiving',
    transferredBytes: 100,
    size: 200,
  });
});

test('a live share changes a waiting retry task back to active', () => {
  const entry = outgoingFile('retry-live', 'pending', {
    originId: 'origin-live',
    deliveryPeers: {
      [PEER]: {state: 'pending', retryCount: 2},
    },
  });
  const tasks = buildSyncTasks(snapshot({
    history: [entry],
    shareTransfer: {
      id: 'native-share-id',
      originId: 'origin-live',
      name: 'retry-live.bin',
      size: 100,
      transferredBytes: 40,
      targets: [{
        peerId: PEER,
        name: 'Office PC',
        state: 'sending',
        size: 100,
        transferredBytes: 40,
      }],
    },
  }));

  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({
    bucket: 'active',
    state: 'sending',
    retryCount: 2,
    transferredBytes: 40,
  });
});

test('shows the scheduled retry and the last per-peer send time', () => {
  const entry = outgoingFile('retry-time', 'pending', {
    originId: 'origin-1',
    deliveryPeers: {
      [PEER]: {state: 'pending', retryCount: 2, updatedAtMs: 5000},
    },
  });
  const tasks = buildSyncTasks(snapshot({
    history: [entry],
    shareRetryAtMs: 90000,
    shareRetryOriginId: 'origin-1',
  }));
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({
    bucket: 'retrying',
    updatedAtMs: 5000,
    nextAttemptAtMs: 90000,
    category: 'file',
  });
});
