import React, {useState} from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  useAppToast,
  Button,
  ErrorBanner,
  Panel,
  StatusBadge,
} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import styles from './SyncSettings.styles';

export function SyncSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<'pause' | 'reconnect' | null>(null);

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
    </SettingsSectionShell>
  );
}

export default SyncSection;
