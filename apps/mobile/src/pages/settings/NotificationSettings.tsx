import React from 'react';
import { Text } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { useToast, Button, Card } from '@/components';
import { errorText } from '@/utils';
import { ui } from '@/styles/common.styles';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function NotificationsSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const notificationsOn = snapshot.notificationListenerEnabled === true;
  const title =
    snapshot.notificationListenerEnabled === null
      ? t('pages-settings:notification-settings.checking-notification-access')
      : notificationsOn
        ? t('pages-settings:notification-settings.notification-sync-is-on')
        : t('pages-settings:notification-settings.notification-sync-is-off');

  const openNotificationSettings = async () => {
    try {
      await runtime.openNotificationListenerSettings();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  };

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:notification-settings.settings-notification-sync')}
      title={t('common:notification-sync')}
      description={t(
        'pages-settings:notification-settings.when-enabled-notifications-received-on-the-phone-are-encrypted-a',
      )}
      onBack={onBack}
    >
      <Card>
        <Text style={ui.eyebrow}>{t('pages-settings:notification-settings.notify-notification-sync')}</Text>
        <Text style={ui.sectionTitle}>{title}</Text>
        <Text style={ui.body}>
          {t('pages-settings:notification-settings.notification-content-is-never-written-to-server-logs-the-system')}
        </Text>
        <Button
          label={
            notificationsOn
              ? t('pages-settings:notification-settings.manage-notification-access')
              : t('pages-settings:notification-settings.enable-notification-access')
          }
          onPress={() => void openNotificationSettings()}
        />
      </Card>
    </SettingsSectionShell>
  );
}

export default NotificationsSection;
