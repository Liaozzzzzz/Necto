import React, {useEffect, useState} from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  useAppToast,
  Button,
  ErrorBanner,
  Panel,
  Select,
  StatusBadge,
} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import styles from './SyncSettings.styles';

const RECONNECT_PAUSE_OPTIONS = [
  {value: 5, label: '5 分钟'},
  {value: 15, label: '15 分钟'},
  {value: 30, label: '30 分钟'},
  {value: 60, label: '1 小时'},
  {value: 240, label: '4 小时'},
  {value: 1440, label: '24 小时'},
];

export function SyncSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<'pause' | 'reconnect' | 'pause-reconnect' | 'resume-reconnect' | null>(null);
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [clockMs, setClockMs] = useState(() => Date.now());

  const togglePause = async () => {
    if (busy) return;
    setBusy('pause');
    try {
      if (snapshot.phase === 'paused') {
        await runtime.resume();
        showToast('同步已恢复。');
      } else {
        await runtime.pause();
        showToast('同步已暂停。已保存的历史仍在手机里。');
      }
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const reconnect = async () => {
    if (busy || snapshot.phase === 'paused') return;
    setBusy('reconnect');
    try {
      await runtime.reconnectNow();
      showToast('已开始重新连接。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const pauseReconnect = async (minutes: number) => {
    if (busy) return;
    setBusy('pause-reconnect');
    try {
      await runtime.pauseReconnect(minutes);
      showToast(`已暂停自动重连 ${minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}。`);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const resumeReconnect = async () => {
    if (busy) return;
    setBusy('resume-reconnect');
    try {
      await runtime.resumeReconnect();
      showToast('已恢复自动重连。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const reconnectPausedUntil = snapshot.reconnectPausedUntilMs ?? 0;
  const reconnectPaused = reconnectPausedUntil > clockMs;

  useEffect(() => {
    if (reconnectPausedUntil <= clockMs) return;
    const timer = setInterval(() => setClockMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [reconnectPausedUntil, clockMs]);

  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 同步"
      title="连接与后台同步"
      description="暂停后不会再连接服务器，也不会收发新内容；手机里已有的历史不会受影响。恢复后会继续补收离线期间的内容。"
      onBack={onBack}>
      <Panel>
        <View style={ui.rowBetween}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>SYNC · 同步</Text>
            <Text style={ui.sectionTitle}>当前连接</Text>
          </View>
          <StatusBadge snapshot={snapshot} />
        </View>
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
        <Text style={ui.eyebrow}>RECONNECT · 自动重连</Text>
        <Text style={ui.sectionTitle}>离线重连</Text>
        <Text style={ui.body}>
          断线后的自动重连间隔会逐步增加，最长 5 分钟。服务器长期不可用时可以暂停自动重连；同一局域网内的已配对设备仍可直连同步。
        </Text>
        {reconnectPaused ? (
          <View style={styles.pausedCard}>
            <Text style={styles.pausedTitle}>已暂停自动重连</Text>
            <Text style={styles.pausedText}>
              至 {new Date(reconnectPausedUntil).toLocaleString()}，局域网直连不受影响。
            </Text>
            <Button
              label={busy === 'resume-reconnect' ? '正在恢复…' : '恢复自动重连'}
              variant="secondary"
              disabled={busy !== null}
              onPress={() => void resumeReconnect()}
              style={styles.pausedButton}
            />
          </View>
        ) : (
          <View style={styles.reconnectRow}>
            <Select
              label="暂停自动重连时长"
              value={pauseMinutes}
              options={RECONNECT_PAUSE_OPTIONS}
              onChange={setPauseMinutes}
              disabled={busy !== null}
              style={styles.reconnectSelect}
            />
            <Button
              label={busy === 'pause-reconnect' ? '正在暂停…' : '暂停自动重连'}
              variant="secondary"
              disabled={busy !== null}
              onPress={() => void pauseReconnect(pauseMinutes)}
              style={styles.reconnectAction}
            />
          </View>
        )}
      </Panel>
    </SettingsSectionShell>
  );
}

export default SyncSection;
