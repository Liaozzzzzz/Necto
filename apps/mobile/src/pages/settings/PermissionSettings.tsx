import React, {useEffect, useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import {ContentType} from '@necto/core-ts';
import type {RuntimeSnapshot, SyncPermissions} from '@/services/runtime';
import {normalizeSyncPermissions} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {useAppToast, Panel} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import styles from './PermissionSettings.styles';

const CATEGORIES: Array<{type: number; label: string}> = [
  {type: ContentType.Text, label: '文本'},
  {type: ContentType.Link, label: '链接'},
  {type: ContentType.HTML, label: 'HTML'},
  {type: ContentType.RichText, label: '富文本'},
  {type: ContentType.Image, label: '图片'},
  {type: ContentType.File, label: '文件'},
  {type: ContentType.Color, label: '颜色'},
];

function allows(mask: number, type: number): boolean {
  return ((mask >>> type) & 1) === 1;
}

function PermissionSwitch({
  label,
  checked,
  disabled,
  onPress,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{checked, disabled}}
      disabled={disabled}
      onPress={onPress}
      style={({pressed}) => [
        styles.toggle,
        checked && styles.toggleOn,
        disabled && styles.toggleDisabled,
        pressed && !disabled && styles.togglePressed,
      ]}>
      <Text style={[styles.toggleText, checked && styles.toggleTextOn]}>
        {checked ? '允许' : '关闭'}
      </Text>
    </Pressable>
  );
}

/**
 * Device-wide category permissions. Every paired device is governed by these
 * global switches; the per-device detail page only narrows each direction.
 */
export function PermissionSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [permissions, setPermissions] = useState<SyncPermissions>(() =>
    normalizeSyncPermissions(snapshot.syncPermissions),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setPermissions(normalizeSyncPermissions(snapshot.syncPermissions));
  }, [snapshot.syncPermissions]);

  const toggle = async (direction: 'send' | 'recv', category: {type: number; label: string}) => {
    if (busyKey !== null) return;
    const field = direction === 'send' ? 'sendMask' : 'recvMask';
    const bit = 1 << category.type;
    const next = {...permissions, [field]: permissions[field] ^ bit};
    setBusyKey(`${direction}:${category.type}`);
    try {
      await runtime.setSyncPermissions(next);
      setPermissions(next);
      const action = direction === 'send' ? '发送' : '接收';
      showToast(`${next[field] & bit ? '已允许' : '已关闭'}${action}${category.label}。`);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 同步权限"
      title="同步权限"
      description="这些是本机对所有已配对设备统一生效的全局设置。可按内容类别选择是否允许发送、接收；关闭后不会发送或接收对应类别的内容。"
      onBack={onBack}>
      <Panel>
        <View style={styles.headRow}>
          <Text style={[styles.headLabel, styles.flex]}>内容类别</Text>
          <Text style={styles.headColumn}>发送</Text>
          <Text style={styles.headColumn}>接收</Text>
        </View>
        {CATEGORIES.map(item => {
          const sendChecked = allows(permissions.sendMask, item.type);
          const recvChecked = allows(permissions.recvMask, item.type);
          return (
            <View key={item.type} style={styles.row}>
              <Text style={[styles.categoryName, styles.flex]}>{item.label}</Text>
              <View style={styles.column}>
                <PermissionSwitch
                  label={`允许发送${item.label}`}
                  checked={sendChecked}
                  disabled={busyKey !== null}
                  onPress={() => void toggle('send', item)}
                />
              </View>
              <View style={styles.column}>
                <PermissionSwitch
                  label={`允许接收${item.label}`}
                  checked={recvChecked}
                  disabled={busyKey !== null}
                  onPress={() => void toggle('recv', item)}
                />
              </View>
            </View>
          );
        })}
        <Text style={ui.footnote}>
          发送需要本机允许发送，且对方允许接收；接收只由本机开关决定。更改会立即保存，并在服务器或局域网连接可用时同步给对方。
        </Text>
      </Panel>
    </SettingsSectionShell>
  );
}

export default PermissionSection;
