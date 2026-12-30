import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  description?: string;
  actions?: ReactNode;
}

/**
 * Page header: a 30px display title with one supporting line underneath and
 * optional actions aligned to the baseline on the right. Description is never
 * truncated — it explains what the page is for.
 */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex min-h-[52px] flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 max-w-[780px]">
        <h1 className="font-display text-[30px] font-bold leading-[1.08] tracking-[-0.035em] text-ink">
          {title}
        </h1>
        {description && (
          <p className="mt-2 text-[13px] leading-relaxed text-muted">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
