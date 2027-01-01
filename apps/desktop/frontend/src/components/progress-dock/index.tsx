import { useState } from "react";
import { useTranslation } from "react-i18next";
import { desktop, errorText } from "@/lib/bridge";
import { fileOutcome, outcomeMeta } from "@/lib/content";
import { formatBytes, shortDeviceId } from "@/lib/format";
import type { DesktopFileTarget, FileHistoryItem, ToastTone } from "@/lib/types";
import { DirectionTag } from "@/components/direction-tag";
import { Icon } from "@/components/icon";

function awaitingConfirmation(item: FileHistoryItem): boolean {
  return (
    item.direction === "out" &&
    item.delivery_state === "sending" &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes
  );
}

function DockItem({
  item,
  busy,
  onCancel,
  target,
  onCancelTarget,
}: {
  item: FileHistoryItem;
  busy: boolean;
  onCancel: (item: FileHistoryItem) => void;
  target?: DesktopFileTarget;
  onCancelTarget?: (item: FileHistoryItem, target: DesktopFileTarget) => void;
}) {
  const { t } = useTranslation();
  const incoming = item.direction === "in";
  const outcome = fileOutcome(item);
  const meta = outcomeMeta(outcome);
  const awaited = awaitingConfirmation(item);
  const percent =
    item.size_bytes > 0
      ? Math.max(0, Math.min(100, Math.floor((item.bytes_done / item.size_bytes) * 100)))
      : 0;
  const targets = item.targets ?? [];
  const recipient = incoming
    ? item.sender_name || t("common:unknown-device")
    : targets.length > 0
      ? targets
          .map((target) => target.peer_name || shortDeviceId(target.peer_id))
          .join("、")
      : t("pages-content-page:task-all-devices");
  const peerLabel = incoming
    ? t("common:from", { 0: recipient })
    : t("pages-content-page:task-to-device", { 0: recipient });
  const stateLabel = awaited
    ? t("pages-file-history-page:waiting-for-confirmation")
    : meta.label;
  return (
    <li className="py-3">
      <div className="flex items-start gap-2">
        <DirectionTag direction={incoming ? "received" : "sent"} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-body font-semibold leading-relaxed text-ink-soft">
            {item.name || t("pages-file-history-page:unnamed-file")}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
            <span className="min-w-0 truncate">{peerLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{stateLabel}</span>
          </p>
        </div>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper-deep">
        <div
          className="h-full rounded-full bg-vermilion transition-[width]"
          style={{ width: `${Math.max(percent > 0 ? 2 : 0, percent)}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3 text-caption text-faint">
        <span>
          {formatBytes(item.bytes_done)} / {formatBytes(item.size_bytes)} · {percent}%
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => (target && onCancelTarget ? onCancelTarget(item, target) : onCancel(item))}
          className="shrink-0 rounded-lg px-2 py-0.5 text-caption font-semibold text-muted transition hover:bg-paper-deep hover:text-ink disabled:opacity-50"
        >
          {incoming
            ? t("pages-file-history-page:decline-transfer")
            : t("pages-file-history-page:cancel-transfer")}
        </button>
      </div>
      {!incoming && targets.length > 1 ? (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {targets.map((target) => (
            <li
              key={target.peer_id}
              className="rounded-full bg-paper-deep px-2 py-0.5 text-caption text-muted"
            >
              {target.peer_name || shortDeviceId(target.peer_id)} ·{" "}
              {outcomeMeta(target.state).label}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Global bottom-right transfer progress. It stays above every page, can be
 * collapsed to a pill, and scrolls vertically when several transfers run.
 */
export function ProgressDock({
  items,
  onToast,
}: {
  items: FileHistoryItem[];
  onToast?: (message: string, tone?: ToastTone) => void;
}) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const rows: Array<{
    key: string;
    item: FileHistoryItem;
    target?: DesktopFileTarget;
  }> = items.flatMap((item) => {
    if (item.direction !== "out" || !item.targets?.length) {
      return [{ key: item.transfer_id, item }];
    }
    return item.targets
      .filter((target) => target.state === "pending" || target.state === "sending")
      .map((target) => ({
        key: `${item.transfer_id}:${target.peer_id}`,
        target,
        item: {
          ...item,
          transfer_id: target.transfer_ids?.[0] ?? item.transfer_id,
          transfer_ids: target.transfer_ids?.length
            ? target.transfer_ids
            : item.transfer_ids ?? [item.transfer_id],
          delivery_state: target.state,
          delivery_reason: target.reason,
          bytes_done: target.bytes_done ?? 0,
          targets: [target],
        },
      }));
  });

  if (rows.length === 0) return null;

  async function cancelItem(item: FileHistoryItem) {
    if (busy) return;
    setBusy(item.transfer_id);
    try {
      const ids = item.transfer_ids?.length ? item.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const transferID of ids) {
        try {
          if (await desktop.cancelTransfer(transferID)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) {
        onToast?.(t("pages-content-page:transfer-canceled"), "success");
      }
    } catch (caught) {
      onToast?.(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function cancelTarget(rowKey: string, item: FileHistoryItem, target: DesktopFileTarget) {
    if (busy) return;
    setBusy(rowKey);
    try {
      const ids = target.transfer_ids?.length ? target.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const transferID of ids) {
        try {
          if (await desktop.cancelFileTarget(transferID, target.peer_id)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) {
        onToast?.(t("pages-content-page:transfer-canceled"), "success");
      }
    } catch (caught) {
      onToast?.(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        aria-label={t("pages-content-page:transfer-progress-expand")}
        title={t("pages-content-page:transfer-progress-expand")}
        className="fixed bottom-24 right-7 z-[60] inline-flex items-center gap-2 rounded-full border border-line bg-paper-raised px-4 py-2 text-caption font-semibold text-ink shadow-float transition hover:bg-paper"
      >
        <Icon name="upload" size={14} className="text-vermilion" />
        {t("pages-content-page:transfer-progress")}
        <span className="grid min-w-5 place-items-center rounded-full bg-vermilion-soft px-1.5 py-0.5 text-caption font-bold text-vermilion-dark">
          {rows.length}
        </span>
      </button>
    );
  }

  return (
    <aside
      aria-label={t("pages-content-page:transfer-progress")}
      className="fixed bottom-24 right-7 z-[60] w-[360px] max-w-[calc(100vw-2rem)]"
    >
      <section className="overflow-hidden rounded-[20px] border border-line bg-paper-raised shadow-float">
        <div className="flex items-center gap-2.5 border-b border-line/70 px-4 py-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-vermilion-soft text-vermilion-dark">
            <Icon name="upload" size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-body font-semibold text-ink">
              {t("pages-content-page:transfer-progress")}
            </p>
            <p className="mt-0.5 text-caption text-muted">
              {t("pages-content-page:transfer-progress-summary", { 0: rows.length })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label={t("pages-content-page:transfer-progress-collapse")}
            title={t("pages-content-page:transfer-progress-collapse")}
            className="grid size-7 shrink-0 place-items-center rounded-full text-faint transition hover:bg-paper-deep hover:text-ink"
          >
            <Icon name="chevronDown" size={14} />
          </button>
        </div>
        <div className="max-h-[min(50vh,420px)] overflow-y-auto px-4 py-1">
          <ul className="divide-y divide-line/70">
            {rows.map((row) => (
              <DockItem
                key={row.key}
                item={row.item}
                target={row.target}
                busy={busy === row.key}
                onCancel={(item) => void cancelItem(item)}
                onCancelTarget={(item, target) => void cancelTarget(row.key, item, target)}
              />
            ))}
          </ul>
        </div>
      </section>
    </aside>
  );
}
