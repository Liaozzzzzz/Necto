import React from 'react';
import {Pressable, Text, View} from 'react-native';
import {ContentTypeCount} from '@necto/core-ts';
import {normalizeSyncPermissions, type RuntimeSnapshot} from '@/services/runtime';
import {Chevron, Panel, PageHeading} from '@/components';
import {statusLabel} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './SettingsMenu.styles';

export type SettingsSectionKey =
  | 'device'
  | 'sync'
  | 'permissions'
  | 'limits'
  | 'notifications'
  | 'battery'
  | 'about';

function MenuRow({
  testID,
  glyph,
  title,
  summary,
  last,
  onPress,
}: {
  testID: string;
  glyph: string;
  title: string;
  summary: string;
  last: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={summary}
      onPress={onPress}
      style={({pressed}) => [
        styles.row,
        !last && styles.rowBorder,
        pressed && styles.pressed,
      ]}>
      <View style={styles.glyph}>
        <Text style={styles.glyphText}>{glyph}</Text>
      </View>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.summary} numberOfLines={2}>
          {summary}
        </Text>
      </View>
      <Chevron direction="right" size={7} />
    </Pressable>
  );
}

export function SettingsMenu({
  snapshot,
  onOpen,
}: {
  snapshot: RuntimeSnapshot;
  onOpen: (section: SettingsSectionKey) => void;
}) {
  const notificationSummary =
    snapshot.notificationListenerEnabled === null
      ? '正在检查通知使用权'
      : snapshot.notificationListenerEnabled
      ? '通知同步已开启'
      : '通知同步未开启';
  const batterySummary =
    snapshot.batteryIgnored === null
      ? '正在检查电池优化状态'
      : snapshot.batteryIgnored
      ? '已忽略电池优化'
      : '未忽略电池优化（可能被系统休眠）';
  const fileLimit = snapshot.maxConcurrentIncomingFiles ?? 3;
  const clipAge = snapshot.autoApplyMaxAgeMinutes ?? 10;
  const permissions = normalizeSyncPermissions(snapshot.syncPermissions);
  const count = (mask: number) =>
    Array.from({length: ContentTypeCount}, (_, type) => type)
      .filter(type => ((mask >>> type) & 1) === 1).length;
  const permissionSummary =
    `全局 · 发送 ${count(permissions.sendMask)}/${ContentTypeCount} 类` +
    ` · 接收 ${count(permissions.recvMask)}/${ContentTypeCount} 类`;

  return (
    <>
      <PageHeading
        eyebrow="SETTINGS · 设置"
        title="设置"
        description="管理本机信息、同步、通知同步和后台运行权限。"
      />
      <Panel style={styles.menuPanel}>
        <MenuRow
          testID="settings-open-device"
          glyph="▯"
          title="这台手机"
          summary={`${snapshot.deviceName} · ${snapshot.model}`}
          last={false}
          onPress={() => onOpen('device')}
        />
        <MenuRow
          testID="settings-open-sync"
          glyph="↻"
          title="连接与后台同步"
          summary={`${statusLabel(snapshot)} · 暂停、恢复或立即重连`}
          last={false}
          onPress={() => onOpen('sync')}
        />
        <MenuRow
          testID="settings-open-limits"
          glyph="☰"
          title="文件与剪贴板"
          summary={`同时接收 ${fileLimit} 个文件 · 自动应用 ${clipAge} 分钟`}
          last={false}
          onPress={() => onOpen('limits')}
        />
        <MenuRow
          testID="settings-open-permissions"
          glyph="⇄"
          title="同步权限"
          summary={permissionSummary}
          last={false}
          onPress={() => onOpen('permissions')}
        />
        <MenuRow
          testID="settings-open-notifications"
          glyph="◔"
          title="通知同步"
          summary={notificationSummary}
          last={false}
          onPress={() => onOpen('notifications')}
        />
        <MenuRow
          testID="settings-open-battery"
          glyph="▤"
          title="后台运行"
          summary={batterySummary}
          last={false}
          onPress={() => onOpen('battery')}
        />
        <MenuRow
          testID="settings-open-about"
          glyph="ⓘ"
          title="关于 Necto"
          summary="Necto 手机版 · 把设备系成一个结。"
          last
          onPress={() => onOpen('about')}
        />
      </Panel>
      <Text style={ui.footnote}>
        点按分类查看或修改设置；更改保存后会立即同步到本机。
      </Text>
    </>
  );
}

export default SettingsMenu;
