export type ButtonVariant = 'primary' | 'default' | 'text' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  danger?: boolean;
  block?: boolean;
  iconOnly?: boolean;
  /** `start` aligns menu-item labels to the start of a full-width button. */
  align?: 'start' | 'center';
}

const BASE =
  'inline-flex shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-full font-medium outline-none transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-vermilion/30 disabled:pointer-events-none disabled:opacity-40 disabled:active:scale-100 motion-reduce:transform-none';

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-body',
  md: 'h-9 px-3.5 text-body',
  lg: 'h-11 px-5 text-body',
};

const ICON_ONLY_SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 w-8 text-body',
  md: 'h-9 w-9 text-body',
  lg: 'h-11 w-11 text-body',
};

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-pine-900 text-paper hover:bg-pine-800 active:bg-pine-950',
  default:
    'border border-line bg-paper-raised text-ink-soft hover:border-line-strong hover:bg-paper hover:text-ink active:bg-paper-deep',
  text: 'text-muted hover:bg-paper-deep hover:text-ink active:bg-paper-deep',
  link: 'px-0 text-vermilion-dark underline-offset-4 hover:underline hover:text-vermilion',
};

const DANGER: Record<ButtonVariant, string> = {
  primary: 'bg-danger text-white hover:bg-danger/90 active:bg-danger/90',
  default: 'border-danger/30 bg-paper-raised text-danger hover:bg-danger-soft',
  text: 'text-danger hover:bg-danger-soft',
  link: 'px-0 text-danger hover:bg-transparent hover:text-danger',
};

/** Class recipe shared by <Button> and the legacy `buttonPrimary`-style exports. */
export function buttonClassName(options: ButtonStyleOptions = {}): string {
  const {
    variant = 'default',
    size = 'md',
    danger = false,
    block = false,
    iconOnly = false,
    align = 'center',
  } = options;
  const sizeClass = variant === 'link' ? 'h-auto p-0 text-body' : SIZE[size];
  return [
    BASE,
    align === 'start' ? 'justify-start' : 'justify-center',
    iconOnly && variant !== 'link' ? ICON_ONLY_SIZE[size] : sizeClass,
    danger ? DANGER[variant] : VARIANT[variant],
    block && 'w-full',
  ]
    .filter(Boolean)
    .join(' ');
}
