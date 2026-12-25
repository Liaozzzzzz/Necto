import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { cn } from "../lib/cn";
import { formatBytes, formatDateTime, formatRelativeTime } from "../lib/format";
import { rejectionReasonText } from "../lib/content";
import type {
  FileDirection,
  FileHistoryItem,
  FileHistoryResult,
  FileStatus,
  FileTimeRange,
  ToastTone,
} from "../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { Select, type SelectOption } from "../components/Select";

const PAGE_SIZE = 50;

interface FileHistoryPageProps {
  refreshToken: number;
  onToast: (message: string, tone?: ToastTone) => void;
  embedded?: boolean;
}

const directionOptions: Array<SelectOption<FileDirection>> = [
  { value: "all", label: "全部方向" },
  { value: "out", label: "我发送的" },
  { value: "in", label: "我收到的" },
];

const statusOptions: Array<SelectOption<FileStatus>> = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "进行中", hint: "等待对方接收或确认" },
  { value: "done", label: "已完成" },
  { value: "failed", label: "失败", hint: "包含接收方返回的错误" },
  { value: "rejected", label: "已拒绝", hint: "接收方因权限或重连补齐设置拒绝" },
  { value: "cancelled", label: "已取消" },
];

const timeOptions: Array<SelectOption<FileTimeRange>> = [
  { value: "all", label: "全部时间" },
  { value: "today", label: "今天" },
  { value: "7d", label: "最近 7 天" },
  { value: "30d", label: "最近 30 天" },
];

function stateMeta(state: FileHistoryItem["state"]): {
  label: string;
  hint: string;
  className: string;
} {
  switch (state) {
    case "waiting":
      return {
        label: "等待中",
        hint: "文件已加入待发送队列，等待对方接收。",
        className: "bg-paper-deep text-muted",
      };
    case "active":
      return {
        label: "传输中",
        hint: "正在等待对方接收并确认。",
        className: "bg-info-soft text-info",
      };
    case "done":
      return {
        label: "已完成",
        hint: "接收方已确认完成。",
        className: "bg-moss-soft text-moss",
      };
    case "failed":
      return {
        label: "失败",
        hint: "传输没有完成。",
        className: "bg-danger-soft text-danger",
      };
    case "rejected":
      return {
        label: "已拒绝",
        hint: "接收方因权限或重连补齐设置拒绝了这个文件。",
        className: "bg-danger-soft text-danger",
      };
    case "cancelled":
      return {
        label: "已取消",
        hint: "传输被任一方取消。",
        className: "bg-gold-soft text-gold",
      };
    default:
      return {
        label: "状态未知",
        hint: "没有可用的状态信息。",
        className: "bg-paper-deep text-muted",
      };
  }
}

function SummaryItem({
  label,
  value,
  icon,
  tone = "pine",
}: {
  label: string;
  value: number;
  icon: IconName;
  tone?: "pine" | "moss" | "gold" | "danger";
}) {
  const tones = {
    pine: "bg-pine-100 text-pine-700",
    moss: "bg-moss-soft text-moss",
    gold: "bg-gold-soft text-gold",
    danger: "bg-danger-soft text-danger",
  };
  return (
    <div className={cn(panel, "flex items-center gap-3.5 p-4")}>
      <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", tones[tone])}>
        <Icon name={icon} size={17} />
      </span>
      <span>
        <span className="block font-display text-[23px] font-semibold leading-none tracking-[-0.03em] text-ink">
          {value}
        </span>
        <span className="mt-1 block text-[10.5px] text-muted">{label}</span>
      </span>
    </div>
  );
}

