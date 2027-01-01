import type { ReactNode } from 'react';
import { eyebrow } from '@/styles/ui';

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
        {description && <p className="mt-3 max-w-[690px] text-sm leading-[1.85] text-muted">{description}</p>}
      </div>
      {actions && <div className="shrink-0 pb-1">{actions}</div>}
    </header>
  );
}
