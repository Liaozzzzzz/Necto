import type {RuntimeSnapshot, ShareTransferTarget} from '@/services/runtime';
import {
  deliveryStateFromReason,
  isTerminalDeliveryState,
  toHex,
  type DeliveryOutcome,
  type HistoryEntry,
} from '@/services/serialization';
import {historySourceName, peerDisplayName} from '@/utils/device-names';
import {contentCategoryOf, type ContentCategory} from '@/utils/content';

/**
 * Task groups are coarser than the wire statuses: pending tasks with a retry
 * count are waiting for their next scheduled attempt, while pending/sending
 * tasks without that marker are currently being worked on.
 */
export type SyncTaskBucket =
  | 'active'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const SYNC_TASK_BUCKETS: readonly SyncTaskBucket[] = [
  'active',
  'retrying',
  'completed',
  'failed',
  'cancelled',
];

export const DEFAULT_SYNC_TASK_FILTERS: readonly SyncTaskBucket[] = [
  'active',
  'retrying',
];

export interface SyncTask {
  key: string;
  /** History row that can be opened from the task, when one exists. */
  entryId?: string;
  direction: 'in' | 'out';
  contentKind: HistoryEntry['kind'];
  /** Content-list category so task rows can reuse the matching type icon. */
  category: ContentCategory;
  name: string;
  state: DeliveryOutcome | 'receiving';
  bucket: SyncTaskBucket;
  reason?: string;
  peerId?: string;
  peerName?: string;
  retryCount: number;
  retryLimit: number;
  size?: number;
  transferredBytes?: number;
  /** Last attempt/state change for this task (shown as 上次发送). */
  updatedAtMs: number;
  /** Next scheduled auto-retry, when the runtime has armed one. */
  nextAttemptAtMs?: number;
}

function bucketFor(state: DeliveryOutcome, retryCount: number): SyncTaskBucket {
  switch (state) {
    case 'pending':
      return retryCount > 0 ? 'retrying' : 'active';
    case 'sending':
      return 'active';
    case 'delivered':
      return 'completed';
    case 'cancelled':
    case 'skipped':
      return 'cancelled';
    default:
      return 'failed';
  }
}

