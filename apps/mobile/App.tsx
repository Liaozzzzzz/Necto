import React, {useEffect, useState, useSyncExternalStore} from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type {DevicePeerRecord} from '@necto/core-ts';
import {nectoNative} from './src/native';
import type {RuntimeSnapshot} from './src/runtime';
import {mobileRuntime as runtime} from './src/appRuntime';
import type {HistoryEntry} from './src/serialization';

const C = {
  bg: '#f2eee2', card: '#fffdf6', ink: '#20372c', muted: '#6f7c72', faint: '#9aa398',
  line: '#d8d2c0', accent: '#2e6b4f', accentSoft: '#e2efe6', gold: '#b77a22',
  danger: '#a44636', dangerSoft: '#fbe9e2',
};

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function useNectoRuntime(): RuntimeSnapshot {
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
  useEffect(() => {
    void runtime.init();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') runtime.onAppBecameActive();
    });
    const timer = setInterval(() => {
      void runtime.drainPendingShares();
      void runtime.drainPendingNotifications();
    }, 1500);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);
  return snapshot;
}

function platformLabel(platform: number): string {
  switch (platform) {
    case 0: return 'Windows';
    case 1: return 'macOS';
    case 2: return 'Linux';
    case 3: return 'Android';
    case 4: return 'NAS';
    case 5: return 'Web';
    default: return '设备';
  }
}

