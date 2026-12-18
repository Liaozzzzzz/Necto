import type { ReactNode } from "react";
import { formatPauseRemaining, formatRelativeTime, formatShortDate, platformLabel } from "../lib/format";
import { cn } from "../lib/cn";
import type { DesktopStatus, HistoryEvent, PageKey } from "../lib/types";
import { buttonGhost, eyebrow, panel } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";

interface OverviewPageProps {
  status: DesktopStatus;
  recent: HistoryEvent[];
  busy: string | null;
  onNavigate: (page: PageKey) => void;
  onTogglePause: () => void;
  onPauseFor: (minutes: number) => void;
  onCapture: () => void;
  onOpenEvent: (id: string) => void;
}

function StatCard({
  label,
  value,
  hint,
  icon,
  accent = "pine",
}: {
  label: string;
  value: ReactNode;
  hint: string;
  icon: IconName;
  accent?: "pine" | "vermilion" | "gold" | "moss";
}) {
  const tones = {
    pine: "bg-pine-100 text-pine-700",
    vermilion: "bg-vermilion-soft text-vermilion-dark",
    gold: "bg-gold-soft text-gold",
    moss: "bg-moss-soft text-moss",
  };
  return (
    <div className={cn(panel, "flex min-h-[132px] flex-col justify-between p-5")}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11.5px] font-medium tracking-wide text-muted">{label}</p>
        <span className={cn("grid size-8 place-items-center rounded-lg", tones[accent])}>
          <Icon name={icon} size={16} />
        </span>
      </div>
      <div>
        <p className="font-display text-[32px] font-semibold leading-none tracking-[-0.04em] text-ink">{value}</p>
        <p className="mt-2 text-[10.5px] leading-snug text-faint">{hint}</p>
      </div>
    </div>
  );
}

function heroCopy(status: DesktopStatus): { title: string; note: string; label: string; dot: string } {
  if (status.paused) {
    const until = status.paused_until_ms
      ? `将在 ${formatPauseRemaining(status.paused_until_ms)}后自动恢复。`
      : "需要手动恢复后才会继续监听。";
    return {
      title: "先歇一会儿。",
      note: `暂停期间不会读取或收录新的剪贴板内容。${until} 已有历史不受影响。`,
      label: status.paused_until_ms ? "定时暂停中" : "已暂停监听",
      dot: "bg-gold",
    };
  }
  if (!status.clipboard_enabled) {
    return {
      title: "监听正关着。",
      note: "剪贴板监听已在设置中关闭。你可以随时重新开启，也可以手动把当前剪贴板内容收入本机历史。",
      label: "监听已关闭",
      dot: "bg-paper/40",
    };
  }
  if (status.last_error) {
    return {
      title: "没能读到剪贴板。",
      note: "系统剪贴板这一次没有回应。Necto 会继续重试；你也可以手动再读一次。错误详情显示在下方。",
      label: "监听遇到问题",
      dot: "bg-vermilion",
    };
  }
  return {
    title: "剪贴板在听。",
    note: status.paired
      ? status.online
        ? "每次复制都会留在本机，并加密同步给 knot 中已配对的设备。到期或超出上限后，未置顶的记录会被自动整理。"
        : "每次复制仍会留在本机；已配对，但当前正在等待 hub 连接。到期或超出上限后，未置顶的记录会被自动整理。"
      : "每次复制都会安静地留在这台电脑上。到期或超出上限后，未置顶的记录会被自动整理。",
    label: "本机 · 正在监听",
    dot: "bg-moss",
  };
}

