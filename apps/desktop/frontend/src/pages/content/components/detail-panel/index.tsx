import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmModal } from '@/components/confirm-modal';
import { Icon, type IconName } from '@/components/icon';
import { cn } from '@/lib/cn';
import { fileDeliveryCounts, fileOutcome, outcomeMeta, summarizeDeliveryOutcomes } from '@/lib/content';
import { formatBytes, formatDateTime, formatRelativeTime, shortDeviceId } from '@/lib/format';
import type {
  DeliveryOutcome,
  DesktopDelivery,
  DesktopFileTarget,
  FileHistoryItem,
  HistoryDetail,
  HistoryEvent,
} from '@/lib/types';
import type { HistoryPanelProps } from '@/lib/content';
import { Button } from '@/components/button';
import { Empty } from '@/components/empty';
import {
  TASK_CATEGORY_LABEL_KEYS,
  TASK_TYPE_ICONS,
  TASK_TYPE_TONES,
  taskCategoryForClip,
  taskCategoryForFile,
  taskCategoryForKind,
  type TaskCategory,
} from '@/lib/tasks';
import { useFilePreview } from '@/pages/content/hooks/useFilePreview';
import { ClipPreview } from '@/pages/content/components/clip-preview';
import {
  ContentDetailBadge,
  ContentDetailCard,
  ContentDetailDirectionBadge,
  ContentDetailFrame,
  ContentDetailMeta,
  ContentDetailNotice,
  ContentDetailPeerList,
  ContentDetailPeerRow,
  ContentDetailSection,
  ContentDetailUtility,
  DeliveryTrack,
  type ContentDirection,
  type DeliveryTrackSegment,
} from '@/pages/content/components/content-detail';

function targetKey(item: FileHistoryItem, target: DesktopFileTarget): string {
  return `${item.transfer_id}:${target.peer_id}`;
}

/** First letter of a recipient label, for the ledger avatar. */
function avatarLetter(name: string): string {
  return (name.trim().charAt(0) || '?').toUpperCase();
}

/**
 * Mirrors RetryRetryableDelivery: only queued, sent and failed group copies
 * can be reset. Delivered, skipped, rejected, cancelled and expired copies
 * are terminal, so they must not offer retry.
 */
const CLIP_RETRYABLE_STATES: ReadonlySet<DeliveryOutcome> = new Set(['pending', 'sending', 'failed']);

interface ContentDetailChromeProps {
  /** Side-sheet mode: the panel fills a right-side drawer instead of the inline column. */
  embedded?: boolean;
  /** Heading id handed to the surrounding dialog's aria-labelledby. */
  titleId?: string;
}

interface ClipContentDetailProps extends ContentDetailChromeProps {
  kind: 'clip';
  detail: HistoryDetail | null;
  detailLoading: boolean;
  deliveries: DesktopDelivery[];
  localDeviceId?: string;
  originLabels?: Record<string, string>;
  onClose: () => void;
  onApply: (id: string) => void | Promise<void>;
  onShare?: (id: string) => void | Promise<void>;
  onTogglePin: (event: HistoryEvent) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onRetryDelivery: (eventID: string, peerID: string) => void | Promise<void>;
  onFilterRecipient: (peerID: string, peerName: string) => void;
}

interface FileContentDetailProps extends ContentDetailChromeProps {
  kind: 'file';
  item: FileHistoryItem;
  onClose: () => void;
  onCancel: (item: FileHistoryItem) => void | Promise<void>;
  onCancelTarget: (item: FileHistoryItem, target: DesktopFileTarget) => void | Promise<void>;
  onTogglePin: (item: FileHistoryItem) => void | Promise<void>;
  onDelete: (item: FileHistoryItem) => void | Promise<void>;
  onCopyPath?: (item: FileHistoryItem) => void | Promise<void>;
  onOpenFile?: (item: FileHistoryItem) => void | Promise<void>;
  onRevealFile?: (item: FileHistoryItem) => void | Promise<void>;
  onRetryTarget?: (item: FileHistoryItem, target: DesktopFileTarget) => void | Promise<void>;
}

/** Props of the pure detail view; `kind` narrows the per-content branch. */
export type DetailPanelViewProps = ClipContentDetailProps | FileContentDetailProps;

