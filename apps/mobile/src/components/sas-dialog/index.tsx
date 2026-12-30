import React from 'react';
import {Text, View} from 'react-native';
import {shortId} from '@/utils';
import {Button} from '../button';
import {Dialog} from '../dialog';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

/**
 * The six-digit short-authentication-string prompt used on both sides of
 * pairing. The desktop renders the same dialog in JoinSasDialog and
 * DevicesPage; wording and available actions follow those two flows.
 */
export function SasDialog({
  mode,
  sas,
  candidateId = null,
  candidateName = null,
  inviterName = null,
  inviterId = null,
  viaInvitation = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  mode: 'join' | 'invite';
  sas: string | null;
  candidateId?: string | null;
  candidateName?: string | null;
  inviterName?: string | null;
  inviterId?: string | null;
  /** True only when another device actively invited this one. */
  viaInvitation?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  const {t} = useTranslation();
  const joining = mode === 'join';
  const showCancel = joining && typeof onCancel === 'function';
  const inviter =
    inviterName?.trim() ||
    (inviterId ? t('common:device', {0: shortId(inviterId)}) : '');
  const candidate = candidateName?.trim() || shortId(candidateId);
  return (
    <Dialog
      visible={sas !== null}
      onRequestClose={() => {
        if (busy) return;
        if (joining) onCancel?.();
        // The inviter dialog has no cancel action, matching the desktop.
      }}
      eyebrow={t('components:sas-dialog.index.security-security-check')}
      title={
        joining
          ? t(
              'components:sas-dialog.index.check-the-verification-code-on-the-other-device',
            )
          : t(
              'components:sas-dialog.index.check-the-new-devices-verification-code',
            )
      }
      description={
        joining
          ? t(
              'components:sas-dialog.index.this-phone-is-joining-the-device-network-make-sure-the-6-digit-c',
            )
          : t(
              'components:sas-dialog.index.new-device-wants-to-join-this-device-network-make-sure-the-6-dig',
              {0: candidate},
            )
      }
      actions={
        <>
          {showCancel ? (
            <Button
              accessibilityLabel={t(
                'components:sas-dialog.index.they-dont-match-cancel',
              )}
              label={t('components:sas-dialog.index.they-dont-match-cancel')}
              disabled={busy}
              onPress={() => onCancel?.()}
              style={styles.action}
            />
          ) : null}
          <Button
            color="primary"
            accessibilityLabel={
              joining
                ? t('components:sas-dialog.index.they-match-confirm')
                : t('components:sas-dialog.index.confirm')
            }
            label={
              joining
                ? t('components:sas-dialog.index.they-match-confirm')
                : t('components:sas-dialog.index.confirm')
            }
            disabled={busy}
            loading={busy}
            loadingText={t('common:processing')}
            onPress={onConfirm}
            style={styles.action}
          />
        </>
      }>
      {joining && inviter ? (
        <Text style={styles.inviter}>
          {viaInvitation
            ? t('components:sas-dialog.index.invitation-from', {0: inviter})
            : t('components:sas-dialog.index.join-the-device-network', {
                0: inviter,
              })}
        </Text>
      ) : null}
      <View style={styles.codeBox}>
        <Text style={styles.codeLabel}>
          {joining
            ? t('components:sas-dialog.index.n-6-digit-verification-code')
            : t('components:sas-dialog.index.one-time-verification-code')}
        </Text>
        <Text
          style={styles.code}
          accessibilityLabel={t(
            'components:sas-dialog.index.n-6-digit-verification-code-2',
            {0: sas ?? ''},
          )}>
          {sas}
        </Text>
        {!joining ? (
          <Text style={styles.hint}>
            {t(
              'components:sas-dialog.index.the-desktop-app-shows-the-same-numbers-if-they-match-tap-confirm',
            )}
          </Text>
        ) : null}
      </View>
    </Dialog>
  );
}

export default SasDialog;
