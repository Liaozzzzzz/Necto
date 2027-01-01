import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { EmptyIllustration, type EmptyIllustrationName } from './illustrations';

export interface EmptyProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** Built-in theme-aware illustration. Defaults to `inbox`. */
  illustration?: EmptyIllustrationName;
  /** Custom illustration; takes precedence over `illustration`. `false` hides the visual. */
  image?: ReactNode | false;
  imageStyle?: CSSProperties;
  title?: ReactNode;
  description?: ReactNode;
  /** Primary action or reset controls shown below the empty state. */
  children?: ReactNode;
}

/**
 * Ant Design-style empty state: optional image, title/description and action.
 * Shared by every page so empty panels do not each recreate icon tiles and
 * centered copy.
 */
export function Empty({
  image,
  illustration = 'inbox',
  imageStyle,
  title,
  description,
  children,
  className,
  ...rest
}: EmptyProps) {
  const visual = image === false ? null : image === undefined ? <EmptyIllustration name={illustration} /> : image;
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-5 py-6 text-center', className)} {...rest}>
      {visual !== null ? (
        <div className="flex shrink-0 items-center justify-center" style={imageStyle}>
          {visual}
        </div>
      ) : null}
      {title !== undefined && title !== null ? (
        <p className="font-display text-subheading font-semibold tracking-[-0.02em] text-ink">{title}</p>
      ) : null}
      {description !== undefined && description !== null ? (
        <p className="max-w-[360px] text-caption leading-relaxed text-muted">{description}</p>
      ) : null}
      {children ? <div className="flex flex-wrap items-center justify-center gap-2">{children}</div> : null}
    </div>
  );
}

export default Empty;
