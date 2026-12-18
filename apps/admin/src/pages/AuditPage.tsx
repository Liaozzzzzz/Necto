import { useMemo, useState } from "react";
import type { DashboardData } from "../lib/types";
import { actionLabel, resultLabel } from "../lib/format";
import { cn } from "../lib/cn";
import { PageHeader, PanelHeading, EmptyState, AuditTable } from "../components/Ui";
import { buttonQuiet, buttonSmall, panel } from "../components/uiStyles";
import { Icon } from "../components/Icon";

const filters: { value: string; label: string; matches: (action: string) => boolean }[] = [
  { value: "all", label: "全部活动", matches: () => true },
  {
    value: "auth",
    label: "管理员登录与退出",
    matches: (action) => ["admin.login.ok", "admin.login.fail", "admin.logout"].includes(action),
  },
  {
    value: "accounts",
    label: "管理员账号与口令",
    matches: (action) => action.startsWith("admin.account.") || action === "admin.passwd.change",
  },
  {
    value: "devices",
    label: "设备与密钥",
    matches: (action) =>
      action.startsWith("device.") || action.startsWith("key.") || action.startsWith("pair."),
  },
  { value: "web", label: "Web 成员与发送", matches: (action) => action.startsWith("web.") },
];

export function AuditPage({ data }: { data: DashboardData }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const entries = data.audit;

  const visible = useMemo(() => {
    const matcher = filters.find((item) => item.value === filter)?.matches ?? (() => true);
    const needle = query.trim().toLocaleLowerCase("zh-CN");
    return entries.filter((entry) => {
      if (!matcher(entry.action)) return false;
      if (!needle) return true;
      const haystack = [
        entry.action,
        actionLabel(entry.action),
        entry.target,
        entry.actor,
        resultLabel(entry.result),
        entry.detail,
      ]
        .join(" ")
        .toLocaleLowerCase("zh-CN");
      return haystack.includes(needle);
    });
  }, [entries, filter, query]);

  return (
    <>
      <PageHeader
        eyebrow="AUDIT · 审计"
        title={<>每一次动作，<em>都有回响。</em></>}
        description="审计只追加、不记录正文与密钥。即使管理员也只能读取，不能从这里抹去记录。"
      />

      <section className={panel} aria-labelledby="audit-list-title">
        <PanelHeading
          title="活动记录"
          description={`显示 ${visible.length} / 最近 ${entries.length} 条`}
          action={
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.04em] whitespace-nowrap text-muted">
              <Icon name="lock" size={14} /> 只追加
            </span>
          }
        />
        <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
          <label className="flex flex-col gap-[7px]">
            <span className="sr-only">按活动类型筛选</span>
            <select
              className="h-10 min-w-[170px] rounded-[10px] border border-line bg-[#fffdf8] px-3 text-[13px] text-ink-soft outline-none focus:border-pine-700 focus:ring-4 focus:ring-pine-700/10"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              {filters.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="relative flex min-w-[230px] flex-1 items-center">
            <span className="sr-only">搜索审计记录</span>
            <Icon name="search" size={18} className="pointer-events-none absolute left-3 text-muted" />
            <input
              className="h-10 w-full rounded-[10px] border border-line bg-[#fffdf8] pl-[37px] pr-3 text-xs outline-none placeholder:text-faint focus:border-pine-700 focus:ring-4 focus:ring-pine-700/10"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索操作、对象或结果…"
            />
          </label>
        </div>
        {entries.length === 0 ? (
          <EmptyState
            icon="audit"
            title="还没有审计记录"
            description="创建账号、登录管理台或接入设备之后，相关动作会按时间顺序出现在这里。"
          />
        ) : visible.length === 0 ? (
          <EmptyState
            compact
            icon="search"
            title="没有符合条件的记录"
            description="换一个关键词，或把活动类型改回“全部活动”。"
            action={
              <button
                type="button"
                className={cn(buttonQuiet, buttonSmall)}
                onClick={() => { setFilter("all"); setQuery(""); }}
              >
                清除筛选
              </button>
            }
          />
        ) : (
          <AuditTable entries={visible} detailed caption="审计活动记录" />
        )}
      </section>
    </>
  );
}
