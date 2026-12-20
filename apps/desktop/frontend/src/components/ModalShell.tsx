import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface ModalShellProps {
  open: boolean;
  labelledBy: string;
  describedBy?: string;
  dismissible?: boolean;
  onDismiss: () => void;
  children: ReactNode;
}

export function ModalShell({
  open,
  labelledBy,
  describedBy,
  dismissible = true,
  onDismiss,
  children,
}: ModalShellProps) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && dismissible) onDismiss();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, dismissible, onDismiss]);

  useEffect(() => {
    if (!open) return;
    const locked: Array<{ element: HTMLElement; overflowX: string; overflowY: string }> = [];
    const elements = [
      document.documentElement,
      document.body,
      ...Array.from(document.body.querySelectorAll<HTMLElement>("*")),
    ];
    for (const element of elements) {
      const style = window.getComputedStyle(element);
      if (
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        element.scrollHeight > element.clientHeight
      ) {
        locked.push({ element, overflowX: element.style.overflowX, overflowY: element.style.overflowY });
        element.style.overflowX = "hidden";
        element.style.overflowY = "hidden";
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
      className="fixed inset-0 z-[60] grid place-items-center bg-pine-950/35 px-6 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissible) onDismiss();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className="w-full max-w-[410px] animate-fade-up rounded-[22px] border border-line bg-paper-raised p-6 shadow-float"
      >
        {children}
      </section>
    </div>,
    document.body,
  );
}
