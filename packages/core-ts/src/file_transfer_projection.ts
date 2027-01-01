import { decodeBase64 } from './base64';
import type { TargetLedgerRow, TransferLedgerRow } from './transfer_ledger';
import type { TargetRoute, TargetState } from './transfer_coordinator';

/**
 * The user-visible delivery vocabulary shared by the desktop and mobile file
 * history projections. It is deliberately the same union the mobile history
 * row already used; the projection only derives it from the durable transfer
 * ledger (transfers + file_targets), never from an in-memory transfer overlay.
 */
export type ProjectedDeliveryOutcome =
  | 'pending'
  | 'sending'
  | 'delivered'
  | 'rejected'
  | 'declined'
  | 'cancelled'
  | 'failed'
  | 'skipped'
  | 'expired'
  | 'partial_expired'
  | 'partial_delivered';

export type ProjectedReceiveState = 'received' | 'declined' | 'cancelled' | 'failed';

export interface ProjectedDeliveryCopy {
  state: ProjectedDeliveryOutcome;
  reason?: string;
  updatedAtMs: number;
  retryCount?: number;
  bytesDone?: number;
}

export interface ProjectedDeliveryPeer extends ProjectedDeliveryCopy {
  copies?: Record<string, ProjectedDeliveryCopy>;
}

export interface ProjectedFileTarget {
  peerId: string;
  peerName: string;
  state: ProjectedDeliveryOutcome;
  reason?: string;
  retryCount: number;
  retryLimit: number;
  updatedAtMs: number;
  bytesDone: number;
  nextTryMs: number;
  route: TargetRoute;
  transferIds: string[];
}

export interface ProjectedFileTransfer {
  /** Representative (first) group copy, hex. */
  transferId: string;
  /** Every group copy of this logical file item, hex. */
  transferIds: string[];
  direction: 'in' | 'out';
  state: 'offer' | 'active' | 'done' | 'failed' | 'cancelled' | 'rejected';
  originId?: string;
  originDevice?: string;
  groupId?: string;
  name: string;
  size: number;
  mime?: string;
  bytesDone: number;
  localPath?: string;
  sender?: string;
  senderName?: string;
  error?: string;
  createdAtMs: number;
  updatedAtMs: number;
  uploadPolicy?: string;
  targets: ProjectedFileTarget[];
  deliveryState?: ProjectedDeliveryOutcome;
  deliveryReason?: string;
  deliveryPeers: Record<string, ProjectedDeliveryPeer>;
  receiveState?: ProjectedReceiveState;
  receiveReason?: string;
}

export function transferLedgerHexId(value: string | undefined): string {
  if (!value) return '';
  try {
    const bytes = decodeBase64(value);
    let out = '';
    for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
    return out;
  } catch {
    return '';
  }
}

export function projectFileTargetOutcome(state: TargetState, reason?: string): ProjectedDeliveryOutcome {
  const normalized = (reason ?? '').trim().toLowerCase();
  switch (state) {
    case 'pending':
      return 'pending';
    case 'sending':
      return 'sending';
    case 'delivered':
      return 'delivered';
    case 'rejected':
      if (normalized.includes('declin')) return 'declined';
      if (normalized === 'cancelled' || normalized === 'recipient_cancelled') return 'cancelled';
      if (normalized === 'checksum_mismatch' || normalized === 'storage_full' || normalized === 'timeout') {
        return 'failed';
      }
      return 'rejected';
    case 'cancelled':
      if (normalized === 'checksum_mismatch' || normalized === 'storage_full' || normalized === 'timeout') {
        return 'failed';
      }
      return 'cancelled';
    case 'failed':
      if (normalized.includes('file offer rejected') || normalized.includes('receiver rejected')) {
        return normalized.includes('declin') ? 'declined' : 'rejected';
      }
      return 'failed';
    default:
      return 'failed';
  }
}

