import { useTranslation } from 'react-i18next';
import { EllipsisText } from '@/components/ellipsis-text';
import { Icon } from '@/components/icon';
import {
  fileDeliveryCounts,
  fileIsInFlight,
  fileOutcome,
  outcomeMeta,
  outcomeTextClassName,
  type HistoryPanelProps,
} from '@/lib/content';
import { cn } from '@/lib/cn';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import {
  TASK_CATEGORY_LABEL_KEYS,
  TASK_TYPE_ICONS,
  TASK_TYPE_TONES,
  taskCategoryForClip,
  taskCategoryForFile,
} from '@/lib/tasks';
import { buttonGhost, buttonSecondary, panel } from '@/lib/ui';
import type { ContentDetailTarget } from '@/pages/content/components/detail-panel';
import type { FileHistoryItem, HistoryEvent } from '@/lib/types';

export type ContentRow =
  | { key: string; ts: number; type: 'clip'; event: HistoryEvent }
  | { key: string; ts: number; type: 'file'; item: FileHistoryItem };

export interface ContentTimelineProps {
  history: HistoryPanelProps;
  timeline: ContentRow[];
  detailTarget: ContentDetailTarget | null;
  filtering: boolean;
  filesError: boolean;
  fileHasMore: boolean;
  filesLoadingMore: boolean;
  showFiles: boolean;
  busyAny: boolean;
  fileBusy: string | null;
  onClearFilters: () => void;
  onLoadMoreFiles: () => void;
  onSelectClip: (event: HistoryEvent) => void;
  onSelectFile: (item: FileHistoryItem) => void;
  onCancelFile: (item: FileHistoryItem) => void;
  onToggleFilePin: (item: FileHistoryItem) => void;
  onDeleteClip: (event: HistoryEvent) => void;
  onDeleteFile: (item: FileHistoryItem) => void;
}

