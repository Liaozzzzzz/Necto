import React from 'react';
import { Text, View } from 'react-native';
import { ContentTypeCount } from '@necto/core-ts';
import { normalizeSyncPermissions, type RuntimeSnapshot } from '@/services/runtime';
import { Icon, type IconName, List, ListItem, PageHeader, PageScroll, Tag } from '@/components';
import { C, THEME_OPTIONS } from '@/constants/theme';
import { LOCALES, t } from '@/i18n';
import { useAppPreferences } from '@/preferences';
import styles from './SettingsMenu.styles';
import { useTranslation } from 'react-i18next';

export type SettingsSectionKey =
  'device' | 'sync' | 'server' | 'permissions' | 'limits' | 'storage' | 'notifications' | 'battery' | 'appearance';

type StatusTone = 'ok' | 'warn' | 'muted';
type GlyphTone = 'accent' | 'moss' | 'gold' | 'info';

const GLYPH_TONES: Record<GlyphTone, { background: string; icon: string }> = {
  accent: { background: C.accentSoft, icon: C.accent },
  moss: { background: C.mossSoft, icon: C.moss },
  gold: { background: C.goldSoft, icon: C.gold },
  info: { background: C.infoSoft, icon: C.info },
};

function StatusPill({ label, tone }: { label: string; tone: StatusTone }) {
  return (
    <Tag
      size="small"
      tone={tone === 'ok' ? 'accent' : tone === 'warn' ? 'gold' : 'neutral'}
      icon={
        <View
          style={[
            styles.statusDot,
            {
              backgroundColor: tone === 'ok' ? C.accent : tone === 'warn' ? C.gold : C.faint,
            },
          ]}
        />
      }
    >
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
  glyphTone = 'accent',
  onPress,
}: {
  testID: string;
  icon: IconName;
  title: string;
  summary?: string;
  last: boolean;
  status?: { label: string; tone: StatusTone };
  glyphTone?: GlyphTone;
  onPress: () => void;
}) {
  return (
    <ListItem
      testID={testID}
      prefix={
        <View style={[styles.glyph, { backgroundColor: GLYPH_TONES[glyphTone].background }]}>
          <Icon name={icon} size={19} color={GLYPH_TONES[glyphTone].icon} />
        </View>
      }
      title={title}
      description={summary}
      descriptionNumberOfLines={1}
      extra={status ? <StatusPill label={status.label} tone={status.tone} /> : undefined}
      suffix={<Icon name="chevron-right" size={16} color={C.faint} />}
      divider={!last}
      accessibilityLabel={title}
      accessibilityHint={summary}
      onPress={onPress}
    />
  );
}

function SettingsGroup({ label, children }: { label: string; children: React.ReactNode }) {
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
    return { label: t('common:paused'), tone: 'warn' };
  }
  if (snapshot.phase === 'loading' || snapshot.localReady === false) {
    return { label: t('pages-settings:settings-menu.reading'), tone: 'muted' };
  }
  return { label: t('pages-settings:settings-menu.syncing'), tone: 'ok' };
}

export function SettingsMenu({
  snapshot,
  onOpen,
}: {
  snapshot: RuntimeSnapshot;
  onOpen: (section: SettingsSectionKey) => void;
}) {
  const { t } = useTranslation();
  const { preferences } = useAppPreferences();
  const appearanceSummary = t('pages-settings:settings-menu.theme-language', {
    0: t(THEME_OPTIONS.find((theme) => theme.id === preferences.theme)?.label ?? 'common:pine'),
    1: LOCALES.find((locale) => locale.id === preferences.locale)?.label ?? t('common:simplified-chinese'),
  });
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
    tone: (snapshot.batteryIgnored === null ? 'muted' : snapshot.batteryIgnored ? 'ok' : 'warn') as StatusTone,
  };
  const sync = syncStatus(snapshot);
  const fileLimit = snapshot.maxConcurrentIncomingFiles ?? 3;
  const permissions = normalizeSyncPermissions(snapshot.syncPermissions);
  const count = (mask: number) =>
    Array.from({ length: ContentTypeCount }, (_, type) => type).filter((type) => ((mask >>> type) & 1) === 1).length;
  const permissionSummary =
    t('pages-settings:settings-menu.global-sending-types', { 0: count(permissions.sendMask), 1: ContentTypeCount }) +
    t('pages-settings:settings-menu.receiving-types', { 0: count(permissions.recvMask), 1: ContentTypeCount });

  return (
    <PageScroll
      header={<PageHeader eyebrow={t('pages-settings:settings-menu.settings-settings')} title={t('common:settings')} />}
    >
      <SettingsGroup label={t('pages-settings:settings-menu.this-device-connections')}>
        <MenuRow
          testID="settings-open-device"
          icon="device-phone"
          title={t('common:this-device-about')}
          summary={snapshot.deviceName}
          last={false}
          onPress={() => onOpen('device')}
        />
        <MenuRow
          testID="settings-open-sync"
          icon="sync"
          glyphTone="moss"
          title={t('common:sync-lan')}
          status={sync}
          last={false}
          onPress={() => onOpen('sync')}
        />
        <MenuRow
          testID="settings-open-battery"
          icon="battery"
          glyphTone="gold"
          title={t('common:background-operation')}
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
          summary={t('pages-settings:settings-menu.receive-files-at-once', { 0: fileLimit })}
          last={false}
          onPress={() => onOpen('limits')}
        />
        <MenuRow
          testID="settings-open-storage"
          icon="delete"
          glyphTone="gold"
          title={t('common:storage-management')}
          last={false}
          onPress={() => onOpen('storage')}
        />
        <MenuRow
          testID="settings-open-permissions"
          icon="permissions"
          glyphTone="moss"
          title={t('common:sync-permissions')}
          summary={permissionSummary}
          last={false}
          onPress={() => onOpen('permissions')}
        />
        <MenuRow
          testID="settings-open-notifications"
          icon="notifications"
          glyphTone="gold"
          title={t('common:notification-sync')}
          status={notificationStatus}
          last
          onPress={() => onOpen('notifications')}
        />
      </SettingsGroup>

      <SettingsGroup label={t('pages-settings:settings-menu.other')}>
        <MenuRow
          testID="settings-open-appearance"
          icon="appearance"
          glyphTone="info"
          title={t('common:appearance-language')}
          summary={appearanceSummary}
          last
          onPress={() => onOpen('appearance')}
        />
      </SettingsGroup>
    </PageScroll>
  );
}

export default SettingsMenu;
