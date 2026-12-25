import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import {parsePairingURI, type PairingPeerInfo} from '@necto/core-ts';
import {SasDialog, StatusBadge, TextField} from '@/components';
import {C} from '@/constants/theme';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative} from '@/services/native';
import type {LanDeviceInfo, RuntimeSnapshot} from '@/services/runtime';
import {errorText, hexOf, shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';

interface SasRequest {
  sas: string;
  inviterName?: string;
  inviterId?: string;
  resolve: (ok: boolean) => void;
}

/** Keep protocol errors out of the pairing screen's user-facing copy. */
function pairingErrorText(caught: unknown): string {
  const message = errorText(caught);
  if (message.includes('aborted by SAS confirmation')) {
    return '已取消配对。这个配对码已经失效，请在发码设备上重新生成后再试。';
  }
  if (message.includes('invitation expired')) {
    return '这个配对码已过期，请在发码设备上重新生成后再试。每个配对码只能给一台新设备使用。';
  }
  if (
    message.includes('invitation already used') ||
    message.includes('invitation canceled')
  ) {
    return '这个配对码已被使用或已取消，请重新生成一个。每个配对码只能给一台新设备使用。';
  }
  if (message.includes('timed out waiting for PairAccept')) {
    return '发码设备没有响应。请确认它在线，并重新生成配对码后再试。';
  }
  if (message.includes('hub rejected pairing')) {
    return '配对被拒绝，请在发码设备上重新生成配对码后再试。';
  }
  return /[\u3400-\u9fff]/.test(message)
    ? message
    : '配对失败，请检查配对码和网络后重试。';
}

/**
 * Pair with a Necto device discovered on the current Wi-Fi. The target creates
 * the local group only after accepting the request; no separate "create LAN
 * network" step is needed.
 */
export function LanPairingCard({onPaired}: {onPaired: () => void}) {
  const [lanDevices, setLanDevices] = useState<LanDeviceInfo[] | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const [pairingLanId, setPairingLanId] = useState<string | null>(null);
  const [sasRequest, setSasRequest] = useState<SasRequest | null>(null);
  const lanSupported = typeof nectoNative?.discoverLanDevices === 'function';

  const confirmSAS = (sas: string, peer: PairingPeerInfo) =>
    new Promise<boolean>(resolve => {
      setSasRequest({
        sas,
        inviterName: peer?.name,
        inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
        resolve,
      });
    });

  const answerSAS = (ok: boolean) => {
    const request = sasRequest;
    setSasRequest(null);
    request?.resolve(ok);
  };

  async function scanLan() {
    if (!lanSupported || lanScanning) return;
    setLanScanning(true);
    setLanError(null);
    try {
      setLanDevices(await runtime.scanLanDevices(1800));
    } catch (caught) {
      setLanError(errorText(caught));
      setLanDevices(current => current ?? []);
    } finally {
      setLanScanning(false);
    }
  }

  useEffect(() => {
    if (lanSupported) void scanLan();
    // The native discovery capability does not change while the app runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanSupported]);

  const pairLan = async (deviceId: string) => {
    if (pairingLanId) return;
    setPairingLanId(deviceId);
    setLanError(null);
    try {
      await runtime.pairLanDiscovered(deviceId, confirmSAS);
      onPaired();
    } catch (caught) {
      setLanError(pairingErrorText(caught));
    } finally {
      setPairingLanId(null);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={ui.eyebrow}>LAN · 局域网配对</Text>
      <Text style={styles.cardTitle}>扫描附近设备，进行局域网配对</Text>
      <Text style={styles.body}>
        局域网配对只通过这里扫描建立：同一 Wi-Fi 内已打开 Necto 的设备会列在这里。
        点击配对并核对 6 位验证码后，即可建立局域网连接，不需要配对码。
      </Text>
      {lanSupported ? (
        <>
          <View style={styles.lanHead}>
            <Text style={styles.lanCount}>
              {lanDevices === null ? '正在查找局域网设备…' : `发现 ${lanDevices.length} 台设备`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新扫描局域网设备"
              style={[styles.scanButton, lanScanning && styles.buttonDisabled]}
              disabled={lanScanning}
              onPress={() => void scanLan()}>
              <Text style={styles.scanButtonText}>
                {lanScanning ? '扫描中…' : '重新扫描'}
              </Text>
            </Pressable>
          </View>
          {lanError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{lanError}</Text>
            </View>
          ) : null}
          {lanDevices === null ? (
            <Text style={styles.lanEmpty}>
              {lanScanning ? '正在查找局域网内的 Necto 设备…' : '等待扫描局域网设备。'}
            </Text>
          ) : lanDevices.length === 0 ? (
            <Text style={styles.lanEmpty}>
              没有发现局域网设备。请确认另一台设备已打开 Necto，并与手机连接同一个 Wi-Fi。
            </Text>
          ) : (
            lanDevices.map(lan => (
              <View key={lan.deviceId} style={styles.lanRow}>
                <View style={styles.lanMain}>
                  <Text style={styles.lanName} numberOfLines={1}>
                    {lan.name?.trim() || shortId(lan.deviceId)}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`与局域网设备 ${shortId(lan.deviceId)} 配对`}
                  style={[styles.pairLanButton, pairingLanId !== null && styles.buttonDisabled]}
                  disabled={pairingLanId !== null}
                  onPress={() => void pairLan(lan.deviceId)}>
                  <Text style={styles.pairLanText}>
                    {pairingLanId === lan.deviceId ? '正在配对…' : '配对'}
                  </Text>
                </Pressable>
              </View>
            ))
          )}
        </>
      ) : (
        <Text style={styles.lanEmpty}>
          当前版本暂不支持局域网设备发现，无法进行局域网配对；可使用下方配对码连接服务器。
        </Text>
      )}
      <SasDialog
        mode="join"
        sas={sasRequest?.sas ?? null}
        inviterName={sasRequest?.inviterName ?? null}
        inviterId={sasRequest?.inviterId ?? null}
        onCancel={() => answerSAS(false)}
        onConfirm={() => answerSAS(true)}
      />
    </View>
  );
}

export function PairingCard({onPaired, embedded = false}: {onPaired: () => void; embedded?: boolean}) {
  const [uri, setUri] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sasRequest, setSasRequest] = useState<SasRequest | null>(null);

  const confirmSAS = (sas: string, peer: PairingPeerInfo) =>
    new Promise<boolean>(resolve => {
      setSasRequest({
        sas,
        inviterName: peer?.name,
        inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
        resolve,
      });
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
        setError('剪贴板中没有文本。请先复制桌面端生成的配对码。');
        return;
      }
      if (clip.sensitive || !clip.text) {
        setError('系统将这条剪贴板内容标记为敏感，已跳过。');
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
    let candidate: string | null = null;
    try {
      const text = await nectoNative?.scanQrCode();
      const value = text?.trim() ?? '';
      if (!value) return;
      try {
        parsePairingURI(value);
      } catch {
        setError('扫描到的内容不是有效的 Necto 配对码。');
        return;
      }
      setUri(value);
      candidate = value;
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setScanning(false);
    }
    if (candidate) await pair(candidate, false);
  };

  const pair = async (value: string = uri, waitForKeyboard = true) => {
    const candidate = value.trim();
    if (!candidate || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (waitForKeyboard) {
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
      }
      await runtime.pair(candidate, confirmSAS);
      setUri('');
      onPaired();
    } catch (caught) {
      setError(pairingErrorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={embedded ? styles.embeddedCard : styles.card}>
      <Text style={ui.eyebrow}>SERVER · 服务器</Text>
      <Text style={styles.cardTitle}>连接服务器</Text>
      <Text style={styles.body}>
        连接服务器只能使用已连接该服务器的设备生成的配对码。让对方在设备页生成配对码，
        扫描屏幕二维码或粘贴到下方；配对时需要核对 6 位验证码。
      </Text>
      <TextField
        accessibilityLabel="配对码"
        style={styles.mono}
        value={uri}
        onChangeText={setUri}
        placeholder="粘贴配对码"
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
          accessibilityRole="button"
          accessibilityLabel="扫码"
          style={[styles.button, styles.buttonQuiet]}
          onPress={() => void scanFromCamera()}>
          <Text style={styles.buttonQuietText}>
            {scanning ? '正在扫码…' : '扫码'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="从剪贴板粘贴"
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
        分享的文本、图片或文件会加入待发送队列，连接后由 Necto 自动发送。
      </Text>

      <SasDialog
        mode="join"
        sas={sasRequest?.sas ?? null}
        inviterName={sasRequest?.inviterName ?? null}
        inviterId={sasRequest?.inviterId ?? null}
        onCancel={() => answerSAS(false)}
        onConfirm={() => answerSAS(true)}
      />
    </View>
  );
}

export default function OnboardingPage({
  snapshot,
}: {
  snapshot: RuntimeSnapshot;
}) {
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>
            Necto <Text style={styles.brandSub}>· 结绳</Text>
          </Text>
          <Text style={styles.subtitle}>剪贴板、文件与通知同步</Text>
        </View>
        <StatusBadge snapshot={snapshot} />
      </View>

      {snapshot.phase === 'loading' ? (
        <View style={styles.loading}>
          <ActivityIndicator color={C.accent} />
          <Text style={styles.body}>正在加载本机数据…</Text>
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
              <Text style={styles.cardTitle}>这台设备已被移除</Text>
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>
                  这台手机已从设备网络中移除，与服务器的连接已断开。请联系管理员重新获取配对码后再连接。
                </Text>
              </View>
            </View>
          ) : null}
          <LanPairingCard onPaired={() => undefined} />
          <PairingCard onPaired={() => undefined} />
        </>
      )}

      <Text style={styles.version}>Necto 手机版 · 本地优先，端到端加密</Text>
      <SasDialog
        mode="invite"
        sas={snapshot.pairingSas && snapshot.pairingSas !== acknowledgedSas ? snapshot.pairingSas : null}
        candidateId={snapshot.pairingCandidateId}
        candidateName={snapshot.pairingCandidateName}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
      <SasDialog
        mode="join"
        sas={snapshot.pendingJoinSas ?? null}
        inviterName={snapshot.pendingJoinInviterName ?? null}
        inviterId={snapshot.pendingJoinInviterId ?? null}
        viaInvitation
        onCancel={() => runtime.answerPendingJoinSas(false)}
        onConfirm={() => runtime.answerPendingJoinSas(true)}
      />
    </ScrollView>
  );
}
