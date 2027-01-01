import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface TriggerProps {
  'aria-describedby'?: string;
  onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

interface TooltipProps {
  /** 提示文字，对应 Ant Design Tooltip 的 `title`。 */
  title: ReactNode;
  children: ReactElement;
  placement?: TooltipPlacement;
  /** 是否显示箭头，默认显示，和 Ant Design 一致。 */
  arrow?: boolean;
  /** Ant's default mouseEnterDelay is 0.1s. */
  mouseEnterDelay?: number;
  mouseLeaveDelay?: number;
  disabled?: boolean;
}

interface AnchorRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Ant-style hover/focus tooltip rendered in a portal. It opens after the
 * enter delay, waits before leaving, and closes immediately on Escape or
 * scroll so it never gets detached from its trigger.
 */
export function Tooltip({
  title,
  children,
  placement = 'top',
  arrow = true,
  mouseEnterDelay = 100,
  mouseLeaveDelay = 100,
  disabled = false,
}: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<AnchorRect | null>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);

  function clearTimers() {
    if (showTimer.current !== undefined) window.clearTimeout(showTimer.current);
    if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
    showTimer.current = undefined;
    hideTimer.current = undefined;
  }

  function show(nextRect: AnchorRect) {
    clearTimers();
    setRect(nextRect);
    showTimer.current = window.setTimeout(() => setOpen(true), mouseEnterDelay);
  }

  function hide(delay = mouseLeaveDelay) {
    clearTimers();
    hideTimer.current = window.setTimeout(() => setOpen(false), delay);
  }

  useEffect(() => clearTimers, []);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  if (disabled || title === null || title === undefined || title === '') {
    return children;
  }
  if (!isValidElement(children)) return children;

  const trigger = children as ReactElement<TriggerProps>;
  const original = trigger.props;
  const describedBy = `${id}-trigger`;
  const triggerProps: TriggerProps = {
    'aria-describedby': open ? describedBy : original['aria-describedby'],
    onMouseEnter: (event) => {
      original.onMouseEnter?.(event);
      const el = event.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      show({ top: r.top, left: r.left, width: r.width, height: r.height });
    },
    onMouseLeave: (event) => {
      original.onMouseLeave?.(event);
      hide();
    },
    onFocus: (event) => {
      original.onFocus?.(event);
      const el = event.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      show({ top: r.top, left: r.left, width: r.width, height: r.height });
    },
    onBlur: (event) => {
      original.onBlur?.(event);
      hide(0);
    },
    onKeyDown: (event) => {
      original.onKeyDown?.(event);
      if (event.key === 'Escape') setOpen(false);
    },
  };

  let left = 0;
  let top = 0;
  let transform = 'translate(-50%, -100%)';
  if (rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    switch (placement) {
      case 'bottom':
        left = cx;
        top = rect.top + rect.height + 8;
        transform = 'translate(-50%, 0)';
        break;
      case 'left':
        left = rect.left - 8;
        top = cy;
        transform = 'translate(-100%, -50%)';
        break;
      case 'right':
        left = rect.left + rect.width + 8;
        top = cy;
        transform = 'translate(0, -50%)';
        break;
      default:
        left = cx;
        top = rect.top - 8;
        transform = 'translate(-50%, -100%)';
    }
  }

  const arrowPlacement: Record<TooltipPlacement, string> = {
    top: 'bottom-[-3px] left-1/2 -translate-x-1/2',
    bottom: 'top-[-3px] left-1/2 -translate-x-1/2',
    left: 'right-[-3px] top-1/2 -translate-y-1/2',
    right: 'left-[-3px] top-1/2 -translate-y-1/2',
  };

  return (
    <>
      {cloneElement(trigger, triggerProps)}
      {open && rect
        ? createPortal(
            <span
              id={describedBy}
              role="tooltip"
              data-testid="tooltip"
              className="pointer-events-none fixed z-[var(--n-z-index-popover)] max-w-[260px] animate-fade-in rounded-[10px] bg-pine-900 px-2.5 py-1.5 text-caption font-medium leading-snug text-paper shadow-float"
              style={{ left, top, transform }}
            >
              {title}
              {arrow ? (
                <span
                  aria-hidden="true"
                  data-testid="tooltip-arrow"
                  className={`absolute size-2 rotate-45 bg-pine-900 ${arrowPlacement[placement]}`}
                />
              ) : null}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
