import React from 'react';
import {Button} from '../button';
import {Dialog} from '../dialog';

import '@/i18n';
import {useTranslation} from 'react-i18next';

export function ConfirmDialog({
  visible,
  title,
  description,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const {t} = useTranslation();
  return (
    <Dialog
      visible={visible}
      onRequestClose={() => {
        if (!busy) {
          onCancel();
        }
      }}
      title={title}
      description={description}
      actions={
        <>
          <Button
            label={t('common:cancel')}
            disabled={busy}
            onPress={onCancel}
            style={{flex: 1}}
          />
          <Button
            label={confirmLabel}
            color="danger"
            disabled={busy}
            accessibilityLabel={confirmLabel}
            onPress={onConfirm}
            style={{flex: 1}}
          />
        </>
      }
    />
  );
}

export default ConfirmDialog;
