import type { ReactNode } from "react";

/** Shared label/description + control row used by settings-style panels. */
export function FormRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line/60 py-4 first:pt-1 last:border-b-0 last:pb-1">
      <div className="min-w-0">
        <p className="text-body font-medium text-ink-soft">{title}</p>
        {description && (
          <p className="mt-1 max-w-[520px] text-caption leading-relaxed text-muted">{description}</p>
        )}
      </div>
      <div className="shrink-0 pt-0.5">{children}</div>
    </div>
  );
}
