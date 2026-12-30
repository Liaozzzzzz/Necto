import React from 'react';
import {Text, View} from 'react-native';
import {ContentTypeCount} from '@necto/core-ts';
import {
  normalizeSyncPermissions,
  type RuntimeSnapshot,
} from '@/services/runtime';
import {
  Icon,
  type IconName,
  List,
  ListItem,
  PageHeading,
  PageScroll,
  Tag,
} from '@/components';
import {C, THEME_OPTIONS} from '@/constants/theme';
import {LOCALES, t} from '@/i18n';
import {useAppPreferences} from '@/preferences';
import {ui} from '@/styles/common.styles';
import styles from './SettingsMenu.styles';
import { useTranslation } from 'react-i18next';

export type SettingsSectionKey =
  | 'device'
  | 'sync'
  | 'server'
  | 'permissions'
  | 'limits'
  | 'notifications'
  | 'battery'
  | 'appearance'
  | 'about';

type StatusTone = 'ok' | 'warn' | 'muted';

function StatusPill({label, tone}: {label: string; tone: StatusTone}) {
  return (
    <Tag
      size="small"
      tone={tone === 'ok' ? 'accent' : tone === 'warn' ? 'gold' : 'neutral'}
      icon={
        <View
          style={[
            styles.statusDot,
            {
              backgroundColor:
                tone === 'ok'
                  ? C.accent
                  : tone === 'warn'
                  ? C.gold
                  : C.faint,
            },
          ]}
        />
      }>
      {label}
    </Tag>
  );
}

function MenuRow({
  testID,
  icon,
  title,
  summary,
  last,
  status,
  onPress,
}: {
  testID: string;
  icon: IconName;
  title: string;
  summary: string;
  last: boolean;
  status?: {label: string; tone: StatusTone};
  onPress: () => void;
}) {
  return (
    <ListItem
      testID={testID}
      prefix={
        <View style={styles.glyph}>
          <Icon name={icon} size={19} color={C.accent} />
        </View>
      }
      title={title}
      description={summary}
      descriptionNumberOfLines={2}
      extra={status ? <StatusPill label={status.label} tone={status.tone} /> : undefined}
      suffix={<Icon name="chevron-right" size={16} color={C.faint} />}
      divider={!last}
      accessibilityLabel={title}
      accessibilityHint={summary}
      onPress={onPress}
    />
  );
}

function SettingsGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.group}>
      <Text style={styles.groupLabel}>{label}</Text>
      <List>{children}</List>
    </View>
  );
}

function syncStatus(snapshot: RuntimeSnapshot): {
  label: string;
  tone: StatusTone;
} {
  if (snapshot.phase === 'paused') {
    return {label: t('common:paused'), tone: 'warn'};
  }
  if (snapshot.phase === 'loading' || snapshot.localReady === false) {
    return {label: t('pages-settings:settings-menu.reading'), tone: 'muted'};
  }
  return {label: t('pages-settings:settings-menu.syncing'), tone: 'ok'};
}

