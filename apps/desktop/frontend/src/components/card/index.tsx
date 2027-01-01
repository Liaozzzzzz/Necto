import { Children, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { panel } from '@/lib/ui';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** Small uppercase section label above the title, matching PageHeader. */
  eyebrow?: ReactNode;
  /** Ant-style card title. Receives the standard title typography unless overridden. */
  title?: ReactNode;
  /** Optional secondary line below the title. */
  description?: ReactNode;
  /** Actions aligned to the right of the header, e.g. a filter or button. */
  extra?: ReactNode;
  /** Footer below the body, separated from it by a divider. */
  footer?: ReactNode;
  /** Ant-style equal-width actions at the bottom, separated by vertical dividers. */
  actions?: ReactNode[];
  size?: 'default' | 'small';
  /** `outlined` is the default surface; `borderless` removes the outer stroke. */
  variant?: 'outlined' | 'borderless';
  hoverable?: boolean;
  divider?: boolean;
  headerClassName?: string;
  titleClassName?: string;
  titleId?: string;
  bodyClassName?: string;
  /** `compact` keeps the horizontal inset but lets rows own the vertical rhythm. */
  bodyPadding?: 'default' | 'compact';
  footerClassName?: string;
  actionsClassName?: string;
  children?: ReactNode;
}

const HEADER_BASE = 'flex flex-wrap items-center justify-between gap-3';
const SIZE_HEADER = {
  default: 'px-6 pb-3 pt-[18px]',
  small: 'px-4 py-3',
} as const;
const SIZE_TITLE = {
  default: 'text-title',
  small: 'text-subheading',
} as const;
const SIZE_BODY = {
  default: 'p-6',
  small: 'p-4',
} as const;
const SIZE_BODY_COMPACT = {
  default: 'px-6 py-0',
  small: 'px-4 py-0',
} as const;

/**
 * Shared desktop card surface, following Ant Design Card's four areas:
 * optional head (title + extra), body, optional footer, optional actions.
 * The divider between the head and the body is owned here, so page-level
 * cards never have to hand-roll a header border.
 */
export function Card({
  eyebrow,
  title,
  description,
  extra,
  footer,
  actions,
  size = 'default',
  variant = 'outlined',
  hoverable = false,
  divider = true,
  headerClassName,
  titleClassName,
  titleId,
  bodyClassName,
  bodyPadding = 'default',
  footerClassName,
  actionsClassName,
  className,
  children,
  ...rest
}: CardProps) {
  const hasHeader = eyebrow !== undefined || title !== undefined || description !== undefined || extra !== undefined;
  const hasBody = Children.toArray(children).length > 0;
  const hasContent = hasBody || footer !== undefined || Boolean(actions && actions.length > 0);
  const surface =
    variant === 'outlined' ? panel : 'rounded-[24px] border border-transparent bg-paper-raised shadow-card';
  return (
    <section
      className={cn(
        surface,
        hoverable &&
          'transition-[border-color,background-color,box-shadow] duration-200 hover:border-line-strong hover:bg-paper hover:shadow-float',
        className,
      )}
      {...rest}
    >
      {hasHeader ? (
        <header
          className={cn(
            HEADER_BASE,
            divider && hasContent && 'border-b border-line/70',
            SIZE_HEADER[size],
            headerClassName,
          )}
        >
          <div className="min-w-0 flex-1">
            {eyebrow ? (
              <p className="mb-1 text-caption font-semibold uppercase tracking-[0.16em] text-muted">{eyebrow}</p>
            ) : null}
            {title !== undefined ? (
              <h2
                id={titleId}
                className={cn(
                  'font-display font-semibold tracking-[-0.025em] text-ink',
                  SIZE_TITLE[size],
                  titleClassName,
                )}
              >
                {title}
              </h2>
            ) : null}
            {description ? <p className="mt-1 text-caption leading-relaxed text-muted">{description}</p> : null}
          </div>
          {extra !== undefined ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{extra}</div>
          ) : null}
        </header>
      ) : null}

      {hasBody ? (
        <div className={bodyClassName ?? (bodyPadding === 'compact' ? SIZE_BODY_COMPACT[size] : SIZE_BODY[size])}>
          {children}
        </div>
      ) : null}

      {footer !== undefined ? (
        <div
          className={cn(
            'border-t border-line/70 py-4 text-caption text-muted',
            size === 'small' ? 'mx-4' : 'mx-6',
            footerClassName,
          )}
        >
          {footer}
        </div>
      ) : null}

      {actions && actions.length > 0 ? (
        <div
          role="group"
          className={cn(
            'flex text-caption text-muted',
            size === 'small' ? 'mx-4' : 'mx-6',
            divider ? 'border-t border-line/70' : null,
            actionsClassName,
          )}
        >
          {actions.map((action, index) => (
            <div
              key={index}
              className={cn(
                'flex min-w-0 flex-1 items-center justify-center px-3 py-3',
                index > 0 && 'border-l border-line/70',
              )}
            >
              {action}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default Card;
