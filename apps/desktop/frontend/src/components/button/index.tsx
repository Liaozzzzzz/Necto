import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from '@/components/icon';
import { buttonClassName, type ButtonSize, type ButtonVariant } from '@/components/button/styles';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Ant-style semantic type: primary / default / text / link. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  danger?: boolean;
  /** Shows a spinner, blocks clicks and sets aria-busy. */
  loading?: boolean;
  /** Optional leading icon. */
  icon?: IconName;
  /** Square icon-only control; set `aria-label` to provide its accessible name. */
  iconOnly?: boolean;
  align?: 'start' | 'center';
  block?: boolean;
  children?: ReactNode;
}

const ICON_SIZE: Record<ButtonSize, number> = { sm: 14, md: 15, lg: 16 };

/**
 * Desktop button primitive. Mirrors Ant Design's Button states (hover,
 * active, focus-visible, disabled, loading) on top of the shared tokens:
 * 150ms colour transition + 3% press scale, reduced-motion aware.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    size = 'md',
    danger = false,
    loading = false,
    icon,
    iconOnly = false,
    align = 'center',
    block = false,
    className,
    disabled,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  const resolvedIcon = loading ? 'spinner' : icon;
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      data-icon-only={iconOnly || undefined}
      className={cn(buttonClassName({ variant, size, danger, block, iconOnly, align }), className)}
      {...rest}
    >
      {resolvedIcon ? (
        <Icon name={resolvedIcon} size={ICON_SIZE[size]} className={cn('shrink-0', loading && 'animate-spin')} />
      ) : null}
      {children ? (
        <span className={cn('inline-flex min-w-0 items-center gap-1.5', loading && 'opacity-75')}>{children}</span>
      ) : null}
    </button>
  );
});
