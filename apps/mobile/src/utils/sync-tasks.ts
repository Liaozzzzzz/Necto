import type {RuntimeSnapshot} from '@/services/runtime';
import {
  deliveryStateFromReason,
  toHex,
  type DeliveryOutcome,
  type HistoryEntry,
} from '@/services/serialization';
import {historySourceName, peerDisplayName} from '@/utils/device-names';
import {contentCategoryOf, type ContentCategory} from '@/utils/content';
import type {ProjectedFileTransfer} from '@necto/core-ts';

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

function fileCategory(item: ProjectedFileTransfer): ContentCategory {
  if (item.mime?.trim().toLowerCase().startsWith('image/') ||
      /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(item.name)) {
    return 'image';
  }
  return 'file';
}

/**
 * Build the task list from the exact same durable projection the desktop uses:
 * one task per outgoing recipient target (aggregated across group copies) and
 * one task per incoming file. Clipboard text tasks still come from the
 * clipboard delivery ledger because they never enter file_targets.
 */
export function buildSyncTasks(snapshot: RuntimeSnapshot): SyncTask[] {
  const retryLimit = snapshot.fileRetryCount ?? 5;
  const tasks: SyncTask[] = [];

  for (const item of snapshot.fileTransfers ?? []) {
    const category = fileCategory(item);
    const entryId = item.originId ?? item.transferId;
    if (item.direction === 'out') {
      if (item.targets.length > 0) {
        for (const target of item.targets) {
          tasks.push({
            key: `file:${item.transferId}:${target.peerId}`,
            entryId,
            direction: 'out',
            contentKind: 'file',
            category,
            name: item.name,
            state: target.state,
            bucket: bucketFor(target.state, target.retryCount),
            ...(target.reason ? {reason: target.reason} : {}),
            peerId: target.peerId,
            peerName: target.peerName || peerName(snapshot, target.peerId),
            retryCount: target.retryCount,
            retryLimit: target.retryLimit || retryLimit,
            size: item.size,
            transferredBytes: target.bytesDone,
            updatedAtMs: target.updatedAtMs || item.updatedAtMs,
            ...(target.nextTryMs > 0 ? {nextAttemptAtMs: target.nextTryMs} : {}),
          });
        }
      } else if (item.deliveryState) {
        tasks.push({
          key: `file:${item.transferId}`,
          entryId,
          direction: 'out',
          contentKind: 'file',
          category,
          name: item.name,
          state: item.deliveryState,
          bucket: bucketFor(item.deliveryState, 0),
          ...(item.deliveryReason ? {reason: item.deliveryReason} : {}),
          retryCount: 0,
          retryLimit,
          size: item.size,
          transferredBytes: item.bytesDone,
          updatedAtMs: item.updatedAtMs,
        });
      }
    } else if (item.receiveState) {
      const state = incomingState(item.receiveState);
      tasks.push({
        key: `file:${item.transferId}`,
        entryId,
        direction: 'in',
        contentKind: 'file',
        category,
        name: item.name,
        state,
        bucket: bucketFor(state, 0),
        ...(item.error || item.receiveReason ? {reason: item.receiveReason ?? item.error} : {}),
        ...(item.sender ? {peerId: item.sender} : {}),
        ...(item.senderName ? {peerName: item.senderName} : {}),
        retryCount: 0,
        retryLimit,
        size: item.size,
        updatedAtMs: item.updatedAtMs,
      });
    }
  }

  for (const entry of snapshot.history) {
    if (entry.kind === 'file' || entry.direction !== 'out') continue;
    const category = contentCategoryOf(entry);
    const records = Object.entries(entry.deliveryPeers ?? {});
    if (records.length > 0) {
      for (const [peerId, record] of records) {
        const stored = deliveryStateFromReason(record.state, record.reason) ??
          record.state ?? 'pending';
        const retryCount = Math.min(record.retryCount ?? 0, retryLimit);
        const bucket = bucketFor(stored, retryCount);
        tasks.push({
          key: `out:${entry.id}:${peerId}`,
          entryId: entry.id,
          direction: 'out',
          contentKind: entry.kind,
          category,
          name: taskName(entry),
          state: stored,
          bucket,
          ...(record.reason ? {reason: record.reason} : {}),
          peerId,
          peerName: peerName(snapshot, peerId),
          retryCount,
          retryLimit,
          ...(entry.size !== undefined ? {size: entry.size} : {}),
          updatedAtMs: record.updatedAtMs ?? entry.deliveryUpdatedAtMs ?? entry.atMs,
        });
      }
    } else if (entry.deliveryState) {
      const state = deliveryStateFromReason(
        entry.deliveryState, entry.deliveryReason,
      ) ?? entry.deliveryState;
      tasks.push({
        key: `out:${entry.id}`,
        entryId: entry.id,
        direction: 'out',
        contentKind: entry.kind,
        category,
        name: taskName(entry),
        state,
        bucket: bucketFor(state, 0),
        ...(entry.deliveryReason ? {reason: entry.deliveryReason} : {}),
        retryCount: 0,
        retryLimit,
        ...(entry.size !== undefined ? {size: entry.size} : {}),
        updatedAtMs: entry.deliveryUpdatedAtMs ?? entry.atMs,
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
