import { useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { formatHtmlSource } from "../../lib/html";
import { rejectionReasonText } from "../../lib/content";
import {
  formatDateTime,
  formatRelativeTime,
  kindLabel,
  shortDeviceId,
} from "../../lib/format";
import type { DesktopDelivery, DeliveryOutcome, HistoryDetail, HistoryEvent } from "../../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary, eyebrow, panel } from "../../lib/ui";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Icon, type IconName } from "../../components/Icon";
import { t } from "../../i18n";
import { useTranslation } from "react-i18next";

const CLIP_KIND_ICON: Record<number, IconName> = {
  0: "copy",
  1: "globe",
  2: "palette",
  3: "file",
  4: "folder",
};

function clipKindTone(kind: number): string {
  switch (kind) {
    case 1: return "bg-gold-soft text-gold";
    case 2: return "bg-info-soft text-info";
    case 3: return "bg-moss-soft text-moss";
    case 4: return "bg-paper-deep text-ink-soft";
    default: return "bg-vermilion-soft text-vermilion-dark";
  }
}

function deliveryStateLabel(state: DeliveryOutcome): string {
  switch (state) {
    case "pending": return t("pages-history-page:outcome-pending");
    case "sending": return t("pages-history-page:outcome-sending");
    case "delivered": return t("pages-history-page:outcome-delivered");
    case "rejected": return t("pages-history-page:outcome-rejected");
    case "declined": return t("pages-history-page:outcome-declined");
    case "cancelled": return t("pages-history-page:outcome-cancelled");
    case "failed": return t("pages-history-page:outcome-failed");
    case "skipped": return t("pages-history-page:outcome-skipped");
    case "expired": return t("pages-history-page:outcome-expired");
    case "partial_expired": return t("pages-history-page:partially-expired");
    default: return t("pages-history-page:unknown");
  }
}

function deliveryStateTone(state: DeliveryOutcome): string {
  switch (state) {
    case "delivered":
      return "bg-moss-soft text-moss";
    case "pending":
    case "sending":
      return "bg-gold-soft text-gold";
    case "declined":
    case "rejected":
    case "cancelled":
    case "skipped":
      return "bg-paper-deep text-muted";
    default:
      return "bg-danger-soft text-danger";
  }
}

function sensitiveStoredDelivery(delivery: DesktopDelivery): boolean {
  return delivery.state === "delivered" && Object.values(delivery.copies ?? {}).some(
    (copy) => copy.reason?.toLowerCase().includes("sensitive") ?? false,
  );
}

function deliveryRouteLabel(delivery: DesktopDelivery): string | null {
  if (delivery.last_route_transport === "lan") return t("pages-history-page:last-delivery-route-direct-lan");
  if (delivery.last_route_transport === "server") return t("pages-history-page:last-delivery-route-via-server");
  if (delivery.route_state === "discovered") return t("pages-history-page:found-on-lan-not-connected-yet");
  if (delivery.route_state !== "connected") return null;
  if (delivery.route_transport === "lan") return t("pages-history-page:available-route-lan-direct");
  if (delivery.route_transport === "server") return t("pages-history-page:available-route-reachable-via-server");
  return null;
}

function decodeBase64Text(value: string): string {
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

/**
 * Wraps untrusted clipboard HTML for the sandboxed preview iframe below.
 * clipboard-derived markup must never reach a privileged JS context, because
 * the Wails binding surface exposes the whole app API to whatever runs inside
 * the webview.
 * Asserted by ClipDetailPanel.test.tsx.
 */
function htmlPreviewDocument(html: string): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">${html}`;
}

interface ClipDetailPanelProps {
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

/** Clipboard detail panel of the unified content page (image/HTML/file-list previews, delivery ledger, actions). */
export function ClipDetailPanel({
  detail,
  detailLoading,
  deliveries,
  busy,
  localDeviceId,
  originLabels,
  onClose,
  onApply,
  onShare,
  onTogglePin,
  onDelete,
  onRetryDelivery,
  onFilterRecipient,
}: ClipDetailPanelProps) {
  const { t: tr } = useTranslation();
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const htmlContent = detail && detail.kind === 1 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";
  const htmlSource = useMemo(() => formatHtmlSource(htmlContent), [htmlContent]);
  const rtfContent = detail && detail.kind === 2 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";
  const canShare = Boolean(
    detail &&
    onShare &&
    detail.apply_state !== 2 &&
    (detail.sensitive || (localDeviceId && detail.origin === localDeviceId)),
  );
  const sourceDisplay = (origin: string): string => {
    if (!origin) return "—";
    const name = origin === localDeviceId ? tr("common:this-device") : originLabels?.[origin];
    return name ? `${name} · ${shortDeviceId(origin)}` : shortDeviceId(origin);
  };

  async function deleteConfirmed() {
    if (!pendingDeleteId || deleting) return;
    setDeleting(true);
    try {
      await onDelete(pendingDeleteId);
    } finally {
      setDeleting(false);
      setPendingDeleteId(null);
    }
  }

  return (
    <aside className={cn(panel, "overflow-hidden")} data-testid="clip-detail">
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-[12px]",
              detail ? clipKindTone(detail.kind) : "bg-vermilion-soft text-vermilion-dark",
            )}
          >
            <Icon name={detail ? CLIP_KIND_ICON[detail.kind] ?? "copy" : "copy"} size={18} />
          </span>
          <div className="min-w-0">
            <p className={eyebrow}>{tr("pages-history-page:detail-details")}</p>
            <h2 className="mt-1 break-all font-display text-[19px] font-semibold tracking-[-0.025em] text-ink">
              {detail ? kindLabel(detail.kind) : tr("pages-history-page:this-item")}
            </h2>
          </div>
        </div>
        <button
          type="button"
          aria-label={tr("pages-history-page:close-details")}
          title={tr("pages-history-page:close-details")}
          onClick={onClose}
          className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-paper-raised text-muted transition hover:bg-paper hover:text-ink"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {detailLoading && !detail ? (
        <div className="space-y-3 p-5">
          <div className="h-28 animate-pulse rounded-[16px] bg-paper-deep" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-paper-deep" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-paper-deep" />
        </div>
      ) : detail ? (
        <div className="p-5">
          {detail.pinned && (
            <div className="flex justify-end">
              <span className="inline-flex items-center gap-1 rounded-full bg-gold-soft px-2.5 py-1 text-[11px] font-medium text-gold">
                <Icon name="pinFilled" size={11} /> {tr("common:pinned")}</span>
            </div>
          )}
          {(detail.sensitive || detail.degraded_from) && (
            <div className="mt-3 space-y-2">
              {detail.sensitive && (
                <p className="flex items-start gap-1.5 rounded-[16px] border border-danger/15 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger">
                  <Icon name="shield" size={13} className="mt-0.5 shrink-0" />
                  {detail.apply_state === 2
                    ? tr("pages-history-page:sensitive-content-received-and-saved-in-this-devices-history-but")
                    : tr("pages-history-page:sensitive-content-saved-on-this-device-only-by-default-and-not-w")}
                </p>
              )}
              {detail.degraded_from ? (
                <p className="rounded-[16px] border border-gold/20 bg-gold-soft px-3 py-2 text-[11.5px] leading-relaxed text-gold">
                  {tr("pages-history-page:format-converted-original-format-was")}{" "}{kindLabel(detail.degraded_from)}{tr("pages-history-page:saved-in-a-compatible-format")}</p>
              ) : null}
            </div>
          )}
          {detail.kind === 3 && detail.content_base64 ? (
            <img
              src={`data:image/png;base64,${detail.content_base64}`}
              alt={tr("pages-history-page:clipboard-image-preview")}
              className="mt-4 max-h-[320px] w-full rounded-[16px] border border-line/70 bg-paper object-contain"
            />
          ) : detail.kind === 1 && detail.content_base64 ? (
            <>
              {/* I8: sandbox="" (no scripts, no same-origin, no top navigation, no
                  form submission) plus the CSP injected by htmlPreviewDocument is the
                  only thing keeping hostile clipboard HTML away from the bound Wails
                  API. Never add allow-scripts or allow-same-origin here, and never
                  render clipboard HTML outside this iframe. */}
              <iframe
                title={tr("pages-history-page:web-content-preview")}
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={htmlPreviewDocument(htmlContent)}
                scrolling="auto"
                className="mt-4 block h-[320px] max-h-[320px] w-full overflow-y-auto rounded-[16px] border border-line/70 bg-white"
              />
              <details className="mt-2 text-[11.5px] text-muted">
                <summary className="cursor-pointer">{tr("pages-history-page:view-page-source")}</summary>
                <pre className="mt-2 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line/70 bg-paper p-3 font-mono text-[11px]">
                  {htmlSource}
                </pre>
              </details>
            </>
          ) : detail.kind === 4 && detail.files?.length ? (
            <ul className="mt-4 space-y-1.5 rounded-[16px] border border-line/70 bg-paper p-3" aria-label={tr("common:file-list")}>
              {detail.files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="min-w-0 truncate text-ink-soft">{file.name}</span>
                  <span className="shrink-0 text-[11px] text-faint">
                    {file.size} {tr("pages-history-page:bytes-2")}{" "}{file.available ? tr("pages-history-page:downloaded-you-can-put-it-back-on-the-clipboard") : tr("pages-history-page:file-not-downloaded-yet")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <pre className="mt-4 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-[16px] border border-line/70 bg-paper p-4 font-sans text-[13.5px] leading-[1.8] text-ink-soft">
              {detail.kind === 2 && rtfContent
                ? rtfContent
                : detail.text || detail.preview ||
                  tr("pages-history-page:content-no-text-preview", { 0: kindLabel(detail.kind) })}
            </pre>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-[16px] border border-line/70 bg-paper px-4 py-3.5 text-[11.5px]">
            <div>
              <dt className="text-[11px] text-faint">{tr("pages-history-page:captured")}</dt>
              <dd className="mt-0.5 text-ink-soft">{formatDateTime(detail.received_at_ms)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-faint">{tr("common:size")}</dt>
              <dd className="mt-0.5 text-ink-soft">{detail.size_bytes} {tr("pages-history-page:bytes")}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-faint">{tr("pages-history-page:source")}</dt>
              <dd className="mt-0.5 text-ink-soft" title={detail.origin}>
                {sourceDisplay(detail.origin)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-faint">{tr("common:recently-captured")}</dt>
              <dd className="mt-0.5 text-ink-soft">{formatRelativeTime(detail.received_at_ms)}</dd>
            </div>
          </dl>
          {deliveries.length > 0 && (
            <div className="mt-4 rounded-[16px] border border-line/70 bg-paper p-3">
              <p className="text-[11px] font-semibold tracking-[0.18em] text-faint">{tr("pages-history-page:deliveries-delivery-status")}</p>
              <ul className="mt-2 space-y-2">
                {deliveries.map((delivery) => (
                  <li key={delivery.peer_id} className="flex items-start justify-between gap-3 text-[11.5px]">
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="max-w-full truncate text-left text-ink-soft underline decoration-dotted underline-offset-2 hover:text-moss"
                        title={tr("pages-history-page:show-only-clipboard-history-sent-to-this-device")}
                        onClick={() => onFilterRecipient(delivery.peer_id, delivery.peer_name || shortDeviceId(delivery.peer_id))}
                      >
                        {delivery.peer_name || shortDeviceId(delivery.peer_id)}
                      </button>
                      {(sensitiveStoredDelivery(delivery) || delivery.reason || delivery.last_error) && (
                        <p className="mt-0.5 break-words text-[11px] text-faint">
                          {sensitiveStoredDelivery(delivery)
                            ? tr("pages-history-page:sensitive-content-delivered-waiting-for-the-other-device-to-put")
                            : rejectionReasonText(delivery.reason) || rejectionReasonText(delivery.last_error) ||
                              delivery.reason || delivery.last_error}
                        </p>
                      )}
                      {(delivery.retry_count ?? 0) > 0 && (
                        <p className="mt-0.5 text-[11px] text-faint">{tr("pages-history-page:attempts")}{" "}{delivery.retry_count} {tr("pages-history-page:attempt-suffix")}</p>
                      )}
                      {deliveryRouteLabel(delivery) && (
                        <p className="mt-0.5 text-[11px] text-faint">{deliveryRouteLabel(delivery)}</p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium", deliveryStateTone(delivery.state))}>
                        {deliveryStateLabel(delivery.state)}
                      </span>
                      {delivery.state === "delivered" && delivery.updated_at_ms > 0 && (
                        <p className="mt-0.5 text-[11px] text-faint">{formatDateTime(delivery.updated_at_ms)}</p>
                      )}
                      {delivery.state !== "delivered" &&
                        delivery.state !== "skipped" && delivery.state !== "rejected" &&
                        delivery.state !== "declined" && delivery.state !== "cancelled" && (
                        <button
                          type="button"
                          className="mt-1 block text-[11px] font-medium text-moss underline decoration-dotted underline-offset-2 disabled:opacity-50"
                          disabled={busy === `retry:${detail.id}:${delivery.peer_id}`}
                          onClick={() => onRetryDelivery(detail.id, delivery.peer_id)}
                        >
                          {busy === `retry:${detail.id}:${delivery.peer_id}` ? tr("pages-history-page:retrying") : tr("common:retry")}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {detail.apply_state === 1 && detail.applied_at_ms > 0 && (
            <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-moss">
              <Icon name="check" size={12} />
              {formatDateTime(detail.applied_at_ms)} {tr("pages-history-page:put-back-on-system-clipboard")}</p>
          )}
          <div
            className={cn(
              "mt-5 gap-2 border-t border-line/70 pt-4",
              canShare
                ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                : "flex flex-wrap",
            )}
          >
            <button
              type="button"
              className={cn(buttonPrimary, "col-span-full flex-1 whitespace-nowrap")}
              disabled={busy === `apply:${detail.id}`}
              onClick={() => onApply(detail.id)}
            >
              <Icon
                name={busy === `apply:${detail.id}` ? "spinner" : "copy"}
                size={15}
                className={busy === `apply:${detail.id}` ? "animate-spin" : ""}
              />
              {tr("pages-history-page:put-back-in-clipboard")}</button>
            {canShare && (
              <button
                type="button"
                className={cn(buttonSecondary, "whitespace-nowrap")}
                disabled={busy === `share:${detail.id}`}
                onClick={() => onShare?.(detail.id)}
              >
                <Icon name="upload" size={14} />
                {busy === `share:${detail.id}`
                  ? tr("pages-history-page:sending")
                  : detail.sensitive
                    ? tr("pages-history-page:confirm-sending")
                    : tr("pages-history-page:send-again")}
              </button>
            )}
            <button
              type="button"
              className={cn(buttonSecondary, "whitespace-nowrap")}
              disabled={busy === `pin:${detail.id}`}
              onClick={() => onTogglePin(detail)}
            >
              <Icon name={detail.pinned ? "pinFilled" : "pin"} size={14} className={detail.pinned ? "text-gold" : ""} />
              {detail.pinned ? tr("common:unpin") : tr("common:pin")}
            </button>
            <button
              type="button"
              aria-label={tr("pages-history-page:delete-this-record")}
              title={tr("pages-history-page:delete-this-record")}
              className={cn(buttonGhost, "shrink-0 text-danger hover:bg-danger-soft hover:text-danger")}
              disabled={busy === `delete:${detail.id}`}
              onClick={() => setPendingDeleteId(detail.id)}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-faint">
            {tr("pages-history-page:put-back-only-writes-to-the-system-clipboard-it-doesnt-paste-int")}</p>
        </div>
      ) : (
        <div className="px-6 py-10 text-center text-[12.5px] text-muted">
          {tr("pages-history-page:this-record-cant-be-read-right-now")}
        </div>
      )}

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
    </aside>
  );
}
