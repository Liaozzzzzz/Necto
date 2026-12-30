import React from 'react';
import {Text, View} from 'react-native';
import type {ClipboardSyncCandidate} from '@/services/clipboard-prompt';
import {Button} from '../button';
import {Dialog} from '../dialog';
import {ErrorBanner} from '../error-banner';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

/**
 * Foreground-only clipboard prompt. Android 10+ does not let a background
 * app watch the clipboard, so the paired shell checks when it becomes active
 * and offers the new content here instead.
 */
export function ClipboardSyncDialog({
  candidate,
  syncing,
  error,
  onSync,
  onDismiss,
}: {
  candidate: ClipboardSyncCandidate | null;
  syncing: boolean;
  error: string | null;
  onSync: () => void;
  onDismiss: () => void;
}) {
  const {t} = useTranslation();
  return (
    <Dialog
      visible={candidate !== null}
      onRequestClose={() => {
        if (!syncing) onDismiss();
      }}
      eyebrow={t('common:clipboard-clipboard')}
      title={t('components:clipboard-sync-dialog.index.sync-current-clipboard')}
      description={t(
        'components:clipboard-sync-dialog.index.content-was-found-in-the-clipboard-that-isnt-in-recent-history-y',
      )}
      actions={
        <>
          <Button
            accessibilityLabel={t(
              'components:clipboard-sync-dialog.index.dont-sync',
            )}
            accessibilityHint={t(
              'components:clipboard-sync-dialog.index.remember-this-content-on-this-device-and-dont-prompt-again',
            )}
            label={t('components:clipboard-sync-dialog.index.dont-sync')}
            disabled={syncing}
            onPress={onDismiss}
            style={styles.action}
          />
          <Button
            color="primary"
            accessibilityLabel={t(
              'components:clipboard-sync-dialog.index.sync-to-other-devices',
            )}
            label={t(
              'components:clipboard-sync-dialog.index.sync-to-other-devices',
            )}
            disabled={syncing}
            loading={syncing}
            loadingText={t('components:clipboard-sync-dialog.index.syncing')}
            onPress={onSync}
            style={styles.action}
          />
        </>
      }>
      <View style={styles.previewBox}>
        <Text style={styles.previewKind}>
          {candidate?.kindLabel ?? t('common:clipboard-content')}
        </Text>
        <Text style={styles.preview} numberOfLines={5}>
          {candidate?.preview}
        </Text>
      </View>
      <Text style={styles.note}>
        {t(
          'components:clipboard-sync-dialog.index.if-you-choose-dont-sync-this-device-will-remember-this-content-a',
        )}
      </Text>
      {error ? <ErrorBanner message={error} style={styles.errorBox} /> : null}
    </Dialog>
  );
}

export default ClipboardSyncDialog;
