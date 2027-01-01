import type { AuditEntry } from '@necto/web-shared';
import { cn } from '@/lib/cn';
import { actionLabel, formatDateTime, resultLabel, shortId } from '@/lib/format';
import { StatusBadge } from '@/components/status-badge';
import { EmptyState } from '@/components/empty-state';

export function AuditTable({
  entries,
  detailed = false,
  compact = false,
  caption = '最近操作记录',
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
        title="还没有操作记录"
        description="管理员登录、设备操作和发送等操作会记录在这里，不包含内容正文或密钥。"
      />
    );
  }
  return (
    <div className="w-full overflow-x-auto">
      <table
        className={cn('w-full border-collapse text-left text-xs', compact ? 'min-w-0 table-fixed' : 'min-w-[600px]')}
      >
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th
              scope="col"
              className={cn(
                'border-b border-line px-3 pb-2.5 font-mono text-caption font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted',
                compact && 'w-[33%] !px-2',
              )}
            >
              时间
            </th>
            <th
              scope="col"
              className={cn(
                'border-b border-line px-3 pb-2.5 font-mono text-caption font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted',
                compact && 'w-[43%] !px-2',
              )}
            >
              操作
            </th>
            {detailed && (
              <th
                scope="col"
                className="border-b border-line px-3 pb-2.5 font-mono text-caption font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted"
              >
                对象
              </th>
            )}
            <th
              scope="col"
              className={cn(
                'border-b border-line px-3 pb-2.5 font-mono text-caption font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted',
                compact && 'w-[24%] !px-2',
              )}
            >
              结果
            </th>
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {entries.map((entry) => {
            const successful = entry.result === 'ok' || entry.result === '';
            return (
              <tr key={entry.id} className="transition-colors hover:bg-paper/55">
                <td
                  className={cn(
                    'whitespace-nowrap border-b border-line/65 px-3 py-3.5 align-middle tabular-nums text-muted',
                    compact && '!px-2',
                  )}
                >
                  <time dateTime={new Date(entry.ts_ms).toISOString()}>{formatDateTime(entry.ts_ms)}</time>
                </td>
                <td
                  className={cn('border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft', compact && '!px-2')}
                >
                  <div className="flex flex-col items-start">
                    <strong className="text-xs font-semibold">{actionLabel(entry.action)}</strong>
                  </div>
                </td>
                {detailed && (
                  <td className="border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft">
                    <div className="flex flex-col items-start">
                      <span className="max-w-[250px] truncate">{entry.target || '—'}</span>
                      {entry.actor && (
                        <code className="mt-0.5 block text-caption leading-[1.5] text-muted" title={entry.actor}>
                          操作者 {shortId(entry.actor, 8)}
                        </code>
                      )}
                    </div>
                  </td>
                )}
                <td className={cn('border-b border-line/65 px-3 py-3.5 align-middle', compact && '!px-2')}>
                  <StatusBadge tone={successful ? 'success' : 'danger'}>{resultLabel(entry.result)}</StatusBadge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
