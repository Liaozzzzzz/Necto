import type { ReactNode } from "react";
import type { PageKey } from "../lib/types";
import type { AdminSession } from "../lib/session";
import { cn } from "../lib/cn";
import { APP_VERSION } from "../lib/version";
import { Brand } from "./Brand";
import { Icon, type IconName } from "./Icon";
import { iconButton } from "./uiStyles";

interface AppShellProps {
  session: AdminSession;
  page: PageKey | "notFound";
  onNavigate: (page: PageKey) => void;
  onLogout: () => void;
  loggingOut: boolean;
  onRefresh: () => void;
  refreshing: boolean;
  lastUpdated: number;
  children: ReactNode;
}

const primaryNav: { key: PageKey; label: string; icon: IconName }[] = [
  { key: "overview", label: "总览", icon: "overview" },
  { key: "devices", label: "设备", icon: "devices" },
  { key: "queue", label: "队列", icon: "queue" },
  { key: "storage", label: "存储", icon: "storage" },
  { key: "audit", label: "审计", icon: "audit" },
  { key: "settings", label: "队列设置", icon: "settings" },
];

const routeLabels: Record<PageKey | "notFound", string> = {
  overview: "总览",
  devices: "设备",
  queue: "队列",
  storage: "存储",
  audit: "审计",
  send: "发送",
  settings: "队列设置",
  notFound: "页面未找到",
};

function updatedLabel(timestamp: number): string {
  if (!timestamp) return "正在同步…";
  const date = new Date(timestamp);
  return `更新于 ${date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })}`;
}

const navItemBase =
  "relative flex w-full items-center gap-3 rounded-xl border border-transparent px-3 py-2.5 text-left text-[13px] font-medium text-paper/65 transition hover:bg-paper/5 hover:text-paper " +
  "max-[960px]:w-[46px] max-[960px]:justify-center max-[960px]:px-0 max-[960px]:py-3 " +
  "max-[760px]:h-9 max-[760px]:min-h-9 max-[760px]:w-[38px] max-[760px]:py-2 max-[390px]:w-[34px]";
const navItemActive = "border-paper/10 bg-paper/10 font-semibold text-paper";
const navMarker =
  "absolute -right-px top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-l-[3px] bg-vermilion " +
  "max-[760px]:bottom-[-9px] max-[760px]:left-1/2 max-[760px]:right-auto max-[760px]:top-auto " +
  "max-[760px]:h-0.5 max-[760px]:w-[15px] max-[760px]:-translate-x-1/2 max-[760px]:translate-y-0";

