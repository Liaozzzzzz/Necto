import {C} from '@/constants/theme';
import {
  deliveryStateFromReason,
  type HistoryEntry,
} from '@/services/serialization';

type TransferStatus = NonNullable<HistoryEntry['deliveryState']>;
type Translate = (key: string) => string;

/** Shared labels for outgoing clipboard and file delivery records. */
export function transferStatusLabel(
  t: Translate,
  state: TransferStatus | undefined,
  reason?: string,
): string {
  if (!state) return '';
  switch (deliveryStateFromReason(state, reason) ?? state) {
    case 'pending':
      return t('pages-history:components.content-detail.index.pending');
    case 'sending':
      return t('pages-history:components.content-detail.index.sending');
    case 'delivered':
      return t('pages-history:components.content-detail.index.delivered');
    case 'rejected':
      return t('pages-history:components.content-detail.index.declined');
    case 'declined':
      return t('pages-history:components.content-detail.index.receiver-declined');
    case 'cancelled':
      return t('pages-history:components.content-detail.index.cancelled');
    case 'failed':
      return t('pages-history:components.content-detail.index.send-failed');
    case 'skipped':
      return t('pages-history:components.content-detail.index.skipped');
    case 'expired':
      return t('pages-history:components.content-detail.index.expired');
    case 'partial_expired':
      return t('pages-history:components.content-detail.index.partially-expired');
    case 'partial_delivered':
      return t('pages-history:components.content-detail.index.partially-delivered');
  }
}

/** Shared colors for the same outgoing delivery statuses in both views. */
export function transferStatusColor(state: TransferStatus | undefined): string {
  if (state === 'delivered') return C.accent;
  if (state === 'pending' || state === 'sending' || state === 'partial_delivered') return C.gold;
  if (
    state === 'rejected' ||
    state === 'declined' ||
    state === 'cancelled' ||
    state === 'failed' ||
    state === 'expired' ||
    state === 'partial_expired'
  ) {
    return C.danger;
  }
  return C.muted;
}

/** Labels for the receiver side. The receiver has one file state, not counts. */
export function transferReceiveStatusLabel(
  t: Translate,
  state: HistoryEntry['receiveState'],
): string {
  switch (state) {
    case 'received':
      return t('pages-history:components.content-detail.index.received');
    case 'declined':
      return t('pages-history:components.content-detail.index.receiver-declined');
    case 'cancelled':
      return t('pages-history:components.content-detail.index.cancelled');
    case 'failed':
      return t('pages-history:components.content-detail.index.send-failed');
    default:
      return t('pages-history:components.content-detail.index.receiving');
  }
}

export function transferReceiveStatusColor(state: HistoryEntry['receiveState']): string {
  if (state === 'received') return C.accent;
  if (state === 'declined' || state === 'cancelled' || state === 'failed') return C.danger;
  return C.gold;
}

export function deliveryReasonText(
  t: (key: string) => string,
  reason?: string,
): string {
  if (reason?.startsWith('sender_cancelled')) {
    return t('pages-history:components.content-detail.index.sender-cancelled-reason');
  }
  if (reason?.startsWith('checksum_mismatch')) {
    return t('pages-history:components.content-detail.index.checksum-mismatch-reason');
  }
  if (reason?.startsWith('storage_full')) {
    return t('pages-history:components.content-detail.index.storage-full-reason');
  }
  if (reason?.startsWith('timeout')) {
    return t('pages-history:components.content-detail.index.timeout-reason');
  }
  if (reason?.startsWith('catch_up_disabled')) {
    return t('pages-history:components.content-detail.index.the-receiver-has-turned-off-reconnect-catch-up');
  }
  if (reason?.startsWith('partial_expired')) {
    return t('pages-history:components.content-detail.index.copies-on-some-devices-have-expired');
  }
  if (reason?.startsWith('delivery_expired')) {
    return t('pages-history:components.content-detail.index.delivery-expired');
  }
  if (reason?.startsWith('receive_disabled')) {
    return t('pages-history:components.content-detail.index.the-receiver-has-turned-off-receiving-for-this-content-type');
  }
  if (reason?.startsWith('send_disabled')) {
    return t('pages-history:components.content-detail.index.this-device-has-turned-off-sending-for-this-content-type');
  }
  if (reason?.startsWith('recipient_removed')) {
    return t('pages-history:components.content-detail.index.the-recipient-was-removed-from-the-device-network');
  }
  if (reason === 'cancelled') {
    return t('pages-history:components.content-detail.index.you-cancelled-sending-this-file-to-this-device');
  }
  if (reason === 'recipient_cancelled') {
    return t('pages-history:components.content-detail.index.recipient-cancelled-reason');
  }
  if (reason === 'declined') {
    return t('pages-history:components.content-detail.index.you-declined-reason');
  }
  if (reason === 'recipient_declined') {
    return t('pages-history:components.content-detail.index.recipient-declined-reason');
  }
  if (reason === 'retry_limit') {
    return t('pages-history:components.content-detail.index.retry-limit-reason');
  }
  if (reason === 'epoch_rotated') {
    return t('pages-history:components.content-detail.index.delivery-expired');
  }
  if (reason?.startsWith('file_too_large')) {
    return t('services:runtime.the-file-is-too-large-for-the-receiving-device');
  }
  if (reason?.startsWith('file_unsupported')) {
    return t('services:runtime.the-receiving-device-doesnt-support-this-file');
  }
  if (reason?.startsWith('file_not_supported')) {
    return t('services:runtime.the-receiving-device-cant-receive-files');
  }
  if (reason?.startsWith('rejected')) {
    return t('services:runtime.the-receiving-device-didnt-accept-the-file');
  }
  return '';
}
