import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** Semantic tones shared by every desktop tag, mirroring the mobile Tag. */
export type TagTone = 'neutral' | 'accent' | 'success' | 'gold' | 'danger' | 'info';
export type TagSize = 'small' | 'medium';
export type TagVariant = 'filled' | 'outlined';
export type TagShape = 'pill' | 'circle';

const TONE: Record<TagTone, string> = {
  neutral: 'bg-paper-deep text-muted',
  accent: 'bg-vermilion-soft text-vermilion-dark',
  success: 'bg-moss-soft text-moss',
  gold: 'bg-gold-soft text-gold',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
};

const SIZE: Record<TagSize, string> = {
  small: 'h-5 gap-1 px-1.5',
  medium: 'h-6 gap-1.5 px-2',
};
const CIRCLE_SIZE: Record<TagSize, string> = {
  small: 'size-5 p-0',
  medium: 'size-6 p-0',
};

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: TagTone;
  size?: TagSize;
  variant?: TagVariant;
  /** `circle` fixes the badge to a square footprint for numeric counters. */
  shape?: TagShape;
  /** Leading status dot, coloured from the tag's semantic tone. */
  dot?: boolean;
  icon?: ReactNode;
}

/**
 * Ant-style classification/status tag. It owns the pill geometry and semantic
 * colour pairs so pages do not recreate `rounded-full` badges by hand.
 */
export function Tag({
  tone = 'neutral',
  size = 'medium',
  variant = 'filled',
  shape = 'pill',
  dot = false,
  icon,
  children,
  className,
  ...rest
}: TagProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full text-caption font-semibold whitespace-nowrap',
        shape === 'circle' ? CIRCLE_SIZE[size] : SIZE[size],
        variant === 'outlined' ? 'border border-line bg-transparent' : TONE[tone],
        className,
      )}
      {...rest}
    >
      {dot ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" /> : icon}
      {children}
    </span>
  );
}

export default Tag;
