import React, {useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'react-native';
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
  const [busy, setBusy] = useState<'pause' | 'reconnect' | 'files' | 'clips' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fileLimit, setFileLimit] = useState(String(snapshot.maxConcurrentIncomingFiles ?? 3));
  const [clipAge, setClipAge] = useState(String(snapshot.autoApplyMaxAgeMinutes ?? 10));
  const notificationsOn = snapshot.notificationListenerEnabled === true;

  const saveFileLimit = async () => {
    if (busy) return;
    setBusy('files');
    setError(null);
    setNotice(null);
    try {
      const value = Number(fileLimit);
      if (!Number.isInteger(value) || value < 0 || value > 32) {
        throw new Error('同时接收的文件数量需要在 0 到 32 之间（0 表示不限制）。');
      }
      await runtime.setMaxConcurrentIncomingFiles(value);
      setNotice('已保存同时接收的文件数量。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const saveClipAge = async () => {
    if (busy) return;
    setBusy('clips');
    setError(null);
    setNotice(null);
    try {
      const value = Number(clipAge);
      if (!Number.isInteger(value) || value < 0 || value > 10080) {
        throw new Error('剪贴板自动应用时长需要在 0 到 10080 分钟之间（0 表示不限制）。');
      }
      await runtime.setAutoApplyMaxAgeMinutes(value);
      setNotice('已保存剪贴板自动应用时长。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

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
          暂停后不会再连接服务器，也不会收发新内容；手机里已有的历史不会受影响。恢复后会继续补收离线期间的内容。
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
        <Text style={ui.eyebrow}>FILES · 文件与剪贴板</Text>
        <Text style={ui.sectionTitle}>同时接收的文件数量</Text>
        <Text style={ui.body}>
          同一时间最多接收多少个文件；超过数量的文件会排队，等前面的文件完成后再依次接收。0 表示不限制。
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            accessibilityLabel="同时接收的文件数量"
            style={styles.numberInput}
            value={fileLimit}
            onChangeText={setFileLimit}
            keyboardType="number-pad"
            maxLength={2}
          />
          <Button
            label={busy === 'files' ? '保存中…' : '保存'}
            variant="secondary"
            disabled={busy !== null}
            onPress={() => void saveFileLimit()}
          />
        </View>
        <Text style={[ui.body, styles.subSection]}>
          重连补同步时，超过下面分钟数的远端剪贴板只写入历史，不自动覆盖当前剪贴板。0 表示不限制。
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            accessibilityLabel="补同步自动应用最近分钟数"
            style={styles.numberInput}
            value={clipAge}
            onChangeText={setClipAge}
            keyboardType="number-pad"
            maxLength={5}
          />
          <Button
            label={busy === 'clips' ? '保存中…' : '保存'}
            variant="secondary"
            disabled={busy !== null}
            onPress={() => void saveClipAge()}
          />
        </View>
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
          开启后，手机收到的通知会加密同步到其他已配对设备；支持直接回复的通知可在桌面回复。通知正文不会写入服务器日志。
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
          即使被系统休眠，服务器也会保留发来的文本与文件；下次连上时会补收。通知栏会显示同步状态。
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
  inputRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4},
  numberInput: {
    minWidth: 88,
    borderWidth: 1,
    borderColor: C.divider,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '600',
    color: C.ink,
    backgroundColor: C.paperInput,
  },
  subSection: {marginTop: 16},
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