/**
 * The desktop content detail, redesigned around three pillars: the content
 * itself, its delivery status, and the page's actions. Identity sits in the
 * header; the body opens with quiet metadata, then the content hero and the
 * per-recipient delivery ledger; content actions share the footer bar while
 * pin/delete sit in the header toolbar. Clipboard and file records share the
 * shell; only their content renderer and delivery-row semantics vary.
 */
export function DetailPanelView(props: DetailPanelViewProps) {
  const { t: tr } = useTranslation();
  const clip = props.kind === 'clip' ? props : null;
  const file = props.kind === 'file' ? props : null;
  const detail = clip?.detail ?? null;
  const item = file?.item ?? null;
  const {
    previewUrl,
    loading: previewLoading,
    failed: previewFailed,
    setFailed: setPreviewFailed,
  } = useFilePreview(item);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const activeClipDetailId = clip?.detail?.id ?? null;
  useEffect(() => {
    setPendingDeleteId(null);
    setDeleting(false);
    setPending(null);
  }, [activeClipDetailId, file?.item.transfer_id]);

  // Detail owns its operation loading state; page-level handlers return their
  // promise so the button can show Ant-style loading without prop drilling.
  async function runAction(key: string, action: () => void | Promise<void>) {
    if (pending !== null) return;
    setPending(key);
    try {
      await action();
    } catch {
      // Page handlers already surface bridge errors as toasts.
    } finally {
      setPending((current) => (current === key ? null : current));
    }
  }

  const deliverySummary = clip
    ? summarizeDeliveryOutcomes(clip.deliveries.map((delivery) => delivery.state))
    : undefined;
  const deliverySummaryActive = deliverySummary?.state === 'sending' || deliverySummary?.state === 'pending';
  const deliverySummaryCount =
    deliverySummary &&
    deliverySummary.total > 1 &&
    deliverySummary.delivered > 0 &&
    deliverySummary.state !== 'delivered'
      ? `${deliverySummary.delivered}/${deliverySummary.total}`
      : '';
  const clipDirection: ContentDirection = !detail
    ? 'local'
    : detail.origin && detail.origin !== clip?.localDeviceId
      ? 'received'
      : detail.sent_to_device
        ? 'sent'
        : 'local';

  const incoming = item?.direction === 'in';
  const outcome = item ? fileOutcome(item) : undefined;
  const meta = outcomeMeta(outcome);
  const receiving = outcome === 'receiving';
  const awaitingConfirmation = Boolean(
    item && file && !incoming && outcome === 'sending' && item.size_bytes > 0 && item.bytes_done >= item.size_bytes,
  );
  const inProgress = outcome === 'pending' || outcome === 'sending' || receiving;
  const active = outcome === 'sending' || receiving;
  const targets = item?.targets ?? [];
  const deliveredTargets = targets.filter((target) => target.state === 'delivered').length;
  const showSavedPath =
    Boolean(item) && incoming && item?.receive_state === 'received' && Boolean(item.local_path?.trim());
  const showPreview = Boolean(previewUrl) && !previewFailed;

  // The header repeats the list row's title (preview text or file name),
  // clamped to two lines beside the type icon. The full content still lives
  // in the Preview section at the end of the body.
  const panelTitle = clip
    ? detail
      ? detail.preview || tr('common:empty-content')
      : tr('content-detail:detail-title')
    : item
      ? item.name || tr('pages-file-history-page:unnamed-file')
      : tr('content-detail:detail-title');
  // The header icon/eyebrow and the Basic info type field all come from the
  // same list taxonomy, so a colour or link is never labelled as plain text.
  const panelCategory: TaskCategory = clip
    ? detail
      ? taskCategoryForClip(detail)
      : 'text'
    : item
      ? taskCategoryForFile(item)
      : 'file';
  const panelEyebrow = clip
    ? detail
      ? `${tr(TASK_CATEGORY_LABEL_KEYS[panelCategory])} · ${formatRelativeTime(detail.received_at_ms)}`
      : tr('pages-history-page:detail-details')
    : item
      ? `${tr(TASK_CATEGORY_LABEL_KEYS[panelCategory])} · ${formatRelativeTime(item.updated_at_ms)}`
      : tr('pages-history-page:detail-details');
  // The header icon comes from the same content taxonomy as the list row, so
  // both places show the same icon and tone for a given entry.
  const panelIcon: IconName = TASK_TYPE_ICONS[panelCategory];
  const panelIconClass = TASK_TYPE_TONES[panelCategory];
  const panelSwatchColor = clip && detail && panelCategory === 'color' ? detail.preview.trim() : undefined;

  const summaryDirection: ContentDirection | null = clip
    ? detail
      ? clipDirection
      : null
    : item
      ? incoming
        ? 'received'
        : 'sent'
      : null;
  const fileStatusLabel = awaitingConfirmation ? tr('pages-file-history-page:waiting-for-confirmation') : meta.label;
  const fileCounts = item ? fileDeliveryCounts(item) : undefined;

  const statusChip = clip
    ? deliverySummary
      ? {
          tone: outcomeMeta(deliverySummary.state).className,
          label: outcomeMeta(deliverySummary.state).label,
          count: deliverySummaryCount,
          pulsing: deliverySummaryActive,
        }
      : clipDirection === 'received' && detail
        ? {
            tone: outcomeMeta('received').className,
            label: outcomeMeta('received').label,
            count: '',
            pulsing: false,
          }
        : null
    : item
      ? {
          tone: meta.className,
          label: fileStatusLabel,
          count: fileCounts ? `${fileCounts.delivered}/${fileCounts.total}` : '',
          pulsing: active,
        }
      : null;

  const canShare = Boolean(
    clip &&
    detail &&
    clip.onShare &&
    detail.apply_state !== 2 &&
    (detail.sensitive || (clip.localDeviceId && detail.origin === clip.localDeviceId)),
  );
  const sourceDisplay = (origin: string): string => {
    if (!origin) return '—';
    if (origin === clip?.localDeviceId) return tr('common:this-device');
    return clip?.originLabels?.[origin] || tr('common:unknown-device');
  };
  const directionBadge = summaryDirection ? <ContentDetailDirectionBadge direction={summaryDirection} /> : null;
  const statusBadge = statusChip ? (
    <ContentDetailBadge toneClassName={statusChip.tone} dot pulsing={statusChip.pulsing}>
      {statusChip.label}
      {statusChip.count ? <span className="tabular-nums">{statusChip.count}</span> : null}
    </ContentDetailBadge>
  ) : null;
  const baseInfo = [
    {
      label: tr('pages-history-page:source'),
      value: clip
        ? detail
          ? sourceDisplay(detail.origin)
          : '—'
        : item
          ? incoming
            ? tr('common:from', { 0: item.sender_name || tr('common:unknown-device') })
            : tr('common:this-device')
          : '—',
      title: clip ? detail?.origin : item?.sender || undefined,
    },
    {
      label: tr('common:size'),
      value: formatBytes(clip ? (detail?.size_bytes ?? 0) : (item?.size_bytes ?? 0)),
    },
    {
      label: tr('content-detail:type'),
      value: tr(TASK_CATEGORY_LABEL_KEYS[panelCategory]),
    },
    {
      label: tr('content-detail:recorded-at'),
      value: formatDateTime(clip ? (detail?.received_at_ms ?? 0) : (item?.created_at_ms ?? 0)),
    },
    {
      label: tr('content-detail:last-updated'),
      value: formatRelativeTime(clip ? (detail?.received_at_ms ?? 0) : (item?.updated_at_ms ?? 0)),
      title: formatDateTime(clip ? (detail?.received_at_ms ?? 0) : (item?.updated_at_ms ?? 0)),
    },
  ];

  async function deleteConfirmed() {
    if (!clip || !pendingDeleteId || deleting) return;
    setDeleting(true);
    try {
      await clip.onDelete(pendingDeleteId);
    } finally {
      setDeleting(false);
      setPendingDeleteId(null);
    }
  }

  // Header utilities: pin and delete sit in the header toolbar beside close.
  const utilities = clip ? (
    detail ? (
      <>
        <ContentDetailUtility
          label={detail.pinned ? tr('common:unpin') : tr('common:pin')}
          icon={detail.pinned ? 'pinFilled' : 'pin'}
          active={detail.pinned}
          disabled={pending === `pin:${detail.id}`}
          onClick={() => void runAction(`pin:${detail.id}`, () => clip.onTogglePin(detail))}
        />
        <ContentDetailUtility
          label={tr('pages-history-page:delete-this-record')}
          icon="trash"
          tone="danger"
          disabled={pending !== null}
          onClick={() => setPendingDeleteId(detail.id)}
        />
      </>
    ) : null
  ) : file && item ? (
    <>
      <ContentDetailUtility
        label={`${item.pinned ? tr('common:unpin') : tr('common:pin')} ${
          item.name || tr('pages-file-history-page:unnamed-file')
        }`}
        icon={item.pinned ? 'pinFilled' : 'pin'}
        active={item.pinned}
        disabled={pending === `pin:${item.transfer_id}`}
        onClick={() => void runAction(`pin:${item.transfer_id}`, () => file.onTogglePin(item))}
      />
      {!inProgress && (
        <ContentDetailUtility
          label={tr('pages-file-history-page:delete-record-2', {
            0: item.name || tr('pages-file-history-page:unnamed-file'),
          })}
          icon="trash"
          tone="danger"
          disabled={pending !== null}
          onClick={() => void runAction(`delete:${item.transfer_id}`, () => file.onDelete(item))}
        />
      )}
    </>
  ) : null;

  // Direction and aggregate status live directly under the title. Pinned and
  // sensitive states already show in the pin button and the notice above.
  const chips =
    summaryDirection && (!clip || detail) ? (
      <>
        {directionBadge}
        {statusBadge}
      </>
    ) : null;

  // Primary actions: the one thing the user most likely opened this page for.
  const actions =
    clip && detail ? (
      <>
        <Button
          variant="primary"
          icon="copy"
          loading={pending === `apply:${detail.id}`}
          className="min-w-0 flex-1 whitespace-nowrap"
          onClick={() => void runAction(`apply:${detail.id}`, () => clip.onApply(detail.id))}
        >
          {tr('pages-history-page:put-back-in-clipboard')}
        </Button>
        {canShare && clip.onShare && (
          <Button
            icon="upload"
            loading={pending === `share:${detail.id}`}
            className="whitespace-nowrap"
            onClick={() => void runAction(`share:${detail.id}`, () => clip.onShare?.(detail.id))}
          >
            {pending === `share:${detail.id}`
              ? tr('pages-history-page:sending')
              : detail.sensitive
                ? tr('pages-history-page:confirm-sending')
                : tr('pages-history-page:send-again')}
          </Button>
        )}
      </>
    ) : file && item ? (
      incoming && inProgress ? (
        <Button
          danger
          icon="close"
          loading={pending === `cancel:${item.transfer_id}`}
          className="whitespace-nowrap"
          onClick={() => void runAction(`cancel:${item.transfer_id}`, () => file.onCancel(item))}
          aria-label={tr('pages-file-history-page:decline-transfer-2', {
            0: item.name || tr('pages-file-history-page:unnamed-file'),
          })}
        >
          {pending === `cancel:${item.transfer_id}`
            ? tr('pages-file-history-page:declining')
            : tr('pages-file-history-page:decline-transfer')}
        </Button>
      ) : showSavedPath ? (
        <>
          {file.onOpenFile && (
            <Button
              variant="primary"
              icon="file"
              loading={pending === `open:${item.transfer_id}`}
              className="whitespace-nowrap"
              onClick={() => void runAction(`open:${item.transfer_id}`, () => file.onOpenFile?.(item))}
            >
              {pending === `open:${item.transfer_id}`
                ? tr('pages-file-history-page:opening')
                : tr('pages-file-history-page:open-file')}
            </Button>
          )}
          {file.onRevealFile && (
            <Button
              icon="folder"
              loading={pending === `reveal:${item.transfer_id}`}
              className="whitespace-nowrap"
              onClick={() => void runAction(`reveal:${item.transfer_id}`, () => file.onRevealFile?.(item))}
            >
              {pending === `reveal:${item.transfer_id}`
                ? tr('pages-file-history-page:showing-in-folder')
                : tr('pages-file-history-page:show-in-folder')}
            </Button>
          )}
          {file.onCopyPath && (
            <Button
              icon="copy"
              loading={pending === `copy:${item.transfer_id}`}
              className="whitespace-nowrap"
              onClick={() => void runAction(`copy:${item.transfer_id}`, () => file.onCopyPath?.(item))}
            >
              {tr('pages-file-history-page:copy-path')}
            </Button>
          )}
        </>
      ) : null
    ) : null;

  const clipTrackSegments: DeliveryTrackSegment[] = clip
    ? clip.deliveries.map((delivery) => ({
        key: delivery.peer_id,
        label: `${delivery.peer_name || shortDeviceId(delivery.peer_id)} · ${outcomeMeta(delivery.state).label}`,
        state: delivery.state,
        active: delivery.state === 'sending' || delivery.state === 'pending',
      }))
    : [];
  const fileTrackSegments: DeliveryTrackSegment[] = targets.map((target) => ({
    key: target.peer_id,
    label: `${target.peer_name || target.peer_id.slice(0, 8)} · ${outcomeMeta(target.state).label}`,
    state: target.state,
    active: target.state === 'sending' || target.state === 'pending',
  }));

  const incomingPercent =
    item && item.size_bytes > 0 && (item.bytes_done > 0 || awaitingConfirmation)
      ? Math.max(0, Math.min(100, Math.floor((item.bytes_done / item.size_bytes) * 100)))
      : null;

  return (
    <ContentDetailFrame
      testId={clip ? 'clip-detail' : 'file-detail'}
      eyebrowText={panelEyebrow}
      title={panelTitle}
      icon={panelIcon}
      iconClassName={panelIconClass}
      swatchColor={panelSwatchColor}
      closeLabel={tr('pages-history-page:close-details')}
      onClose={clip ? clip.onClose : (file?.onClose ?? (() => undefined))}
      utilities={utilities}
      chips={chips}
      actions={actions}
      embedded={props.embedded}
      titleId={props.titleId}
    >
      {clip ? (
        clip.detailLoading && !detail ? (
          <div className="space-y-3">
            <div className="h-28 animate-pulse rounded-[16px] bg-paper-deep" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-paper-deep" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-paper-deep" />
          </div>
        ) : detail ? (
          <>
            {(detail.sensitive || detail.degraded_from) && (
              <div className="space-y-2">
                {detail.sensitive && (
                  <ContentDetailNotice tone="danger" icon="shield">
                    {detail.apply_state === 2
                      ? tr('pages-history-page:sensitive-content-received-and-saved-in-this-devices-history-but')
                      : tr('pages-history-page:sensitive-content-saved-on-this-device-only-by-default-and-not-w')}
                  </ContentDetailNotice>
                )}
                {detail.degraded_from ? (
                  <ContentDetailNotice tone="gold">
                    {tr('pages-history-page:format-converted-original-format-was')}{' '}
                    {tr(TASK_CATEGORY_LABEL_KEYS[taskCategoryForKind(detail.degraded_from)])}
                    {tr('pages-history-page:saved-in-a-compatible-format')}
                  </ContentDetailNotice>
                ) : null}
              </div>
            )}
            <ContentDetailSection title={tr('content-detail:basic-info')}>
              <ContentDetailMeta items={baseInfo} />
            </ContentDetailSection>
            {clip.deliveries.length > 0 && (
              <ContentDetailSection
                title={tr('content-detail:delivery-status')}
                trailing={
                  <span className="text-caption tabular-nums text-faint">
                    {tr('content-detail:delivered-of-recipients', {
                      0: deliverySummary?.delivered ?? 0,
                      1: deliverySummary?.total ?? clip.deliveries.length,
                    })}
                  </span>
                }
              >
                <DeliveryTrack
                  segments={clipTrackSegments}
                  summaryLabel={tr('content-detail:delivered-of-recipients', {
                    0: deliverySummary?.delivered ?? 0,
                    1: deliverySummary?.total ?? clip.deliveries.length,
                  })}
                />
                <ContentDetailPeerList>
                  {clip.deliveries.map((delivery) => {
                    const stateMeta = outcomeMeta(delivery.state);
                    const retryable = CLIP_RETRYABLE_STATES.has(delivery.state);
                    const displayName = delivery.peer_name || shortDeviceId(delivery.peer_id);
                    return (
                      <ContentDetailPeerRow
                        key={delivery.peer_id}
                        avatarText={avatarLetter(displayName)}
                        name={
                          <button
                            type="button"
                            className="max-w-full truncate text-left underline decoration-dotted underline-offset-2 hover:text-moss"
                            title={tr('pages-history-page:show-only-clipboard-history-sent-to-this-device')}
                            onClick={() => clip.onFilterRecipient(delivery.peer_id, displayName)}
                          >
                            {displayName}
                          </button>
                        }
                        time={delivery.updated_at_ms > 0 ? formatDateTime(delivery.updated_at_ms) : '—'}
                        status={
                          <ContentDetailBadge toneClassName={stateMeta.className}>{stateMeta.label}</ContentDetailBadge>
                        }
                        action={
                          retryable ? (
                            <button
                              type="button"
                              aria-label={tr('content-detail:retry-to-recipient', { 0: displayName })}
                              className="text-caption font-medium text-moss hover:underline disabled:opacity-50"
                              disabled={pending === `retry:${detail.id}:${delivery.peer_id}`}
                              onClick={() =>
                                void runAction(`retry:${detail.id}:${delivery.peer_id}`, () =>
                                  clip.onRetryDelivery(detail.id, delivery.peer_id),
                                )
                              }
                            >
                              {pending === `retry:${detail.id}:${delivery.peer_id}`
                                ? tr('pages-history-page:retrying')
                                : tr('common:retry')}
                            </button>
                          ) : null
                        }
                      />
                    );
                  })}
                </ContentDetailPeerList>
              </ContentDetailSection>
            )}
            <ContentDetailSection title={tr('content-detail:preview')}>
              <ClipPreview detail={detail} />
            </ContentDetailSection>
          </>
        ) : (
          <Empty illustration="content" description={tr('pages-history-page:this-record-cant-be-read-right-now')} />
        )
      ) : file && item ? (
        <>
          <ContentDetailSection title={tr('content-detail:basic-info')}>
            <ContentDetailMeta items={baseInfo} />
          </ContentDetailSection>
          {incoming && inProgress && (
            <ContentDetailSection ariaLabel={tr('pages-file-history-page:file-transfer-progress')}>
              <ContentDetailCard className="px-4 py-3.5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-body font-semibold text-ink-soft">
                    {tr('pages-file-history-page:file-transfer-progress')}
                  </p>
                  {incomingPercent !== null && (
                    <span className="font-display text-heading font-semibold tabular-nums leading-none text-vermilion-dark">
                      {incomingPercent}%
                    </span>
                  )}
                </div>
                <div
                  className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-paper-deep"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={incomingPercent ?? undefined}
                  aria-label={tr('pages-file-history-page:file-transfer-progress')}
                >
                  {incomingPercent !== null ? (
                    <span
                      className="block h-full rounded-full bg-vermilion"
                      style={{ width: `${Math.max(2, incomingPercent)}%` }}
                    />
                  ) : (
                    <span
                      className={cn(
                        'block h-full rounded-full',
                        active ? 'w-1/2 animate-pulse bg-vermilion' : 'w-1/4 bg-gold',
                      )}
                    />
                  )}
                </div>
                <p className="mt-2 text-caption leading-relaxed text-muted">
                  {meta.hint}
                  {item.bytes_done > 0 && item.bytes_done < item.size_bytes && (
                    <span className="ml-1.5 tabular-nums">
                      {tr('pages-file-history-page:transferred')} {formatBytes(item.bytes_done)} /{' '}
                      {formatBytes(item.size_bytes)}
                    </span>
                  )}
                </p>
              </ContentDetailCard>
            </ContentDetailSection>
          )}
          {!incoming && targets.length > 0 && (
            <ContentDetailSection
              title={tr('content-detail:delivery-status')}
              trailing={
                <span className="text-caption tabular-nums text-faint">
                  {tr('content-detail:delivered-of-recipients', {
                    0: deliveredTargets,
                    1: targets.length,
                  })}
                </span>
              }
            >
              <DeliveryTrack
                segments={fileTrackSegments}
                summaryLabel={tr('content-detail:delivered-of-recipients', {
                  0: deliveredTargets,
                  1: targets.length,
                })}
              />
              <ContentDetailPeerList>
                {targets.map((target) => {
                  const key = targetKey(item, target);
                  const cancellable = target.state === 'pending' || target.state === 'sending';
                  const retrying = pending === `retry:${key}`;
                  const targetBytes = target.bytes_done ?? 0;
                  const targetProgress = target.state === 'sending' && item.size_bytes > 0 && targetBytes > 0;
                  const targetPercent =
                    item.size_bytes > 0
                      ? Math.max(0, Math.min(100, Math.floor((targetBytes / item.size_bytes) * 100)))
                      : 0;
                  const displayName = target.peer_name || target.peer_id.slice(0, 8);
                  return (
                    <ContentDetailPeerRow
                      key={target.peer_id}
                      testId={`file-detail-target-${target.peer_id}`}
                      avatarText={avatarLetter(displayName)}
                      name={displayName}
                      nameTitle={target.peer_name || target.peer_id}
                      time={target.updated_at_ms > 0 ? formatDateTime(target.updated_at_ms) : '—'}
                      status={
                        <div className="flex min-w-0 flex-col items-start gap-1.5">
                          <ContentDetailBadge toneClassName={outcomeMeta(target.state as DeliveryOutcome).className}>
                            {outcomeMeta(target.state as DeliveryOutcome).label}
                          </ContentDetailBadge>
                          {targetProgress && (
                            <div className="flex w-full items-center gap-1.5">
                              <span
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={targetPercent}
                                aria-label={tr('pages-file-history-page:file-transfer-progress')}
                                className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-paper-deep"
                              >
                                <span
                                  className="block h-full rounded-full bg-vermilion"
                                  style={{ width: `${Math.max(2, targetPercent)}%` }}
                                />
                              </span>
                              <span className="shrink-0 text-caption tabular-nums leading-none text-faint">
                                {targetPercent}%
                              </span>
                            </div>
                          )}
                        </div>
                      }
                      action={
                        cancellable ? (
                          <button
                            type="button"
                            className="text-caption font-medium text-danger hover:underline disabled:opacity-50"
                            disabled={pending === `target:${key}`}
                            onClick={() => void runAction(`target:${key}`, () => file.onCancelTarget(item, target))}
                            aria-label={tr('pages-file-history-page:cancel-this-recipient', {
                              0: displayName,
                            })}
                          >
                            {pending === `target:${key}`
                              ? tr('pages-file-history-page:canceling')
                              : tr('common:cancel')}
                          </button>
                        ) : target.state === 'failed' && file.onRetryTarget ? (
                          <button
                            type="button"
                            className="text-caption font-medium text-moss hover:underline disabled:opacity-50"
                            disabled={retrying}
                            onClick={() => void runAction(`retry:${key}`, () => file.onRetryTarget?.(item, target))}
                            aria-label={tr('pages-file-history-page:retry-recipient', {
                              0: displayName,
                            })}
                          >
                            {retrying ? tr('pages-file-history-page:retrying-recipient') : tr('common:retry')}
                          </button>
                        ) : null
                      }
                    />
                  );
                })}
              </ContentDetailPeerList>
            </ContentDetailSection>
          )}
          {showSavedPath && (
            <ContentDetailSection testId="file-detail-saved-path">
              <ContentDetailCard className="px-3.5 py-3">
                <div className="flex items-start gap-2">
                  <Icon name="folder" size={14} className="mt-0.5 shrink-0 text-pine-700" />
                  <div className="min-w-0 flex-1">
                    <p className="text-caption text-faint">{tr('pages-file-history-page:saved-to')}</p>
                    <p className="mt-0.5 break-all font-mono text-caption leading-relaxed text-ink-soft">
                      {item.local_path}
                    </p>
                  </div>
                </div>
              </ContentDetailCard>
            </ContentDetailSection>
          )}
          <ContentDetailSection title={tr('content-detail:preview')}>
            <ContentDetailCard className="overflow-hidden">
              <div className="flex items-center gap-2.5 px-3.5 py-3">
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-[12px]', panelIconClass)}>
                  <Icon name={panelIcon} size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-all text-body font-medium text-ink">
                    {item.name || tr('pages-file-history-page:unnamed-file')}
                  </p>
                  <p className="mt-0.5 text-caption text-faint">
                    {formatBytes(item.size_bytes)}
                    {item.mime ? ` · ${item.mime}` : ''}
                  </p>
                </div>
              </div>
              {showPreview ? (
                <figure data-testid="file-detail-preview" className="border-t border-line/60 p-3">
                  <img
                    src={previewUrl ?? undefined}
                    alt={tr('pages-file-history-page:file-preview')}
                    className="w-full rounded-[16px] border border-line/70 bg-paper object-contain"
                    onError={() => setPreviewFailed(true)}
                  />
                </figure>
              ) : previewLoading ? (
                <div className="h-32 border-t border-line/60 p-3" aria-hidden="true">
                  <div className="h-full animate-pulse rounded-[16px] bg-paper-deep" />
                </div>
              ) : (
                <Empty
                  className="border-t border-line/60"
                  illustration="content"
                  description={tr('content-detail:preview-unavailable')}
                />
              )}
            </ContentDetailCard>
          </ContentDetailSection>
        </>
      ) : null}
      {clip && (
        <ConfirmModal
          open={pendingDeleteId !== null}
          title={tr('pages-history-page:delete-this-record-2')}
          description={tr('pages-history-page:deleting-removes-the-item-from-this-devices-clipboard-history-an')}
          confirmLabel={tr('pages-history-page:confirm-deletion')}
          danger
          busy={deleting}
          onConfirm={() => void deleteConfirmed()}
          onCancel={() => setPendingDeleteId(null)}
        />
      )}
    </ContentDetailFrame>
  );
}

