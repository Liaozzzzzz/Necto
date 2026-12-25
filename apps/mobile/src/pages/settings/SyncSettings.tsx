import React, {useEffect, useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  useAppToast,
  Button,
  ErrorBanner,
  Panel,
  Select,
  StatusBadge,
  TextField,
} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import {nectoNative, type LanInterfaceInfo} from '@/services/native';
import styles from './SyncSettings.styles';

const RECONNECT_PAUSE_OPTIONS = [
  {value: 5, label: '5 分钟'},
  {value: 15, label: '15 分钟'},
  {value: 30, label: '30 分钟'},
  {value: 60, label: '1 小时'},
  {value: 240, label: '4 小时'},
  {value: 1440, label: '24 小时'},
];

// Decision #6/#10: local pairs are never adopted by a server. Keep the legacy
// form unreachable while retaining its migration error path for old callers.
const LEGACY_LOCAL_SERVER_BINDING = false;

export function SyncSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<'pause' | 'reconnect' | 'pause-reconnect' | 'resume-reconnect' | 'catchup' | null>(null);
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [lanInterfaces, setLanInterfaces] = useState<LanInterfaceInfo[]>([]);
  const [lanBusy, setLanBusy] = useState(false);
  const [bindServerURL, setBindServerURL] = useState('');
  const [bindToken, setBindToken] = useState('');
  const [bindBusy, setBindBusy] = useState(false);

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

  const toggleCatchUp = async () => {
    if (busy) return;
    setBusy('catchup');
    const next = snapshot.catchUpEnabled === false;
    try {
      await runtime.setCatchUpEnabled(next);
      showToast(next ? '重连后会补齐错过的内容。' : '重连后将拒绝离线积压，发送端会显示已拒绝。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const loadLanInterfaces = async () => {
    if (!nectoNative || typeof nectoNative.listLanInterfaces !== 'function') {
      setLanInterfaces([]);
      return;
    }
    try {
      setLanInterfaces(await nectoNative.listLanInterfaces());
    } catch {
      setLanInterfaces([]);
    }
  };

  useEffect(() => {
    void loadLanInterfaces();
  }, []);

  const toggleLan = async (enabled: boolean) => {
    if (lanBusy) return;
    setLanBusy(true);
    try {
      await runtime.setLanEnabled(enabled);
      showToast(enabled ? '局域网直连已开启。' : '局域网直连已关闭，服务器连接不受影响。');
      await loadLanInterfaces();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setLanBusy(false);
    }
  };

  const toggleLanNetwork = async (id: string) => {
    if (lanBusy) return;
    const all = lanInterfaces.filter(item => item.up).map(item => item.id);
    const selected = snapshot.lanNetworks == null ? all : snapshot.lanNetworks;
    const next = selected.includes(id)
      ? selected.filter(item => item !== id)
      : [...selected, id];
    setLanBusy(true);
    try {
      await runtime.setLanNetworks(next);
      await loadLanInterfaces();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setLanBusy(false);
    }
  };

  const bindServer = async () => {
    if (bindBusy || !bindServerURL.trim()) return;
    setBindBusy(true);
    try {
      const hadToken = Boolean(bindToken.trim());
      await runtime.connectLocalGroupToServer(bindServerURL.trim(), bindToken.trim());
      setBindToken('');
      showToast(hadToken ? '已把局域网设备网络绑定到服务器。' : '已连接到服务器上的设备网络。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBindBusy(false);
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
        <Text style={ui.eyebrow}>LAN · 局域网直连</Text>
        <Text style={ui.sectionTitle}>局域网模式</Text>
        <Text style={ui.body}>
          开启后只在你勾选的网络中使用局域网连接和配对；关闭后服务器路径仍然可用。Android 同一时间通常只有一个活动网络，系统只允许当前活动网络监听。
        </Text>
        <Button
          label={lanBusy ? '正在应用…' : snapshot.lanEnabled === false ? '开启局域网' : '关闭局域网'}
          variant="secondary"
          disabled={lanBusy}
          onPress={() => void toggleLan(snapshot.lanEnabled === false)}
          style={styles.fullButton}
        />
        {snapshot.lanEnabled !== false ? (
          <>
            <Text style={[ui.eyebrow, styles.lanSectionLabel]}>允许使用的网络</Text>
            {lanInterfaces.length === 0 ? (
              <Text style={ui.footnote}>当前没有可用网络，或此版本不支持读取网络列表。</Text>
            ) : (
              lanInterfaces.map(item => {
                const all = lanInterfaces.filter(candidate => candidate.up).map(candidate => candidate.id);
                const selected = snapshot.lanNetworks == null
                  ? all.includes(item.id)
                  : snapshot.lanNetworks.includes(item.id);
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{checked: selected, disabled: lanBusy || !item.up}}
                    accessibilityLabel={`在网络 ${item.id} 上允许局域网直连`}
                    disabled={lanBusy || !item.up}
                    onPress={() => void toggleLanNetwork(item.id)}
                    style={[styles.lanNetworkRow, selected && styles.lanNetworkRowSelected]}>
                    <View style={[styles.lanCheck, selected && styles.lanCheckSelected]}>
                      <Text style={styles.lanCheckMark}>{selected ? '✓' : ''}</Text>
                    </View>
                    <View style={styles.flex}>
                      <Text style={styles.lanNetworkName}>
                        {item.name}{item.active ? ' · 当前活动' : ''}
                      </Text>
                      <Text style={styles.lanNetworkAddresses}>
                        {item.addresses.length === 0
                          ? '尚无地址'
                          : item.addresses.map(address => {
                              if (!selected || !snapshot.lanPort) return address;
                              const host = address.includes(':') ? `[${address}]` : address;
                              return `${host}:${snapshot.lanPort}`;
                            }).join(' / ')}
                      </Text>
                      {!item.up ? <Text style={ui.footnote}>等待该网络</Text> : null}
                    </View>
                  </Pressable>
                );
              })
            )}
            <Text style={ui.footnote}>
              {snapshot.lanPort ? `实际监听端口：UDP ${snapshot.lanPort}。` : '当前未监听局域网端口。'}
              {' '}勾选列表与端口为实时值；网络暂不可用时保留选择。
            </Text>
          </>
        ) : null}
      </Panel>
      {LEGACY_LOCAL_SERVER_BINDING && snapshot.localOnly ? (
        <Panel>
          <Text style={ui.eyebrow}>SERVER · 服务器连接</Text>
          <Text style={ui.sectionTitle}>把局域网设备网络绑定到服务器</Text>
          <Text style={ui.body}>
            服务器管理员先运行 “necto pair bind-token” 生成一次性令牌。第一台设备填写服务器地址和令牌；完成准入后，其他成员只填同一个服务器地址即可。
          </Text>
          <TextField
            value={bindServerURL}
            onChangeText={setBindServerURL}
            placeholder="http://192.168.1.10:8080"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!bindBusy}
            style={styles.bindInput}
          />
          <TextField
            value={bindToken}
            onChangeText={setBindToken}
            placeholder="一次性绑定令牌（其他成员可留空）"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            editable={!bindBusy}
            style={styles.bindInput}
          />
          <Button
            label={bindBusy ? '正在绑定…' : '绑定到服务器'}
            variant="secondary"
            disabled={bindBusy || !bindServerURL.trim()}
            onPress={() => void bindServer()}
            style={styles.fullButton}
          />
        </Panel>
      ) : null}
      <Panel>
        <Text style={ui.eyebrow}>CATCH-UP · 重连补齐</Text>
        <Text style={ui.sectionTitle}>补齐错过的内容</Text>
        <Text style={ui.body}>
          开启后，重新连接服务器或局域网设备时会接收离线期间产生的剪贴板内容和文件。关闭后，这些积压会在下载正文前被拒绝，发送端会同步显示「已拒绝」。
        </Text>
        <Button
          label={busy === 'catchup'
            ? '正在保存…'
            : snapshot.catchUpEnabled === false ? '开启补齐' : '关闭补齐'}
          variant="secondary"
          disabled={busy !== null}
          onPress={() => void toggleCatchUp()}
          style={styles.fullButton}
        />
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