export function aggregateProjectedDeliveryCopies(copies: Record<string, ProjectedDeliveryCopy>): {
  state: ProjectedDeliveryOutcome;
  reason: string;
} {
  const values = Object.keys(copies)
    .sort()
    .map((key) => copies[key]);
  if (values.length === 0) return { state: 'skipped', reason: '' };
  let pending = false,
    sending = false,
    delivered = false,
    failed = false,
    declined = false,
    cancelled = false;
  let rejected = false,
    skipped = false,
    expired = 0;
  let failedReason = '',
    declinedReason = '',
    cancelledReason = '',
    rejectedReason = '';
  for (const copy of values) {
    switch (copy.state) {
      case '' as ProjectedDeliveryOutcome:
      case 'pending':
        pending = true;
        break;
      case 'sending':
        sending = true;
        break;
      case 'expired':
        expired += 1;
        break;
      case 'failed':
        failed = true;
        if (!failedReason) failedReason = copy.reason ?? '';
        break;
      case 'declined':
        declined = true;
        if (!declinedReason) declinedReason = copy.reason ?? '';
        break;
      case 'cancelled':
        cancelled = true;
        if (!cancelledReason) cancelledReason = copy.reason ?? '';
        break;
      case 'rejected':
        rejected = true;
        if (!rejectedReason) rejectedReason = copy.reason ?? '';
        break;
      case 'skipped':
        skipped = true;
        break;
      case 'delivered':
        delivered = true;
        break;
      case 'partial_expired':
        // A sibling copy was partially expired; keep the aggregate conservative.
        sending = true;
        break;
      case 'partial_delivered':
        // This state is produced only at item level. Treat it as delivered
        // when a peer's copies are unexpectedly fed back into this helper.
        delivered = true;
        break;
    }
  }
  // A logical recipient can have copies in more than one group. Those copies
  // are redundant transport paths, so any successful copy means the recipient
  // already has the file; a failed fallback path must not erase that success.
  if (delivered) return { state: 'delivered', reason: '' };
  if (sending) return { state: 'sending', reason: '' };
  if (pending) return { state: 'pending', reason: '' };
  if (expired > 0 && expired < values.length) return { state: 'partial_expired', reason: 'partial_expired' };
  if (expired > 0) return { state: 'expired', reason: 'delivery_expired' };
  if (failed) return { state: 'failed', reason: failedReason };
  if (declined) return { state: 'declined', reason: declinedReason };
  if (cancelled) return { state: 'cancelled', reason: cancelledReason };
  if (rejected) return { state: 'rejected', reason: rejectedReason };
  if (skipped && !delivered) return { state: 'skipped', reason: '' };
  return { state: 'skipped', reason: '' };
}

export interface ProjectedDeliverySummary {
  state: ProjectedDeliveryOutcome;
  reason: string;
  /** Number of logical recipients. Group copies never increase this count. */
  total: number;
  delivered: number;
}

/**
 * Item-level outgoing summary. Targets must already be aggregated to one row
 * per logical recipient across group copies. In-progress work hides no
 * already-delivered recipients from the count, and a mixed terminal result is
 * partial_delivered instead of being overwritten by the worst failed copy.
 */
export function aggregateProjectedFileDeliveryTargets(
  targets: Array<Pick<ProjectedFileTarget, 'state' | 'reason'>>,
): ProjectedDeliverySummary {
  const total = targets.length;
  if (total === 0) return { state: 'skipped', reason: '', total: 0, delivered: 0 };
  let pending = 0,
    sending = 0,
    delivered = 0;
  const copies: Record<string, ProjectedDeliveryCopy> = {};
  targets.forEach((target, index) => {
    if (target.state === 'pending') pending += 1;
    if (target.state === 'sending') sending += 1;
    if (target.state === 'delivered') delivered += 1;
    copies[String(index)] = {
      state: target.state,
      ...(target.reason ? { reason: target.reason } : {}),
      updatedAtMs: 0,
    };
  });
  if (sending > 0) return { state: 'sending', reason: '', total, delivered };
  if (pending > 0) return { state: 'pending', reason: '', total, delivered };
  if (delivered === total) return { state: 'delivered', reason: '', total, delivered };
  if (delivered > 0) return { state: 'partial_delivered', reason: '', total, delivered };
  return { ...aggregateProjectedDeliveryCopies(copies), total, delivered };
}

export function aggregateProjectedDeliveryPeers(peers: Record<string, ProjectedDeliveryPeer>): {
  state: ProjectedDeliveryOutcome;
  reason: string;
} {
  const flattened: Record<string, ProjectedDeliveryCopy> = {};
  for (const [peerKey, peer] of Object.entries(peers)) {
    if (peer.copies && Object.keys(peer.copies).length > 0) {
      for (const [groupKey, copy] of Object.entries(peer.copies)) {
        flattened[`${peerKey}:${groupKey}`] = copy;
      }
    } else {
      flattened[peerKey] = {
        state: peer.state,
        reason: peer.reason,
        updatedAtMs: peer.updatedAtMs,
        retryCount: peer.retryCount,
        bytesDone: peer.bytesDone,
      };
    }
  }
  return aggregateProjectedDeliveryCopies(flattened);
}

function receiveOutcome(row: TransferLedgerRow): { state?: ProjectedReceiveState; reason?: string } {
  const error = row.error ?? '';
  switch (row.state) {
    case 'done':
      return { state: 'received' };
    case 'failed':
      return { state: 'failed', ...(error ? { reason: error } : {}) };
    case 'rejected':
      return error.toLowerCase().includes('declin')
        ? { state: 'declined', ...(error ? { reason: error } : {}) }
        : { state: 'failed', ...(error ? { reason: error } : {}) };
    case 'cancelled': {
      const normalized = error.trim().toLowerCase();
      if (
        normalized === '' ||
        normalized === 'cancelled' ||
        normalized === 'sender_cancelled' ||
        normalized === 'recipient_cancelled'
      ) {
        return { state: 'cancelled', ...(error ? { reason: error } : {}) };
      }
      return { state: 'failed', ...(error ? { reason: error } : {}) };
    }
    default:
      return {};
  }
}

