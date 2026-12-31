import { t } from "../i18n";
import { useId, type ReactNode } from "react";
import type { ToastTone } from "../lib/types";
import { cn } from "../lib/cn";
import { buttonGhost, buttonPrimary } from "../lib/ui";
import { Icon, type IconName } from "./Icon";
import { ModalShell } from "./ModalShell";

import { useTranslation } from "react-i18next";

interface MessageDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  tone?: ToastTone;
  confirmLabel?: string;
  /** When supplied, a secondary button is rendered and the modal can be cancelled. */
  cancelLabel?: string;
  onCancel?: () => void;
  busy?: boolean;
  dismissible?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
}

const toneStyles: Record<ToastTone, { label: string; icon: IconName; badge: string; eyebrow: string }> = {
  info: {
    label: "components:message-dialog.notice-notice",
    icon: "shield",
    badge: "bg-pine-100 text-pine-700",
    eyebrow: "text-muted",
  },
  success: {
    label: "components:message-dialog.done-done",
    icon: "check",
    badge: "bg-moss-soft text-moss",
    eyebrow: "text-moss",
  },
  danger: {
    label: "components:message-dialog.notice-attention",
    icon: "alert",
    badge: "bg-danger-soft text-danger",
    eyebrow: "text-danger",
  },
};

export function MessageDialog({
  open,
  title,
  description,
  tone = "info",
  confirmLabel = t("components:message-dialog.confirm"),
  cancelLabel = t("common:cancel"),
  onCancel,
  busy = false,
  dismissible = true,
  onConfirm,
  children,
}: MessageDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const styles = toneStyles[tone];
  const hasDescription = description !== undefined && description !== null && description !== "";

  return (
    <ModalShell
      open={open}
      labelledBy={titleId}
      describedBy={hasDescription ? descriptionId : undefined}
      dismissible={dismissible && !busy}
      onDismiss={onCancel ?? onConfirm}
    >
      <div className="flex items-start gap-3.5">
        <span className={cn("grid size-11 shrink-0 place-items-center rounded-2xl", styles.badge)}>
          <Icon name={styles.icon} size={19} />
        </span>
        <div className="min-w-0">
          <p className={cn("mb-2 text-caption font-semibold uppercase tracking-[0.16em]", styles.eyebrow)}>
            {t(styles.label)}
          </p>
          <h2 id={titleId} className="font-display text-heading font-semibold tracking-[-0.025em] text-ink">
            {title}
          </h2>
        </div>
      </div>
      {hasDescription && (
        <p id={descriptionId} className="mt-3 whitespace-pre-wrap break-words text-body leading-relaxed text-muted">
          {description}
        </p>
      )}
      {children}
      <div className="mt-6 flex justify-end gap-2">
        {onCancel && (
          <button type="button" className={buttonGhost} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
        )}
        <button type="button" className={buttonPrimary} onClick={onConfirm} disabled={busy}>
          {busy ? t("common:processing") : confirmLabel}
        </button>
      </div>
    </ModalShell>
  );
}
