import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { desktop, errorText } from "../../lib/bridge";
import { cn } from "../../lib/cn";
import { fileFailureReasonText, outcomeMeta } from "../../lib/content";
import { formatBytes, formatDateTime } from "../../lib/format";
import {
  buildClipboardTasks,
  buildFileTasks,
  DEFAULT_TASK_FILTERS,
  sortTasks,
  TASK_BUCKETS,
  TASK_CATEGORY_LABEL_KEYS,
  TASK_TYPE_ICONS,
  TASK_TYPE_TONES,
  type DesktopSyncTask,
  type TaskBucket,
} from "../../lib/tasks";
import type { DesktopDelivery, HistoryEvent } from "../../lib/types";
import { buttonGhost, eyebrow } from "../../lib/ui";
import { DirectionChip } from "../../components/DirectionChip";
import { ClampedTitle } from "../../components/ClampedTitle";
import { Icon } from "../../components/Icon";
import { ModalShell } from "../../components/ModalShell";

const BUCKET_LABEL_KEYS: Record<TaskBucket, string> = {
  active: "pages-content-page:task-filter-active",
  retrying: "pages-content-page:task-filter-retrying",
  completed: "pages-content-page:task-filter-completed",
  failed: "pages-content-page:task-filter-failed",
  cancelled: "pages-content-page:task-filter-cancelled",
};

/** The same semantic colors as the app's task state chips and delivery detail. */
function taskStateClass(state: DesktopSyncTask["state"]): string {
  switch (state) {
    case "delivered":
    case "received":
      return "bg-vermilion-soft text-vermilion";
    case "pending":
    case "sending":
    case "receiving":
    case "partial_delivered":
      return "bg-gold-soft text-gold";
    case "failed":
    case "rejected":
    case "declined":
    case "cancelled":
    case "expired":
    case "partial_expired":
      return "bg-danger-soft text-danger";
    default:
      return "bg-paper-deep text-muted";
  }
}

function taskReasonText(task: DesktopSyncTask, retryLimitLabel: string): string {
  if (task.reason === "retry_limit") return retryLimitLabel;
  return fileFailureReasonText(task.reason) || task.reason || "";
}

