import { t } from "../i18n";
import { useId } from "react";
import { cn } from "../lib/cn";
import { buttonGhost, buttonPrimary } from "../lib/ui";
import { ModalShell } from "./ModalShell";

import { useTranslation } from "react-i18next";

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
  cancelLabel = t("common:cancel"),
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <ModalShell open={open} labelledBy={titleId} dismissible={!busy} onDismiss={onCancel}>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-vermilion">
        {t("components:confirm-dialog.confirm-confirm")}</p>
      <h2 id={titleId} className="font-display text-[22px] font-semibold tracking-[-0.025em] text-ink">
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
          {busy ? t("common:processing") : confirmLabel}
        </button>
      </div>
    </ModalShell>
  );
}
