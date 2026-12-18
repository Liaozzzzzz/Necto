import type { ReactNode } from "react";

interface PageHeaderProps {
  eyebrow: string;
  title: ReactNode;
  description: string;
  actions?: ReactNode;
}

export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-7 flex flex-wrap items-end justify-between gap-5">
      <div className="min-w-0 max-w-[680px]">
        <p className="mb-2.5 text-[10.5px] font-semibold uppercase tracking-[0.24em] text-vermilion">
          {eyebrow}
        </p>
        <h1 className="font-display text-[34px] font-semibold leading-[1.16] tracking-[-0.04em] text-ink">
          {title}
        </h1>
        <p className="mt-2.5 max-w-[600px] text-[13px] leading-relaxed text-muted">{description}</p>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