function taskName(entry: HistoryEntry): string {
  if (entry.kind === 'file') return entry.name ?? '';
  return (entry.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function incomingState(state: HistoryEntry['receiveState']): DeliveryOutcome {
  switch (state) {
    case 'received':
      return 'delivered';
    case 'declined':
      return 'declined';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'failed';
  }
}

function peerName(snapshot: RuntimeSnapshot, peerId: string): string {
  const device = snapshot.devices.find(
    candidate => toHex(candidate.deviceId) === peerId,
  );
  return device ? peerDisplayName(device) : peerId.slice(0, 8);
}

/**
 * Build one task per recipient for outgoing deliveries, plus one task per
 * incoming file. A live share overlays its in-memory state on the persisted
 * pending row so an attempt that has started is not shown as waiting retry.
 */
export function buildSyncTasks(snapshot: RuntimeSnapshot): SyncTask[] {
  const retryLimit = snapshot.fileRetryCount ?? 5;
  const tasks: SyncTask[] = [];
  const live = snapshot.shareTransfer;
  const retryOrigin = snapshot.shareRetryOriginId?.toLowerCase();
  const retryAtMs = snapshot.shareRetryAtMs && snapshot.shareRetryAtMs > 0
    ? snapshot.shareRetryAtMs
    : undefined;
  const liveTargets = new Map<string, ShareTransferTarget>(
    (live?.targets ?? []).map(target => [target.peerId, target]),
  );

  for (const entry of snapshot.history) {
    const category = contentCategoryOf(entry);
    const retryScheduled = Boolean(
      retryAtMs && retryOrigin && entry.originId?.toLowerCase() === retryOrigin,
    );
    if (entry.direction === 'out') {
      const records = Object.entries(entry.deliveryPeers ?? {});
      if (records.length > 0) {
        for (const [peerId, record] of records) {
          const stored = deliveryStateFromReason(record.state, record.reason) ??
            record.state ?? 'pending';
          const liveTarget = live?.originId && live.originId === entry.originId
            ? liveTargets.get(peerId)
            : undefined;
          const liveState = liveTarget &&
            (liveTarget.state === 'pending' || liveTarget.state === 'sending') &&
            !isTerminalDeliveryState(stored)
            ? liveTarget.state
            : undefined;
          const state = liveState ?? stored;
          const retryCount = Math.min(record.retryCount ?? 0, retryLimit);
          const bucket = liveState ? 'active' : bucketFor(state, retryCount);
          tasks.push({
            key: `out:${entry.id}:${peerId}`,
            entryId: entry.id,
            direction: 'out',
            contentKind: entry.kind,
            category,
            name: taskName(entry),
            state,
            bucket,
            ...(record.reason ? {reason: record.reason} : {}),
            peerId,
            peerName: peerName(snapshot, peerId),
            retryCount,
            retryLimit,
            ...(entry.size !== undefined ? {size: entry.size} : {}),
            ...(liveTarget && !isTerminalDeliveryState(stored)
              ? {transferredBytes: liveTarget.transferredBytes}
              : {}),
            updatedAtMs: record.updatedAtMs ?? entry.deliveryUpdatedAtMs ?? entry.atMs,
            ...(retryScheduled && bucket === 'retrying' && retryAtMs
              ? {nextAttemptAtMs: retryAtMs}
              : {}),
          });
        }
      } else if (entry.deliveryState) {
        const state = deliveryStateFromReason(
          entry.deliveryState, entry.deliveryReason,
        ) ?? entry.deliveryState;
        const bucket = bucketFor(state, 0);
        tasks.push({
          key: `out:${entry.id}`,
          entryId: entry.id,
          direction: 'out',
          contentKind: entry.kind,
          category,
          name: taskName(entry),
          state,
          bucket,
          ...(entry.deliveryReason ? {reason: entry.deliveryReason} : {}),
          retryCount: 0,
          retryLimit,
          ...(entry.size !== undefined ? {size: entry.size} : {}),
          ...(retryScheduled && bucket === 'retrying' && retryAtMs
            ? {nextAttemptAtMs: retryAtMs}
            : {}),
          updatedAtMs: entry.deliveryUpdatedAtMs ?? entry.atMs,
        });
      }
    } else if (entry.direction === 'in' && entry.kind === 'file' && entry.receiveState) {
      const state = incomingState(entry.receiveState);
      tasks.push({
        key: `in:${entry.id}`,
        entryId: entry.id,
        direction: 'in',
        contentKind: 'file',
        category,
        name: taskName(entry),
        state,
        bucket: bucketFor(state, 0),
        ...(entry.receiveReason ? {reason: entry.receiveReason} : {}),
        ...(entry.from ? {peerId: entry.from} : {}),
        peerName: historySourceName(snapshot, entry),
        retryCount: 0,
        retryLimit,
        ...(entry.size !== undefined ? {size: entry.size} : {}),
        updatedAtMs: entry.atMs,
      });
    }
  }

  for (const incoming of snapshot.incomingTransfers ?? []) {
    tasks.push({
      key: `in-live:${incoming.id}`,
      direction: 'in',
      contentKind: 'file',
      category: 'file',
      name: incoming.name,
      state: 'receiving',
      bucket: 'active',
      peerId: incoming.senderId,
      peerName: incoming.senderName,
      retryCount: 0,
      retryLimit,
      size: incoming.size,
      transferredBytes: incoming.receivedBytes,
      updatedAtMs: 0,
    });
  }

  const order = new Map(SYNC_TASK_BUCKETS.map((bucket, index) => [bucket, index]));
  return tasks.sort((left, right) =>
    (order.get(left.bucket) ?? 0) - (order.get(right.bucket) ?? 0) ||
    right.updatedAtMs - left.updatedAtMs ||
    left.key.localeCompare(right.key));
}
