import React, { type ReactNode } from 'react';
import { Button, Dialog } from '@/components';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/**
 * Shared edit dialog for settings: the title, optional description, body,
 * cancel action and loading-aware confirm action are kept in one place.
 */
export function SettingEditDialog({
  visible,
  testID,
  title,
  description,
  busy,
  confirmLabel,
  confirmAccessibilityLabel,
  confirmDisabled = false,
  onCancel,
  onConfirm,
  children,
}: {
  visible: boolean;
  testID?: string;
  title: string;
  description?: string;
  busy: boolean;
  confirmLabel?: string;
  confirmAccessibilityLabel: string;
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      visible={visible}
      testID={testID}
      title={title}
      description={description}
      onRequestClose={() => {
        if (!busy) onCancel();
      }}
      actions={
        <>
          <Button label={t('common:cancel')} disabled={busy} onPress={onCancel} style={styles.action} />
          <Button
            label={confirmLabel ?? t('common:save')}
            accessibilityLabel={confirmAccessibilityLabel}
            color="primary"
            disabled={busy || confirmDisabled}
            loading={busy}
            loadingText={t('common:saving')}
            onPress={onConfirm}
            style={styles.action}
          />
        </>
      }
    >
      {children}
    </Dialog>
  );
}

export default SettingEditDialog;
