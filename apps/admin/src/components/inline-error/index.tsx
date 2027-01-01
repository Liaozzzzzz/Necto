import { cn } from '@/lib/cn';
import { Icon } from '@/components/icon';
import { buttonQuiet, buttonSmall } from '@/styles/ui';

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      className="mb-5 flex items-start gap-3 rounded-[14px] border border-[#e9c2b9] bg-danger-soft px-4 py-3.5 text-xs text-danger"
      role="alert"
    >
      <Icon name="alert" size={20} className="mt-0.5 shrink-0" />
      <div className="flex-1">
        <strong className="mb-0.5 block text-body">无法加载管理台数据</strong>
        <p className="leading-[1.6]">{message}</p>
      </div>
      {onRetry && (
        <button type="button" className={cn(buttonQuiet, buttonSmall, 'shrink-0')} onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
}
