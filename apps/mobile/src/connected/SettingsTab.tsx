import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {C} from '../theme';
import {
  Button,
  ErrorBanner,
  Panel,
  PageHeading,
  StatusBadge,
  errorText,
  ui,
} from '../ui';

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.mono]} selectable>
        {value}
      </Text>
    </View>
  );
}

export function SettingsTab({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [busy, setBusy] = useState<'pause' | 'reconnect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const notificationsOn = snapshot.notificationListenerEnabled === true;

  const togglePause = async () => {
    if (busy) return;
    setBusy('pause');
    setError(null);
    setNotice(null);
    try {
      if (snapshot.phase === 'paused') {
        await runtime.resume();
        setNotice('同步已恢复。');
      } else {
        await runtime.pause();
        setNotice('同步已暂停。已保存的历史仍在手机里。');
      }
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const reconnect = async () => {
    if (busy || snapshot.phase === 'paused') return;
    setBusy('reconnect');
    setError(null);
    setNotice(null);
    try {
      await runtime.reconnectNow();
      setNotice('已开始重新连接。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const openNotificationSettings = async () => {
    setError(null);
    try {
      await runtime.openNotificationListenerSettings();
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  const openBatterySettings = async () => {
    setError(null);
    try {
      await runtime.openBatterySettings();
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <>
      <PageHeading
        eyebrow="SETTINGS · 设置"
        title="设置"
        description="管理本机信息、同步、通知同步和后台运行权限。"
      />

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {error ? <ErrorBanner message={error} /> : null}

      <Panel>
        <Text style={ui.eyebrow}>PROFILE · 本机</Text>
        <Text style={ui.sectionTitle}>这台手机</Text>
        <InfoRow label="设备名称" value={snapshot.deviceName} />
        <InfoRow label="设备型号" value={snapshot.model} />
        <InfoRow label="设备 ID" value={snapshot.deviceId || '—'} mono />
        <Text style={ui.footnote}>
          设备名称会显示在其他设备的列表中。设备密钥由系统安全存储加密，只保存在这台手机上。
        </Text>
      </Panel>

      <Panel>
        <View style={ui.rowBetween}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>SYNC · 同步</Text>
            <Text style={ui.sectionTitle}>连接与后台同步</Text>
          </View>
          <StatusBadge snapshot={snapshot} />
        </View>
        <Text style={ui.body}>
          暂停后不会再连接
          NAS，也不会收发新内容；手机里已有的历史不会受影响。恢复后会继续补收离线期间的内容。
        </Text>
        <View style={styles.buttonRow}>
          <Button
            label={
              busy === 'pause'
                ? snapshot.phase === 'paused'
                  ? '正在恢复…'
                  : '正在暂停…'
                : snapshot.phase === 'paused'
                ? '恢复同步'
                : '暂停同步'
            }
            variant="secondary"
            disabled={busy !== null}
            onPress={() => void togglePause()}
            style={styles.flex}
          />
          <Button
            label={busy === 'reconnect' ? '重连中…' : '立即重连'}
            variant="secondary"
            disabled={busy !== null || snapshot.phase === 'paused'}
            onPress={() => void reconnect()}
            style={styles.flex}
          />
        </View>
        {snapshot.error ? <ErrorBanner message={snapshot.error} /> : null}
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>NOTIFY · 通知同步</Text>
        <Text style={ui.sectionTitle}>
          {snapshot.notificationListenerEnabled === null
            ? '正在检查通知使用权'
            : notificationsOn
            ? '通知同步已开启'
            : '通知同步未开启'}
        </Text>
        <Text style={ui.body}>
          开启后，手机收到的通知会加密同步到其他已配对设备；支持直接回复的通知可在桌面回复。通知正文不会写入
          NAS 日志。
        </Text>
        <Button
          label={notificationsOn ? '管理通知使用权' : '开启通知使用权'}
          variant="secondary"
          onPress={() => void openNotificationSettings()}
        />
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>BACKGROUND · 后台运行</Text>
        <Text style={ui.sectionTitle}>后台运行</Text>
        <Text style={ui.body}>
          忽略电池优化可以减少锁屏后被系统休眠的概率。部分厂商系统还需要在系统设置里允许
          Necto 自启动。
        </Text>
        <View style={[ui.rowBetween, styles.permissionRow]}>
          <View style={styles.flex}>
            <Text style={styles.permissionLabel}>电池优化</Text>
            <Text style={styles.permissionValue}>
              {snapshot.batteryIgnored === null
                ? '正在检查…'
                : snapshot.batteryIgnored
                ? '已忽略电池优化'
                : '未忽略电池优化（可能被系统休眠）'}
            </Text>
          </View>
          <Button
            label={snapshot.batteryIgnored === false ? '去设置' : '管理'}
            variant="secondary"
            compact
            onPress={() => void openBatterySettings()}
          />
        </View>
        <Text style={ui.footnote}>
          即使被系统休眠，NAS
          也会保留发来的文本与文件；下次连上时会补收。通知栏会显示同步状态。
        </Text>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>ABOUT · 关于</Text>
        <Text style={ui.sectionTitle}>Necto 手机版</Text>
        <Text style={ui.body}>
          本地优先，端到端加密。同步剪贴板、文件和通知。
        </Text>
        <View style={styles.aboutFooter}>
          <Text style={styles.aboutBrand}>Necto</Text>
          <Text style={styles.aboutTagline}>
            把设备系成一个结。
          </Text>
        </View>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flex: {flex: 1},
  notice: {fontSize: 11, lineHeight: 16, color: C.accent, marginBottom: 9},
  buttonRow: {flexDirection: 'row', gap: 10, marginTop: 4},
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
    paddingVertical: 9,
  },
  infoLabel: {fontSize: 11, color: C.faint, paddingTop: 1},
  infoValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    color: C.ink,
  },
  mono: {fontFamily: 'monospace', fontSize: 10.5, lineHeight: 16},
  permissionRow: {marginTop: 4},
  permissionLabel: {fontSize: 12, fontWeight: '600', color: C.ink},
  permissionValue: {fontSize: 10.5, color: C.muted, marginTop: 2},
  aboutFooter: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    paddingTop: 12,
    marginTop: 4,
  },
  aboutBrand: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 2.2,
    color: C.ink,
  },
  aboutTagline: {fontSize: 10, color: C.faint, marginTop: 2},
});
