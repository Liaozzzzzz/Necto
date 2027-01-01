import { useMemo, useState } from 'react';
import type { DashboardData } from '@/lib/types';
import { actionLabel, resultLabel } from '@/lib/format';
import { cn } from '@/lib/cn';
import { PageHeader, PanelHeading, EmptyState, AuditTable } from '@/components';
import { buttonQuiet, buttonSmall, panel } from '@/styles/ui';
import { Icon } from '@/components';
import { Select } from '@/components';

const filters: { value: string; label: string; matches: (action: string) => boolean }[] = [
  { value: 'all', label: '全部操作', matches: () => true },
  {
    value: 'auth',
    label: '管理员登录与退出',
    matches: (action) => ['admin.login.ok', 'admin.login.fail', 'admin.logout'].includes(action),
  },
  {
    value: 'accounts',
    label: '管理员账号与密码',
    matches: (action) => action.startsWith('admin.account.') || action === 'admin.passwd.change',
  },
  {
    value: 'devices',
    label: '设备与密钥',
    matches: (action) => action.startsWith('device.') || action.startsWith('key.') || action.startsWith('pair.'),
  },
  { value: 'web', label: '浏览器成员与发送', matches: (action) => action.startsWith('web.') },
];

export function AuditPage({ data }: { data: DashboardData }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const entries = data.audit;

  const visible = useMemo(() => {
    const matcher = filters.find((item) => item.value === filter)?.matches ?? (() => true);
    const needle = query.trim().toLocaleLowerCase('zh-CN');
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
        .join(' ')
        .toLocaleLowerCase('zh-CN');
      return haystack.includes(needle);
    });
  }, [entries, filter, query]);

  return (
    <>
      <PageHeader
        eyebrow="AUDIT · 审计"
        title="审计"
        description="记录管理员登录、设备配对和发送等操作，不包含内容正文或密钥。记录只追加，管理员无法删除。"
      />

      <section className={panel} aria-labelledby="audit-list-title">
        <PanelHeading
          title="操作记录"
          description={`当前显示 ${visible.length} 条，已加载最近 ${entries.length} 条`}
          action={
            <span className="inline-flex items-center gap-1.5 font-mono text-caption tracking-[0.04em] whitespace-nowrap text-muted">
              <Icon name="lock" size={14} /> 只追加
            </span>
          }
        />
        <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
          <Select
            label="按操作类型筛选"
            value={filter}
            options={filters.map((item) => ({ value: item.value, label: item.label }))}
            onChange={setFilter}
            className="w-[190px]"
          />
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
            title="还没有操作记录"
            description="创建账号、登录管理台或接入设备后，相关操作会按时间顺序显示在这里。"
          />
        ) : visible.length === 0 ? (
          <EmptyState
            compact
            icon="search"
            title="没有符合条件的记录"
            description="换个关键词，或将操作类型改回“全部操作”。"
            action={
              <button
                type="button"
                className={cn(buttonQuiet, buttonSmall)}
                onClick={() => {
                  setFilter('all');
                  setQuery('');
                }}
              >
                清除筛选
              </button>
            }
          />
        ) : (
          <AuditTable entries={visible} detailed caption="操作记录" />
        )}
      </section>
    </>
  );
}