function aggregateReceiveOutcome(rows: TransferLedgerRow[]): { state?: ProjectedReceiveState; reason?: string } {
  if (rows.length === 0) return {};
  let received = false,
    failed = false,
    cancelled = false,
    declined = false;
  let failedReason = '',
    cancelledReason = '',
    declinedReason = '';
  for (const row of rows) {
    const outcome = receiveOutcome(row);
    if (!outcome.state) return {};
    if (outcome.state === 'received') received = true;
    if (outcome.state === 'failed' && !failed) {
      failed = true;
      failedReason = outcome.reason ?? '';
    }
    if (outcome.state === 'cancelled' && !cancelled) {
      cancelled = true;
      cancelledReason = outcome.reason ?? '';
    }
    if (outcome.state === 'declined' && !declined) {
      declined = true;
      declinedReason = outcome.reason ?? '';
    }
  }
  if (failed) return { state: 'failed', reason: failedReason };
  if (cancelled) return { state: 'cancelled', reason: cancelledReason };
  if (declined) return { state: 'declined', reason: declinedReason };
  if (received) return { state: 'received' };
  return {};
}

function groupKey(row: TransferLedgerRow): string {
  const device = transferLedgerHexId(row.originDevice);
  const origin = transferLedgerHexId(row.originId);
  if (device.length === 32 && origin.length === 32) return `origin:${device}:${origin}`;
  return `transfer:${transferLedgerHexId(row.transferId) || row.transferId}`;
}

