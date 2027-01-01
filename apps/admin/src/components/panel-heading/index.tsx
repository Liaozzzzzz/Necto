import type { ReactNode } from 'react';
import { panelHeading } from '@/styles/ui';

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
        <h2 className="font-display text-heading font-semibold leading-[1.25] tracking-[-0.025em] text-ink">{title}</h2>
        {description && <p className="mt-1 text-xs leading-[1.6] text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0 pt-1">{action}</div>}
    </div>
  );
}
