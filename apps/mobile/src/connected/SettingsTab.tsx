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
        title="让 Necto 按你的方式运行。"
        description="管理这台手机的身份、同步、通知镜像和后台运行权限。"
      />

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {error ? <ErrorBanner message={error} /> : null}

      <Panel>
        <Text style={ui.eyebrow}>PROFILE · 身份</Text>
        <Text style={ui.sectionTitle}>这台手机</Text>
        <InfoRow label="设备名称" value={snapshot.deviceName} />
        <InfoRow label="设备型号" value={snapshot.model} />
        <InfoRow label="设备 ID" value={snapshot.deviceId || '—'} mono />
        <Text style={ui.footnote}>
          设备名称会出现在其他已配对设备的列表里。身份密钥由 Android Keystore
          密封，只保存在这台手机上。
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
                ? '正在处理…'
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
        <Text style={ui.eyebrow}>NOTIFY · 通知镜像</Text>
        <Text style={ui.sectionTitle}>
          {snapshot.notificationListenerEnabled === null
            ? '正在读取通知访问权限'
            : notificationsOn
            ? '通知已允许镜像'
            : '还没有通知访问权限'}
        </Text>
        <Text style={ui.body}>
          允许后，手机收到的通知会加密同步到其他已配对设备；带“回复”动作的通知可以在桌面直接回复。通知正文不会写进
          NAS 日志。
        </Text>
        <Button
          label={notificationsOn ? '管理通知访问权限' : '开启通知访问权限'}
          variant="secondary"
          onPress={() => void openNotificationSettings()}
        />
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>BACKGROUND · 后台运行</Text>
        <Text style={ui.sectionTitle}>别让系统把线剪断。</Text>
        <Text style={ui.body}>
          忽略电池优化可以减少锁屏后被系统休眠的概率。部分厂商系统还需要在系统设置里允许
          Necto 自启动。
        </Text>
        <View style={[ui.rowBetween, styles.permissionRow]}>
          <View style={styles.flex}>
            <Text style={styles.permissionLabel}>电池优化</Text>
            <Text style={styles.permissionValue}>
              {snapshot.batteryIgnored === null
                ? '正在读取…'
                : snapshot.batteryIgnored
                ? '已允许后台运行'
                : '尚未允许，可能被系统休眠'}
            </Text>
          </View>
          <Button
            label={snapshot.batteryIgnored === false ? '去允许' : '管理'}
            variant="secondary"
            compact
            onPress={() => void openBatterySettings()}
          />
        </View>
        <Text style={ui.footnote}>
          即使被系统休眠，NAS
          也会保留发来的文本与文件；下次连上时会补收。Android
          的通知栏会显示同步状态。
        </Text>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>ABOUT · 关于</Text>
        <Text style={ui.sectionTitle}>Necto Android · P1</Text>
        <Text style={ui.body}>
          本地优先，端到端加密。把剪贴板、文件和通知系在一起；手机通过 QUIC 直连
          NAS，失败时自动回退到 WSS。
        </Text>
        <View style={styles.aboutFooter}>
          <Text style={styles.aboutBrand}>NECTON</Text>
          <Text style={styles.aboutTagline}>
            Tie your devices into one knot.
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
