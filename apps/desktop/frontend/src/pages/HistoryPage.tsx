import { useMemo, useState } from "react";
import { cn } from "../lib/cn";
import { formatHtmlSource } from "../lib/html";
import { rejectionReasonText } from "../lib/content";
import {
  formatDateTime,
  formatRelativeTime,
  formatShortDate,
  kindLabel,
  shortDeviceId,
} from "../lib/format";
import type { DesktopDelivery, HistoryDetail, HistoryEvent } from "../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { Select, type SelectOption } from "../components/Select";

const kindFilterOptions: Array<SelectOption<string>> = [
  { value: "all", label: "全部类型" },
  { value: "0", label: "文本" },
  { value: "1", label: "网页内容（HTML）" },
  { value: "2", label: "富文本（RTF）" },
  { value: "3", label: "图片" },
  { value: "4", label: "文件" },
];

const timeFilterOptions: Array<SelectOption<"all" | "today" | "7d" | "30d">> = [
  { value: "all", label: "全部时间" },
  { value: "today", label: "今天" },
  { value: "7d", label: "最近 7 天" },
  { value: "30d", label: "最近 30 天" },
];

function deliveryStateLabel(state: DesktopDelivery["state"]): string {
  switch (state) {
    case "queued": return "待发送";
    case "sent": return "已发送";
    case "acked": return "已确认";
    case "stored": return "已收到";
    case "skipped": return "已跳过";
    case "failed": return "失败";
    case "rejected": return "已拒绝";
    case "expired": return "已过期";
    case "partial_expired": return "部分过期";
    default: return "未知";
  }
}

function deliveryStateTone(state: DesktopDelivery["state"]): string {
  switch (state) {
    case "acked":
    case "stored": return "bg-moss-soft text-moss";
    case "skipped":
    case "failed":
    case "expired":
    case "partial_expired": return "bg-danger-soft text-danger";
    case "rejected": return "bg-danger-soft text-danger";
    case "queued":
    case "sent": return "bg-gold-soft text-gold";
    default: return "bg-paper-deep text-muted";
  }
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

function htmlPreviewDocument(html: string): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">${html}`;
}

interface HistoryPageProps {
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
  onApply: (id: string) => void;
  onTogglePin: (event: HistoryEvent) => void;
  onDelete: (id: string) => void | Promise<void>;
  onRetryDelivery: (eventID: string, peerID: string) => void;
  onShare?: (id: string) => void;
  kindFilter?: number | null;
  onKindFilterChange?: (value: number | null) => void;
  originFilter?: string;
  originOptions?: string[];
  originLabels?: Record<string, string>;
  localDeviceId?: string;
  onOriginFilterChange?: (value: string) => void;
  timeFilter?: "all" | "today" | "7d" | "30d";
  onTimeFilterChange?: (value: "all" | "today" | "7d" | "30d") => void;
  excludeSensitive?: boolean;
  onExcludeSensitiveChange?: (value: boolean) => void;
  onClear: () => Promise<void>;
  onLoadMore: () => void;
  embedded?: boolean;
}

function ListSkeleton() {
  return (
    <div className="space-y-1 px-3 py-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="animate-pulse rounded-xl px-3 py-3">
          <div className="h-3 w-[82%] rounded bg-paper-deep" />
          <div className="mt-2 h-3 w-[54%] rounded bg-paper-deep" />
          <div className="mt-3 h-2 w-[34%] rounded bg-paper-deep/70" />
        </div>
      ))}
    </div>
  );
}

function EmptyHistory({
  searching,
  pinnedOnly,
}: {
  searching: boolean;
  pinnedOnly: boolean;
}) {
  let title = "还没有剪贴板记录。";
  let description = "复制文字后，记录会自动出现在这里；主动发送的文字也会保存在这里。";
  if (searching) {
    title = "没有找到匹配的内容。";
    description = "换一个关键词试试。搜索只会在这台设备已保存的文本历史中进行。";
  } else if (pinnedOnly) {
    title = "还没有置顶条目。";
    description = "在条目详情里点一下「置顶」，重要的内容就不会被自动清理。";
  }
  return (
    <div className="flex flex-col items-center justify-center px-7 py-16 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
        <Icon name={searching ? "search" : "history"} size={21} />
      </span>
      <p className="mt-4 font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">{title}</p>
      <p className="mt-2 max-w-[370px] text-[12px] leading-relaxed text-muted">{description}</p>
    </div>
  );
}

