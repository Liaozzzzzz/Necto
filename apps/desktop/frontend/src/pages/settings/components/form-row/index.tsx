import type { ReactNode } from 'react';
import { Icon } from '@/components/icon';
import { Tooltip } from '@/components/tooltip';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** Shared label/description + control row used by settings-style panels. */
export function FormRow({
  title,
  hint,
  description,
  children,
}: {
  title: string;
  /** Extra context shown by a hover/focus information icon after the title. */
  hint?: ReactNode;
  description?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-6 border-b border-line/60 py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          <p className="text-body font-medium text-ink-soft">{title}</p>
          {hint ? (
            <Tooltip title={hint}>
              <button
                type="button"
                aria-label={`${title} · ${t('common:more-info')}`}
                className="grid size-5 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-paper-deep hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vermilion/30"
              >
                <Icon name="info" size={13} />
              </button>
            </Tooltip>
          ) : null}
        </div>
        {description && <p className="mt-1 max-w-[520px] text-caption leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="flex shrink-0 items-center justify-end">{children}</div>
    </div>
  );
}