export function SettingsMenu({
  snapshot,
  onOpen,
}: {
  snapshot: RuntimeSnapshot;
  onOpen: (section: SettingsSectionKey) => void;
}) {
  const { t } = useTranslation();
  const {preferences} = useAppPreferences();
  const appearanceSummary =
    t('pages-settings:settings-menu.theme-language', {0: t(
      THEME_OPTIONS.find(theme => theme.id === preferences.theme)?.label ?? 'common:pine',
    ), 1: LOCALES.find(
      locale => locale.id === preferences.locale,
    )?.label ?? t('common:simplified-chinese')});
  const notificationStatus = {
    label:
      snapshot.notificationListenerEnabled === null
        ? t('pages-settings:settings-menu.checking')
        : snapshot.notificationListenerEnabled
        ? t('common:on')
        : t('common:off'),
    tone: (snapshot.notificationListenerEnabled === null
      ? 'muted'
      : snapshot.notificationListenerEnabled
      ? 'ok'
      : 'warn') as StatusTone,
  };
  const batteryStatus = {
    label:
      snapshot.batteryIgnored === null
        ? t('pages-settings:settings-menu.checking')
        : snapshot.batteryIgnored
        ? t('common:no-limit')
        : t('common:may-sleep'),
    tone: (snapshot.batteryIgnored === null
      ? 'muted'
      : snapshot.batteryIgnored
      ? 'ok'
      : 'warn') as StatusTone,
  };
  const sync = syncStatus(snapshot);
  const fileLimit = snapshot.maxConcurrentIncomingFiles ?? 3;
  const clipAge = snapshot.autoApplyMaxAgeMinutes ?? 10;
  const permissions = normalizeSyncPermissions(snapshot.syncPermissions);
  const count = (mask: number) =>
    Array.from({length: ContentTypeCount}, (_, type) => type).filter(
      type => ((mask >>> type) & 1) === 1,
    ).length;
  const permissionSummary =
    t('pages-settings:settings-menu.global-sending-types', {0: count(permissions.sendMask), 1: ContentTypeCount}) +
    t('pages-settings:settings-menu.receiving-types', {0: count(permissions.recvMask), 1: ContentTypeCount});

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-settings:settings-menu.settings-settings')}
          title={t('common:settings')}
          description={t('pages-settings:settings-menu.manage-this-device-sync-content-permissions-and-runtime-preferen')}
        />
      }>
      <SettingsGroup label={t('pages-settings:settings-menu.this-device-connections')}>
        <MenuRow
          testID="settings-open-device"
          icon="device-phone"
          title={t('common:this-phone')}
          summary={snapshot.deviceName}
          last={false}
          onPress={() => onOpen('device')}
        />
        <MenuRow
          testID="settings-open-sync"
          icon="sync"
          title={t('common:sync-lan')}
          summary={t('pages-settings:settings-menu.sync-toggle-lan-direct-connection-and-reconnect-catch-up')}
          status={sync}
          last={false}
          onPress={() => onOpen('sync')}
        />
        <MenuRow
          testID="settings-open-battery"
          icon="battery"
          title={t('common:background-operation')}
          summary={t('common:system-sleep-may-delay-incoming-messages')}
          status={batteryStatus}
          last
          onPress={() => onOpen('battery')}
        />
      </SettingsGroup>

      <SettingsGroup label={t('pages-settings:settings-menu.content-permissions')}>
        <MenuRow
          testID="settings-open-limits"
          icon="file"
          title={t('common:files-clipboard')}
          summary={t('pages-settings:settings-menu.receive-files-at-once-auto-apply-for-min', {0: fileLimit, 1: clipAge})}
          last={false}
          onPress={() => onOpen('limits')}
        />
        <MenuRow
          testID="settings-open-permissions"
          icon="permissions"
          title={t('common:sync-permissions')}
          summary={permissionSummary}
          last={false}
          onPress={() => onOpen('permissions')}
        />
        <MenuRow
          testID="settings-open-notifications"
          icon="notifications"
          title={t('common:notification-sync')}
          summary={t('common:phone-notifications-sync-encrypted-to-other-devices')}
          status={notificationStatus}
          last
          onPress={() => onOpen('notifications')}
        />
      </SettingsGroup>

      <SettingsGroup label={t('pages-settings:settings-menu.other')}>
        <MenuRow
          testID="settings-open-appearance"
          icon="appearance"
          title={t('common:appearance-language')}
          summary={appearanceSummary}
          last={false}
          onPress={() => onOpen('appearance')}
        />
        <MenuRow
          testID="settings-open-about"
          icon="info"
          title={t('common:about-necto')}
          summary={t('pages-settings:settings-menu.necto-mobile-tying-your-devices-together')}
          last
          onPress={() => onOpen('about')}
        />
      </SettingsGroup>

      <Text style={ui.footnote}>
        {t('pages-settings:settings-menu.tap-a-category-to-view-or-change-settings-saved-changes-apply-im')}</Text>
    </PageScroll>
  );
}

export default SettingsMenu;