export function HistoryPage({
  history,
  selectedId,
  detail,
  deliveries,
  detailLoading,
  loading,
  query,
  pinnedOnly,
  recipientFilterName,
  onClearRecipientFilter,
  onFilterRecipient,
  busy,
  hasMore,
  loadingMore,
  onQueryChange,
  onPinnedOnlyChange,
  onSelect,
  onApply,
  onTogglePin,
  onDelete,
  onRetryDelivery,
  onShare,
  kindFilter = null,
  onKindFilterChange,
  originFilter = "",
  originOptions = [],
  originLabels,
  localDeviceId,
  onOriginFilterChange,
  timeFilter = "all",
  onTimeFilterChange,
  excludeSensitive = false,
  onExcludeSensitiveChange,
  onClear,
  onLoadMore,
  embedded = false,
}: HistoryPageProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const searching = query.trim().length > 0;
  const filtering = searching || pinnedOnly || kindFilter !== null || originFilter !== "" || timeFilter !== "all" || excludeSensitive;
  const selectedEvent = history.find((item) => item.id === selectedId);
  const sourceLabel = (origin: string): string => {
    if (!origin) return "全部来源设备";
    if (origin === localDeviceId) return originLabels?.[origin] || "本机";
    return originLabels?.[origin] || shortDeviceId(origin);
  };
  const sourceDisplay = (origin: string): string => {
    if (!origin) return "—";
    const name = origin === localDeviceId ? "本机" : originLabels?.[origin];
    return name ? `${name} · ${shortDeviceId(origin)}` : shortDeviceId(origin);
  };
  const sourceValues = originFilter && !originOptions.includes(originFilter)
    ? [originFilter, ...originOptions]
    : originOptions;
  const originSelectOptions: Array<SelectOption<string>> = [
    { value: "", label: "全部来源设备" },
    ...sourceValues.map((origin) => {
      const name = originLabels?.[origin];
      const local = origin === localDeviceId;
      return {
        value: origin,
        label: name || (local ? "本机" : shortDeviceId(origin)),
        hint: name ? `${local ? "本机 · " : ""}${shortDeviceId(origin)}` : undefined,
      };
    }),
  ];
  const htmlContent = detail && detail.kind === 1 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";
  const htmlSource = useMemo(() => formatHtmlSource(htmlContent), [htmlContent]);
  const rtfContent = detail && detail.kind === 2 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";
  const showSensitiveShare = Boolean(
    detail && onShare && detail.sensitive && detail.apply_state !== 2,
  );

  async function clearUnpinned() {
    setClearing(true);
    try {
      await onClear();
    } finally {
      setClearing(false);
      setConfirmClear(false);
    }
  }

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
    <div className={embedded ? undefined : "animate-fade-up"}>
      {!embedded && (
        <PageHeader
          eyebrow="HISTORY · 剪贴板"
          title="剪贴板历史"
          description="查看、搜索和管理本机保存的剪贴板历史。置顶条目可用 Ctrl/⌘ + 1…9 快速放回。"
        />
      )}

      <section className={cn(panel, "mb-4 p-4")} aria-label="剪贴板历史筛选">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="relative min-w-[240px] flex-1 lg:max-w-[430px]">
            <span className="sr-only">搜索剪贴板历史</span>
            <Icon name="search" size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
            <input
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="搜索历史中的文字…"
              className={cn(inputClass, "h-10 py-0 pl-9 text-[12px]")}
              aria-label="搜索剪贴板历史"
            />
          </label>
          {onKindFilterChange && (
            <Select
              label="按类型筛选"
              value={kindFilter === null ? "all" : String(kindFilter)}
              options={kindFilterOptions}
              onChange={(value) => onKindFilterChange(value === "all" ? null : Number(value))}
              className="w-[128px]"
            />
          )}
          {onTimeFilterChange && (
            <Select
              label="按时间筛选"
              value={timeFilter}
              options={timeFilterOptions}
              onChange={onTimeFilterChange}
              className="w-[128px]"
            />
          )}
          {onOriginFilterChange && originOptions.length > 0 && (
            <Select
              label="按来源设备筛选"
              value={originFilter}
              options={originSelectOptions}
              onChange={onOriginFilterChange}
              className="w-[196px]"
            />
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line/60 pt-3">
          <button
            type="button"
            aria-pressed={pinnedOnly}
            onClick={() => onPinnedOnlyChange(!pinnedOnly)}
            className={cn(
              buttonSecondary,
              pinnedOnly && "border-gold/50 bg-gold-soft text-ink hover:border-gold/60 hover:bg-gold-soft",
            )}
          >
            <Icon name={pinnedOnly ? "pinFilled" : "pin"} size={14} className={pinnedOnly ? "text-gold" : ""} />
            仅看置顶
          </button>
          {onExcludeSensitiveChange && (
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-raised px-3 py-2 text-[11px] text-muted">
              <input
                type="checkbox"
                checked={excludeSensitive}
                onChange={(event) => onExcludeSensitiveChange(event.target.checked)}
              />
              排除敏感条目
            </label>
          )}
          {filtering && (
            <button
              type="button"
              className={buttonGhost}
              onClick={() => {
                onQueryChange("");
                onPinnedOnlyChange(false);
                onKindFilterChange?.(null);
                onOriginFilterChange?.("");
                onTimeFilterChange?.("all");
                onExcludeSensitiveChange?.(false);
              }}
            >
              清除筛选
            </button>
          )}
          {recipientFilterName && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-moss/30 bg-moss-soft px-2.5 py-1 text-[10.5px] text-moss">
              只看发给 {recipientFilterName}
              <button
                type="button"
                className="underline decoration-dotted underline-offset-2"
                onClick={onClearRecipientFilter}
              >
                清除
              </button>
            </span>
          )}
          <span className="ml-auto text-[11px] text-faint">
            {recipientFilterName || filtering ? `筛选出 ${history.length} 条` : `共 ${history.length} 条`}
          </span>
          <button
            type="button"
            className={cn(buttonGhost, "text-danger hover:bg-danger-soft hover:text-danger")}
            disabled={history.length === 0 && !searching && !pinnedOnly}
            onClick={() => setConfirmClear(true)}
          >
            <Icon name="trash" size={14} />
            清空未置顶
          </button>
        </div>
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={cn(panel, "min-h-[480px] overflow-hidden")}>
          <div className="flex items-center justify-between border-b border-line/70 px-5 py-4">
            <div>
              <p className={eyebrow}>CAPTURES · 剪贴板记录</p>
              <h2 className="mt-1 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">
                {filtering ? "筛选结果" : "全部历史"}
              </h2>
            </div>
            <span
              className="max-w-[200px] truncate rounded-full border border-line bg-paper px-2.5 py-1 text-[10.5px] text-muted"
              title={originFilter ? shortDeviceId(originFilter) : undefined}
            >
              {originFilter ? sourceLabel(originFilter) : "全部来源"}
            </span>
          </div>

          {loading && history.length === 0 ? (
            <ListSkeleton />
          ) : history.length === 0 ? (
            <EmptyHistory searching={searching} pinnedOnly={pinnedOnly} />
          ) : (
            <>
              <ul className="divide-y divide-line/60">
                {history.map((event) => {
                  const selected = selectedId === event.id;
                  const pinBusy = busy === `pin:${event.id}`;
                  return (
                    <li
                      key={event.id}
                      className={cn(
                        "group relative flex items-start gap-1 pl-1 pr-2 transition-colors",
                        selected ? "bg-vermilion-soft/45" : "hover:bg-paper",
                      )}
                    >
                      {selected && (
                        <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-vermilion" />
                      )}
                      <button
                        type="button"
                        onClick={() => onSelect(event.id)}
                        className="min-w-0 flex-1 rounded-lg px-3 py-3.5 text-left focus-visible:bg-paper"
                        aria-pressed={selected}
                      >
                        <span className="line-clamp-2 block text-[13px] leading-relaxed text-ink-soft">
                          {event.preview || "（空白内容）"}
                        </span>
                        <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-faint">
                          <span className="inline-flex items-center gap-1">
                            <Icon name="clock" size={11} />
                            {formatShortDate(event.received_at_ms)}
                          </span>
                          <span className="size-0.5 rounded-full bg-faint/70" />
                          <span>{kindLabel(event.kind)}</span>
                          <span className="size-0.5 rounded-full bg-faint/70" />
                          <span>{event.size_bytes} 字节</span>
                          {event.origin && (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex items-center gap-1">
                                <Icon name={event.origin === localDeviceId ? "monitor" : "devices"} size={11} />
                                {event.origin === localDeviceId ? "本机" : `来自 ${sourceLabel(event.origin)}`}
                              </span>
                            </>
                          )}
                          {event.pinned && (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex items-center gap-1 text-gold">
                                <Icon name="pinFilled" size={10} /> 置顶
                              </span>
                            </>
                          )}
                          {event.sensitive && (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex items-center gap-1 text-danger">
                                <Icon name="shield" size={10} /> 敏感 · 默认仅本机
                              </span>
                            </>
                          )}
                          {event.degraded_from ? (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex items-center gap-1 text-gold">
                                <Icon name="alert" size={10} /> 格式已转换
                              </span>
                            </>
                          ) : null}
                          {event.apply_state === 1 && (
                            <>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex items-center gap-1 text-moss">
                                <Icon name="check" size={10} /> 已放回
                              </span>
                            </>
                          )}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5 pt-3 opacity-70 transition group-hover:opacity-100">
                        <button
                          type="button"
                          aria-label={event.pinned ? "取消置顶" : "置顶"}
                          title={event.pinned ? "取消置顶" : "置顶"}
                          disabled={pinBusy}
                          onClick={() => onTogglePin(event)}
                          className={cn(
                            "grid size-7 place-items-center rounded-lg transition hover:bg-paper-deep",
                            event.pinned ? "text-gold" : "text-faint hover:text-ink-soft",
                          )}
                        >
                          <Icon name={event.pinned ? "pinFilled" : "pin"} size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label="删除这条记录"
                          title="删除这条记录"
                          disabled={busy === `delete:${event.id}`}
                          onClick={() => setPendingDeleteId(event.id)}
                          className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger"
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {hasMore && (
                <div className="border-t border-line/60 px-5 py-4 text-center">
                  <button type="button" className={buttonGhost} disabled={loadingMore} onClick={onLoadMore}>
                    {loadingMore ? "正在加载…" : "加载更早的记录"}
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        <aside className={cn(panel, "overflow-hidden")}>
          <div className="border-b border-line/70 px-5 py-4">
            <p className={eyebrow}>DETAIL · 详情</p>
            <h2 className="mt-1 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">
              {detail ? "这一条内容" : "选一条记录"}
            </h2>
          </div>
          {!selectedId ? (
            <div className="flex flex-col items-center px-7 py-14 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
                <Icon name="copy" size={21} />
              </span>
              <p className="mt-4 font-display text-[19px] font-semibold text-ink">内容会在这里展开</p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                在左侧点选任意条目，查看完整文字，并把它放回系统剪贴板。
              </p>
            </div>
          ) : detailLoading && !detail ? (
            <div className="space-y-3 p-5">
              <div className="h-28 animate-pulse rounded-xl bg-paper-deep" />
              <div className="h-3 w-2/3 animate-pulse rounded bg-paper-deep" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-paper-deep" />
            </div>
          ) : detail ? (
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-pine-100 px-2.5 py-1 text-[10.5px] font-medium text-pine-700">
                  <Icon name="history" size={11} />
                  {kindLabel(detail.kind)}
                </span>
                {detail.pinned && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-gold-soft px-2.5 py-1 text-[10.5px] font-medium text-gold">
                    <Icon name="pinFilled" size={11} /> 已置顶
                  </span>
                )}
              </div>
              {(detail.sensitive || detail.degraded_from) && (
                <div className="mt-3 space-y-2">
                  {detail.sensitive && (
                    <p className="flex items-start gap-1.5 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger">
                      <Icon name="shield" size={13} className="mt-0.5 shrink-0" />
                      {detail.apply_state === 2
                        ? "敏感内容：已收到并保存在本机历史，但未自动写入剪贴板；可点「放回剪贴板」手动使用。"
                        : "敏感内容：默认只保存在本机，不会自动写入剪贴板或自动发送；如需发送，请手动确认。"}
                    </p>
                  )}
                  {detail.degraded_from ? (
                    <p className="rounded-xl border border-gold/20 bg-gold-soft px-3 py-2 text-[11px] leading-relaxed text-gold">
                      格式已转换：原格式为 {kindLabel(detail.degraded_from)}，已转换为兼容格式保存。
                    </p>
                  ) : null}
                </div>
              )}
              {detail.kind === 3 && detail.content_base64 ? (
                <img
                  src={`data:image/png;base64,${detail.content_base64}`}
                  alt="剪贴板图片预览"
                  className="mt-4 max-h-[320px] w-full rounded-xl border border-line/70 bg-paper object-contain"
                />
              ) : detail.kind === 1 && detail.content_base64 ? (
                <>
                  <iframe
                    title="网页内容预览"
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={htmlPreviewDocument(htmlContent)}
                    scrolling="auto"
                    className="mt-4 block h-[320px] max-h-[320px] w-full overflow-y-auto rounded-xl border border-line/70 bg-white"
                  />
                  <details className="mt-2 text-[11px] text-muted">
                    <summary className="cursor-pointer">查看网页源代码</summary>
                    <pre className="mt-2 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line/70 bg-paper p-3 font-mono text-[10.5px]">
                      {htmlSource}
                    </pre>
                  </details>
                </>
              ) : detail.kind === 4 && detail.files?.length ? (
                <ul className="mt-4 space-y-1.5 rounded-xl border border-line/70 bg-paper p-3" aria-label="文件列表">
                  {detail.files.map((file, index) => (
                    <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 text-[12px]">
                      <span className="min-w-0 truncate text-ink-soft">{file.name}</span>
                      <span className="shrink-0 text-[10.5px] text-faint">
                        {file.size} 字节 · {file.available ? "已下载，可放回剪贴板" : "文件尚未下载"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <pre className="mt-4 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line/70 bg-paper p-4 font-sans text-[12.5px] leading-[1.8] text-ink-soft">
                  {detail.kind === 2 && rtfContent
                    ? rtfContent
                    : detail.text || detail.preview ||
                      `（${kindLabel(detail.kind)}内容，无文本预览）`}
                </pre>
              )}
              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-b border-line/70 pb-4 text-[11px]">
                <div>
                  <dt className="text-[10px] text-faint">收录时间</dt>
                  <dd className="mt-0.5 text-ink-soft">{formatDateTime(detail.received_at_ms)}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-faint">大小</dt>
                  <dd className="mt-0.5 text-ink-soft">{detail.size_bytes} 字节</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-faint">来源</dt>
                  <dd className="mt-0.5 text-ink-soft" title={detail.origin}>
                    {sourceDisplay(detail.origin)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] text-faint">最近收录</dt>
                  <dd className="mt-0.5 text-ink-soft">{formatRelativeTime(detail.received_at_ms)}</dd>
                </div>
              </dl>
              {deliveries.length > 0 && (
                <div className="mt-4 rounded-xl border border-line/70 bg-paper p-3">
                  <p className="text-[10px] font-semibold tracking-[0.18em] text-faint">DELIVERIES · 发送状态</p>
                  <ul className="mt-2 space-y-2">
                    {deliveries.map((delivery) => (
                      <li key={delivery.peer_id} className="flex items-start justify-between gap-3 text-[11px]">
                        <div className="min-w-0">
                          <button
                            type="button"
                            className="max-w-full truncate text-left text-ink-soft underline decoration-dotted underline-offset-2 hover:text-moss"
                            title="只看发给这台设备的剪贴板历史"
                            onClick={() => onFilterRecipient(delivery.peer_id, delivery.peer_name || shortDeviceId(delivery.peer_id))}
                          >
                            {delivery.peer_name || shortDeviceId(delivery.peer_id)}
                          </button>
                          {(delivery.state === "stored" || delivery.reason || delivery.last_error) && (
                            <p className="mt-0.5 break-words text-[10px] text-faint">
                              {delivery.state === "stored"
                                ? "敏感内容已送达；等待对方在历史中手动放回剪贴板。"
                                : rejectionReasonText(delivery.reason) || rejectionReasonText(delivery.last_error) ||
                                  delivery.reason || delivery.last_error}
                            </p>
                          )}
                          {delivery.attempts > 0 && delivery.state !== "acked" && delivery.state !== "stored" && (
                            <p className="mt-0.5 text-[10px] text-faint">尝试 {delivery.attempts} 次</p>
                          )}
                        </div>
                        <div className="shrink-0 text-right">
                          <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium", deliveryStateTone(delivery.state))}>
                            {deliveryStateLabel(delivery.state)}
                          </span>
                          {(delivery.state === "acked" || delivery.state === "stored") && delivery.acked_at_ms > 0 && (
                            <p className="mt-0.5 text-[10px] text-faint">{formatDateTime(delivery.acked_at_ms)}</p>
                          )}
                          {delivery.state !== "acked" && delivery.state !== "stored" &&
                            delivery.state !== "skipped" && delivery.state !== "rejected" && (
                            <button
                              type="button"
                              className="mt-1 block text-[10px] font-medium text-moss underline decoration-dotted underline-offset-2 disabled:opacity-50"
                              disabled={busy === `retry:${detail.id}:${delivery.peer_id}`}
                              onClick={() => onRetryDelivery(detail.id, delivery.peer_id)}
                            >
                              {busy === `retry:${detail.id}:${delivery.peer_id}` ? "重试中…" : "重试"}
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {detail.apply_state === 1 && detail.applied_at_ms > 0 && (
                <p className="mt-3 flex items-center gap-1.5 text-[11px] text-moss">
                  <Icon name="check" size={12} />
                  {formatDateTime(detail.applied_at_ms)} 已放回系统剪贴板
                </p>
              )}
              <div
                className={cn(
                  "mt-5 gap-2",
                  showSensitiveShare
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
                  放回剪贴板
                </button>
                {showSensitiveShare && (
                  <button
                    type="button"
                    className={cn(buttonSecondary, "whitespace-nowrap")}
                    disabled={busy === `share:${detail.id}`}
                    onClick={() => onShare?.(detail.id)}
                  >
                    <Icon name="upload" size={14} />
                    {busy === `share:${detail.id}` ? "发送中…" : "确认发送"}
                  </button>
                )}
                <button
                  type="button"
                  className={cn(buttonSecondary, "whitespace-nowrap")}
                  disabled={busy === `pin:${detail.id}`}
                  onClick={() => onTogglePin(detail)}
                >
                  <Icon name={detail.pinned ? "pinFilled" : "pin"} size={14} className={detail.pinned ? "text-gold" : ""} />
                  {detail.pinned ? "取消置顶" : "置顶"}
                </button>
                <button
                  type="button"
                  aria-label="删除这条记录"
                  title="删除这条记录"
                  className={cn(buttonGhost, "shrink-0 text-danger hover:bg-danger-soft hover:text-danger")}
                  disabled={busy === `delete:${detail.id}`}
                  onClick={() => setPendingDeleteId(detail.id)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
              <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
                「放回」只会写入系统剪贴板，不会自动粘贴到其他应用，也不会发送到其他设备。
              </p>
            </div>
          ) : (
            <div className="px-6 py-10 text-center text-[12px] text-muted">
              {selectedEvent ? "这条记录暂时无法读取。" : "这条记录已经不在历史中。"}
            </div>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="清空未置顶的记录？"
        description="所有没有置顶的本机剪贴板历史都会被删除，已置顶的条目会保留。此操作无法撤销。"
        confirmLabel="清空未置顶"
        danger
        busy={clearing}
        onConfirm={() => void clearUnpinned()}
        onCancel={() => setConfirmClear(false)}
      />
      <ConfirmDialog
        open={pendingDeleteId !== null}
        title="删除这条记录？"
        description="删除后将从本机剪贴板历史中移除，且无法恢复。"
        confirmLabel="确认删除"
        danger
        busy={deleting}
        onConfirm={() => void deleteConfirmed()}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
}