/** Merged clipboard + file timeline rows, their hover actions and pagination. */
export function ContentTimeline({
  history,
  timeline,
  detailTarget,
  filtering,
  filesError,
  fileHasMore,
  filesLoadingMore,
  showFiles,
  busyAny,
  fileBusy,
  onClearFilters,
  onLoadMoreFiles,
  onSelectClip,
  onSelectFile,
  onCancelFile,
  onToggleFilePin,
  onDeleteClip,
  onDeleteFile,
}: ContentTimelineProps) {
  const { t: tr } = useTranslation();
  return (
    <section className={cn(panel, 'min-h-[480px] overflow-hidden')} aria-label={tr('pages-content-page:timeline')}>
      <div className="flex min-h-[67px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="font-display text-heading font-semibold tracking-[-0.025em] text-ink">
            {filtering ? tr('common:filter-results') : tr('pages-content-page:recent-content')}
          </h2>
          {history.recipientFilterName && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-moss/30 bg-moss-soft px-2.5 py-1 text-caption text-moss">
              {tr('pages-history-page:only-sent-to')} {history.recipientFilterName}
              <button
                type="button"
                className="underline decoration-dotted underline-offset-2"
                onClick={history.onClearRecipientFilter}
              >
                {tr('pages-history-page:clear')}
              </button>
            </span>
          )}
        </div>
        <span className="shrink-0 whitespace-nowrap text-caption tabular-nums text-faint">
          {filtering
            ? tr('pages-history-page:matches', { count: timeline.length, 0: timeline.length })
            : tr('pages-content-page:entries-total', { count: timeline.length, 0: timeline.length })}
        </span>
      </div>

      {timeline.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-7 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
            <Icon name={filtering ? 'search' : 'history'} size={21} />
          </span>
          <p className="mt-4 font-display text-heading font-semibold tracking-[-0.02em] text-ink">
            {filtering ? tr('pages-history-page:no-matches-found') : tr('pages-content-page:no-content-yet')}
          </p>
          <p className="mt-2 max-w-[400px] text-body leading-relaxed text-muted">
            {filtering
              ? tr('pages-content-page:try-a-different-category-or-clear-the-filters')
              : tr('pages-content-page:copied-text-and-file-transfers-appear-here-in-one-timeline')}
          </p>
          {filtering && (
            <button type="button" onClick={onClearFilters} className={cn(buttonSecondary, 'mt-4')}>
              <Icon name="close" size={13} />
              {tr('common:clear-search-and-filters')}
            </button>
          )}
          {filesError && (
            <p className="mt-2 text-caption text-danger">{tr('pages-content-page:cant-read-file-records')}</p>
          )}
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line/60">
            {timeline.map((row) => {
              const clipSelected =
                row.type === 'clip' && detailTarget?.kind === 'clip' && detailTarget.id === row.event.id;
              const fileSelected =
                row.type === 'file' &&
                detailTarget?.kind === 'file' &&
                (detailTarget.id === row.item.transfer_id || row.item.transfer_ids?.includes(detailTarget.id));
              const pinned = row.type === 'clip' ? row.event.pinned : row.item.pinned;
              const direction: 'received' | 'sent' | 'local' =
                row.type === 'file'
                  ? row.item.direction === 'in'
                    ? 'received'
                    : 'sent'
                  : row.event.origin && row.event.origin !== history.localDeviceId
                    ? 'received'
                    : row.event.sent_to_device
                      ? 'sent'
                      : 'local';
              const directionSource =
                direction !== 'received'
                  ? ''
                  : row.type === 'file'
                    ? row.item.sender_name?.trim() ||
                      history.originLabels?.[row.item.sender] ||
                      tr('common:unknown-device')
                    : history.originLabels?.[row.event.origin ?? ''] || tr('common:other-device');
              const outgoingRecipients =
                row.type === 'file' && direction === 'sent'
                  ? (row.item.targets?.length ?? Object.keys(row.item.delivery_peers ?? {}).length)
                  : 0;
              const directionLabel =
                direction === 'received'
                  ? tr('common:from', { 0: directionSource })
                  : direction === 'sent'
                    ? outgoingRecipients > 1
                      ? tr('pages-content-page:sent-to-device-count', { 0: outgoingRecipients })
                      : tr('pages-content-page:direction-sent')
                    : tr('pages-content-page:direction-local');
              const rowCategory = row.type === 'clip' ? taskCategoryForClip(row.event) : taskCategoryForFile(row.item);
              const rowColor = rowCategory === 'color' && row.type === 'clip' ? row.event.preview.trim() : '';
              const fileStatus = row.type === 'file' ? fileOutcome(row.item) : undefined;
              const rowStatus =
                row.type === 'file'
                  ? fileStatus
                  : direction === 'received'
                    ? 'received'
                    : direction === 'sent'
                      ? row.event.delivery_state
                      : undefined;
              const rowStatusLabel = rowStatus
                ? row.type === 'file' && awaitingConfirmation(row.item)
                  ? tr('pages-file-history-page:waiting-for-confirmation')
                  : outcomeMeta(rowStatus).label
                : '';
              const fileCounts = row.type === 'file' ? fileDeliveryCounts(row.item) : undefined;
              const clipCounts =
                row.type === 'clip' &&
                direction === 'sent' &&
                (row.event.delivery_total ?? 0) > 1 &&
                (row.event.delivery_delivered ?? 0) > 0 &&
                (row.event.delivery_delivered ?? 0) < (row.event.delivery_total ?? 0)
                  ? { delivered: row.event.delivery_delivered ?? 0, total: row.event.delivery_total ?? 0 }
                  : undefined;
              const rowCounts = row.type === 'file' ? fileCounts : clipCounts;
              const rowCountText = rowCounts ? `${rowCounts.delivered}/${rowCounts.total}` : '';
              const rowStatusAriaLabel = rowCounts
                ? rowStatus === 'partial_delivered'
                  ? tr('pages-file-history-page:delivered-count', {
                      0: rowCounts.delivered,
                      1: rowCounts.total,
                    })
                  : `${rowStatusLabel}，${tr('pages-file-history-page:delivered-count', {
                      0: rowCounts.delivered,
                      1: rowCounts.total,
                    })}`
                : rowStatusLabel;
              const rowStatusInFlight =
                row.type === 'file' ? fileIsInFlight(row.item) : rowStatus === 'pending' || rowStatus === 'sending';
              return (
                <li
                  key={row.key}
                  className={cn(
                    'group relative flex items-start gap-1 pl-1 pr-2 transition-colors',
                    clipSelected || fileSelected ? 'bg-vermilion-soft/45' : 'hover:bg-paper',
                  )}
                >
                  {(clipSelected || fileSelected) && (
                    <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-vermilion" />
                  )}
                  <button
                    type="button"
                    onClick={() => (row.type === 'clip' ? onSelectClip(row.event) : onSelectFile(row.item))}
                    className="min-w-0 flex-1 rounded-lg px-3 py-3.5 text-left focus-visible:bg-paper"
                    aria-pressed={clipSelected || fileSelected}
                  >
                    <span className="flex items-start gap-2.5">
                      <span
                        className={cn(
                          'mt-0.5 grid size-9 shrink-0 place-items-center rounded-[9px]',
                          rowColor ? 'border border-line/70 bg-paper-raised p-1' : TASK_TYPE_TONES[rowCategory],
                        )}
                      >
                        {rowColor ? (
                          <span
                            className="block size-full rounded-[6px] border border-line"
                            style={{ backgroundColor: rowColor }}
                          />
                        ) : (
                          <Icon name={TASK_TYPE_ICONS[rowCategory]} size={16} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            'flex min-w-0 items-center gap-2',
                            row.type === 'clip' ? 'pr-[122px]' : 'pr-[92px]',
                          )}
                          data-testid={`content-title-line-${row.key}`}
                        >
                          <span className="min-w-0 flex-1">
                            <EllipsisText
                              text={
                                row.type === 'clip'
                                  ? row.event.preview || tr('common:empty-content')
                                  : row.item.name || tr('pages-file-history-page:unnamed-file')
                              }
                              textClassName="text-body leading-[21px] text-ink-soft"
                            />
                          </span>
                        </span>
                        <span
                          className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-faint"
                          data-testid={`content-meta-line-${row.key}`}
                        >
                          <span>{tr(TASK_CATEGORY_LABEL_KEYS[rowCategory])}</span>
                          <span className="size-0.5 rounded-full bg-faint/70" />
                          <span>{formatBytes(row.type === 'clip' ? row.event.size_bytes : row.item.size_bytes)}</span>
                          <span className="size-0.5 rounded-full bg-faint/70" />
                          <span>{formatRelativeTime(row.ts)}</span>
                          <span className="size-0.5 rounded-full bg-faint/70" />
                          <span className="inline-flex min-w-0 items-center gap-1">
                            {direction !== 'local' && (
                              <Icon name={direction === 'received' ? 'download' : 'upload'} size={10} />
                            )}
                            {directionLabel}
                          </span>
                          {row.type === 'clip' && row.event.sensitive && (
                            <span className="inline-flex items-center gap-1 text-danger">
                              <Icon name="shield" size={10} /> {tr('common:sensitive')}
                            </span>
                          )}
                          {pinned && (
                            <span className="inline-flex items-center gap-1 text-gold">
                              <Icon name="pinFilled" size={10} /> {tr('common:pinned')}
                            </span>
                          )}
                          {rowStatus && (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span
                                className={cn(
                                  'inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold',
                                  outcomeTextClassName(rowStatus),
                                )}
                                aria-label={rowStatusAriaLabel}
                                data-testid={`content-row-status-${row.key}`}
                              >
                                <span
                                  className={cn(
                                    'size-1.5 rounded-full bg-current',
                                    rowStatusInFlight && 'animate-pulse-dot',
                                  )}
                                />
                                {rowStatusLabel}
                                {rowCountText ? <span className="tabular-nums">{rowCountText}</span> : null}
                              </span>
                            </>
                          )}
                        </span>
                      </span>
                    </span>
                  </button>
                  <div
                    className="pointer-events-none absolute right-2 top-3 z-10 flex items-center gap-0.5 opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                    data-testid={`content-row-actions-${row.key}`}
                  >
                    {row.type === 'clip' && (
                      <button
                        type="button"
                        aria-label={tr('pages-content-page:apply-to-local-clipboard')}
                        title={tr('pages-content-page:apply-to-local-clipboard')}
                        disabled={busyAny}
                        onClick={() => history.onApply(row.event.id)}
                        className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                      >
                        <Icon
                          name={history.busy === `apply:${row.event.id}` ? 'spinner' : 'copy'}
                          size={14}
                          className={history.busy === `apply:${row.event.id}` ? 'animate-spin' : ''}
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={pinned ? tr('common:unpin') : tr('common:pin')}
                      title={pinned ? tr('common:unpin') : tr('common:pin')}
                      disabled={busyAny}
                      onClick={() =>
                        row.type === 'clip' ? history.onTogglePin(row.event) : void onToggleFilePin(row.item)
                      }
                      className={cn(
                        'grid size-7 place-items-center rounded-lg transition hover:bg-paper-deep',
                        pinned ? 'text-gold' : 'text-faint hover:text-ink-soft',
                      )}
                    >
                      <Icon name={pinned ? 'pinFilled' : 'pin'} size={14} />
                    </button>
                    {row.type === 'clip' ? (
                      <button
                        type="button"
                        aria-label={tr('pages-history-page:delete-this-record')}
                        title={tr('pages-history-page:delete-this-record')}
                        disabled={busyAny}
                        onClick={() => onDeleteClip(row.event)}
                        className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger"
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    ) : fileIsInFlight(row.item) ? (
                      <button
                        type="button"
                        aria-label={
                          row.item.direction === 'in'
                            ? tr('pages-file-history-page:decline-transfer')
                            : tr('pages-file-history-page:cancel-transfer')
                        }
                        title={
                          row.item.direction === 'in'
                            ? tr('pages-file-history-page:decline-transfer')
                            : tr('pages-file-history-page:cancel-transfer')
                        }
                        disabled={fileBusy === `cancel:${row.item.transfer_id}`}
                        onClick={() => onCancelFile(row.item)}
                        className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                      >
                        <Icon
                          name={fileBusy === `cancel:${row.item.transfer_id}` ? 'spinner' : 'close'}
                          size={14}
                          className={fileBusy === `cancel:${row.item.transfer_id}` ? 'animate-spin' : ''}
                        />
                      </button>
                    ) : row.type === 'file' ? (
                      <button
                        type="button"
                        aria-label={tr('pages-file-history-page:delete-record')}
                        title={tr('pages-file-history-page:delete-record')}
                        disabled={fileBusy !== null}
                        onClick={() => onDeleteFile(row.item)}
                        className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger"
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={tr('pages-content-page:open-details')}
                      title={tr('pages-content-page:open-details')}
                      onClick={() => (row.type === 'clip' ? onSelectClip(row.event) : onSelectFile(row.item))}
                      className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                    >
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {(history.hasMore || fileHasMore) && (
            <div className="border-t border-line/60 px-5 py-4 text-center">
              <button
                type="button"
                className={buttonGhost}
                disabled={history.loadingMore || filesLoadingMore}
                onClick={() => {
                  if (history.hasMore) history.onLoadMore();
                  if (showFiles && fileHasMore) onLoadMoreFiles();
                }}
              >
                {history.loadingMore || filesLoadingMore ? tr('common:loading') : tr('common:load-earlier-records')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function awaitingConfirmation(item: FileHistoryItem): boolean {
  return (
    item.direction === 'out' &&
    item.delivery_state === 'sending' &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes
  );
}
