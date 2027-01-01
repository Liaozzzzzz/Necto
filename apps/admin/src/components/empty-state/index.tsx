import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from '@/components/icon';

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
        'flex flex-col items-center justify-center px-5 py-8 text-center',
        compact ? 'min-h-[200px] !py-5' : 'min-h-[300px]',
      )}
    >
      <div className="relative mb-[18px] grid size-24 place-items-center" aria-hidden="true">
        <span className="absolute size-[66px] rotate-[32deg] rounded-[50%] border border-line-strong" />
        <span className="absolute size-[66px] -rotate-[32deg] rounded-[50%] border border-vermilion/35" />
        <span className="relative z-10 inline-grid size-[46px] place-items-center rounded-[15px] border border-line bg-paper text-pine-700 shadow-lg shadow-ink/10">
          <Icon name={icon} size={25} />
        </span>
      </div>
      <h3 className="font-display text-heading font-semibold tracking-[-0.02em]">{title}</h3>
      <p className="mt-2 max-w-[470px] text-body leading-[1.8] text-muted">{description}</p>
      {action && <div className="mt-[18px]">{action}</div>}
    </div>
  );
}
