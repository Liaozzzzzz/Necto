import React from 'react';
import {Text, View} from 'react-native';
import {shortId} from '@/utils';
import {Button} from '../button';
import {Dialog} from '../dialog';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

/**
 * A LAN device asked to pair over the local network. No invitation (and so no
 * group key) is issued until the local user allows this exact device id.
 */
export function PairRequestDialog({
  request,
  busy = false,
  onAccept,
  onReject,
}: {
  request: {deviceId: string; deviceName: string} | null;
  busy?: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  const {t} = useTranslation();
  if (!request) return null;
  const name =
    request.deviceName.trim() ||
    t('common:device', {0: shortId(request.deviceId)});
  return (
    <Dialog
      visible
      onRequestClose={() => {
        if (!busy) onReject();
      }}
      eyebrow={t('components:pair-request-dialog.index.pairing-lan-pairing')}
      title={t(
        'components:pair-request-dialog.index.allow-this-device-to-pair-2',
      )}
      description={t(
        'components:pair-request-dialog.index.its-requesting-to-join-your-device-network-over-lan-allow-it-onl',
      )}
      actions={
        <>
          <Button
            accessibilityLabel={t(
              'components:pair-request-dialog.index.decline-pairing-request',
            )}
            label={t('components:pair-request-dialog.index.decline')}
            disabled={busy}
            onPress={onReject}
            style={styles.action}
          />
          <Button
            color="primary"
            accessibilityLabel={t(
              'components:pair-request-dialog.index.allow-this-device-to-pair',
            )}
            label={t('components:pair-request-dialog.index.allow-pairing')}
            disabled={busy}
            loading={busy}
            loadingText={t('common:processing')}
            onPress={onAccept}
            style={styles.action}
          />
        </>
      }>
      <View style={styles.deviceBox}>
        <Text style={styles.deviceName}>{name}</Text>
        <Text style={styles.deviceId} selectable>
          {request.deviceId}
        </Text>
      </View>
    </Dialog>
  );
}

export default PairRequestDialog;