/** A selection in the unified content detail (clipboard or file). */
export type ContentDetailTarget = { kind: 'clip' | 'file'; id: string };

/** The file-side source the page already owns: the list plus file actions. */
export type DetailPanelFileSource = Pick<
  FileContentDetailProps,
  | 'onCancel'
  | 'onCancelTarget'
  | 'onRetryTarget'
  | 'onCopyPath'
  | 'onOpenFile'
  | 'onRevealFile'
  | 'onTogglePin'
  | 'onDelete'
> & { items: FileHistoryItem[] };

export interface DetailPanelProps {
  target: ContentDetailTarget;
  /** Clipboard data source (`useHistoryData` → `historyProps`). */
  history: HistoryPanelProps;
  /** File history source: items plus the page's file actions. */
  files: DetailPanelFileSource;
  embedded?: boolean;
  titleId?: string;
  onClose: () => void;
}

/**
 * Single detail entry: the page hands over the selected id plus the two data
 * sources it already owns. The panel resolves the current record by the
 * target id instead of receiving a pre-aggregated per-kind props object.
 */
export function DetailPanel({ target, history, files, embedded, titleId, onClose }: DetailPanelProps) {
  if (target.kind === 'clip') {
    // The clip detail is fetched asynchronously; while it is still the
    // previous record, stay empty instead of flashing stale content.
    if (history.detail && history.detail.id !== target.id) return null;
    return (
      <DetailPanelView
        kind="clip"
        embedded={embedded}
        titleId={titleId}
        detail={history.detail}
        detailLoading={history.detailLoading}
        deliveries={history.deliveries}
        localDeviceId={history.localDeviceId}
        originLabels={history.originLabels}
        onClose={onClose}
        onApply={history.onApply}
        onShare={history.onShare}
        onTogglePin={history.onTogglePin}
        onDelete={history.onDelete}
        onRetryDelivery={history.onRetryDelivery}
        onFilterRecipient={history.onFilterRecipient}
      />
    );
  }

  const item = files.items.find(
    (candidate) => candidate.transfer_id === target.id || candidate.transfer_ids?.includes(target.id),
  );
  if (!item) return null;
  return (
    <DetailPanelView
      kind="file"
      embedded={embedded}
      titleId={titleId}
      item={item}
      onClose={onClose}
      onCancel={files.onCancel}
      onCancelTarget={files.onCancelTarget}
      onTogglePin={files.onTogglePin}
      onDelete={files.onDelete}
      onCopyPath={files.onCopyPath}
      onOpenFile={files.onOpenFile}
      onRevealFile={files.onRevealFile}
      onRetryTarget={files.onRetryTarget}
    />
  );
}
