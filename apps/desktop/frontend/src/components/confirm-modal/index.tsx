import { t } from '@/i18n';
import { useId } from 'react';
import { Modal } from '@/components/modal';
import { Button } from '@/components/button';

import { useTranslation } from 'react-i18next';

interface ConfirmModalProps {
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

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = t('common:cancel'),
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <Modal open={open} labelledBy={titleId} dismissible={!busy} onDismiss={onCancel}>
      <p className="mb-2 text-caption font-semibold uppercase tracking-[0.16em] text-vermilion">
        {t('components:confirm-dialog.confirm-confirm')}
      </p>
      <h2 id={titleId} className="font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {title}
      </h2>
      <p className="mt-2 text-body leading-relaxed text-muted">{description}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="text" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </Button>
        <Button variant="primary" danger={danger} loading={busy} onClick={onConfirm}>
          {busy ? t('common:processing') : confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