/** Group durable rows by the same logical item identity the desktop uses. */
export function groupTransferLedgerRows(rows: TransferLedgerRow[]): TransferLedgerRow[][] {
  const groups = new Map<string, TransferLedgerRow[]>();
  for (const row of rows) {
    const key = groupKey(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}

export function projectFileTransferGroup(
  rows: TransferLedgerRow[],
  targetsByTransfer: Map<string, TargetLedgerRow[]> | Record<string, TargetLedgerRow[]>,
  peerNames: Record<string, string> = {},
): ProjectedFileTransfer {
  const rep = rows[0];
  const targetsRecord =
    targetsByTransfer instanceof Map ? targetsByTransfer : new Map(Object.entries(targetsByTransfer));
  const transferIds = rows.map((row) => transferLedgerHexId(row.transferId) || row.transferId);
  let latest = rep.updatedAtMs;
  let bytesDone = rep.bytesDone;
  for (const row of rows) {
    if (row.updatedAtMs > latest) latest = row.updatedAtMs;
    if (row.bytesDone > bytesDone) bytesDone = row.bytesDone;
  }

  const deliveryPeers: Record<string, ProjectedDeliveryPeer> = {};
  const targetViews = new Map<string, ProjectedFileTarget>();
  for (const row of rows) {
    if (row.direction !== 'out') continue;
    const rowTransferId = transferLedgerHexId(row.transferId) || row.transferId;
    const groupId = row.groupId ? transferLedgerHexId(row.groupId) || row.groupId : rowTransferId;
    const targets = targetsRecord.get(row.transferId) ?? [];
    for (const target of targets) {
      const peerId = transferLedgerHexId(target.peerId) || target.peerId;
      const deliveryState = projectFileTargetOutcome(target.state, target.reason);
      const copy: ProjectedDeliveryCopy = {
        state: deliveryState,
        ...(target.reason ? { reason: target.reason } : {}),
        updatedAtMs: target.updatedAtMs,
        retryCount: target.retryCount,
        ...(target.bytesDone ? { bytesDone: target.bytesDone } : {}),
      };
      const peer = deliveryPeers[peerId] ?? { state: 'pending', updatedAtMs: 0 };
      peer.copies = { ...(peer.copies ?? {}), [groupId]: copy };
      deliveryPeers[peerId] = peer;

      const view = targetViews.get(peerId) ?? {
        peerId,
        peerName: peerNames[peerId] || peerId.slice(0, 8),
        state: 'pending' as ProjectedDeliveryOutcome,
        retryCount: 0,
        retryLimit: 5,
        updatedAtMs: 0,
        bytesDone: 0,
        nextTryMs: 0,
        route: '' as TargetRoute,
        transferIds: [],
      };
      if (target.bytesDone > view.bytesDone) view.bytesDone = target.bytesDone;
      if (target.retryCount > view.retryCount) view.retryCount = target.retryCount;
      if (target.retryBudget > view.retryLimit || view.retryLimit === 5) {
        view.retryLimit = target.retryBudget;
      }
      if (target.updatedAtMs > view.updatedAtMs) view.updatedAtMs = target.updatedAtMs;
      if (target.nextTryMs > 0 && (!view.nextTryMs || target.nextTryMs < view.nextTryMs)) {
        view.nextTryMs = target.nextTryMs;
      }
      if (target.route) view.route = target.route;
      if (!view.transferIds.includes(rowTransferId)) view.transferIds.push(rowTransferId);
      targetViews.set(peerId, view);
    }
  }

  for (const [peerKey, peer] of Object.entries(deliveryPeers)) {
    const aggregate = aggregateProjectedDeliveryCopies(peer.copies ?? {});
    const finished: ProjectedDeliveryPeer = {
      ...peer,
      state: aggregate.state,
      ...(aggregate.reason ? { reason: aggregate.reason } : {}),
      updatedAtMs: 0,
      retryCount: 0,
    };
    delete finished.reason;
    if (aggregate.reason) finished.reason = aggregate.reason;
    for (const copy of Object.values(peer.copies ?? {})) {
      if (copy.updatedAtMs > (finished.updatedAtMs ?? 0)) finished.updatedAtMs = copy.updatedAtMs;
      if ((copy.retryCount ?? 0) > (finished.retryCount ?? 0)) finished.retryCount = copy.retryCount;
    }
    deliveryPeers[peerKey] = finished;
    const view = targetViews.get(peerKey);
    if (view) {
      view.state = aggregate.state;
      view.reason = aggregate.reason || undefined;
      view.retryCount = finished.retryCount ?? 0;
      view.updatedAtMs = finished.updatedAtMs ?? view.updatedAtMs;
      if (aggregate.state === 'delivered') view.bytesDone = rep.size;
      view.peerName = peerNames[peerKey] || view.peerName;
    }
  }

  let sortedTargets = [...targetViews.values()].sort((a, b) => a.peerId.localeCompare(b.peerId));
  const delivery = aggregateProjectedFileDeliveryTargets(sortedTargets);

  let receiveState: ProjectedReceiveState | undefined;
  let receiveReason: string | undefined;
  if (rep.direction === 'in') {
    const outcome = aggregateReceiveOutcome(rows);
    receiveState = outcome.state;
    receiveReason = outcome.reason;
  }
  let error = rep.error;
  if (rep.direction === 'in' && receiveReason) error = receiveReason;

  return {
    transferId: transferIds[0] ?? rep.transferId,
    transferIds,
    direction: rep.direction,
    state: rep.state,
    ...(transferLedgerHexId(rep.originId) ? { originId: transferLedgerHexId(rep.originId) } : {}),
    ...(transferLedgerHexId(rep.originDevice) ? { originDevice: transferLedgerHexId(rep.originDevice) } : {}),
    ...(rep.groupId ? { groupId: transferLedgerHexId(rep.groupId) || rep.groupId } : {}),
    name: rep.name,
    size: rep.size,
    ...(rep.mime ? { mime: rep.mime } : {}),
    bytesDone: rep.direction === 'out' && delivery.state === 'delivered' ? rep.size : bytesDone,
    ...(rep.localPath ? { localPath: rep.localPath } : {}),
    ...(rep.sender ? { sender: transferLedgerHexId(rep.sender) || rep.sender } : {}),
    ...(rep.sender
      ? {
          senderName:
            peerNames[transferLedgerHexId(rep.sender) || rep.sender] ||
            (transferLedgerHexId(rep.sender) || rep.sender).slice(0, 8),
        }
      : {}),
    ...(error ? { error } : {}),
    createdAtMs: rep.createdAtMs,
    updatedAtMs: latest,
    ...(rep.uploadPolicy ? { uploadPolicy: rep.uploadPolicy } : {}),
    targets: sortedTargets,
    ...(delivery.state !== 'skipped' ? { deliveryState: delivery.state } : {}),
    ...(delivery.reason ? { deliveryReason: delivery.reason } : {}),
    deliveryPeers,
    ...(receiveState ? { receiveState } : {}),
    ...(receiveReason ? { receiveReason } : {}),
  };
}

/** Project every durable transfer row into the PC-shaped logical file item. */
export function projectFileTransfers(
  rows: TransferLedgerRow[],
  targetsByTransfer: Map<string, TargetLedgerRow[]> | Record<string, TargetLedgerRow[]>,
  peerNames: Record<string, string> = {},
): ProjectedFileTransfer[] {
  const groups = groupTransferLedgerRows(rows);
  const out = groups.map((group) => projectFileTransferGroup(group, targetsByTransfer, peerNames));
  out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.transferId.localeCompare(b.transferId));
  return out;
}