function shortId(hex: string | null | undefined): string {
  return hex ? `${hex.slice(0, 8)}…` : '';
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function statusColor(phase: RuntimeSnapshot['phase']): string {
  if (phase === 'online') return C.accent;
  if (phase === 'connecting') return C.gold;
  if (phase === 'error' || phase === 'offline') return C.danger;
  return C.muted;
}

function Badge({snapshot}: {snapshot: RuntimeSnapshot}) {
  const label = snapshot.phase === 'online'
    ? `在线 · ${(snapshot.transport ?? 'wss').toUpperCase()}`
    : snapshot.phase === 'paused' ? '已暂停'
    : snapshot.phase === 'connecting' ? '连接中'
    : snapshot.phase === 'loading' ? '启动中'
    : snapshot.phase === 'unpaired' ? '未配对' : '离线';
  return (
    <View style={[styles.badge, {borderColor: statusColor(snapshot.phase)}]}>
      <View style={[styles.dot, {backgroundColor: statusColor(snapshot.phase)}]} />
      <Text style={[styles.badgeText, {color: statusColor(snapshot.phase)}]}>{label}</Text>
    </View>
  );
}

interface SasRequest {
  sas: string;
  resolve: (ok: boolean) => void;
}

function PairingCard({snapshot, onPaired}: {snapshot: RuntimeSnapshot; onPaired: () => void}) {
  const [uri, setUri] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sasRequest, setSasRequest] = useState<SasRequest | null>(null);

  const confirmSAS = (sas: string) => new Promise<boolean>(resolve => {
    setSasRequest({sas, resolve});
  });

  const answerSAS = (ok: boolean) => {
    const request = sasRequest;
    setSasRequest(null);
    request?.resolve(ok);
  };

  const pasteFromClipboard = async () => {
    setError(null);
    try {
      const clip = await nectoNative?.readClipboard();
      if (!clip || !clip.hasText) {
        setError('剪贴板中没有文本。可以先复制桌面端生成的 necto://pair 配对码。');
        return;
      }
      if (clip.sensitive || !clip.text) {
        setError('剪贴板内容被系统标记为敏感，已跳过。');
        return;
      }
      setUri(clip.text.trim());
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  const scanFromCamera = async () => {
    if (scanning || busy) return;
    setScanning(true);
    setError(null);
    try {
      const text = await nectoNative?.scanQrCode();
      if (text && text.trim()) setUri(text.trim());
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setScanning(false);
    }
  };

  const pair = async () => {
    if (!uri.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Let the IME finish hiding before the SAS dialog opens; otherwise its
      // back/cancel handling can dismiss the dialog and abort the pairing.
      await new Promise<void>(resolve => {
        const subscription = Keyboard.addListener('keyboardDidHide', () => {
          clearTimeout(timer);
          subscription.remove();
          resolve();
        });
        const timer = setTimeout(() => {
          subscription.remove();
          resolve();
        }, 500);
        Keyboard.dismiss();
      });
      await runtime.pair(uri, confirmSAS);
      setUri('');
      onPaired();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.eyebrow}>PAIR · 配对</Text>
      <Text style={styles.cardTitle}>把这台手机系到 NAS 上</Text>
      <Text style={styles.body}>
        在已配对的桌面端「设备」页生成配对码，扫描屏幕上的二维码，或复制 necto://pair 文本粘贴到下面。
        配对时需要核对 6 位 SAS。
      </Text>
      {snapshot.error ? (
        <View style={styles.errorBox}><Text style={styles.errorText}>{snapshot.error}</Text></View>
      ) : null}
      <TextInput
        style={[styles.input, styles.mono]}
        value={uri}
        onChangeText={setUri}
        placeholder="necto://pair?v=1&knot=..."
        placeholderTextColor={C.faint}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
      />
      {error ? (
        <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>
      ) : null}
      <View style={styles.row}>
        <Pressable style={[styles.button, styles.buttonQuiet]} onPress={() => void scanFromCamera()}>
          <Text style={styles.buttonQuietText}>{scanning ? '正在扫码…' : '扫码'}</Text>
        </Pressable>
        <Pressable style={[styles.button, styles.buttonQuiet]} onPress={() => void pasteFromClipboard()}>
          <Text style={styles.buttonQuietText}>从剪贴板粘贴</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Pressable
          style={[styles.button, styles.buttonPrimary, (busy || !uri.trim()) && styles.buttonDisabled]}
          onPress={() => void pair()}
          disabled={busy || !uri.trim()}>
          <Text style={styles.buttonPrimaryText}>{busy ? '正在配对…' : '配对'}</Text>
        </Pressable>
      </View>
      <Text style={styles.footnote}>
        分享菜单中的文本、图片或文件会直接交给 Necto 发送，不需要先打开应用。
      </Text>

      <Modal transparent visible={sasRequest !== null} animationType="fade" onRequestClose={() => answerSAS(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.eyebrow}>SAS · 核对短码</Text>
            <Text style={styles.cardTitle}>两台设备显示的是同一组数字吗？</Text>
            <Text style={styles.sasCode}>{sasRequest?.sas}</Text>
            <Text style={styles.body}>只有桌面端也显示这 6 位数字时才点“一致”。否则请取消，配对码可能被截获。</Text>
            <View style={styles.row}>
              <Pressable style={[styles.button, styles.buttonQuiet]} onPress={() => answerSAS(false)}>
                <Text style={styles.buttonQuietText}>不一致，取消</Text>
              </Pressable>
              <Pressable style={[styles.button, styles.buttonPrimary]} onPress={() => answerSAS(true)}>
                <Text style={styles.buttonPrimaryText}>一致</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function DeviceRow({device}: {device: DevicePeerRecord}) {
  const name = device.name || shortId(BufferLikeHex(device.deviceId));
  return (
    <View style={styles.deviceRow}>
      <View style={[styles.dot, {backgroundColor: device.online ? C.accent : C.faint}]} />
      <View style={{flex: 1}}>
        <Text style={styles.deviceName}>{name}</Text>
        <Text style={styles.deviceMeta}>
          {platformLabel(device.platform)} · {device.online ? '在线' : '离线'}
        </Text>
      </View>
    </View>
  );
}

function BufferLikeHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function HistoryRow({entry}: {entry: HistoryEntry}) {
  const outgoing = entry.direction === 'out';
  return (
    <View style={styles.historyRow}>
      <View style={[styles.historyTag, outgoing ? styles.tagOut : styles.tagIn]}>
        <Text style={[styles.historyTagText, {color: outgoing ? C.accent : C.gold}]}>
          {outgoing ? '发送' : '收到'}
        </Text>
      </View>
      <View style={{flex: 1}}>
        <Text style={styles.historyText} numberOfLines={4}>
          {entry.kind === 'file' ? `📎 ${entry.name || '文件'}` : (entry.text || '（空）')}
        </Text>
        <Text style={styles.historyMeta}>
          {formatTime(entry.atMs)}{entry.kind === 'file' && entry.size ? ` · ${entry.size} 字节` : ''}
          {entry.from ? ` · 来自 ${entry.from}` : ''}
          {entry.kind === 'file' && entry.path ? ` · 已保存到 ${entry.path}` : ''}
        </Text>
      </View>
    </View>
  );
}

function PairedScreen({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const online = snapshot.phase === 'online';

  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    setComposerError(null);
    try {
      await runtime.sendText(text);
      setText('');
    } catch (caught) {
      setComposerError(errorText(caught));
    } finally {
      setSending(false);
    }
  };

  const togglePause = async () => {
    setActionError(null);
    try {
      if (snapshot.phase === 'paused') await runtime.resume(); else await runtime.pause();
    } catch (caught) {
      setActionError(errorText(caught));
    }
  };

  const reconnect = async () => {
    setActionError(null);
    try { await runtime.reconnectNow(); } catch (caught) { setActionError(errorText(caught)); }
  };

  return (
    <>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{flex: 1}}>
            <Text style={styles.eyebrow}>STATUS · 连接</Text>
            <Text style={styles.cardTitle}>
              {online ? (snapshot.transport === 'quic' ? 'QUIC 直连已就绪' : 'WSS 回退连接正常') : snapshot.phase === 'paused' ? '同步已暂停' : '正在等待连接'}
            </Text>
            <Text style={styles.body}>
              本机 {snapshot.deviceName} · {shortId(snapshot.deviceId)}
            </Text>
          </View>
          <Badge snapshot={snapshot} />
        </View>
        {snapshot.error ? (
          <View style={styles.errorBox}><Text style={styles.errorText}>{snapshot.error}</Text></View>
        ) : null}
        {actionError ? (
          <View style={styles.errorBox}><Text style={styles.errorText}>{actionError}</Text></View>
        ) : null}
        <View style={styles.row}>
          <Pressable style={[styles.button, styles.buttonQuiet]} onPress={() => void togglePause()}>
            <Text style={styles.buttonQuietText}>{snapshot.phase === 'paused' ? '恢复同步' : '暂停同步'}</Text>
          </Pressable>
          <Pressable
            style={[styles.button, styles.buttonQuiet, snapshot.phase === 'paused' && styles.buttonDisabled]}
            onPress={() => void reconnect()}
            disabled={snapshot.phase === 'paused'}>
            <Text style={styles.buttonQuietText}>立即重连</Text>
          </Pressable>
        </View>
        {snapshot.batteryIgnored === false ? (
          <Pressable
            style={[styles.button, styles.buttonWarn]}
            onPress={() => void runtime.openBatterySettings()}>
            <Text style={styles.buttonQuietText}>允许后台运行（电池优化）</Text>
          </Pressable>
        ) : null}
        <Text style={styles.footnote}>
          手机无网络或应用未打开时，NAS 会保留发给你的文本与文件；下次连上会补收。
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.eyebrow}>NOTIFY · 通知镜像</Text>
        <Text style={styles.cardTitle}>
          {snapshot.notificationListenerEnabled ? '通知已允许镜像' : '还没有通知访问权限'}
        </Text>
        <Text style={styles.body}>
          允许后，手机收到的通知会加密同步到其他已配对设备；带“回复”动作的通知可以在桌面直接回复。
          通知正文不会写进 NAS 日志。
        </Text>
        <Pressable
          style={[styles.button, styles.buttonQuiet]}
          onPress={() => void runtime.openNotificationListenerSettings()}>
          <Text style={styles.buttonQuietText}>
            {snapshot.notificationListenerEnabled ? '管理通知访问权限' : '去开启通知访问权限'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.eyebrow}>SEND · 发一段文字</Text>
        <TextInput
          style={[styles.input, styles.textarea]}
          value={text}
          onChangeText={setText}
          placeholder="输入要同步到其他设备的文字…"
          placeholderTextColor={C.faint}
          multiline
          editable={online}
        />
        {composerError ? (
          <View style={styles.errorBox}><Text style={styles.errorText}>{composerError}</Text></View>
        ) : null}
        <Pressable
          style={[styles.button, styles.buttonPrimary, (!online || !text.trim() || sending) && styles.buttonDisabled]}
          onPress={() => void send()}
          disabled={!online || !text.trim() || sending}>
          <Text style={styles.buttonPrimaryText}>{sending ? '发送中…' : online ? '发送' : '离线，暂不能发送'}</Text>
        </Pressable>
        <Text style={styles.footnote}>
          也可以从任意应用的分享菜单选择 Necto；图片与文件会走加密文件投递。
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.eyebrow}>DEVICES · 设备</Text>
        {snapshot.devices.length === 0 ? (
          <Text style={styles.body}>还没有收到设备列表。连上 NAS 后这里会出现已配对设备。</Text>
        ) : snapshot.devices.map(device => (
          <DeviceRow key={BufferLikeHex(device.deviceId)} device={device} />
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.eyebrow}>HISTORY · 本机历史</Text>
        {snapshot.history.length === 0 ? (
          <Text style={styles.body}>还没有收发记录。收到或发出的文本会保存在这台手机上。</Text>
        ) : snapshot.history.map(entry => (
          <HistoryRow key={`${entry.id}-${entry.atMs}`} entry={entry} />
        ))}
      </View>
    </>
  );
}

export default function App(): React.JSX.Element {
  const snapshot = useNectoRuntime();

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View>
            <Text style={styles.brand}>NECTON <Text style={styles.brandSub}>· 结绳</Text></Text>
            <Text style={styles.subtitle}>把剪贴板、文件与通知系在一起</Text>
          </View>
          <Badge snapshot={snapshot} />
        </View>

        {snapshot.phase === 'loading' ? (
          <View style={styles.loading}>
            <ActivityIndicator color={C.accent} />
            <Text style={styles.body}>正在打开本机身份与历史…</Text>
          </View>
        ) : !snapshot.paired ? (
          <>
            {snapshot.phase === 'error' ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>初始化失败</Text>
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{snapshot.error || '未知错误'}</Text>
                </View>
              </View>
            ) : null}
            <PairingCard snapshot={snapshot} onPaired={() => undefined} />
          </>
        ) : (
          <PairedScreen snapshot={snapshot} />
        )}

        <Text style={styles.version}>Necto Android · P1 · 本地优先，端到端加密</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  scroll: {padding: 18, paddingBottom: 42},
  header: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16},
  brand: {fontSize: 25, fontWeight: '800', color: C.ink, letterSpacing: 2},
  brandSub: {fontSize: 13, fontWeight: '500', color: C.muted, letterSpacing: 0},
  subtitle: {fontSize: 12, color: C.muted, marginTop: 2},
  badge: {flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5, marginLeft: 10},
  badgeText: {fontSize: 11, fontWeight: '600'},
  dot: {width: 7, height: 7, borderRadius: 4, marginRight: 5},
  card: {backgroundColor: C.card, borderRadius: 18, borderWidth: 1, borderColor: C.line, padding: 16, marginBottom: 14},
  eyebrow: {fontSize: 10, fontWeight: '700', letterSpacing: 1.4, color: C.muted, marginBottom: 4},
  cardTitle: {fontSize: 18, fontWeight: '700', color: C.ink, marginBottom: 6},
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  footnote: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 8},
  input: {borderWidth: 1, borderColor: C.line, borderRadius: 12, backgroundColor: '#fbf8ef', color: C.ink, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13},
  textarea: {minHeight: 96, textAlignVertical: 'top'},
  mono: {fontFamily: 'monospace', fontSize: 11},
  row: {flexDirection: 'row', gap: 10, marginTop: 10},
  rowBetween: {flexDirection: 'row', alignItems: 'center'},
  button: {borderRadius: 12, paddingVertical: 11, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center'},
  buttonPrimary: {backgroundColor: C.accent, flex: 1},
  buttonPrimaryText: {color: '#ffffff', fontWeight: '700', fontSize: 13},
  buttonQuiet: {borderWidth: 1, borderColor: C.line, backgroundColor: '#f7f5ec', flex: 1},
  buttonQuietText: {color: C.ink, fontWeight: '600', fontSize: 12},
  buttonWarn: {borderWidth: 1, borderColor: C.gold, backgroundColor: '#fbf1dc', marginTop: 8},
  buttonDisabled: {opacity: 0.45},
  errorBox: {backgroundColor: C.dangerSoft, borderRadius: 10, padding: 10, marginTop: 8},
  errorText: {color: C.danger, fontSize: 12, lineHeight: 17},
  loading: {alignItems: 'center', paddingVertical: 50},
  deviceRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#efebde'},
  deviceName: {fontSize: 13, fontWeight: '600', color: C.ink},
  deviceMeta: {fontSize: 10, color: C.faint, marginTop: 2},
  historyRow: {flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#efebde'},
  historyTag: {borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3, marginRight: 9, marginTop: 1},
  tagOut: {backgroundColor: C.accentSoft},
  tagIn: {backgroundColor: '#fbf1dc'},
  historyTagText: {fontSize: 10, fontWeight: '700'},
  historyText: {fontSize: 12, lineHeight: 17, color: C.ink},
  historyMeta: {fontSize: 10, color: C.faint, marginTop: 3},
  modalBackdrop: {flex: 1, backgroundColor: 'rgba(20,30,25,0.45)', justifyContent: 'center', padding: 22},
  modalCard: {backgroundColor: C.card, borderRadius: 18, padding: 20},
  sasCode: {fontSize: 44, fontWeight: '800', letterSpacing: 8, textAlign: 'center', color: C.ink, marginVertical: 14},
  version: {fontSize: 10, textAlign: 'center', color: C.faint, marginTop: 4},
});
