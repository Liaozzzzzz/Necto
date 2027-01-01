import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface DividerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Horizontal divider by default; vertical is a printable column separator. */
  type?: 'horizontal' | 'vertical';
  /** Text position when a label is supplied. */
  orientation?: 'left' | 'center' | 'right';
  /** Distance from the left/right edge for a left/right oriented label. */
  orientationMargin?: number | string;
  dashed?: boolean;
  /** Plain text — weaker than the default divider label. */
  plain?: boolean;
  /** Ant's horizontal divider gets 24px block spacing; use `none` inside a card head. */
  spacing?: 'default' | 'small' | 'none';
  children?: ReactNode;
}

/** Ant Design-style divider: a hairline whose length, inset and label are owned here. */
export function Divider({
  type = 'horizontal',
  orientation = 'center',
  orientationMargin,
  dashed = false,
  plain = false,
  spacing = 'default',
  className,
  children,
  ...rest
}: DividerProps) {
  if (type === 'vertical') {
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        className={cn('inline-block w-px self-stretch bg-line', spacing === 'default' && 'mx-2', className)}
        {...rest}
      />
    );
  }

  const line = cn('h-px min-w-0 flex-1 border-t', dashed ? 'border-dashed' : 'border-solid', 'border-line/70');

  if (children === undefined || children === null || children === '') {
    return (
      <div
        role="separator"
        aria-orientation="horizontal"
        className={cn(
          'border-t',
          dashed ? 'border-dashed' : 'border-solid',
          'border-line/70',
          spacing === 'default' && 'my-6',
          spacing === 'small' && 'my-3',
          className,
        )}
        {...rest}
      />
    );
  }

  const margin = typeof orientationMargin === 'number' ? `${orientationMargin}px` : orientationMargin;
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      className={cn(
        'flex items-center gap-3 text-caption whitespace-nowrap',
        plain ? 'font-normal text-faint' : 'font-medium text-muted',
        spacing === 'default' && 'my-6',
        spacing === 'small' && 'my-3',
        className,
      )}
      {...rest}
    >
      {orientation !== 'left' && <span aria-hidden="true" className={line} />}
      <span
        style={
          orientation === 'left'
            ? { marginRight: margin }
            : orientation === 'right'
              ? { marginLeft: margin }
              : undefined
        }
      >
        {children}
      </span>
      {orientation !== 'right' && <span aria-hidden="true" className={line} />}
    </div>
  );
}

export default Divider;
