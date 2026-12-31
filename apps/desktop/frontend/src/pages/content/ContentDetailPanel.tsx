import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Icon, type IconName } from "../../components/Icon";
import { cn } from "../../lib/cn";
import {
  fileDeliveryCounts,
  fileOutcome,
  outcomeMeta,
  summarizeDeliveryOutcomes,
} from "../../lib/content";
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  kindLabel,
  shortDeviceId,
} from "../../lib/format";
import type {
  DeliveryOutcome,
  DesktopDelivery,
  DesktopFileTarget,
  FileHistoryItem,
  HistoryDetail,
  HistoryEvent,
} from "../../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary } from "../../lib/ui";
import {
  TASK_CATEGORY_LABEL_KEYS,
  TASK_TYPE_ICONS,
  TASK_TYPE_TONES,
  taskCategoryForClip,
  taskCategoryForFile,
  type TaskCategory,
} from "../../lib/tasks";
import { ClipContentPreview } from "./ClipContentPreview";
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
} from "./ContentDetail";

function targetKey(item: FileHistoryItem, target: DesktopFileTarget): string {
  return `${item.transfer_id}:${target.peer_id}`;
}

/** First letter of a recipient label, for the ledger avatar. */
function avatarLetter(name: string): string {
  return (name.trim().charAt(0) || "?").toUpperCase();
}

interface ContentDetailChromeProps {
  /** Side-sheet mode: the panel fills a right-side drawer instead of the inline column. */
  embedded?: boolean;
  /** Heading id handed to the surrounding dialog's aria-labelledby. */
  titleId?: string;
}

interface ClipContentDetailProps extends ContentDetailChromeProps {
  kind: "clip";
  detail: HistoryDetail | null;
  detailLoading: boolean;
  deliveries: DesktopDelivery[];
  busy: string | null;
  localDeviceId?: string;
  originLabels?: Record<string, string>;
  onClose: () => void;
  onApply: (id: string) => void;
  onShare?: (id: string) => void;
  onTogglePin: (event: HistoryEvent) => void;
  onDelete: (id: string) => void | Promise<void>;
  onRetryDelivery: (eventID: string, peerID: string) => void;
  onFilterRecipient: (peerID: string, peerName: string) => void;
}

interface FileContentDetailProps extends ContentDetailChromeProps {
  kind: "file";
  item: FileHistoryItem;
  cancelling: boolean;
  cancellingTarget: string | null;
  pinning: boolean;
  deleting: boolean;
  onClose: () => void;
  onCancel: (item: FileHistoryItem) => void;
  onCancelTarget: (item: FileHistoryItem, target: DesktopFileTarget) => void;
  onTogglePin: (item: FileHistoryItem) => void;
  onDelete: (item: FileHistoryItem) => void;
  onCopyPath?: (item: FileHistoryItem) => void;
  onOpenFile?: (item: FileHistoryItem) => void;
  onRevealFile?: (item: FileHistoryItem) => void;
  onRetryTarget?: (item: FileHistoryItem, target: DesktopFileTarget) => void;
  retryingTarget?: string | null;
  openingFile?: boolean;
  revealingFile?: boolean;
  preview?: string | null;
  previewLoading?: boolean;
}

export type ContentDetailPanelProps = ClipContentDetailProps | FileContentDetailProps;

/**
 * The desktop content detail, redesigned around three pillars: the content
 * itself, its delivery status, and the page's primary actions. Identity and
 * primary actions sit in the header; the body opens with the content hero,
 * then the per-recipient delivery ledger, and closes with quiet metadata.
 * Clipboard and file records share the shell; only their content renderer
 * and delivery-row semantics vary.
 */
