import {useAppPreferences} from '@/preferences';
import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  Text,
  View,
} from 'react-native';
import {parsePairingURI, type PairingPeerInfo} from '@necto/core-ts';
import {
  Button,
  ErrorBanner,
  Panel,
  SasDialog,
  StatusBadge,
  TextField,
} from '@/components';
import {C} from '@/constants/theme';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative} from '@/services/native';
import type {LanDeviceInfo, RuntimeSnapshot} from '@/services/runtime';
import {errorText, hexOf, shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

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
    return t('pages-onboarding:index.pairing-cancelled-this-pairing-code-is-no-longer-valid-generate');
  }
  if (message.includes('invitation expired')) {
    return t('pages-onboarding:index.this-pairing-code-has-expired-generate-a-new-one-on-the-device-t');
  }
  if (
    message.includes('invitation already used') ||
    message.includes('invitation canceled')
  ) {
    return t('pages-onboarding:index.this-pairing-code-has-already-been-used-or-cancelled-generate-a');
  }
  if (message.includes('timed out waiting for PairAccept')) {
    return t('pages-onboarding:index.the-device-showing-the-pairing-code-isnt-responding-make-sure-it');
  }
  if (message.includes('hub rejected pairing')) {
    return t('pages-onboarding:index.pairing-was-declined-generate-a-new-pairing-code-on-the-device-s');
  }
  return /[\u3400-\u9fff]/.test(message)
    ? message
    : t('pages-onboarding:index.pairing-failed-check-the-pairing-code-and-network-then-try-again');
}

/**
 * Pair with a Necto device discovered on the current Wi-Fi. The target creates
 * the local group only after accepting the request; no separate "create LAN
 * network" step is needed.
 */
export function LanPairingCard({onPaired}: {onPaired: () => void}) {
  const { t } = useTranslation();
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
    <Panel>
      <Text style={ui.eyebrow}>{t('pages-onboarding:index.lan-lan-pairing')}</Text>
      <Text style={ui.sectionTitle}>{t('pages-onboarding:index.scan-for-nearby-devices-to-pair-over-lan')}</Text>
      <Text style={ui.body}>
        {t('pages-onboarding:index.lan-pairing-is-only-established-by-scanning-here-devices-with-ne')}</Text>
      {lanSupported ? (
        <>
          <View style={ui.rowBetween}>
            <Text style={styles.lanCount}>
              {lanDevices === null
                ? t('pages-onboarding:index.looking-for-lan-devices')
                : t('pages-onboarding:index.devices-found', {count: lanDevices.length, 0: lanDevices.length})}
            </Text>
            <Button
              size="small"
              accessibilityLabel={t('pages-onboarding:index.scan-for-lan-devices-again')}
              label={t('common:scan-again')}
              loading={lanScanning}
              loadingText={t('common:scanning')}
              disabled={lanScanning}
              onPress={() => void scanLan()}
            />
          </View>
          {lanError ? (
            <ErrorBanner message={lanError} />
          ) : null}
          {lanDevices === null ? (
            <Text style={styles.lanEmpty}>
              {lanScanning
                ? t('pages-onboarding:index.looking-for-necto-devices-on-your-lan')
                : t('pages-onboarding:index.waiting-for-a-lan-device-scan')}
            </Text>
          ) : lanDevices.length === 0 ? (
            <Text style={styles.lanEmpty}>
              {t('pages-onboarding:index.no-lan-devices-found-make-sure-necto-is-open-on-the-other-device')}</Text>
          ) : (
            lanDevices.map(lan => (
              <View key={lan.deviceId} style={styles.lanRow}>
                <View style={styles.lanMain}>
                  <Text style={styles.lanName} numberOfLines={1}>
                    {lan.name?.trim() || shortId(lan.deviceId)}
                  </Text>
                </View>
                <Button
                  size="small"
                  color="primary"
                  accessibilityLabel={t('pages-onboarding:index.pair-with-lan-device', {0: shortId(
                    lan.deviceId,
                  )})}
                  label={pairingLanId === lan.deviceId ? t('common:pairing') : t('common:pair')}
                  loading={pairingLanId === lan.deviceId}
                  loadingText={t('common:pairing')}
                  disabled={pairingLanId !== null}
                  onPress={() => void pairLan(lan.deviceId)}
                />
              </View>
            ))
          )}
        </>
      ) : (
        <Text style={styles.lanEmpty}>
          {t('pages-onboarding:index.this-version-doesnt-support-lan-device-discovery-so-lan-pairing')}</Text>
      )}
      <SasDialog
        mode="join"
        sas={sasRequest?.sas ?? null}
        inviterName={sasRequest?.inviterName ?? null}
        inviterId={sasRequest?.inviterId ?? null}
        onCancel={() => answerSAS(false)}
        onConfirm={() => answerSAS(true)}
      />
    </Panel>
  );
}

