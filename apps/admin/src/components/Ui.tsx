import type { ReactNode } from "react";
import type { AuditEntry } from "@necto/web-shared";
import { cn } from "../lib/cn";
import { actionLabel, formatDateTime, resultLabel, shortId } from "../lib/format";
import { Icon, type IconName } from "./Icon";
import {
  badgeClass,
  buttonQuiet,
  buttonSmall,
  eyebrow,
  panelHeading,
  type Tone,
} from "./uiStyles";

export type { Tone } from "./uiStyles";

export function StatusBadge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={badgeClass(tone)}>
      <span className="size-[5px] rounded-full bg-current" aria-hidden="true" />
      {children}
    </span>
  );
}

interface PageHeaderProps {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ eyebrow: kicker, title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-7 flex flex-col items-start justify-between gap-4 min-[761px]:mb-[30px] min-[761px]:flex-row min-[761px]:items-end min-[761px]:gap-6">
      <div className="max-w-[800px]">
        <p className={eyebrow}>{kicker}</p>
        <h1 className="font-display text-[clamp(32px,4vw,51px)] font-semibold leading-[1.18] tracking-[-0.045em] text-ink [&_em]:not-italic [&_em]:text-vermilion">
          {title}
        </h1>
        {description && (
          <p className="mt-3 max-w-[690px] text-sm leading-[1.85] text-muted">{description}</p>
        )}
      </div>
      {actions && <div className="shrink-0 pb-1">{actions}</div>}
    </header>
  );
}

interface EmptyStateProps {
  icon: IconName;
  title: string;
  description: string;
  action?: ReactNode;
  compact?: boolean;
}

export function EmptyState({ icon, title, description, action, compact = false }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-5 py-8 text-center",
        compact ? "min-h-[200px] !py-5" : "min-h-[300px]",
      )}
    >
      <div className="relative mb-[18px] grid size-24 place-items-center" aria-hidden="true">
        <span className="absolute size-[66px] rotate-[32deg] rounded-[50%] border border-line-strong" />
        <span className="absolute size-[66px] -rotate-[32deg] rounded-[50%] border border-vermilion/35" />
        <span className="relative z-10 inline-grid size-[46px] place-items-center rounded-[15px] border border-line bg-paper text-pine-700 shadow-lg shadow-ink/10">
          <Icon name={icon} size={25} />
        </span>
      </div>
      <h3 className="font-display text-[22px] font-semibold tracking-[-0.02em]">{title}</h3>
      <p className="mt-2 max-w-[470px] text-[13px] leading-[1.8] text-muted">{description}</p>
      {action && <div className="mt-[18px]">{action}</div>}
    </div>
  );
}

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      className="mb-5 flex items-start gap-3 rounded-[14px] border border-[#e9c2b9] bg-danger-soft px-4 py-3.5 text-xs text-danger"
      role="alert"
    >
      <Icon name="alert" size={20} className="mt-0.5 shrink-0" />
      <div className="flex-1">
        <strong className="mb-0.5 block text-[13px]">无法刷新管理台数据</strong>
        <p className="leading-[1.6]">{message}</p>
      </div>
      {onRetry && (
        <button type="button" className={cn(buttonQuiet, buttonSmall, "shrink-0")} onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
}

export function PanelHeading({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className={panelHeading}>
      <div>
        <h2 className="font-display text-[23px] font-semibold leading-[1.25] tracking-[-0.025em] text-ink">
          {title}
        </h2>
        {description && <p className="mt-1 text-xs leading-[1.6] text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0 pt-1">{action}</div>}
    </div>
  );
}

export function AuditTable({
  entries,
  detailed = false,
  compact = false,
  caption = "最近审计记录",
}: {
  entries: AuditEntry[];
  detailed?: boolean;
  compact?: boolean;
  caption?: string;
}) {
  if (entries.length === 0) {
    return (
      <EmptyState
        compact
        icon="audit"
        title="暂时没有活动记录"
        description="管理员登录、设备操作和发送动作会留下脱敏的审计痕迹。"
      />
    );
  }
  return (
    <div className="w-full overflow-x-auto">
      <table
        className={cn(
          "w-full border-collapse text-left text-xs",
          compact ? "min-w-0 table-fixed" : "min-w-[600px]",
        )}
      >
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={cn("border-b border-line px-3 pb-2.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted", compact && "w-[33%] !px-2")}>
              时间
            </th>
            <th scope="col" className={cn("border-b border-line px-3 pb-2.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted", compact && "w-[43%] !px-2")}>
              活动
            </th>
            {detailed && (
              <th scope="col" className="border-b border-line px-3 pb-2.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted">
                对象
              </th>
            )}
            <th scope="col" className={cn("border-b border-line px-3 pb-2.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted", compact && "w-[24%] !px-2")}>
              结果
            </th>
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {entries.map((entry) => {
            const successful = entry.result === "ok" || entry.result === "";
            return (
              <tr key={entry.id} className="transition-colors hover:bg-paper/55">
                <td className={cn("whitespace-nowrap border-b border-line/65 px-3 py-3.5 align-middle tabular-nums text-muted", compact && "!px-2")}>
                  <time dateTime={new Date(entry.ts_ms).toISOString()}>{formatDateTime(entry.ts_ms)}</time>
                </td>
                <td className={cn("border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft", compact && "!px-2")}>
                  <div className="flex flex-col items-start">
                    <strong className="text-xs font-semibold">{actionLabel(entry.action)}</strong>
                    <code className="mt-0.5 block text-[10px] leading-[1.5] text-muted">{entry.action}</code>
                  </div>
                </td>
                {detailed && (
                  <td className="border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft">
                    <div className="flex flex-col items-start">
                      <span className="max-w-[250px] truncate">{entry.target || "—"}</span>
                      {entry.actor && (
                        <code className="mt-0.5 block text-[10px] leading-[1.5] text-muted" title={entry.actor}>
                          设备 {shortId(entry.actor, 8)}
                        </code>
                      )}
                    </div>
                  </td>
                )}
                <td className={cn("border-b border-line/65 px-3 py-3.5 align-middle", compact && "!px-2")}>
                  <StatusBadge tone={successful ? "success" : "danger"}>
                    {resultLabel(entry.result)}
                  </StatusBadge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Skeleton({ className }: { className: string }) {
  return <div className={cn("animate-pulse rounded-[9px] bg-paper-deep", className)} />;
}

export function PageSkeleton() {
  return (
    <div className="pt-2" aria-label="正在加载管理台数据" aria-busy="true">
      <Skeleton className="h-2.5 w-[150px]" />
      <Skeleton className="mt-4 h-12 w-[min(560px,77%)] rounded-xl" />
      <Skeleton className="mt-4 h-[15px] w-[min(650px,91%)]" />
      <div className="mt-9 grid grid-cols-2 gap-3.5 xl:grid-cols-4">
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
      </div>
      <Skeleton className="mt-5 h-[310px] rounded-[20px]" />
    </div>
  );
}
