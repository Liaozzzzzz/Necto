/* eslint-disable jsx-a11y/no-static-element-interactions -- the modal backdrop click closes the dialog; the dialog itself is keyboard-accessible. */
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';

interface ModalProps {
  open: boolean;
  labelledBy: string;
  describedBy?: string;
  dismissible?: boolean;
  onDismiss: () => void;
  /** Override the default 410px / p-6 panel size (for wider task dialogs). */
  panelClassName?: string;
  /** "right" turns the modal into a full-height side sheet (used by narrow content pages). */
  placement?: 'center' | 'right';
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const modalStack: symbol[] = [];

function isTopModal(entry: symbol | null): boolean {
  return entry !== null && modalStack[modalStack.length - 1] === entry;
}

/**
 * Accessible modal shell. Besides Escape + scroll locking it now owns the
 * focus lifecycle: on open focus moves to the first control, Tab cycles inside
 * the dialog, and closing returns focus to whatever opened it. Dialog contents
 * keep their own order, so a confirm dialog naturally starts on Cancel.
 */
export function Modal({
  open,
  labelledBy,
  describedBy,
  dismissible = true,
  onDismiss,
  panelClassName,
  placement = 'center',
  children,
}: ModalProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const entryRef = useRef<symbol | null>(null);
  const isRight = placement === 'right';

  // Nested dialogs (for example a delete confirmation inside the detail
  // drawer) share the window key listener. Only the topmost dialog may react
  // to Escape or trap focus.
  useEffect(() => {
    if (!open) return;
    const entry = Symbol('modal');
    entryRef.current = entry;
    modalStack.push(entry);
    return () => {
      const index = modalStack.lastIndexOf(entry);
      if (index >= 0) modalStack.splice(index, 1);
      if (entryRef.current === entry) entryRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!isTopModal(entryRef.current)) return;
      if (event.key === 'Escape' && dismissible) onDismiss();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, dismissible, onDismiss]);

  // Move focus into the dialog, trap Tab inside it, and restore focus on close.
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);

    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) {
        (focusables()[0] ?? panel).focus();
      }
    }, 0);

    function onKeyDown(event: KeyboardEvent) {
      if (!isTopModal(entryRef.current)) return;
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (!panel.contains(current)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const locked: Array<{ element: HTMLElement; overflowX: string; overflowY: string }> = [];
    const elements = [
      document.documentElement,
      document.body,
      ...Array.from(document.body.querySelectorAll<HTMLElement>('*')),
    ];
    for (const element of elements) {
      if (panelRef.current?.contains(element)) continue;
      const style = window.getComputedStyle(element);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && element.scrollHeight > element.clientHeight) {
        locked.push({ element, overflowX: element.style.overflowX, overflowY: element.style.overflowY });
        element.style.overflowX = 'hidden';
        element.style.overflowY = 'hidden';
      }
    }
    return () => {
      for (const { element, overflowX, overflowY } of locked) {
        element.style.overflowX = overflowX;
        element.style.overflowY = overflowY;
      }
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div
      className={cn(
        'fixed inset-0 z-[60] animate-fade-in bg-pine-950/35 backdrop-blur-[2px]',
        isRight ? 'flex justify-end' : 'grid place-items-center px-6',
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissible) onDismiss();
      }}
    >
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={cn(
          'w-full border border-line bg-paper-raised shadow-float outline-none',
          isRight
            ? 'flex h-full max-w-[680px] animate-drawer-in flex-col overflow-hidden rounded-l-[24px] border-y-0 border-r-0'
            : cn('animate-dialog-in rounded-[16px]', panelClassName ?? 'max-w-[410px] p-6'),
        )}
      >
        {children}
      </section>
    </div>,
    document.body,
  );
}
