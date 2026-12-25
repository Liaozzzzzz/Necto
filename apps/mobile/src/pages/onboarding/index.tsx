import React, {useState} from 'react';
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
import type {RuntimeSnapshot} from '@/services/runtime';
import {errorText, hexOf} from '@/utils';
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

export function PairingCard({onPaired}: {onPaired: () => void}) {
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
    <View style={styles.card}>
      <Text style={ui.eyebrow}>PAIR · 配对</Text>
      <Text style={styles.cardTitle}>加入一个设备网络</Text>
      <Text style={styles.body}>
        在已配对的手机或电脑上打开
        Necto，进入“设备”页生成配对码，然后扫描屏幕二维码，或复制配对码粘贴到下方。同一
        Wi-Fi 内即使服务器暂时离线也能配对，配对时需要核对 6 位验证码。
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

function LocalGroupCard() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await runtime.createLocalGroup();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.card}>
      <Text style={ui.eyebrow}>LOCAL GROUP · 仅局域网</Text>
      <Text style={styles.cardTitle}>没有服务器？先创建局域网设备网络</Text>
      <Text style={styles.body}>
        创建后不连接服务器；同一 Wi-Fi 或局域网内的另一台设备仍可通过配对码加入。
        这个组的密钥、设备和内容都留在本机。
      </Text>
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="创建仅局域网设备网络"
          style={[styles.button, styles.buttonQuiet, busy && styles.buttonDisabled]}
          disabled={busy}
          onPress={() => void create()}>
          <Text style={styles.buttonQuietText}>
            {busy ? '正在创建…' : '创建仅局域网设备网络'}
          </Text>
        </Pressable>
      </View>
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
          <PairingCard onPaired={() => undefined} />
          {snapshot.phase === 'unpaired' ? (
            <LocalGroupCard />
          ) : null}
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
