import { t } from '@/i18n';
import type { DeliveryOutcome, DesktopDelivery, FileHistoryItem, HistoryDetail, HistoryEvent } from '@/lib/types';

export const CONTENT_TYPES = [
  { key: 'text', label: 'common:text', detailKey: 'text', mask: 1 << 0 },
  { key: 'link', label: 'common:link', detailKey: 'link', mask: 1 << 1 },
  { key: 'html', label: 'common:html', detailKey: 'html', mask: 1 << 2 },
  { key: 'rtf', label: 'common:rich-text', detailKey: 'rich_text', mask: 1 << 3 },
  { key: 'image', label: 'common:images', detailKey: 'image', mask: 1 << 4 },
  { key: 'file', label: 'common:files', detailKey: 'file', mask: 1 << 5 },
  { key: 'color', label: 'common:color', detailKey: 'color', mask: 1 << 6 },
] as const;

export const CONTENT_MASK_ALL = 0x7f;

export function maskAllows(mask: number, bit: number): boolean {
  return (mask & bit) !== 0;
}

export function contentLabels(mask: number): string {
  return CONTENT_TYPES.filter((item) => maskAllows(mask, item.mask))
    .map((item) => t(item.label))
    .join(t('lib:content.list-separator'));
}

const REASON_LABELS: Record<string, string> = {
  receive_disabled: 'lib:content.the-other-device-has-turned-off-receiving-this-content-type',
  send_disabled: 'lib:content.this-device-has-turned-off-sending-this-content-type',
  catch_up_disabled: 'lib:content.the-recipient-turned-off-reconnect-catch-up',
  recipient_removed: 'lib:content.recipient-was-removed-from-the-device-network',
  file_too_large: 'lib:content.the-file-is-too-large-for-the-receiving-device',
  file_unsupported: 'lib:content.the-receiving-device-doesnt-support-this-file',
  file_not_supported: 'lib:content.the-receiving-device-cant-receive-files',
};

/** Localize the protocol's stable rejection tokens without leaking raw prose. */
export function rejectionReasonText(reason: string | undefined): string {
  if (!reason) return '';
  const [code, detail] = reason.split(':');
  if (code in REASON_LABELS) {
    const typeLabel = CONTENT_TYPES.find((item) => item.detailKey === detail)?.label;
    return typeLabel
      ? `${t(REASON_LABELS[code])}${t('lib:content.quote-open')}${t(typeLabel)}${t('lib:content.quote-close')}`
      : t(REASON_LABELS[code]);
  }
  if (code === 'recipient_declined' || code === 'rejected') {
    return t('lib:content.the-recipient-declined-the-file');
  }
  if (code === 'recipient_cancelled') {
    return t('lib:content.the-recipient-cancelled-the-file');
  }
  if (reason.startsWith('receiver rejected file offer')) {
    return t('lib:content.the-recipient-declined-the-file');
  }
  if (reason.includes('already') || reason.includes('duplicate'))
    return t('lib:content.this-content-was-already-processed');
  return '';
}

/**
 * Localize cancellation reasons produced by both clients. The protocol's
 * generic "cancelled" token is already conveyed by the row state, so it is
 * intentionally hidden instead of leaking as English text in a Chinese UI.
 */
export function cancellationReasonText(reason: string | undefined): string {
  if (!reason) return '';
  const normalized = reason
    .trim()
    .toLowerCase()
    .replace(/^file transfer cancelled:\s*/, '')
    .replace(/^cancelled:\s*/, '');
  if (!normalized || normalized === 'cancelled') return '';
  if (normalized === 'rejected' || normalized === 'recipient_declined') {
    return t('lib:content.the-recipient-declined-the-file');
  }
  if (normalized === 'recipient_cancelled') {
    return t('lib:content.the-recipient-cancelled-the-file');
  }
  if (normalized === 'checksum_mismatch') {
    return t('lib:content.file-integrity-check-failed');
  }
  if (normalized === 'storage_full') {
    return t('lib:content.the-recipient-has-no-free-storage');
  }
  if (normalized === 'timeout') {
    return t('lib:content.the-file-transfer-timed-out');
  }
  return '';
}

/** Outcome vocabulary shared by the merged timeline and the file detail. */
export type FileRowOutcome = DeliveryOutcome | 'receiving' | 'received';

