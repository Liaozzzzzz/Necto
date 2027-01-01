import React from 'react';
import { Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { useToast, Button, Card } from '@/components';
import { errorText } from '@/utils';
import { ui } from '@/styles/common.styles';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import styles from './BatterySettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function BatterySection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const openBatterySettings = async () => {
    try {
      await runtime.openBatterySettings();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  };

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:battery-settings.settings-background-activity')}
      title={t('common:background-operation')}
      description={t(
        'pages-settings:battery-settings.ignoring-battery-optimization-reduces-the-chance-of-being-suspen',
      )}
      onBack={onBack}
    >
      <Card>
        <View style={[ui.rowBetween, styles.permissionRow]}>
          <View style={styles.flex}>
            <Text style={styles.permissionLabel}>{t('pages-settings:battery-settings.battery-optimization')}</Text>
            <Text style={styles.permissionValue}>
              {snapshot.batteryIgnored === null
                ? t('pages-settings:battery-settings.checking')
                : snapshot.batteryIgnored
                  ? t('pages-settings:battery-settings.battery-optimization-disabled')
                  : t(
                      'pages-settings:battery-settings.battery-optimization-not-disabled-may-be-suspended-by-the-system',
                    )}
            </Text>
          </View>
          <Button
            label={
              snapshot.batteryIgnored === false
                ? t('pages-settings:battery-settings.open-settings')
                : t('pages-settings:battery-settings.manage')
            }
            size="small"
            onPress={() => void openBatterySettings()}
          />
        </View>
        <Text style={ui.footnote}>
          {t('pages-settings:battery-settings.even-if-the-system-suspends-it-the-server-keeps-text-and-files-s')}
        </Text>
      </Card>
    </SettingsSectionShell>
  );
}

export default BatterySection;