function FileRow({
  item,
  cancelling,
  pinning,
  deleting,
  onCancel,
  onTogglePin,
  onDelete,
}: {
  item: FileHistoryItem;
  cancelling: boolean;
  pinning: boolean;
  deleting: boolean;
  onCancel: (item: FileHistoryItem) => void;
  onTogglePin: (item: FileHistoryItem) => void;
  onDelete: (item: FileHistoryItem) => void;
}) {
  const meta = stateMeta(item.state);
  const incoming = item.direction === "in";
  const awaitingConfirmation =
    !incoming &&
    item.state === "active" &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes;
  return (
    <li className="group px-5 py-4 transition-colors hover:bg-paper/55">
      <div className="flex items-start gap-3.5">
        <span
          className={cn(
            "mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl",
            incoming ? "bg-pine-100 text-pine-700" : "bg-vermilion-soft text-vermilion-dark",
          )}
        >
          <Icon name={incoming ? "download" : "upload"} size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
            <div className="min-w-0">
              <h3 className="break-all text-[13px] font-semibold leading-relaxed text-ink-soft">
                {item.name || "未命名文件"}
              </h3>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-faint">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                    incoming ? "bg-pine-100 text-pine-700" : "bg-vermilion-soft text-vermilion-dark",
                  )}
                >
                  {incoming ? "收到" : "发送"}
                </span>
                <span>{incoming ? `来自 ${item.sender_name || "未知设备"}` : "发送给其他设备"}</span>
                <span className="size-0.5 rounded-full bg-faint/70" />
                <span>{formatBytes(item.size_bytes)}</span>
                <span className="size-0.5 rounded-full bg-faint/70" />
                <span title={formatDateTime(item.updated_at_ms)}>
                  {formatRelativeTime(item.updated_at_ms)}
                </span>
              </p>
            </div>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold",
                meta.className,
              )}
            >
              <span className={cn("size-1.5 rounded-full bg-current", item.state === "active" && "animate-pulse-dot")} />
              {awaitingConfirmation ? "等待确认" : meta.label}
            </span>
            {item.pinned && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-gold-soft px-2.5 py-1 text-[10px] font-semibold text-gold">
                <Icon name="pinFilled" size={10} /> 已置顶
              </span>
            )}
          </div>

          {(item.state === "active" || item.state === "waiting") && (
            <div className="mt-3">
              <div className="h-1.5 overflow-hidden rounded-full bg-paper-deep">
                <span
                  className={cn(
                    "block h-full rounded-full",
                    item.state === "active"
                      ? "w-1/2 animate-pulse bg-vermilion"
                      : "w-1/4 bg-gold",
                  )}
                />
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                {awaitingConfirmation
                  ? "文件已上传，正在等待对方确认接收。"
                  : meta.hint}
                {item.bytes_done > 0 && item.bytes_done < item.size_bytes && (
                  <span className="ml-1.5 tabular-nums">
                    已传输 {formatBytes(item.bytes_done)} / {formatBytes(item.size_bytes)}
                  </span>
                )}
              </p>
              <button
                type="button"
                className={cn(buttonSecondary, "mt-2.5")}
                disabled={cancelling}
                onClick={() => onCancel(item)}
                aria-label={`取消传输 ${item.name || "未命名文件"}`}
              >
                <Icon name="close" size={12} />
                {cancelling ? "正在取消…" : "取消传输"}
              </button>
            </div>
          )}

          {item.state === "failed" && (
            <div
              className="mt-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2.5 text-[11px] leading-relaxed text-danger"
              role="note"
            >
              <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
              <span className="break-words">
                <strong className="mr-1 font-semibold">失败原因</strong>
                {item.error || "对方没有说明具体原因。"}
              </span>
            </div>
          )}

          {item.state === "rejected" && (
            <div
              className="mt-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2.5 text-[11px] leading-relaxed text-danger"
              role="note"
            >
              <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
              <span className="break-words">
                <strong className="mr-1 font-semibold">已拒绝</strong>
                {rejectionReasonText(item.error) || item.error || "接收方没有说明具体原因。"}
              </span>
            </div>
          )}

          {item.state === "cancelled" && item.error && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted">取消原因：{item.error}</p>
          )}

          {incoming && item.state === "done" && item.local_path && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-line/70 bg-paper px-3 py-2.5">
              <Icon name="folder" size={14} className="mt-0.5 shrink-0 text-pine-700" />
              <div className="min-w-0">
                <p className="text-[10px] text-faint">已保存到</p>
                <p className="mt-0.5 break-all font-mono text-[10.5px] leading-relaxed text-ink-soft">
                  {item.local_path}
                </p>
              </div>
            </div>
          )}

          <p className="mt-2.5 font-mono text-[9.5px] text-faint/80" title={item.transfer_id}>
            记录编号 {item.transfer_id.slice(0, 16)}… · 创建于 {formatDateTime(item.created_at_ms)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={buttonGhost}
              disabled={pinning || deleting}
              aria-label={`${item.pinned ? "取消置顶" : "置顶"} ${item.name || "未命名文件"}`}
              onClick={() => onTogglePin(item)}
            >
              <Icon name={item.pinned ? "pinFilled" : "pin"} size={12} />
              {pinning ? "处理中…" : item.pinned ? "取消置顶" : "置顶"}
            </button>
            {item.state !== "active" && item.state !== "waiting" && (
              <button
                type="button"
                className={cn(buttonGhost, "text-danger")}
                disabled={pinning || deleting}
                aria-label={`删除记录 ${item.name || "未命名文件"}`}
                onClick={() => onDelete(item)}
              >
                <Icon name="trash" size={12} />
                {deleting ? "删除中…" : "删除记录"}
              </button>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

export function FileHistoryPage({
  refreshToken,
  onToast,
  embedded = false,
}: FileHistoryPageProps) {
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState<FileDirection>("all");
  const [status, setStatus] = useState<FileStatus>("all");
  const [timeRange, setTimeRange] = useState<FileTimeRange>("all");
  const [result, setResult] = useState<FileHistoryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [resolvedQuery, setResolvedQuery] = useState("");
  const loadSequence = useRef(0);

  const filtersActive =
    query.trim().length > 0 ||
    direction !== "all" ||
    status !== "all" ||
    timeRange !== "all";

  useEffect(() => {
    const timer = window.setTimeout(() => setResolvedQuery(query.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    try {
      const next = await desktop.getFileHistory({
        query: resolvedQuery,
        direction,
        status,
        time_range: timeRange,
        limit: PAGE_SIZE,
        offset: 0,
      });
      if (sequence === loadSequence.current) {
        setResult(next);
        setError(null);
      }
    } catch (caught) {
      if (sequence === loadSequence.current) setError(errorText(caught));
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [direction, resolvedQuery, status, timeRange]);

  useEffect(() => {
    void load();
  }, [load, refreshToken, version]);

  useEffect(() => {
    return desktop.onTransferChanged(() => setVersion((value) => value + 1));
  }, []);

  async function loadMore() {
    if (!result || loadingMore || !result.has_more) return;
    setLoadingMore(true);
    try {
      const next = await desktop.getFileHistory({
        query: resolvedQuery,
        direction,
        status,
        time_range: timeRange,
        limit: PAGE_SIZE,
        offset: result.items.length,
      });
      setResult({
        ...next,
        items: [...result.items, ...next.items],
      });
      setError(null);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setLoadingMore(false);
    }
  }

  function clearFilters() {
    setQuery("");
    setResolvedQuery("");
    setDirection("all");
    setStatus("all");
    setTimeRange("all");
  }

  async function cancelTransfer(item: FileHistoryItem) {
    if (cancellingId) return;
    setCancellingId(item.transfer_id);
    try {
      await desktop.cancelTransfer(item.transfer_id);
      onToast(`已取消 ${item.name || "文件"} 的传输。`, "success");
      setVersion((value) => value + 1);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setCancellingId(null);
    }
  }

  async function togglePinned(item: FileHistoryItem) {
    if (pinningId || deletingId) return;
    setPinningId(item.transfer_id);
    try {
      await desktop.setFilePinned(item.transfer_id, !item.pinned);
      onToast(item.pinned ? `已取消置顶 ${item.name || "文件"}。` : `已置顶 ${item.name || "文件"}。`, "success");
      setVersion((value) => value + 1);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setPinningId(null);
    }
  }

  async function deleteFileItem(item: FileHistoryItem) {
    if (pinningId || deletingId) return;
    setDeletingId(item.transfer_id);
    try {
      await desktop.deleteFileItem(item.transfer_id);
      onToast(`已删除 ${item.name || "文件"} 的记录。`, "success");
      setVersion((value) => value + 1);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setDeletingId(null);
    }
  }

  const summary = result?.summary ?? { sent: 0, received: 0, active: 0, failed: 0 };
  const items = result?.items ?? [];

  return (
    <div className={embedded ? undefined : "animate-fade-up"}>
      {!embedded && (
        <PageHeader
          eyebrow="FILES · 文件历史"
          title="文件历史"
          description="查看文件发送与接收记录，包括状态、保存位置和失败原因。"
        />
      )}

      <section className="mb-4 grid grid-cols-2 gap-3.5 xl:grid-cols-4" aria-label="文件历史摘要">
        <SummaryItem label="我发送的文件" value={summary.sent} icon="upload" tone="pine" />
        <SummaryItem label="我收到的文件" value={summary.received} icon="download" tone="moss" />
        <SummaryItem label="正在传输" value={summary.active} icon="refresh" tone="gold" />
        <SummaryItem label="失败记录" value={summary.failed} icon="alert" tone="danger" />
      </section>

      <section className={cn(panel, "mb-4 p-4")} aria-label="文件历史筛选">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="relative min-w-[240px] flex-1 lg:max-w-[430px]">
            <span className="sr-only">搜索文件历史</span>
            <Icon
              name="search"
              size={16}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索文件名、保存路径或失败原因…"
              className={cn(inputClass, "h-10 py-0 pl-9 text-[12px]")}
              aria-label="搜索文件历史"
            />
          </label>
          <Select
            label="发送方向"
            value={direction}
            options={directionOptions}
            onChange={setDirection}
            className="w-[130px]"
          />
          <Select
            label="文件状态"
            value={status}
            options={statusOptions}
            onChange={setStatus}
            className="w-[130px]"
          />
          <Select
            label="时间范围"
            value={timeRange}
            options={timeOptions}
            onChange={setTimeRange}
            className="w-[132px]"
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line/60 pt-3">
          <span className="text-[11px] text-muted">
            {loading
              ? "正在读取文件历史…"
              : result
                ? filtersActive
                  ? `筛选出 ${result.total} 条 · 共 ${summary.sent + summary.received} 条历史`
                  : `共 ${result.total} 条文件记录`
                : "无法读取文件历史"}
          </span>
          {filtersActive && (
            <button type="button" className={cn(buttonGhost, "ml-auto")} onClick={clearFilters}>
              <Icon name="close" size={12} />
              清除筛选
            </button>
          )}
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="mb-4 flex items-start justify-between gap-3 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-[12px] text-danger"
        >
          <span className="flex items-start gap-2">
            <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
            {error}
          </span>
          <button type="button" className="font-semibold" onClick={() => void load()}>
            重试
          </button>
        </div>
      )}

      <section className={cn(panel, "overflow-hidden")} aria-labelledby="file-history-title">
        <div className="flex items-center justify-between gap-3 border-b border-line/70 px-5 py-4">
          <div>
            <p className={eyebrow}>TRANSFERS · 文件记录</p>
            <h2
              id="file-history-title"
              className="mt-1 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink"
            >
              {filtersActive ? "筛选结果" : "全部文件历史"}
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-2.5 py-1 text-[10.5px] text-muted">
            <Icon name="shield" size={12} />
            仅本机记录
          </span>
        </div>

        {loading && !result ? (
          <div className="space-y-1 px-4 py-3" aria-label="正在加载文件历史" aria-busy="true">
            {[0, 1, 2].map((index) => (
              <div key={index} className="animate-pulse rounded-xl px-2 py-4">
                <div className="h-3 w-1/3 rounded bg-paper-deep" />
                <div className="mt-2.5 h-2.5 w-1/2 rounded bg-paper-deep/70" />
                <div className="mt-2 h-2.5 w-1/4 rounded bg-paper-deep/60" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
              <Icon name={filtersActive ? "search" : "files"} size={22} />
            </span>
            <p className="mt-4 font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
              {filtersActive ? "没有符合条件的文件。" : "还没有文件记录。"}
            </p>
            <p className="mt-2 max-w-[400px] text-[12px] leading-relaxed text-muted">
              {filtersActive
                ? "换一个关键词，或者放宽方向、状态与时间范围。"
                : "发送或接收文件后，文件名、方向、状态、保存路径和失败原因都会出现在这里。"}
            </p>
            {filtersActive ? (
              <button type="button" className={cn(buttonPrimary, "mt-5")} onClick={clearFilters}>
                清除全部筛选
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <ul className="divide-y divide-line/60">
              {items.map((item) => (
                <FileRow
                  key={item.transfer_id}
                  item={item}
                  cancelling={cancellingId === item.transfer_id}
                  pinning={pinningId === item.transfer_id}
                  deleting={deletingId === item.transfer_id}
                  onCancel={(row) => void cancelTransfer(row)}
                  onTogglePin={(row) => void togglePinned(row)}
                  onDelete={(row) => void deleteFileItem(row)}
                />
              ))}
            </ul>
            {result?.has_more && (
              <div className="border-t border-line/60 px-5 py-4 text-center">
                <button
                  type="button"
                  className={buttonGhost}
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "正在加载…" : "加载更早的记录"}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
