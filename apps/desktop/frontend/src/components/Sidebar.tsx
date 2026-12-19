import { formatPauseRemaining } from "../lib/format";
import type { DesktopStatus, PageKey } from "../lib/types";
import { desktop } from "../lib/bridge";
import { Brand } from "./Brand";
import { Icon, type IconName } from "./Icon";
import { cn } from "../lib/cn";

const navItems: Array<{ key: PageKey; label: string; description: string; icon: IconName }> = [
  { key: "overview", label: "总览", description: "今日与最近捕获", icon: "overview" },
  { key: "history", label: "剪贴板历史", description: "本机保存的全部条目", icon: "history" },
  { key: "files", label: "文件历史", description: "发出的文件与收到的文件", icon: "files" },
  { key: "folders", label: "文件夹同步", description: "增量同步、版本与回收站", icon: "files" },
  { key: "devices", label: "设备", description: "身份、配对与在线状态", icon: "devices" },
  { key: "settings", label: "设置", description: "监听、启动与配置文件", icon: "settings" },
];

interface SidebarProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  status: DesktopStatus | null;
}

function watchState(status: DesktopStatus | null): { label: string; dot: string; text: string } {
  if (!status) return { label: "正在连接", dot: "bg-faint", text: "正在读取本机状态…" };
  if (!status.paired) {
    return { label: "未连接 NAS", dot: "bg-gold", text: "完成配对后才会开始监听" };
  }
  if (status.paused) {
    const remaining = status.paused_until_ms
      ? `${formatPauseRemaining(status.paused_until_ms)}后恢复`
      : "手动恢复后继续";
    return { label: "已暂停", dot: "bg-gold", text: remaining };
  }
  if (!status.clipboard_enabled) {
    return { label: "监听已关闭", dot: "bg-faint", text: "可在设置中重新开启" };
  }
  if (status.last_error) {
    return { label: "监听异常", dot: "bg-vermilion", text: "请到总览查看错误详情" };
  }
  return {
    label: "正在监听",
    dot: "bg-moss",
    text: status.online ? "加密同步到已配对设备" : "已配对，等待 hub 连接",
  };
}

export function Sidebar({ page, onNavigate, status }: SidebarProps) {
  const state = watchState(status);
  return (
    <aside className="relative flex h-full w-[238px] shrink-0 flex-col overflow-hidden bg-pine-950 text-paper">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_15%_-5%,rgba(214,90,58,0.22),transparent_57%)]" />
      <div
        className="drag-region relative z-10 h-10 shrink-0"
        onDoubleClick={() => desktop.toggleMaximiseWindow()}
      />
      <div className="relative px-6 pb-7 pt-2">
        <Brand />
        <p className="mt-5 max-w-[150px] font-display text-[13px] italic leading-relaxed text-paper/45">
          Tie your devices into one knot.
        </p>
      </div>

      <div className="relative flex-1 overflow-y-auto px-3.5">
        <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-paper/30">
          工作区
        </p>
        <nav aria-label="主导航" className="flex flex-col gap-1">
          {navItems.map((item) => {
            const active = page === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onNavigate(item.key)}
                className={cn(
                  "group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                  active
                    ? "bg-paper/10 text-paper shadow-[inset_0_0_0_1px_rgba(244,240,231,0.08)]"
                    : "text-paper/55 hover:bg-paper/[0.055] hover:text-paper/90",
                )}
              >
                {active && (
                  <span className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-full bg-vermilion" />
                )}
                <span
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-lg transition-colors",
                    active ? "bg-vermilion text-white" : "bg-paper/[0.06] text-paper/55 group-hover:text-paper/85",
                  )}
                >
                  <Icon name={item.icon} size={17} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[13.5px] font-medium">{item.label}</span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-paper/33">{item.description}</span>
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="relative px-4 pb-5">
        <div className="rounded-2xl border border-paper/10 bg-paper/[0.055] p-4">
          <div className="flex items-center gap-2">
            <span className={cn("size-2 rounded-full", state.dot)} />
            <span className="text-[12px] font-semibold tracking-wide text-paper/90">{state.label}</span>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-paper/43">{state.text}</p>
          <div className="mt-3.5 flex items-center justify-between border-t border-paper/10 pt-3 text-[10px] text-paper/33">
            <span>{status?.paired ? status.online ? "已连接" : "离线" : "未连接 NAS"}</span>
            <span className="font-mono">v{status?.version ?? "…"}</span>
          </div>
        </div>
        <p className="mt-3 px-1 text-[10px] leading-relaxed text-paper/25">
          {status?.paired
            ? status.online
              ? "已连接 hub，新的剪贴板与文件会端到端加密同步。"
              : "已配对但暂时离线，恢复连接后 outbox 会自动补发。"
            : "尚未连接 NAS，完成配对前不会监听或同步。"}
        </p>
      </div>
    </aside>
  );
}