export function fileOutcome(item: FileHistoryItem): FileRowOutcome | undefined {
  if (item.direction === 'in') {
    // Incoming files use the App's receiveState vocabulary. A received file
    // is "received", not the sender-side "delivered" badge.
    switch (item.receive_state) {
      case 'received':
        return 'received';
      case 'declined':
        return 'declined';
      case 'cancelled':
        return 'cancelled';
      case 'failed':
        return 'failed';
      default:
        return 'receiving';
    }
  }
  return item.delivery_state;
}

/** Mixed outgoing counts for compact list labels. Targets are one per device. */
export function fileDeliveryCounts(item: FileHistoryItem): { delivered: number; total: number } | undefined {
  if (item.direction !== 'out') return undefined;
  const targets = item.targets ?? [];
  if (targets.length <= 1) return undefined;
  const delivered = targets.filter((target) => target.state === 'delivered').length;
  if (delivered === 0 || delivered === targets.length) return undefined;
  return { delivered, total: targets.length };
}

/** Aggregate already-deduplicated per-recipient delivery states for detail summaries. */
export function summarizeDeliveryOutcomes(
  states: DeliveryOutcome[],
): { state: DeliveryOutcome; delivered: number; total: number } | undefined {
  if (states.length === 0) return undefined;
  const total = states.length;
  const delivered = states.filter((state) => state === 'delivered').length;
  if (states.some((state) => state === 'sending')) return { state: 'sending', delivered, total };
  if (states.some((state) => state === 'pending')) return { state: 'pending', delivered, total };
  if (delivered === total) return { state: 'delivered', delivered, total };
  if (delivered > 0) return { state: 'partial_delivered', delivered, total };
  const priority: DeliveryOutcome[] = [
    'partial_expired',
    'expired',
    'failed',
    'declined',
    'cancelled',
    'rejected',
    'skipped',
  ];
  for (const state of priority) {
    if (states.includes(state)) return { state, delivered, total };
  }
  return { state: 'skipped', delivered, total };
}

/** Reason for the aggregate outcome; outgoing items use the item-level
 * deliveryReason (the representative copy's raw error can belong to another
 * recipient whose state lost the aggregate precedence). */
export function fileOutcomeReason(item: FileHistoryItem): string | undefined {
  if (item.direction === 'in') return item.error;
  return item.delivery_reason || item.error;
}

/** Localize any stable file failure/rejection/cancellation token. */
export function fileFailureReasonText(reason: string | undefined): string {
  return rejectionReasonText(reason) || cancellationReasonText(reason);
}

export function outcomeMeta(state: FileRowOutcome | undefined): {
  label: string;
  hint: string;
  className: string;
} {
  switch (state) {
    case 'receiving':
      return {
        label: t('pages-file-history-page:receiving'),
        hint: t('pages-file-history-page:receiving-the-file-progress-updates-as-data-arrives'),
        className: 'bg-gold-soft text-gold',
      };
    case 'received':
      return {
        label: t('pages-history-page:outcome-received'),
        hint: t('pages-file-history-page:received-file-hint'),
        className: 'bg-vermilion-soft text-vermilion',
      };
    case 'pending':
      return {
        label: t('pages-history-page:outcome-pending'),
        hint: t('pages-file-history-page:the-file-was-queued-to-send-and-is-waiting-for-the-other-device'),
        className: 'bg-gold-soft text-gold',
      };
    case 'sending':
      return {
        label: t('pages-history-page:outcome-sending'),
        hint: t('pages-file-history-page:waiting-for-the-other-device-to-receive-and-confirm'),
        className: 'bg-gold-soft text-gold',
      };
    case 'delivered':
      return {
        label: t('pages-history-page:outcome-delivered'),
        hint: t('pages-file-history-page:the-recipient-confirmed-completion'),
        className: 'bg-vermilion-soft text-vermilion',
      };
    case 'failed':
      return {
        label: t('pages-history-page:outcome-failed'),
        hint: t('pages-file-history-page:the-transfer-didnt-complete'),
        className: 'bg-danger-soft text-danger',
      };
    case 'rejected':
      return {
        label: t('pages-history-page:outcome-rejected'),
        hint: t('pages-file-history-page:the-recipient-declined-this-file-because-of-their-permission-or'),
        className: 'bg-danger-soft text-danger',
      };
    case 'declined':
      return {
        label: t('pages-history-page:outcome-declined'),
        hint: t('pages-file-history-page:the-recipient-declined-this-file-because-of-their-permission-or'),
        className: 'bg-danger-soft text-danger',
      };
    case 'cancelled':
      return {
        label: t('pages-history-page:outcome-cancelled'),
        hint: t('pages-file-history-page:the-transfer-was-canceled-by-one-of-the-parties'),
        className: 'bg-danger-soft text-danger',
      };
    case 'skipped':
      return {
        label: t('pages-history-page:outcome-skipped'),
        hint: t('pages-file-history-page:no-status-information-available'),
        className: 'bg-paper-deep text-muted',
      };
    case 'expired':
      return {
        label: t('pages-history-page:outcome-expired'),
        hint: t('pages-file-history-page:the-transfer-didnt-complete'),
        className: 'bg-danger-soft text-danger',
      };
    case 'partial_expired':
      return {
        label: t('pages-history-page:partially-expired'),
        hint: t('pages-file-history-page:the-transfer-didnt-complete'),
        className: 'bg-danger-soft text-danger',
      };
    case 'partial_delivered':
      return {
        label: t('pages-history-page:outcome-partially-delivered'),
        hint: t('pages-file-history-page:the-transfer-didnt-complete'),
        className: 'bg-gold-soft text-gold',
      };
    default:
      return {
        label: t('pages-file-history-page:status-unknown'),
        hint: t('pages-file-history-page:no-status-information-available'),
        className: 'bg-paper-deep text-muted',
      };
  }
}