export function ContentDetailPanel(props: ContentDetailPanelProps) {
  const { t: tr } = useTranslation();
  const clip = props.kind === "clip" ? props : null;
  const file = props.kind === "file" ? props : null;
  const detail = clip?.detail ?? null;
  const item = file?.item ?? null;
  const [previewFailed, setPreviewFailed] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const previewUrl = file?.preview;
  useEffect(() => {
    setPreviewFailed(false);
  }, [previewUrl]);
  const activeClipDetailId = clip?.detail?.id ?? null;
  useEffect(() => {
    setPendingDeleteId(null);
    setDeleting(false);
  }, [activeClipDetailId]);

  const deliverySummary = clip
    ? summarizeDeliveryOutcomes(clip.deliveries.map((delivery) => delivery.state))
    : undefined;
  const deliverySummaryActive =
    deliverySummary?.state === "sending" || deliverySummary?.state === "pending";
  const deliverySummaryCount = deliverySummary &&
    deliverySummary.total > 1 &&
    deliverySummary.delivered > 0 &&
    deliverySummary.state !== "delivered"
    ? `${deliverySummary.delivered}/${deliverySummary.total}`
    : "";
  const clipDirection: ContentDirection = !detail
    ? "local"
    : detail.origin && detail.origin !== clip?.localDeviceId
      ? "received"
      : detail.sent_to_device
        ? "sent"
        : "local";

  const incoming = item?.direction === "in";
  const outcome = item ? fileOutcome(item) : undefined;
  const meta = outcomeMeta(outcome);
  const receiving = outcome === "receiving";
  const awaitingConfirmation = Boolean(
    item && file &&
    !incoming &&
    outcome === "sending" &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes,
  );
  const inProgress = outcome === "pending" || outcome === "sending" || receiving;
  const active = outcome === "sending" || receiving;
  const targets = item?.targets ?? [];
  const deliveredTargets = targets.filter((target) => target.state === "delivered").length;
  const showSavedPath =
    Boolean(item) && incoming && item?.receive_state === "received" && Boolean(item.local_path?.trim());
  const showPreview = Boolean(file?.preview) && !previewFailed;

  const panelTitle = clip
    ? detail
      ? detail.preview?.replace(/\s+/g, " ").trim() || kindLabel(detail.kind)
      : tr("pages-history-page:this-item")
    : item ? item.name || tr("pages-file-history-page:unnamed-file") : "";
  const panelEyebrow = clip
    ? detail
      ? `${kindLabel(detail.kind)} · ${formatRelativeTime(detail.received_at_ms)}`
      : tr("pages-history-page:detail-details")
    : item
      ? `${tr("common:files")} · ${formatRelativeTime(item.updated_at_ms)}`
      : tr("pages-history-page:detail-details");
  // The header icon comes from the same content taxonomy as the list row, so
  // both places show the same icon and tone for a given entry.
  const panelCategory: TaskCategory = clip
    ? detail ? taskCategoryForClip(detail) : "text"
    : item ? taskCategoryForFile(item) : "file";
  const panelIcon: IconName = TASK_TYPE_ICONS[panelCategory];
  const panelIconClass = TASK_TYPE_TONES[panelCategory];
  const panelSwatchColor =
    clip && detail && panelCategory === "color" ? detail.preview.trim() : undefined;

  const summaryDirection: ContentDirection | null = clip
    ? detail ? clipDirection : null
    : item ? (incoming ? "received" : "sent") : null;
  const fileStatusLabel = awaitingConfirmation
    ? tr("pages-file-history-page:waiting-for-confirmation")
    : meta.label;
  const fileCounts = item ? fileDeliveryCounts(item) : undefined;
  const pinned = clip ? detail?.pinned : item?.pinned;

  const statusChip = clip
    ? deliverySummary
      ? {
          tone: outcomeMeta(deliverySummary.state).className,
          label: outcomeMeta(deliverySummary.state).label,
          count: deliverySummaryCount,
          pulsing: deliverySummaryActive,
        }
      : clipDirection === "received" && detail
        ? {
            tone: outcomeMeta("received").className,
            label: outcomeMeta("received").label,
            count: "",
            pulsing: false,
          }
        : null
    : item
      ? {
          tone: meta.className,
          label: fileStatusLabel,
          count: fileCounts ? `${fileCounts.delivered}/${fileCounts.total}` : "",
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
    if (!origin) return "—";
    if (origin === clip?.localDeviceId) return tr("common:this-device");
    return clip?.originLabels?.[origin] || tr("common:unknown-device");
  };
  const directionBadge = summaryDirection ? (
    <ContentDetailDirectionBadge direction={summaryDirection} />
  ) : null;
  const statusBadge = statusChip ? (
    <ContentDetailBadge toneClassName={statusChip.tone} dot pulsing={statusChip.pulsing}>
      {statusChip.label}
      {statusChip.count ? <span className="tabular-nums">{statusChip.count}</span> : null}
    </ContentDetailBadge>
  ) : null;
  const baseInfo = [
    {
      label: tr("pages-history-page:source"),
      value: clip
        ? detail ? sourceDisplay(detail.origin) : "—"
        : item
          ? incoming
            ? tr("common:from", {0: item.sender_name || tr("common:unknown-device")})
            : tr("common:this-device")
          : "—",
      title: clip ? detail?.origin : item?.sender || undefined,
    },
    {
      label: tr("common:size"),
      value: formatBytes(clip ? detail?.size_bytes ?? 0 : item?.size_bytes ?? 0),
    },
    {
      label: tr("content-detail:type"),
      value: tr(TASK_CATEGORY_LABEL_KEYS[panelCategory]),
    },
    {
      label: tr("content-detail:recorded-at"),
      value: formatDateTime(clip ? detail?.received_at_ms ?? 0 : item?.created_at_ms ?? 0),
    },
    {
      label: tr("content-detail:last-updated"),
      value: formatRelativeTime(clip ? detail?.received_at_ms ?? 0 : item?.updated_at_ms ?? 0),
      title: formatDateTime(clip ? detail?.received_at_ms ?? 0 : item?.updated_at_ms ?? 0),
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

  // Header utilities: pin and delete stay out of the primary action rail.
  const utilities = clip ? (
    detail ? (
      <>
        <ContentDetailUtility
          label={detail.pinned ? tr("common:unpin") : tr("common:pin")}
          icon={detail.pinned ? "pinFilled" : "pin"}
          active={detail.pinned}
          disabled={clip.busy === `pin:${detail.id}`}
          onClick={() => clip.onTogglePin(detail)}
        />
        <ContentDetailUtility
          label={tr("pages-history-page:delete-this-record")}
          icon="trash"
          tone="danger"
          disabled={clip.busy === `delete:${detail.id}`}
          onClick={() => setPendingDeleteId(detail.id)}
        />
      </>
    ) : null
  ) : file && item ? (
    <>
      <ContentDetailUtility
        label={`${item.pinned ? tr("common:unpin") : tr("common:pin")} ${
          item.name || tr("pages-file-history-page:unnamed-file")
        }`}
        icon={item.pinned ? "pinFilled" : "pin"}
        active={item.pinned}
        disabled={file.pinning || file.deleting}
        onClick={() => file.onTogglePin(item)}
      />
      {!inProgress && (
        <ContentDetailUtility
          label={tr("pages-file-history-page:delete-record-2", {
            0: item.name || tr("pages-file-history-page:unnamed-file"),
          })}
          icon="trash"
          tone="danger"
          disabled={file.pinning || file.deleting}
          onClick={() => file.onDelete(item)}
        />
      )}
    </>
  ) : null;

  // Direction and aggregate status live directly under the title, alongside
  // the pinned / sensitive markers.
  const chips = summaryDirection && (!clip || detail) ? (
    <>
      {directionBadge}
      {statusBadge}
      {pinned ? (
        <ContentDetailBadge toneClassName="bg-gold-soft text-gold" icon="pinFilled">
          {tr("common:pinned")}
        </ContentDetailBadge>
      ) : null}
      {clip && detail?.sensitive ? (
        <ContentDetailBadge toneClassName="bg-danger-soft text-danger" icon="shield">
          {tr("common:sensitive")}
        </ContentDetailBadge>
      ) : null}
    </>
  ) : null;

  // Primary actions: the one thing the user most likely opened this page for.
  const actions = clip && detail ? (
    <>
      <button
        type="button"
        className={cn(buttonPrimary, "min-w-0 flex-1 whitespace-nowrap")}
        disabled={clip.busy === `apply:${detail.id}`}
        onClick={() => clip.onApply(detail.id)}
      >
        <Icon
          name={clip.busy === `apply:${detail.id}` ? "spinner" : "copy"}
          size={15}
          className={clip.busy === `apply:${detail.id}` ? "animate-spin" : ""}
        />
        {tr("pages-history-page:put-back-in-clipboard")}
      </button>
      {canShare && clip.onShare && (
        <button
          type="button"
          className={cn(buttonSecondary, "whitespace-nowrap")}
          disabled={clip.busy === `share:${detail.id}`}
          onClick={() => clip.onShare?.(detail.id)}
        >
          <Icon name="upload" size={14} />
          {clip.busy === `share:${detail.id}`
            ? tr("pages-history-page:sending")
            : detail.sensitive
              ? tr("pages-history-page:confirm-sending")
              : tr("pages-history-page:send-again")}
        </button>
      )}
    </>
  ) : file && item ? (
    incoming && inProgress ? (
      <button
        type="button"
        className={cn(
          buttonSecondary,
          "whitespace-nowrap text-danger hover:border-danger/40 hover:bg-danger-soft hover:text-danger",
        )}
        disabled={file.cancelling}
        onClick={() => file.onCancel(item)}
        aria-label={tr("pages-file-history-page:decline-transfer-2", {
          0: item.name || tr("pages-file-history-page:unnamed-file"),
        })}
      >
        <Icon name={file.cancelling ? "spinner" : "close"} size={13} className={file.cancelling ? "animate-spin" : ""} />
        {file.cancelling
          ? tr("pages-file-history-page:declining")
          : tr("pages-file-history-page:decline-transfer")}
      </button>
    ) : showSavedPath ? (
      <>
        {file.onOpenFile && (
          <button
            type="button"
            className={cn(buttonPrimary, "whitespace-nowrap")}
            disabled={file.openingFile}
            onClick={() => file.onOpenFile?.(item)}
          >
            <Icon name={file.openingFile ? "spinner" : "file"} size={14} className={file.openingFile ? "animate-spin" : ""} />
            {file.openingFile
              ? tr("pages-file-history-page:opening")
              : tr("pages-file-history-page:open-file")}
          </button>
        )}
        {file.onRevealFile && (
          <button
            type="button"
            className={cn(buttonSecondary, "whitespace-nowrap")}
            disabled={file.revealingFile}
            onClick={() => file.onRevealFile?.(item)}
          >
            <Icon name="folder" size={14} />
            {file.revealingFile
              ? tr("pages-file-history-page:showing-in-folder")
              : tr("pages-file-history-page:show-in-folder")}
          </button>
        )}
      </>
    ) : null
  ) : null;

  const clipTrackSegments: DeliveryTrackSegment[] = clip
    ? clip.deliveries.map((delivery) => ({
        key: delivery.peer_id,
        label: `${delivery.peer_name || shortDeviceId(delivery.peer_id)} · ${outcomeMeta(delivery.state).label}`,
        state: delivery.state,
        active: delivery.state === "sending" || delivery.state === "pending",
      }))
    : [];
  const fileTrackSegments: DeliveryTrackSegment[] = targets.map((target) => ({
    key: target.peer_id,
    label: `${target.peer_name || target.peer_id.slice(0, 8)} · ${outcomeMeta(target.state).label}`,
    state: target.state,
    active: target.state === "sending" || target.state === "pending",
  }));

  const incomingPercent = item && item.size_bytes > 0 && (item.bytes_done > 0 || awaitingConfirmation)
    ? Math.max(0, Math.min(100, Math.floor((item.bytes_done / item.size_bytes) * 100)))
    : null;

  return (
    <ContentDetailFrame
      testId={clip ? "clip-detail" : "file-detail"}
      eyebrowText={panelEyebrow}
      title={panelTitle}
      icon={panelIcon}
      iconClassName={panelIconClass}
      swatchColor={panelSwatchColor}
      closeLabel={tr("pages-history-page:close-details")}
      onClose={clip ? clip.onClose : file?.onClose ?? (() => undefined)}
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
                      ? tr("pages-history-page:sensitive-content-received-and-saved-in-this-devices-history-but")
                      : tr("pages-history-page:sensitive-content-saved-on-this-device-only-by-default-and-not-w")}
                  </ContentDetailNotice>
                )}
                {detail.degraded_from ? (
                  <ContentDetailNotice tone="gold">
                    {tr("pages-history-page:format-converted-original-format-was")}{" "}
                    {kindLabel(detail.degraded_from)}
                    {tr("pages-history-page:saved-in-a-compatible-format")}
                  </ContentDetailNotice>
                ) : null}
              </div>
            )}
            <ContentDetailSection title={tr("content-detail:basic-info")}>
              <ContentDetailMeta items={baseInfo} />
            </ContentDetailSection>
            <ContentDetailSection title={tr("content-detail:preview")}>
              <ClipContentPreview detail={detail} />
            </ContentDetailSection>
            {clip.deliveries.length > 0 && (
              <ContentDetailSection
                title={tr("content-detail:delivery-status")}
                trailing={(
                  <span className="text-caption tabular-nums text-faint">
                    {tr("content-detail:delivered-of-recipients", {
                      0: deliverySummary?.delivered ?? 0,
                      1: deliverySummary?.total ?? clip.deliveries.length,
                    })}
                  </span>
                )}
              >
                <DeliveryTrack
                  segments={clipTrackSegments}
                  summaryLabel={tr("content-detail:delivered-of-recipients", {
                    0: deliverySummary?.delivered ?? 0,
                    1: deliverySummary?.total ?? clip.deliveries.length,
                  })}
                />
                <ContentDetailPeerList>
                  {clip.deliveries.map((delivery) => {
                    const stateMeta = outcomeMeta(delivery.state);
                    const retryable = delivery.state !== "delivered" &&
                      delivery.state !== "skipped" && delivery.state !== "rejected" &&
                      delivery.state !== "declined" && delivery.state !== "cancelled";
                    const displayName = delivery.peer_name || shortDeviceId(delivery.peer_id);
                    return (
                      <ContentDetailPeerRow
                        key={delivery.peer_id}
                        avatarText={avatarLetter(displayName)}
                        name={(
                          <button
                            type="button"
                            className="max-w-full truncate text-left underline decoration-dotted underline-offset-2 hover:text-moss"
                            title={tr("pages-history-page:show-only-clipboard-history-sent-to-this-device")}
                            onClick={() => clip.onFilterRecipient(delivery.peer_id, displayName)}
                          >
                            {displayName}
                          </button>
                        )}
                        time={delivery.updated_at_ms > 0 ? formatDateTime(delivery.updated_at_ms) : "—"}
                        status={(
                          <ContentDetailBadge toneClassName={stateMeta.className}>
                            {stateMeta.label}
                          </ContentDetailBadge>
                        )}
                        action={retryable ? (
                          <button
                            type="button"
                            className="text-caption font-medium text-moss hover:underline disabled:opacity-50"
                            disabled={clip.busy === `retry:${detail.id}:${delivery.peer_id}`}
                            onClick={() => clip.onRetryDelivery(detail.id, delivery.peer_id)}
                          >
                            {clip.busy === `retry:${detail.id}:${delivery.peer_id}`
                              ? tr("pages-history-page:retrying")
                              : tr("common:retry")}
                          </button>
                        ) : null}
                      />
                    );
                  })}
                </ContentDetailPeerList>
              </ContentDetailSection>
            )}
          </>
        ) : (
          <div className="py-5 text-center text-body text-muted">
            {tr("pages-history-page:this-record-cant-be-read-right-now")}
          </div>
        )
      ) : file && item ? (
        <>
          <ContentDetailSection title={tr("content-detail:basic-info")}>
            <ContentDetailMeta items={baseInfo} />
          </ContentDetailSection>
          {(showPreview || file.previewLoading) && (
            <ContentDetailSection title={tr("content-detail:preview")}>
              {showPreview ? (
                <figure data-testid="file-detail-preview">
                  <img
                    src={file.preview ?? undefined}
                    alt={tr("pages-file-history-page:file-preview")}
                    className="max-h-[320px] w-full rounded-[16px] border border-line/70 bg-paper object-contain"
                    onError={() => setPreviewFailed(true)}
                  />
                </figure>
              ) : (
                <div className="h-32 animate-pulse rounded-[16px] bg-paper-deep" aria-hidden="true" />
              )}
            </ContentDetailSection>
          )}
          {incoming && inProgress && (
            <ContentDetailSection ariaLabel={tr("pages-file-history-page:file-transfer-progress")}>
              <ContentDetailCard className="px-4 py-3.5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-body font-semibold text-ink-soft">
                    {tr("pages-file-history-page:file-transfer-progress")}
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
                  aria-label={tr("pages-file-history-page:file-transfer-progress")}
                >
                  {incomingPercent !== null ? (
                    <span
                      className="block h-full rounded-full bg-vermilion"
                      style={{width: `${Math.max(2, incomingPercent)}%`}}
                    />
                  ) : (
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        active ? "w-1/2 animate-pulse bg-vermilion" : "w-1/4 bg-gold",
                      )}
                    />
                  )}
                </div>
                <p className="mt-2 text-caption leading-relaxed text-muted">
                  {meta.hint}
                  {item.bytes_done > 0 && item.bytes_done < item.size_bytes && (
                    <span className="ml-1.5 tabular-nums">
                      {tr("pages-file-history-page:transferred")}{" "}
                      {formatBytes(item.bytes_done)} / {formatBytes(item.size_bytes)}
                    </span>
                  )}
                </p>
              </ContentDetailCard>
            </ContentDetailSection>
          )}
          {!incoming && targets.length > 0 && (
            <ContentDetailSection
              title={tr("content-detail:delivery-status")}
              trailing={(
                <span className="text-caption tabular-nums text-faint">
                  {tr("content-detail:delivered-of-recipients", {
                    0: deliveredTargets,
                    1: targets.length,
                  })}
                </span>
              )}
            >
              <DeliveryTrack
                segments={fileTrackSegments}
                summaryLabel={tr("content-detail:delivered-of-recipients", {
                  0: deliveredTargets,
                  1: targets.length,
                })}
              />
              <ContentDetailPeerList>
                {targets.map((target) => {
                  const key = targetKey(item, target);
                  const cancellable = target.state === "pending" || target.state === "sending";
                  const retrying = file.retryingTarget === key;
                  const targetBytes = target.bytes_done ?? 0;
                  const targetProgress = target.state === "sending" && item.size_bytes > 0 && targetBytes > 0;
                  const targetPercent = item.size_bytes > 0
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
                      time={target.updated_at_ms > 0 ? formatDateTime(target.updated_at_ms) : "—"}
                      status={(
                        <div className="flex min-w-0 flex-col items-start gap-1.5">
                          <ContentDetailBadge
                            toneClassName={outcomeMeta(target.state as DeliveryOutcome).className}
                          >
                            {outcomeMeta(target.state as DeliveryOutcome).label}
                          </ContentDetailBadge>
                          {targetProgress && (
                            <div className="flex w-full items-center gap-1.5">
                              <span
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={targetPercent}
                                aria-label={tr("pages-file-history-page:file-transfer-progress")}
                                className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-paper-deep"
                              >
                                <span
                                  className="block h-full rounded-full bg-vermilion"
                                  style={{width: `${Math.max(2, targetPercent)}%`}}
                                />
                              </span>
                              <span className="shrink-0 text-caption tabular-nums leading-none text-faint">
                                {targetPercent}%
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                      action={cancellable ? (
                        <button
                          type="button"
                          className="text-caption font-medium text-danger hover:underline disabled:opacity-50"
                          disabled={file.cancellingTarget === key}
                          onClick={() => file.onCancelTarget(item, target)}
                          aria-label={tr("pages-file-history-page:cancel-this-recipient", {
                            0: displayName,
                          })}
                        >
                          {file.cancellingTarget === key
                            ? tr("pages-file-history-page:canceling")
                            : tr("common:cancel")}
                        </button>
                      ) : target.state === "failed" && file.onRetryTarget ? (
                        <button
                          type="button"
                          className="text-caption font-medium text-moss hover:underline disabled:opacity-50"
                          disabled={retrying}
                          onClick={() => file.onRetryTarget?.(item, target)}
                          aria-label={tr("pages-file-history-page:retry-recipient", {
                            0: displayName,
                          })}
                        >
                          {retrying
                            ? tr("pages-file-history-page:retrying-recipient")
                            : tr("common:retry")}
                        </button>
                      ) : null}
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
                    <p className="text-caption text-faint">{tr("pages-file-history-page:saved-to")}</p>
                    <p className="mt-0.5 break-all font-mono text-caption leading-relaxed text-ink-soft">
                      {item.local_path}
                    </p>
                  </div>
                  {file.onCopyPath && (
                    <button
                      type="button"
                      className={cn(buttonGhost, "shrink-0")}
                      onClick={() => file.onCopyPath?.(item)}
                    >
                      <Icon name="copy" size={12} />
                      {tr("pages-file-history-page:copy-path")}
                    </button>
                  )}
                </div>
              </ContentDetailCard>
            </ContentDetailSection>
          )}
        </>
      ) : null}
      {clip && (
        <ConfirmDialog
          open={pendingDeleteId !== null}
          title={tr("pages-history-page:delete-this-record-2")}
          description={tr("pages-history-page:deleting-removes-the-item-from-this-devices-clipboard-history-an")}
          confirmLabel={tr("pages-history-page:confirm-deletion")}
          danger
          busy={deleting}
          onConfirm={() => void deleteConfirmed()}
          onCancel={() => setPendingDeleteId(null)}
        />
      )}
    </ContentDetailFrame>
  );
}
