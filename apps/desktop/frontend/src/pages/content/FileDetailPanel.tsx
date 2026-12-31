import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import {
  cancellationReasonText,
  fileFailureReasonText,
  fileOutcome,
  fileOutcomeReason,
  outcomeMeta,
  rejectionReasonText,
} from "../../lib/content";
import { formatBytes, formatDateTime, formatRelativeTime } from "../../lib/format";
import type { DesktopFileTarget, FileHistoryItem, DeliveryOutcome } from "../../lib/types";
import { buttonGhost, buttonSecondary, eyebrow, panel } from "../../lib/ui";
import { Icon } from "../../components/Icon";
import { useTranslation } from "react-i18next";

interface FileDetailPanelProps {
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
  /** Optional richer actions; older callers automatically keep the basic panel. */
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

function targetKey(item: FileHistoryItem, target: DesktopFileTarget): string {
  return `${item.transfer_id}:${target.peer_id}`;
}

/** File-transfer detail panel of the unified content page. */
export function FileDetailPanel({
  item,
  cancelling,
  cancellingTarget,
  pinning,
  deleting,
  onClose,
  onCancel,
  onCancelTarget,
  onTogglePin,
  onDelete,
  onCopyPath,
  onOpenFile,
  onRevealFile,
  onRetryTarget,
  retryingTarget,
  openingFile = false,
  revealingFile = false,
  preview,
  previewLoading = false,
}: FileDetailPanelProps) {
  const { t } = useTranslation();
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    setPreviewFailed(false);
  }, [preview]);

  const incoming = item.direction === "in";
  const outcome = fileOutcome(item);
  const meta = outcomeMeta(outcome);
  const receiving = outcome === "receiving";
  const awaitingConfirmation =
    !incoming &&
    outcome === "sending" &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes;
  const inProgress = outcome === "pending" || outcome === "sending" || receiving;
  const active = outcome === "sending" || receiving;
  const progressPercent = item.size_bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((item.bytes_done / item.size_bytes) * 100)))
    : 0;
  const determinateProgress =
    inProgress && item.size_bytes > 0 && (item.bytes_done > 0 || awaitingConfirmation);
  const failed = outcome === "failed";
  const rejected = outcome === "rejected" || outcome === "declined";
  const cancelled = outcome === "cancelled";
  // The item-level outcome can outrank the most recently updated copy (for
  // example one recipient declined while another was cancelled). Look up the
  // reason for that aggregate outcome instead of showing the sender row's raw
  // error from an unrelated recipient.
  const outcomeReason = fileOutcomeReason(item);
  const localizedOutcomeReason = fileFailureReasonText(outcomeReason);
  const cancelLabel = incoming
    ? t("pages-file-history-page:decline-transfer")
    : t("pages-file-history-page:cancel-transfer");
  const cancelBusyLabel = incoming
    ? t("pages-file-history-page:declining")
    : t("pages-file-history-page:canceling");
  const targets = item.targets ?? [];
  const deliveredTargets = targets.filter((target) => target.state === "delivered").length;
  const showSavedPath =
    incoming && item.receive_state === "received" && Boolean(item.local_path?.trim());
  const showPreview = Boolean(preview) && !previewFailed;

  return (
    <aside className={cn(panel, "overflow-hidden")} data-testid="file-detail" aria-label={t("pages-file-history-page:file-detail")}>
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-[12px]",
              incoming ? "bg-info-soft text-info" : "bg-vermilion-soft text-vermilion-dark",
            )}
          >
            <Icon name={incoming ? "download" : "upload"} size={18} />
          </span>
          <div className="min-w-0">
            <p className={eyebrow}>{t("pages-file-history-page:file-details")}</p>
            <h2 className="mt-1 break-all font-display text-[19px] font-semibold tracking-[-0.025em] text-ink">
              {item.name || t("pages-file-history-page:unnamed-file")}
            </h2>
          </div>
        </div>
        <button
          type="button"
          aria-label={t("pages-history-page:close-details")}
          title={t("pages-history-page:close-details")}
          onClick={onClose}
          className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-paper-raised text-muted transition hover:bg-paper hover:text-ink"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
              incoming ? "bg-info-soft text-info" : "bg-vermilion-soft text-vermilion-dark",
            )}
          >
            <Icon name={incoming ? "download" : "upload"} size={11} />
            {incoming ? t("pages-file-history-page:received") : t("pages-file-history-page:sent")}
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold",
              meta.className,
            )}
          >
            <span className={cn("size-1.5 rounded-full bg-current", active && "animate-pulse-dot")} />
            {awaitingConfirmation ? t("pages-file-history-page:waiting-for-confirmation") : meta.label}
          </span>
          {item.pinned && (
            <span className="inline-flex items-center gap-1 rounded-full bg-gold-soft px-2.5 py-1 text-[11px] font-semibold text-gold">
              <Icon name="pinFilled" size={10} /> {t("common:pinned")}</span>
          )}
        </div>

        {awaitingConfirmation && (
          <p className="mt-3 text-[11px] leading-relaxed text-muted">
            {t("pages-file-history-page:the-file-has-been-uploaded-and-is-waiting-for-the-other-device-t")}
          </p>
        )}

        {showPreview ? (
          <figure className="mt-4" data-testid="file-detail-preview">
            <img
              src={preview ?? undefined}
              alt={t("pages-file-history-page:file-preview")}
              className="max-h-[320px] w-full rounded-[16px] border border-line/70 bg-paper object-contain"
              onError={() => setPreviewFailed(true)}
            />
          </figure>
        ) : previewLoading ? (
          <div className="mt-4 h-32 animate-pulse rounded-[16px] bg-paper-deep" aria-hidden="true" />
        ) : null}

        {incoming && inProgress && (
          <div className="mt-4">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-paper-deep"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={determinateProgress ? progressPercent : undefined}
              aria-label={t("pages-file-history-page:file-transfer-progress")}
            >
              {determinateProgress ? (
                <span
                  className="block h-full rounded-full bg-vermilion"
                  style={{ width: `${Math.max(2, progressPercent)}%` }}
                />
              ) : (
                <span
                  className={cn(
                    "block h-full rounded-full",
                    active
                      ? "w-1/2 animate-pulse bg-vermilion"
                      : "w-1/4 bg-gold",
                  )}
                />
              )}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              {meta.hint}
              {item.bytes_done > 0 && item.bytes_done < item.size_bytes && (
                <span className="ml-1.5 tabular-nums">
                  {t("pages-file-history-page:transferred")}{" "}{formatBytes(item.bytes_done)} / {formatBytes(item.size_bytes)}
                </span>
              )}
            </p>
            <button
              type="button"
              className={cn(buttonSecondary, "mt-2.5")}
              disabled={cancelling}
              onClick={() => onCancel(item)}
              aria-label={t(
                incoming
                  ? "pages-file-history-page:decline-transfer-2"
                  : "pages-file-history-page:cancel-transfer-2",
                { 0: item.name || t("pages-file-history-page:unnamed-file") },
              )}
            >
              <Icon name="close" size={12} />
              {cancelling ? cancelBusyLabel : cancelLabel}
            </button>
          </div>
        )}

        {failed && (
          <div
            className="mt-4 flex items-start gap-2 rounded-[16px] border border-danger/15 bg-danger-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-danger"
            role="note"
          >
            <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
            <span className="break-words">
              <strong className="mr-1 font-semibold">{t("pages-file-history-page:failure-reason")}</strong>
              {localizedOutcomeReason || outcomeReason || t("pages-file-history-page:the-other-device-didnt-give-a-specific-reason")}
            </span>
          </div>
        )}

        {rejected && (
          <div
            className="mt-4 flex items-start gap-2 rounded-[16px] border border-danger/15 bg-danger-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-danger"
            role="note"
          >
            <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
            <span className="break-words">
              <strong className="mr-1 font-semibold">{outcomeMeta(outcome).label}</strong>
              {rejectionReasonText(outcomeReason) || outcomeReason || t("pages-file-history-page:the-recipient-didnt-give-a-specific-reason")}
            </span>
          </div>
        )}

        {cancelled && cancellationReasonText(outcomeReason) && (
          <p className="mt-3 text-[11.5px] leading-relaxed text-muted">
            {t("pages-file-history-page:cancellation-reason")}
            {cancellationReasonText(outcomeReason)}
          </p>
        )}

        {!incoming && targets.length > 0 && (
          <section className="mt-4" aria-label={t("pages-file-history-page:per-recipient-status")}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className={eyebrow}>{t("pages-file-history-page:per-recipient-status")}</p>
              <span className="text-[11px] tabular-nums text-faint">
                {t("pages-file-history-page:delivered-of-recipients", {
                  0: deliveredTargets,
                  1: targets.length,
                })}
              </span>
            </div>
            <ul
              className="overflow-hidden rounded-[16px] border border-line/70"
              aria-label={t("pages-file-history-page:per-recipient-status")}
            >
              <li className="grid grid-cols-[minmax(0,1fr)_6.5rem_4.5rem] gap-2 bg-paper-deep px-3 py-1.5 text-[11px] font-semibold text-muted">
                <span>{t("pages-file-history-page:recipient")}</span>
                <span>{t("pages-file-history-page:delivery-status")}</span>
                <span />
              </li>
              {targets.map((target) => {
                const key = targetKey(item, target);
                const cancellable = target.state === "pending" || target.state === "sending";
                const retrying = retryingTarget === key;
                const reason = fileFailureReasonText(target.reason);
                const targetBytes = target.bytes_done ?? 0;
                const targetProgress = target.state === "sending" && item.size_bytes > 0 && targetBytes > 0;
                const targetPercent = item.size_bytes > 0
                  ? Math.max(0, Math.min(100, Math.floor((targetBytes / item.size_bytes) * 100)))
                  : 0;
                return (
                  <li
                    key={target.peer_id}
                    data-testid={`file-detail-target-${target.peer_id}`}
                    className="grid grid-cols-[minmax(0,1fr)_6.5rem_4.5rem] items-center gap-2 border-t border-line/60 px-3 py-2 text-[11.5px]"
                  >
                    <span className="min-w-0">
                      <span className="block truncate" title={target.peer_name || target.peer_id}>
                        {target.peer_name || target.peer_id.slice(0, 8)}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-faint">
                        {(target.retry_count ?? 0) > 0 &&
                          t("pages-file-history-page:retries-count", {
                            count: target.retry_count ?? 0,
                            0: target.retry_count ?? 0,
                          })}
                        {target.updated_at_ms > 0 && (
                          <span className="ml-1" title={formatDateTime(target.updated_at_ms)}>
                            · {formatRelativeTime(target.updated_at_ms)}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="min-w-0 text-ink-soft">
                      <span className="block">{outcomeMeta(target.state as DeliveryOutcome).label}</span>
                      {reason && (
                        <span className="mt-0.5 block break-words text-[11px] leading-snug text-faint">
                          {reason}
                        </span>
                      )}
                    </span>
                    <span className="flex justify-end">
                      {cancellable ? (
                        <button
                          type="button"
                          className="text-[11px] font-medium text-danger hover:underline disabled:opacity-50"
                          disabled={cancellingTarget === key}
                          onClick={() => onCancelTarget(item, target)}
                          aria-label={t("pages-file-history-page:cancel-this-recipient", { 0: target.peer_name || target.peer_id.slice(0, 8) })}
                        >
                          {cancellingTarget === key
                            ? t("pages-file-history-page:canceling")
                            : t("common:cancel")}
                        </button>
                      ) : target.state === "failed" && onRetryTarget ? (
                        <button
                          type="button"
                          className="text-[11px] font-medium text-moss hover:underline disabled:opacity-50"
                          disabled={retrying}
                          onClick={() => onRetryTarget(item, target)}
                          aria-label={t("pages-file-history-page:retry-recipient", {
                            0: target.peer_name || target.peer_id.slice(0, 8),
                          })}
                        >
                          {retrying
                            ? t("pages-file-history-page:retrying-recipient")
                            : t("common:retry")}
                        </button>
                      ) : null}
                    </span>
                    {targetProgress && (
                      <span className="col-span-3 flex items-center gap-2">
                        <span
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={targetPercent}
                          aria-label={t("pages-file-history-page:file-transfer-progress")}
                          className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-paper-deep"
                        >
                          <span
                            className="block h-full rounded-full bg-vermilion"
                            style={{ width: `${Math.max(2, targetPercent)}%` }}
                          />
                        </span>
                        <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-faint">
                          {targetPercent}%
                        </span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {showSavedPath && (
          <section className="mt-4 rounded-[16px] border border-line/70 bg-paper px-3 py-2.5" data-testid="file-detail-saved-path">
            <div className="flex items-start gap-2">
              <Icon name="folder" size={14} className="mt-0.5 shrink-0 text-pine-700" />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-faint">{t("pages-file-history-page:saved-to")}</p>
                <p className="mt-0.5 break-all font-mono text-[11px] leading-relaxed text-ink-soft">
                  {item.local_path}
                </p>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {onCopyPath && (
                <button
                  type="button"
                  className={buttonSecondary}
                  onClick={() => onCopyPath(item)}
                >
                  <Icon name="copy" size={12} />
                  {t("pages-file-history-page:copy-path")}
                </button>
              )}
              {onOpenFile && (
                <button
                  type="button"
                  className={buttonSecondary}
                  disabled={openingFile}
                  onClick={() => onOpenFile(item)}
                >
                  <Icon name="file" size={12} />
                  {openingFile
                    ? t("pages-file-history-page:opening")
                    : t("pages-file-history-page:open-file")}
                </button>
              )}
              {onRevealFile && (
                <button
                  type="button"
                  className={buttonSecondary}
                  disabled={revealingFile}
                  onClick={() => onRevealFile(item)}
                >
                  <Icon name="folder" size={12} />
                  {revealingFile
                    ? t("pages-file-history-page:showing-in-folder")
                    : t("pages-file-history-page:show-in-folder")}
                </button>
              )}
            </div>
          </section>
        )}

        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-b border-line/70 pb-4 text-[11.5px]">
          <div>
            <dt className="text-[11px] text-faint">{t("pages-file-history-page:direction")}</dt>
            <dd className="mt-0.5 text-ink-soft">
              {incoming
                ? t("common:from", { 0: item.sender_name || t("common:unknown-device") })
                : t("pages-file-history-page:sent-to-other-devices")}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-faint">{t("common:size")}</dt>
            <dd className="mt-0.5 text-ink-soft">{formatBytes(item.size_bytes)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-faint">{t("pages-file-history-page:file-type")}</dt>
            <dd className="mt-0.5 break-all text-ink-soft">{item.mime || "—"}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-faint">{t("pages-file-history-page:last-updated")}</dt>
            <dd className="mt-0.5 text-ink-soft" title={formatDateTime(item.updated_at_ms)}>
              {formatRelativeTime(item.updated_at_ms)}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="text-[11px] text-faint">{t("pages-file-history-page:created-at")}</dt>
            <dd className="mt-0.5 text-ink-soft">{formatDateTime(item.created_at_ms)}</dd>
          </div>
        </dl>

        {(item.origin_id || item.group_id || item.delivery_peers || (item.transfer_ids?.length ?? 0) > 1) && (
          <details className="mt-3 text-[11px] text-faint" data-testid="file-detail-technical">
            <summary className="cursor-pointer select-none py-1 font-medium text-muted">
              {t("pages-file-history-page:technical-details")}
            </summary>
            <dl className="mt-1.5 space-y-1.5 rounded-[16px] border border-line/60 bg-paper px-3 py-2 font-mono">
              <div>
                <dt className="text-faint">{t("pages-file-history-page:record-id")}</dt>
                <dd className="break-all text-ink-soft">{item.transfer_id}</dd>
              </div>
              {(item.transfer_ids?.length ?? 0) > 1 && (
                <div>
                  <dt className="text-faint">{t("pages-file-history-page:record-copies")}</dt>
                  <dd className="break-all text-ink-soft">{item.transfer_ids?.join(" · ")}</dd>
                </div>
              )}
              {item.origin_id && (
                <div>
                  <dt className="text-faint">{t("pages-file-history-page:origin-id")}</dt>
                  <dd className="break-all text-ink-soft">{item.origin_id}</dd>
                </div>
              )}
              {item.group_id && (
                <div>
                  <dt className="text-faint">{t("pages-file-history-page:group-id")}</dt>
                  <dd className="break-all text-ink-soft">{item.group_id}</dd>
                </div>
              )}
            </dl>
          </details>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonSecondary}
            disabled={pinning || deleting}
            aria-label={`${item.pinned ? t("common:unpin") : t("common:pin")} ${item.name || t("pages-file-history-page:unnamed-file")}`}
            onClick={() => onTogglePin(item)}
          >
            <Icon name={item.pinned ? "pinFilled" : "pin"} size={13} className={item.pinned ? "text-gold" : ""} />
            {item.pinned ? t("common:unpin") : t("common:pin")}
          </button>
          {!inProgress && (
            <button
              type="button"
              className={cn(buttonGhost, "text-danger hover:bg-danger-soft hover:text-danger")}
              disabled={pinning || deleting}
              aria-label={t("pages-file-history-page:delete-record-2", { 0: item.name || t("pages-file-history-page:unnamed-file") })}
              onClick={() => onDelete(item)}
            >
              <Icon name="trash" size={14} />
              {deleting ? t("pages-file-history-page:deleting") : t("pages-file-history-page:delete-record")}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