export function PairingCard({
  onPaired,
  embedded = false,
  showScan = true,
}: {
  onPaired: () => void;
  embedded?: boolean;
  showScan?: boolean;
}) {
  const { t } = useTranslation();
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
        setError(t('pages-onboarding:index.theres-no-text-in-the-clipboard-copy-the-pairing-code-generated'));
        return;
      }
      if (clip.sensitive || !clip.text) {
        setError(t('common:the-system-marked-this-clipboard-content-as-sensitive-so-it-was'));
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
        setError(t('common:the-scanned-content-is-not-a-valid-necto-pairing-code'));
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

  const content = (
    <>
      <Text style={ui.eyebrow}>{t('pages-onboarding:index.server-server')}</Text>
      <Text style={ui.sectionTitle}>{t('common:server-remote-access')}</Text>
      <Text style={ui.body}>
        {t('pages-onboarding:index.joining-a-server-device-network-requires-a-pairing-code-generate')}</Text>
      <TextField
        accessibilityLabel={t('pages-onboarding:index.pairing-code')}
        style={styles.mono}
        value={uri}
        onChangeText={setUri}
        placeholder={t('pages-onboarding:index.paste-pairing-code')}
        placeholderTextColor={C.faint}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
      />
      {error ? (
        <ErrorBanner message={error} />
      ) : null}
      <View style={styles.row}>
        {showScan ? (
          <Button
            accessibilityLabel={t('common:scan')}
            label={t('common:scan')}
            loading={scanning}
            loadingText={t('pages-onboarding:index.scanning-code')}
            onPress={() => void scanFromCamera()}
            style={styles.flexButton}
          />
        ) : null}
        <Button
          accessibilityLabel={t('pages-onboarding:index.paste-from-clipboard')}
          label={t('pages-onboarding:index.paste-from-clipboard')}
          onPress={() => void pasteFromClipboard()}
          style={styles.flexButton}
        />
      </View>
      <View style={styles.row}>
        <Button
          color="primary"
          label={t('common:pair')}
          accessibilityLabel={t('common:pair')}
          loading={busy}
          loadingText={t('common:pairing')}
          onPress={() => void pair()}
          disabled={busy || !uri.trim()}
          style={styles.flexButton}
        />
      </View>
      <Text style={ui.footnote}>
        {t('pages-onboarding:index.shared-text-images-or-files-are-added-to-the-send-queue-necto-se')}</Text>

      <SasDialog
        mode="join"
        sas={sasRequest?.sas ?? null}
        inviterName={sasRequest?.inviterName ?? null}
        inviterId={sasRequest?.inviterId ?? null}
        onCancel={() => answerSAS(false)}
        onConfirm={() => answerSAS(true)}
      />
    </>
  );
  return embedded ? (
    <View style={styles.embeddedCard}>{content}</View>
  ) : (
    <Panel>{content}</Panel>
  );
}

export default function OnboardingPage({
  snapshot,
}: {
  snapshot: RuntimeSnapshot;
}) {
  const { t } = useTranslation();
  useAppPreferences();
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>
            Necto <Text style={styles.brandSub}>{t('pages-onboarding:index.knot')}</Text>
          </Text>
          <Text style={styles.subtitle}>{t('pages-onboarding:index.clipboard-file-and-notification-sync')}</Text>
        </View>
        <StatusBadge snapshot={snapshot} />
      </View>

      {snapshot.phase === 'loading' ? (
        <View style={styles.loading}>
          <ActivityIndicator color={C.accent} />
          <Text style={ui.body}>{t('pages-onboarding:index.loading-local-data')}</Text>
        </View>
      ) : (
        <>
          {snapshot.phase === 'error' ? (
            <Panel>
              <Text style={ui.sectionTitle}>{t('pages-onboarding:index.initialization-failed')}</Text>
              <ErrorBanner message={snapshot.error || t('pages-onboarding:index.unknown-error')} />
            </Panel>
          ) : null}
          {snapshot.revoked ? (
            <Panel>
              <Text style={ui.sectionTitle}>{t('pages-onboarding:index.this-device-has-been-removed')}</Text>
              <ErrorBanner message={t('common:this-phone-was-removed-from-the-device-network-and-its-server-co')} />
            </Panel>
          ) : null}
          <LanPairingCard onPaired={() => undefined} />
          <PairingCard onPaired={() => undefined} />
        </>
      )}

      <Text style={styles.version}>{t('pages-onboarding:index.necto-mobile-local-first-end-to-end-encrypted')}</Text>
      <SasDialog
        mode="invite"
        sas={
          snapshot.pairingSas && snapshot.pairingSas !== acknowledgedSas
            ? snapshot.pairingSas
            : null
        }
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
