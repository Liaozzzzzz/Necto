import { useEffect } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { buttonGhost, buttonPrimary } from "../lib/ui";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "取消",
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onCancel();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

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
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="w-full max-w-[410px] animate-fade-up rounded-[22px] border border-line bg-paper-raised p-6 shadow-float"
      >
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-vermilion">
          CONFIRM · 请确认
        </p>
        <h2 id="confirm-title" className="font-display text-[25px] font-semibold tracking-[-0.025em] text-ink">
          {title}
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">{description}</p>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className={buttonGhost} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={cn(
              buttonPrimary,
              danger && "bg-danger shadow-[0_8px_20px_rgba(167,53,47,0.18)] hover:bg-danger/90",
            )}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
