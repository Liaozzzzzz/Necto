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
import {nectoNative} from './src/native';
import type {RuntimeSnapshot} from './src/runtime';
import {mobileRuntime as runtime} from './src/appRuntime';
import {ConnectedShell} from './src/connected/ConnectedShell';
import {C} from './src/theme';
import {StatusBadge, errorText, ui} from './src/ui';

function useNectoRuntime(): RuntimeSnapshot {
  const snapshot = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot,
  );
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

interface SasRequest {
  sas: string;
  resolve: (ok: boolean) => void;
}

/** Keep protocol errors out of the pairing screen's user-facing copy. */
function pairingErrorText(caught: unknown): string {
  const message = errorText(caught);
  if (message.includes('aborted by SAS confirmation')) {
    return '已取消配对。这个配对码已经失效，请在桌面端重新生成后再试。';
  }
  if (message.includes('invitation expired')) {
    return '这个配对码已过期，请在桌面端重新生成后再试。';
  }
  if (
    message.includes('invitation already used') ||
    message.includes('invitation canceled')
  ) {
    return '这个配对码已失效（已使用或已取消），请在桌面端重新生成后再试。';
  }
  if (message.includes('timed out waiting for PairAccept')) {
    return '桌面端没有响应。请确认桌面端在线，并重新生成配对码后再试。';
  }
  if (message.includes('hub rejected pairing')) {
    return '配对被拒绝，请在桌面端重新生成配对码后再试。';
  }
  return message;
}

function PairingCard({onPaired}: {onPaired: () => void}) {
  const [uri, setUri] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sasRequest, setSasRequest] = useState<SasRequest | null>(null);

  const confirmSAS = (sas: string) =>
    new Promise<boolean>(resolve => {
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
        setError(
          '剪贴板中没有文本。可以先复制桌面端生成的 necto://pair 配对码。',
        );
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
      setError(pairingErrorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={ui.eyebrow}>PAIR · 配对</Text>
      <Text style={styles.cardTitle}>把这台手机系到 NAS 上</Text>
      <Text style={styles.body}>
        在已配对的桌面端「设备」页生成配对码，扫描屏幕上的二维码，或复制
        necto://pair 文本粘贴到下面。 配对时需要核对 6 位 SAS。
      </Text>
      <TextInput
        style={[ui.input, styles.mono]}
        value={uri}
        onChangeText={setUri}
        placeholder="necto://pair?v=1&knot=..."
        placeholderTextColor={C.faint}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
      />
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable
          style={[styles.button, styles.buttonQuiet]}
          onPress={() => void scanFromCamera()}>
          <Text style={styles.buttonQuietText}>
            {scanning ? '正在扫码…' : '扫码'}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.button, styles.buttonQuiet]}
          onPress={() => void pasteFromClipboard()}>
          <Text style={styles.buttonQuietText}>从剪贴板粘贴</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Pressable
          style={[
            styles.button,
            styles.buttonPrimary,
            (busy || !uri.trim()) && styles.buttonDisabled,
          ]}
          onPress={() => void pair()}
          disabled={busy || !uri.trim()}>
          <Text style={styles.buttonPrimaryText}>
            {busy ? '正在配对…' : '配对'}
          </Text>
        </Pressable>
      </View>
      <Text style={styles.footnote}>
        分享菜单中的文本、图片或文件会直接交给 Necto 发送，不需要先打开应用。
      </Text>

      <Modal
        transparent
        visible={sasRequest !== null}
        animationType="fade"
        onRequestClose={() => answerSAS(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={ui.eyebrow}>SAS · 核对短码</Text>
            <Text style={styles.cardTitle}>两台设备显示的是同一组数字吗？</Text>
            <Text style={styles.sasCode}>{sasRequest?.sas}</Text>
            <Text style={styles.body}>
              只有桌面端也显示这 6
              位数字时才点“一致”。否则请取消，配对码可能被截获。
            </Text>
            <View style={styles.row}>
              <Pressable
                style={[styles.button, styles.buttonQuiet]}
                onPress={() => answerSAS(false)}>
                <Text style={styles.buttonQuietText}>不一致，取消</Text>
              </Pressable>
              <Pressable
                style={[styles.button, styles.buttonPrimary]}
                onPress={() => answerSAS(true)}>
                <Text style={styles.buttonPrimaryText}>一致</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

/**
 * Before pairing this keeps the original single-screen onboarding. Once a hub
 * binding exists it hands over to the Wails-like five-tab connected shell.
 */
export default function App(): React.JSX.Element {
  const snapshot = useNectoRuntime();

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
      {snapshot.paired ? (
        <ConnectedShell snapshot={snapshot} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <View>
              <Text style={styles.brand}>
                NECTON <Text style={styles.brandSub}>· 结绳</Text>
              </Text>
              <Text style={styles.subtitle}>把剪贴板、文件与通知系在一起</Text>
            </View>
            <StatusBadge snapshot={snapshot} />
          </View>

          {snapshot.phase === 'loading' ? (
            <View style={styles.loading}>
              <ActivityIndicator color={C.accent} />
              <Text style={styles.body}>正在打开本机身份与历史…</Text>
            </View>
          ) : (
            <>
              {snapshot.phase === 'error' ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>初始化失败</Text>
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>
                      {snapshot.error || '未知错误'}
                    </Text>
                  </View>
                </View>
              ) : null}
              {snapshot.revoked ? (
                <View style={styles.card} accessibilityRole="alert">
                  <Text style={styles.cardTitle}>这台设备已被撤销</Text>
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>
                      它已被移出 knot，与 NAS 的连接已断开。请向管理员重新获取配对码后再连接。
                    </Text>
                  </View>
                </View>
              ) : null}
              <PairingCard onPaired={() => undefined} />
            </>
          )}

          <Text style={styles.version}>
            Necto Android · P1 · 本地优先，端到端加密
          </Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  scroll: {padding: 18, paddingBottom: 42},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  brand: {fontSize: 25, fontWeight: '800', color: C.ink, letterSpacing: 2},
  brandSub: {fontSize: 13, fontWeight: '500', color: C.muted, letterSpacing: 0},
  subtitle: {fontSize: 12, color: C.muted, marginTop: 2},
  card: {
    backgroundColor: C.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.line,
    padding: 16,
    marginBottom: 14,
  },
  cardTitle: {fontSize: 18, fontWeight: '700', color: C.ink, marginBottom: 6},
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  footnote: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 8},
  mono: {fontFamily: 'monospace', fontSize: 11},
  row: {flexDirection: 'row', gap: 10, marginTop: 10},
  button: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPrimary: {backgroundColor: C.accent, flex: 1},
  buttonPrimaryText: {color: C.white, fontWeight: '700', fontSize: 13},
  buttonQuiet: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    flex: 1,
  },
  buttonQuietText: {color: C.ink, fontWeight: '600', fontSize: 12},
  buttonDisabled: {opacity: 0.45},
  errorBox: {
    backgroundColor: C.dangerSoft,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  errorText: {color: C.danger, fontSize: 12, lineHeight: 17},
  loading: {alignItems: 'center', paddingVertical: 50},
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,30,25,0.45)',
    justifyContent: 'center',
    padding: 22,
  },
  modalCard: {backgroundColor: C.card, borderRadius: 18, padding: 20},
  sasCode: {
    fontSize: 44,
    fontWeight: '800',
    letterSpacing: 8,
    textAlign: 'center',
    color: C.ink,
    marginVertical: 14,
  },
  version: {fontSize: 10, textAlign: 'center', color: C.faint, marginTop: 4},
});