export function AppShell({
  session,
  page,
  onNavigate,
  onLogout,
  loggingOut,
  onRefresh,
  refreshing,
  lastUpdated,
  children,
}: AppShellProps) {
  const initial = session.username.trim().slice(0, 1).toLocaleUpperCase("zh-CN") || "N";

  return (
    <div className="flex min-h-screen max-[760px]:block">
      <a
        className="fixed left-2 top-2 z-[100] -translate-y-[160%] rounded-lg bg-vermilion px-4 py-2.5 text-[13px] text-white transition focus:translate-y-0"
        href="#main-content"
      >
        跳到主要内容
      </a>

      <aside
        className={cn(
          "sticky top-0 z-30 flex h-screen w-[248px] flex-none flex-col overflow-hidden bg-pine-900 px-[17px] pb-[18px] pt-[25px] text-paper",
          "max-[960px]:w-[78px] max-[960px]:items-center",
          "max-[760px]:relative max-[760px]:h-auto max-[760px]:w-full max-[760px]:flex-row max-[760px]:gap-1.5 max-[760px]:px-3 max-[760px]:py-2.5",
        )}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 top-0 -z-10 size-64 rounded-full bg-vermilion/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 bottom-[15%] -z-10 size-64 rounded-full border border-paper/5 shadow-[0_0_0_38px_rgb(244_240_231/0.02),0_0_0_76px_rgb(244_240_231/0.015)]"
        />

        <div className="relative flex items-center gap-2.5 px-1 max-[960px]:justify-center max-[960px]:px-0">
          <button
            type="button"
            className="inline-flex border-0 bg-transparent p-0 text-left focus-visible:outline-none"
            onClick={() => onNavigate("overview")}
            aria-label="返回总览"
          >
            <Brand inverted size={38} wordmarkClassName="max-[960px]:hidden" />
          </button>
          <span className="ml-auto rounded-full border border-paper/15 px-2 py-[3px] text-[9px] tracking-[0.05em] whitespace-nowrap text-paper/50 max-[960px]:hidden">
            服务器管理台
          </span>
        </div>

        <nav
          className="relative mt-10 flex flex-col gap-1 max-[960px]:mt-9 max-[960px]:w-full max-[960px]:items-center max-[760px]:m-0 max-[760px]:w-auto max-[760px]:flex-1 max-[760px]:flex-row max-[760px]:justify-center max-[760px]:gap-0.5"
          aria-label="管理台导航"
        >
          <p className="mx-3 mb-2 font-mono text-[9px] font-semibold uppercase tracking-[0.18em] text-paper/35 max-[960px]:hidden">
            管理
          </p>
          {primaryNav.map((item) => {
            const active = page === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={cn(navItemBase, active && navItemActive)}
                aria-current={active ? "page" : undefined}
                onClick={() => onNavigate(item.key)}
              >
                <Icon
                  name={item.icon}
                  size={20}
                  className={cn("shrink-0", active ? "text-[#f2a481] opacity-100" : "opacity-85")}
                />
                <span className="max-[960px]:hidden">{item.label}</span>
                {active && <i className={navMarker} aria-hidden="true" />}
              </button>
            );
          })}
          <p className="mx-3 mb-2 mt-6 font-mono text-[9px] font-semibold uppercase tracking-[0.18em] text-paper/35 max-[960px]:my-3 max-[960px]:h-px max-[960px]:w-[18px] max-[960px]:bg-paper/15 max-[960px]:text-transparent max-[760px]:hidden">
            发送内容
          </p>
          <button
            type="button"
            className={cn(
              navItemBase,
              page === "send" && navItemActive,
            )}
            aria-current={page === "send" ? "page" : undefined}
            onClick={() => onNavigate("send")}
          >
            <Icon
              name="send"
              size={20}
              className={cn("shrink-0", page === "send" ? "text-[#f2a481] opacity-100" : "opacity-85")}
            />
            <span className="max-[960px]:hidden">发送</span>
            <span
              className="ml-auto inline-grid place-items-center text-[#c5a161] max-[960px]:absolute max-[960px]:right-0.5 max-[960px]:top-0.5"
              title="需先配对浏览器成员"
            >
              <Icon name="lock" size={13} />
            </span>
            {page === "send" && <i className={navMarker} aria-hidden="true" />}
          </button>
        </nav>

        <div className="relative mt-auto max-[960px]:w-full max-[760px]:mt-0 max-[760px]:w-auto">
          <div className="flex items-center gap-1.5 px-3 pb-3 text-[10px] text-paper/55 max-[960px]:justify-center max-[960px]:px-0 max-[760px]:hidden">
            <span className="size-1.5 rounded-full bg-[#6bb98a] animate-pulse-dot" aria-hidden="true" />
            <span className="max-[960px]:hidden">服务器在线</span>
            <small className="ml-auto font-mono text-[9px] text-paper/30 max-[960px]:hidden">
              v{APP_VERSION}
            </small>
          </div>
          <div className="flex items-center gap-2.5 rounded-[15px] border border-paper/10 bg-paper/5 p-2.5 max-[960px]:w-full max-[960px]:flex-col max-[960px]:gap-2 max-[960px]:border-transparent max-[960px]:bg-transparent max-[960px]:px-1 max-[960px]:py-2 max-[760px]:w-auto max-[760px]:flex-row max-[760px]:gap-1.5 max-[760px]:p-0">
            <span
              className="inline-grid size-[34px] flex-none place-items-center rounded-[11px] bg-linear-to-br from-[#e47b56] to-vermilion-dark font-display text-base font-bold text-[#fff7ed] max-[760px]:size-[30px] max-[760px]:rounded-[9px] max-[760px]:text-sm"
              aria-hidden="true"
            >
              {initial}
            </span>
            <div className="flex min-w-0 flex-1 flex-col leading-[1.25] max-[960px]:hidden">
              <strong className="truncate text-xs font-semibold text-paper" title={session.username}>
                {session.username}
              </strong>
              <span className="text-[9px] text-paper/45">管理员会话</span>
            </div>
            <button
              type="button"
              className={cn(
                iconButton,
                "size-8 border-paper/15 bg-transparent text-paper/65 hover:border-paper/30 hover:bg-paper/10 hover:text-paper",
              )}
              onClick={onLogout}
              disabled={loggingOut}
              aria-label="退出登录"
              title="退出登录"
            >
              <Icon
                name={loggingOut ? "spinner" : "logout"}
                size={18}
                className={loggingOut ? "animate-spin" : undefined}
              />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex min-h-[62px] items-center justify-between gap-4 border-b border-line/75 bg-paper/85 px-[clamp(20px,3.2vw,46px)] backdrop-blur-xl max-[760px]:top-[52px] max-[760px]:min-h-[51px] max-[760px]:px-4">
          <div className="flex items-center gap-2.5 text-xs text-muted" aria-label="当前位置">
            <span className="font-mono text-[10px] tracking-[0.1em]">服务器</span>
            <i className="not-italic text-faint" aria-hidden="true">/</i>
            <strong className="font-semibold text-ink-soft">{routeLabels[page]}</strong>
          </div>
          <div className="flex items-center gap-3">
            <span
              className="text-[11px] tabular-nums whitespace-nowrap text-muted max-[960px]:hidden"
              aria-live="polite"
            >
              {updatedLabel(lastUpdated)}
            </span>
            <button
              type="button"
              className={iconButton}
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="刷新数据"
              title="刷新数据"
            >
              <Icon name="refresh" size={18} className={refreshing ? "animate-spin" : undefined} />
            </button>
          </div>
        </header>

        <main
          id="main-content"
          className="flex-1 px-[clamp(20px,3.2vw,46px)] pb-[30px] pt-[clamp(26px,3.7vw,52px)] outline-none max-[760px]:px-4 max-[760px]:py-6"
          tabIndex={-1}
        >
          <div className="mx-auto w-full max-w-[1380px] animate-fade-up">{children}</div>
          <footer className="mx-auto flex max-w-[1380px] justify-between gap-4 px-[clamp(20px,3.2vw,46px)] pb-6 text-[9px] tracking-[0.08em] text-faint max-[760px]:px-4 max-[760px]:pb-5">
            <span>Necto · 结绳</span>
            <span className="max-[760px]:hidden">把设备系成一个结。</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