export function OverviewPage({
  status,
  recent,
  busy,
  onNavigate,
  onTogglePause,
  onPauseFor,
  onCapture,
  onOpenEvent,
}: OverviewPageProps) {
  const copy = heroCopy(status);
  const paused = status.paused;
  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="OVERVIEW · 今天"
        title={
          <>
            把今天，<em className="not-italic text-vermilion">系在一起。</em>
          </>
        }
        description={
          status.paired
            ? "Necto 在本机记住每一次复制；已配对的内容会端到端加密同步到同一个 knot 的其他设备。"
            : "Necto 在本机记住每一次复制。当前尚未配对，所以这份历史只属于这台电脑。"
        }
      />

      <section className="knot-lines relative overflow-hidden rounded-[26px] bg-pine-900 px-8 py-8 text-paper shadow-card">
        <div className="relative flex flex-wrap items-center justify-between gap-8">
          <div className="min-w-[280px] max-w-[540px] flex-1">
            <span className="inline-flex items-center gap-2 rounded-full border border-paper/12 bg-paper/[0.06] px-3 py-1 text-[11px] font-medium tracking-wide text-paper/80">
              <span className={cn("size-1.5 rounded-full", copy.dot)} />
              {copy.label}
            </span>
            <h2 className="mt-5 font-display text-[40px] font-semibold leading-[1.08] tracking-[-0.04em]">
              {copy.title}
            </h2>
            <p className="mt-3 max-w-[490px] text-[13px] leading-relaxed text-paper/55">{copy.note}</p>

            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              {!status.clipboard_enabled && !paused ? (
                <button
                  type="button"
                  onClick={() => onNavigate("settings")}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-paper px-4 py-2.5 text-[13px] font-semibold text-pine-900 transition hover:bg-white"
                >
                  <Icon name="settings" size={16} />
                  前往设置
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy === "pause"}
                  onClick={onTogglePause}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-paper px-4 py-2.5 text-[13px] font-semibold text-pine-900 transition hover:bg-white disabled:opacity-50"
                >
                  <Icon name={paused ? "play" : "pause"} size={15} />
                  {paused ? "恢复监听" : "暂停监听"}
                </button>
              )}
              {!paused && status.clipboard_enabled && (
                <button
                  type="button"
                  disabled={busy === "pause"}
                  onClick={() => onPauseFor(60)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-paper/18 px-4 py-2.5 text-[13px] font-medium text-paper/80 transition hover:border-paper/35 hover:bg-paper/[0.06] disabled:opacity-50"
                >
                  <Icon name="clock" size={15} />
                  暂停 60 分钟
                </button>
              )}
              <button
                type="button"
                disabled={busy === "capture"}
                onClick={onCapture}
                className="inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-[12.5px] font-medium text-paper/60 transition hover:bg-paper/[0.07] hover:text-paper disabled:opacity-50"
              >
                <Icon name={busy === "capture" ? "spinner" : "copy"} size={15} className={busy === "capture" ? "animate-spin" : ""} />
                立即读取
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-5">
            <div className="grid size-[156px] place-items-center rounded-full border border-paper/10 bg-paper/[0.045] shadow-[inset_0_0_0_14px_rgba(244,240,231,0.025)]">
              <div className="text-center">
                <p className="font-display text-[58px] font-semibold leading-none tracking-[-0.06em]">
                  {status.today_count}
                </p>
                <p className="mt-2 text-[10px] font-semibold tracking-[0.22em] text-paper/40">今日捕获</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {status.last_error && (
        <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-[12px] text-danger">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-semibold">剪贴板监听报告：</span>
            <span className="break-all">{status.last_error}</span>
          </div>
        </div>
      )}

      <div className="mt-5 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="本机历史"
          value={status.history_count}
          hint="保存于 necto.db，不上传"
          icon="database"
          accent="pine"
        />
        <StatCard
          label="已置顶"
          value={status.pinned_count}
          hint="置顶条目不会被自动清理"
          icon="pinFilled"
          accent="gold"
        />
        <StatCard
          label="本次运行捕获"
          value={status.captures_this_run}
          hint="重启后重新计数"
          icon="spark"
          accent="moss"
        />
        <StatCard
          label="敏感内容跳过"
          value={status.sensitive_skipped}
          hint="系统标记为敏感的内容不会入库"
          icon="shield"
          accent="vermilion"
        />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className={cn(panel, "overflow-hidden")}>
          <div className="flex items-center justify-between gap-4 px-5 pb-1 pt-5">
            <div>
              <p className={eyebrow}>RECENT · 最近</p>
              <h2 className="mt-1.5 font-display text-[22px] font-semibold tracking-[-0.025em] text-ink">刚刚捕获的内容</h2>
            </div>
            <button type="button" className={buttonGhost} onClick={() => onNavigate("history")}>
              全部历史
              <Icon name="arrowRight" size={14} />
            </button>
          </div>

          {recent.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
                <Icon name="history" size={21} />
              </span>
              <p className="mt-4 font-display text-[20px] font-semibold text-ink">还没有捕获。</p>
              <p className="mt-1.5 max-w-[320px] text-[12px] leading-relaxed text-muted">
                复制一段文字试试，或者让 Necto 把当前剪贴板内容收入历史。
              </p>
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-line/70 px-2 pb-2">
              {recent.map((event) => (
                <li key={event.id}>
                  <button
                    type="button"
                    onClick={() => onOpenEvent(event.id)}
                    className="group flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-paper"
                  >
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-muted transition group-hover:bg-vermilion-soft group-hover:text-vermilion-dark">
                      <Icon name="copy" size={14} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[12.5px] leading-relaxed text-ink-soft">
                        {event.preview || "（空白内容）"}
                      </span>
                      <span className="mt-1.5 flex items-center gap-2 text-[10.5px] text-faint">
                        <span>{formatShortDate(event.received_at_ms)}</span>
                        <span className="size-0.5 rounded-full bg-faint" />
                        <span>{event.size_bytes} 字节</span>
                        {event.pinned && (
                          <>
                            <span className="size-0.5 rounded-full bg-faint" />
                            <span className="inline-flex items-center gap-1 text-gold">
                              <Icon name="pinFilled" size={10} /> 已置顶
                            </span>
                          </>
                        )}
                      </span>
                    </span>
                    <Icon name="chevronRight" size={14} className="mt-1.5 shrink-0 text-faint/60 transition group-hover:translate-x-0.5 group-hover:text-vermilion" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <section className={cn(panel, "p-5")}>
            <p className={eyebrow}>THIS DEVICE · 本机</p>
            <h2 className="mt-1.5 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">在这台电脑上</h2>
            <dl className="mt-4 space-y-3 text-[12px]">
              <div>
                <dt className="text-[10.5px] text-faint">设备名称</dt>
                <dd className="mt-0.5 font-medium text-ink-soft">{status.device_name}</dd>
              </div>
              <div>
                <dt className="text-[10.5px] text-faint">系统</dt>
                <dd className="mt-0.5 flex items-center gap-1.5 font-medium text-ink-soft">
                  <Icon name="monitor" size={13} className="text-muted" />
                  {platformLabel(status.platform)}
                </dd>
              </div>
              <div>
                <dt className="text-[10.5px] text-faint">Hub</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-ink-soft">
                  {status.hub_url ? status.hub_url : status.hub_enabled ? "未配置（仅局域网直连）" : "已禁用"}
                </dd>
              </div>
              <div>
                <dt className="text-[10.5px] text-faint">最近捕获</dt>
                <dd className="mt-0.5 font-medium text-ink-soft">{formatRelativeTime(status.last_capture_ms)}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-[22px] border border-gold/20 bg-gold-soft/55 p-5">
            <div className="flex items-center gap-2">
              <Icon name="alert" size={15} className="text-gold" />
              <p className="text-[11px] font-semibold tracking-wide text-ink-soft">关于跨端同步</p>
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft/80">{status.sync_note}</p>
            <button
              type="button"
              onClick={() => onNavigate("devices")}
              className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-vermilion-dark transition hover:text-vermilion"
            >
              查看设备状态
              <Icon name="arrowRight" size={13} />
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