function TaskRow({ task, retryLimitLabel }: { task: DesktopSyncTask; retryLimitLabel: string }) {
  const { t } = useTranslation();
  const stateLabel = outcomeMeta(task.state).label;
  const reason = taskReasonText(task, retryLimitLabel);
  const peer = task.peerName || task.peerId || t("pages-content-page:task-all-devices");
  const peerLabel =
    task.direction === "in"
      ? t("common:from", { 0: peer })
      : t("pages-content-page:task-to-device", { 0: peer });
  const kind = t(TASK_CATEGORY_LABEL_KEYS[task.category]);
  const taskColor = task.category === "color" ? task.name.trim() : "";
  const percent =
    task.size && task.size > 0 && task.transferredBytes !== undefined
      ? Math.max(0, Math.min(100, Math.floor((task.transferredBytes / task.size) * 100)))
      : undefined;
  const showProgress = task.bucket === "active" && percent !== undefined;
  const retryText =
    task.bucket !== "completed" && task.retryCount > 0
      ? t("pages-content-page:task-retry-count", { 0: task.retryCount, 1: task.retryLimit })
      : "";
  const lastText = task.updatedAtMs > 0 ? formatDateTime(task.updatedAtMs) : "—";
  const nextText = task.nextAttemptAtMs ? formatDateTime(task.nextAttemptAtMs) : null;
  return (
    <li
      data-testid={`desktop-sync-task-${task.key}`}
      className="rounded-[16px] border border-line/70 bg-paper px-4 py-3"
    >
      <div className="flex items-center gap-3">
        <span
          className={cn(
            "grid size-10 shrink-0 place-items-center rounded-[11px]",
            taskColor
              ? "border border-line/70 bg-paper-raised p-[4px]"
              : TASK_TYPE_TONES[task.category],
          )}
        >
          {taskColor ? (
            <span
              className="block size-full rounded-[7px] border border-line"
              style={{backgroundColor: taskColor}}
            />
          ) : (
            <Icon name={TASK_TYPE_ICONS[task.category]} size={18} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <ClampedTitle
              className="min-w-0 flex-1"
              text={task.name || t("pages-content-page:untitled-task")}
              prefix={
                <DirectionChip
                  direction={task.direction === "in" ? "received" : "sent"}
                  size="sm"
                />
              }
              textClassName="text-body font-semibold leading-[21px] text-ink"
            />
            <span
              className={cn(
                "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-semibold",
                taskStateClass(task.state),
              )}
            >
              {stateLabel}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
            <span>{kind}</span>
            {task.size !== undefined && (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(task.size)}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{peerLabel}</span>
          </div>
          {reason && (
            <p className="mt-2 rounded-[10px] bg-danger-soft px-2.5 py-1.5 text-caption leading-relaxed text-danger">
              {reason}
            </p>
          )}
          {showProgress && (
            <>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-paper-deep">
                <div
                  className="h-full rounded-full bg-vermilion"
                  style={{ width: `${Math.max(2, percent ?? 0)}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-3 text-caption text-faint">
                <span>
                  {t("pages-content-page:task-progress", {
                    0: formatBytes(task.transferredBytes ?? 0),
                    1: formatBytes(task.size ?? 0),
                  })}
                </span>
                <span>{percent}%</span>
              </div>
            </>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-faint">
            <span>{t("pages-content-page:task-last-sent", { 0: lastText })}</span>
            {nextText && (
              <span>{t("pages-content-page:task-next-send", { 0: nextText })}</span>
            )}
          </div>
          {retryText ? <p className="mt-1 text-caption text-faint">{retryText}</p> : null}
        </div>
      </div>
    </li>
  );
}

/**
 * Desktop task manager opened from the content page. It mirrors the mobile
 * task page: per-recipient send tasks plus incoming file tasks, with the same
 * status buckets and the default active + retrying filter.
 */
export function TaskManagerDialog({
  open,
  onClose,
  retryLimit = 5,
}: {
  open: boolean;
  onClose: () => void;
  retryLimit?: number;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [tasks, setTasks] = useState<DesktopSyncTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<TaskBucket>>(
    () => new Set(DEFAULT_TASK_FILTERS),
  );
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const [fileResult, events] = await Promise.all([
        desktop.getFileHistory({
          query: "",
          direction: "all",
          status: "all",
          time_range: "all",
          limit: 200,
          offset: 0,
        }),
        desktop.getHistory({ query: "", limit: 200, pinned_only: false }),
      ]);
      const clipEvents: HistoryEvent[] = events.filter(
        (event) => event.sent_to_device || event.sent_by_user,
      );
      const deliveries = await Promise.all(
        clipEvents.map(async (event) => {
          try {
            const rows = await desktop.getEventDeliveries(event.id);
            return [event.id, rows] as const;
          } catch {
            return [event.id, [] as DesktopDelivery[]] as const;
          }
        }),
      );
      if (current !== sequence.current) return;
      const deliveriesByEvent = Object.fromEntries(deliveries) as Record<string, DesktopDelivery[]>;
      setTasks(
        sortTasks([
          ...buildFileTasks(fileResult.items, retryLimit),
          ...buildClipboardTasks(clipEvents, deliveriesByEvent, retryLimit),
        ]),
      );
      setError(null);
    } catch (caught) {
      if (current === sequence.current) setError(errorText(caught));
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [retryLimit]);

  useEffect(() => {
    if (!open) {
      // Clear the previous visit's status selection while the dialog is
      // closed, so the next opening starts at the default filter without a
      // one-frame flash of the old selection.
      setSelected(new Set(DEFAULT_TASK_FILTERS));
      return;
    }
    void load();
    const offTransfer = desktop.onTransferChanged(() => void load());
    const offHistory = desktop.onHistoryChanged(() => void load());
    return () => {
      sequence.current += 1;
      offTransfer();
      offHistory();
    };
  }, [open, load]);

  const counts = useMemo(() => {
    const next = Object.fromEntries(TASK_BUCKETS.map((bucket) => [bucket, 0])) as Record<TaskBucket, number>;
    for (const task of tasks) next[task.bucket] += 1;
    return next;
  }, [tasks]);
  const visible = tasks.filter((task) => selected.has(task.bucket));

  function toggle(bucket: TaskBucket) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(bucket)) next.delete(bucket);
      else next.add(bucket);
      return next;
    });
  }

  return (
    <ModalShell
      open={open}
      labelledBy={titleId}
      onDismiss={onClose}
      panelClassName="flex max-h-[86vh] w-full max-w-[760px] flex-col overflow-hidden p-0"
    >
      <div className="flex items-start justify-between gap-4 border-b border-line/70 px-6 py-5">
        <div className="min-w-0">
          <p className={eyebrow}>{t("pages-content-page:task-eyebrow")}</p>
          <h2 id={titleId} className="mt-1 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
            {t("pages-content-page:task-manager")}
          </h2>
          <p className="mt-1.5 text-caption leading-relaxed text-muted">
            {t("pages-content-page:task-description")}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("common:close")}
          title={t("common:close")}
          onClick={onClose}
          className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-paper-raised text-muted transition hover:bg-paper hover:text-ink"
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      <div className="border-b border-line/60 px-6 py-4">
        <p className="mb-2 text-caption font-semibold tracking-[0.12em] text-faint">
          {t("pages-content-page:task-status-filter")}
        </p>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("pages-content-page:task-status-filter")}>
          {TASK_BUCKETS.map((bucket) => {
            const active = selected.has(bucket);
            return (
              <button
                key={bucket}
                type="button"
                aria-pressed={active}
                onClick={() => toggle(bucket)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-caption font-semibold transition",
                  active
                    ? "border-vermilion/45 bg-vermilion-soft text-vermilion-dark"
                    : "border-line bg-paper text-muted hover:text-ink",
                )}
              >
                {t(BUCKET_LABEL_KEYS[bucket])} {counts[bucket]}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-caption text-faint">
          {t("pages-content-page:task-visible-summary", { 0: visible.length, 1: tasks.length })}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {error ? (
          <div className="mb-3 flex items-start gap-2 rounded-[12px] border border-danger/20 bg-danger-soft px-3 py-2 text-caption text-danger" role="alert">
            <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}
        {loading && tasks.length === 0 ? (
          <p className="flex items-center justify-center gap-2 py-10 text-caption text-faint">
            <Icon name="spinner" size={16} className="animate-spin" />
            {t("pages-content-page:task-loading")}
          </p>
        ) : visible.length === 0 ? (
          <div className="grid place-items-center rounded-[16px] border border-dashed border-line px-5 py-10 text-center">
            <Icon name="sync" size={22} className="text-faint" />
            <p className="mt-3 text-body font-semibold text-ink">{t("pages-content-page:task-no-tasks")}</p>
            <p className="mt-1 text-caption text-muted">
              {t("pages-content-page:task-no-tasks-description")}
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {visible.map((task) => (
              <TaskRow
                key={task.key}
                task={task}
                retryLimitLabel={t("pages-content-page:task-retry-limit")}
              />
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-end border-t border-line/60 px-6 py-3">
        <button type="button" className={buttonGhost} onClick={onClose}>
          {t("common:close")}
        </button>
      </div>
    </ModalShell>
  );
}