/** Text-only status emphasis for compact list metadata. */
export function outcomeTextClassName(state: FileRowOutcome | undefined): string {
  switch (state) {
    case 'delivered':
    case 'received':
      return 'text-moss';
    case 'pending':
    case 'sending':
    case 'receiving':
    case 'partial_delivered':
      return 'text-gold';
    case 'failed':
    case 'rejected':
    case 'declined':
    case 'expired':
    case 'partial_expired':
      return 'text-danger';
    default:
      return 'text-muted';
  }
}

/** Clipboard kind → the same content-type icon used by the timeline. */
export function clipIconName(kind: number): 'copy' | 'globe' | 'palette' | 'file' | 'folder' {
  switch (kind) {
    case 1:
      return 'globe';
    case 2:
      return 'palette';
    case 3:
      return 'file';
    case 4:
      return 'folder';
    default:
      return 'copy';
  }
}

/** Pastel icon tones for timeline rows — mirrors the mobile ContentVisual. */
export function clipIconTone(kind: number): string {
  switch (kind) {
    case 1:
      return 'bg-gold-soft text-gold';
    case 2:
      return 'bg-info-soft text-info';
    case 3:
      return 'bg-moss-soft text-moss';
    case 4:
      return 'bg-paper-deep text-ink-soft';
    default:
      return 'bg-vermilion-soft text-vermilion-dark';
  }
}

export function fileIsInFlight(item: FileHistoryItem): boolean {
  const outcome = fileOutcome(item);
  return outcome === 'pending' || outcome === 'sending' || outcome === 'receiving';
}

/**
 * Clipboard history state + actions, as produced by useHistoryData and
 * consumed by the unified content page's list and detail panel.
 */
export interface HistoryPanelProps {
  history: HistoryEvent[];
  selectedId: string | null;
  detail: HistoryDetail | null;
  deliveries: DesktopDelivery[];
  detailLoading: boolean;
  loading: boolean;
  query: string;
  pinnedOnly: boolean;
  recipientFilterName: string | null;
  onClearRecipientFilter: () => void;
  onFilterRecipient: (peerID: string, peerName: string) => void;
  busy: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onQueryChange: (value: string) => void;
  onPinnedOnlyChange: (value: boolean) => void;
  onSelect: (id: string) => void;
  onCloseDetail?: () => void;
  onApply: (id: string) => void | Promise<void>;
  onTogglePin: (event: HistoryEvent) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onRetryDelivery: (eventID: string, peerID: string) => void | Promise<void>;
  onShare?: (id: string) => void | Promise<void>;
  kindFilter?: number | null;
  onKindFilterChange?: (value: number | null) => void;
  originFilter?: string;
  originOptions?: string[];
  originLabels?: Record<string, string>;
  localDeviceId?: string;
  onOriginFilterChange?: (value: string) => void;
  timeFilter?: 'all' | 'today' | '7d' | '30d';
  onTimeFilterChange?: (value: 'all' | 'today' | '7d' | '30d') => void;
  excludeSensitive?: boolean;
  onExcludeSensitiveChange?: (value: boolean) => void;
  onClear: () => Promise<void>;
  onLoadMore: () => void;
  embedded?: boolean;
}
