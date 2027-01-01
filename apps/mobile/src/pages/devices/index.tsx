import { useAppPreferences } from '@/preferences';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { parsePairingURI, type DevicePeerRecord, type PairingPeerInfo } from '@necto/core-ts';
import { isLocalOnlyPairingURI, type LanDeviceInfo, type RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { nectoNative } from '@/services/native';
import {
  Button,
  Checkbox,
  Divider,
  deviceIconName,
  Dialog,
  Alert,
  Empty,
  Icon,
  Input,
  Card,
  PageHeader,
  PageScroll,
  Tag,
  type TagTone,
  useToast,
} from '@/components';
import { C } from '@/constants/theme';
import { errorText, hexOf, platformLabel, shortDeviceId, shortId } from '@/utils';
import { ui } from '@/styles/common.styles';
import styles from './styles';
import { t } from '@/i18n';
import { useHideOfflinePreference } from '@/services/device-list-preference';
import { usePairingPrompts } from '@/pairing-prompts';
import { useTranslation } from 'react-i18next';

function localDeviceStatus(snapshot: RuntimeSnapshot): {
  label: string;
  hint: string;
  tone: TagTone;
} {
  if (snapshot.phase === 'paused') {
    return {
      label: t('common:sync-paused'),
      hint: t('pages-devices:index.history-still-available'),
      tone: 'gold',
    };
  }
  if (snapshot.localReady === false) {
    return {
      label: t('pages-devices:index.starting-local-service'),
      hint: t('pages-devices:index.reading-this-devices-info'),
      tone: 'neutral',
    };
  }
  return {
    label: t('pages-devices:index.this-device-is-running'),
    hint: t('pages-devices:index.this-device-is-ready-no-internet-needed'),
    tone: 'success',
  };
}

/** Remote server access state shown in the「服务器连接」section. */
function serverConnectionStatus(snapshot: RuntimeSnapshot): {
  label: string;
  hint: string;
  tone: TagTone;
} {
  if (snapshot.revoked) {
    return {
      label: t('pages-devices:index.removed'),
      hint: t('pages-devices:index.server-access-was-removed-pair-again-to-reconnect'),
      tone: 'gold',
    };
  }
  if (!snapshot.paired || snapshot.localOnly === true) {
    return {
      label: t('pages-devices:index.not-connected-2'),
      hint: t('pages-devices:index.sync-remotely-and-invite-other-devices-after-connecting'),
      tone: 'neutral',
    };
  }
  if (snapshot.phase === 'online') {
    return {
      label: t('common:connected'),
      hint: t('pages-devices:index.remote-access-is-on-you-can-manage-server-devices'),
      tone: 'success',
    };
  }
  if (snapshot.phase === 'connecting') {
    return { label: t('common:connecting'), hint: t('pages-devices:index.connecting-to-server'), tone: 'gold' };
  }
  if (snapshot.phase === 'paused') {
    return {
      label: t('common:paused'),
      hint: t('pages-devices:index.sync-paused-reconnects-automatically-after-resuming'),
      tone: 'gold',
    };
  }
  return {
    label: t('pages-devices:index.temporarily-offline'),
    hint: t('pages-devices:index.connected-to-server-reconnects-automatically-when-the-network-re'),
    tone: 'neutral',
  };
}

function PeerRow({
  device,
  connections,
  links,
  onOpen,
}: {
  device: DevicePeerRecord;
  connections?: { shared: boolean; local: boolean };
  links?: { server: boolean; local: boolean };
  onOpen?: (device: DevicePeerRecord) => void;
}) {
  const { t } = useTranslation();
  const id = hexOf(device.deviceId);
  const name = device.name || shortId(id);
  const connectionSource =
    connections?.shared || connections?.local
      ? t('pages-devices:index.connection-source', {
          0: [connections.local ? t('pages-devices:index.lan') : null, connections.shared ? t('common:server') : null]
            .filter(Boolean)
            .join(' · '),
        })
      : '';
  const currentConnection = device.online
    ? t('pages-devices:index.current-connection', {
        0:
          [links?.local ? t('pages-devices:index.lan') : null, links?.server ? t('common:server') : null]
            .filter(Boolean)
            .join(' · ') || t('common:connected'),
      })
    : t('pages-devices:index.not-connected');
  const accessibilityHint = [connectionSource, currentConnection].filter(Boolean).join('；');
  return (
    <View style={styles.peerRow} accessibilityHint={accessibilityHint}>
      <View style={styles.peerGlyph}>
        <Icon name={deviceIconName(device.platform)} size={20} color={C.accent} />
      </View>
      <View style={styles.peerBody}>
        <Text style={styles.peerName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.peerMeta}>
          {platformLabel(device.platform)} · {shortId(id)}
        </Text>
      </View>
      <Tag size="small" tone={device.online ? 'success' : 'neutral'} dot>
        {device.online ? t('common:online') : t('common:offline')}
      </Tag>
      {onOpen ? (
        <Button
          iconOnly
          fill="none"
          size="small"
          label={t('pages-devices:index.view-device-details', { 0: name })}
          icon={<Icon name="chevron-right" size={16} color={C.faint} />}
          onPress={() => onOpen(device)}
        />
      ) : null}
    </View>
  );
}

export function DevicesPage({
  snapshot,
  onOpenDevice,
  onOpenServer,
}: {
  snapshot: RuntimeSnapshot;
  onOpenDevice?: (deviceId: string, lanAddress?: string) => void;
  onOpenServer?: () => void;
}) {
  const { t } = useTranslation();
  useAppPreferences();
  const { showToast } = useToast();
  const [lanDevices, setLanDevices] = useState<LanDeviceInfo[] | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [qrScanning, setQrScanning] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const [lanScannedAt, setLanScannedAt] = useState<number | null>(null);
  const [pairingLanId, setPairingLanId] = useState<string | null>(null);
  const [serverJoinOpen, setServerJoinOpen] = useState(false);
  const [serverJoinURI, setServerJoinURI] = useState('');
  const [serverJoinBusy, setServerJoinBusy] = useState(false);
  const [serverJoinError, setServerJoinError] = useState<string | null>(null);
  const { requestJoinSas } = usePairingPrompts();
  const [hideOffline, setHideOffline] = useHideOfflinePreference();
  const lanScanningRef = useRef(false);
  const lanScanRun = useRef(0);
  const lanMounted = useRef(true);
  const lanSupported = typeof nectoNative?.discoverLanDevices === 'function';

  useEffect(() => {
    lanMounted.current = true;
    if (lanSupported) void scanLan();
    return () => {
      lanMounted.current = false;
    };
    // The supported native module does not change while the app is running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanSupported]);

  async function scanLan() {
    if (!lanSupported || lanScanningRef.current) return;
    const run = ++lanScanRun.current;
    lanScanningRef.current = true;
    setLanScanning(true);
    setLanError(null);
    try {
      const found = await runtime.scanLanDevices(1800);
      if (!lanMounted.current || run !== lanScanRun.current) return;
      setLanDevices(found);
      setLanScannedAt(Date.now());
    } catch (caught) {
      if (!lanMounted.current || run !== lanScanRun.current) return;
      setLanError(errorText(caught));
      setLanDevices((current) => current ?? []);
    } finally {
      if (run === lanScanRun.current) {
        lanScanningRef.current = false;
        if (lanMounted.current) setLanScanning(false);
      }
    }
  }

  const pairLan = async (deviceId: string) => {
    if (pairingLanId) return;
    setPairingLanId(deviceId);
    try {
      await runtime.pairLanDiscovered(deviceId, (sas, peer: PairingPeerInfo) => requestJoinSas(sas, peer));
      showToast(t('pages-devices:index.lan-pairing-started-check-the-6-digit-verification-code'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setPairingLanId(null);
    }
  };

  const joinServer = async () => {
    const candidate = serverJoinURI.trim();
    if (!candidate || serverJoinBusy) return;
    setServerJoinBusy(true);
    setServerJoinError(null);
    try {
      await runtime.pair(candidate, (sas, peer: PairingPeerInfo) => requestJoinSas(sas, peer));
      setServerJoinOpen(false);
      setServerJoinURI('');
      showToast(t('pages-devices:index.joined-the-server-device-network-starting-sync'), 'success');
    } catch (caught) {
      setServerJoinError(errorText(caught));
    } finally {
      setServerJoinBusy(false);
    }
  };

  const scanQr = async () => {
    if (qrScanning) return;
    if (typeof nectoNative?.scanQrCode !== 'function') {
      showToast(t('pages-devices:index.this-version-doesnt-support-scanning-qr-codes-update-necto'), 'danger');
      return;
    }
    setQrScanning(true);
    try {
      const scanned = (await nectoNative.scanQrCode())?.trim() ?? '';
      if (!scanned) return;
      try {
        parsePairingURI(scanned);
      } catch {
        showToast(t('common:the-scanned-content-is-not-a-valid-necto-pairing-code'), 'danger');
        return;
      }
      if (!isLocalOnlyPairingURI(scanned)) {
        showToast(t('pages-devices:index.use-the-server-pairing-code-in-server-connection-on-this-page'));
        return;
      }
      await runtime.pair(scanned, (sas, peer: PairingPeerInfo) => requestJoinSas(sas, peer), {
        allowLocalGroup: true,
      });
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setQrScanning(false);
    }
  };

  const lanById = new Map((lanDevices ?? []).map((device) => [device.deviceId, device]));
  const devicesWithPresence = snapshot.devices;
  const visibleDevices = hideOffline ? devicesWithPresence.filter((device) => device.online) : devicesWithPresence;
  const localStatus = localDeviceStatus(snapshot);
  const serverStatus = serverConnectionStatus(snapshot);
  const hasServerAccess = snapshot.paired && snapshot.localOnly !== true && !snapshot.revoked;
  const onlineDeviceCount = snapshot.devices.filter((device) => device.online).length;

  return (
    <PageScroll
      header={
        <PageHeader
          eyebrow={t('pages-devices:index.devices-devices')}
          title={t('common:devices')}
          action={
            <Button
              iconOnly
              label={t('common:scan')}
              loading={qrScanning}
              icon={<Icon name="scan" size={19} color={C.accent} />}
              onPress={() => void scanQr()}
            />
          }
        />
      }
    >
      <Card>
        <View style={styles.currentHead}>
          <View style={styles.deviceGlyph}>
            <Icon name="device-phone" size={24} color={C.card} />
          </View>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>{t('pages-devices:index.this-device-this-device')}</Text>
            <Text style={styles.deviceTitle} numberOfLines={1}>
              {snapshot.deviceName}
            </Text>
            <Text style={styles.identityPlatform}>
              {`${platformLabel(3)} · ${t('pages-devices:local-device-card.mobile')} · ${shortDeviceId(snapshot.deviceId)}`}
            </Text>
          </View>
          <LocalQrPairing snapshot={snapshot} />
        </View>

        <View
          style={styles.localStatusRow}
          accessibilityRole="text"
          accessibilityLabel={t('pages-devices:index.this-device', { 0: localStatus.label, 1: localStatus.hint })}
        >
          <Tag variant="outlined" dot tone={localStatus.tone}>
            {localStatus.label}
          </Tag>
          <Text style={styles.localStatusHint} numberOfLines={1}>
            {localStatus.hint}
          </Text>
        </View>

        <Divider spacing="small" />
        <View style={styles.localMetrics}>
          <View style={styles.localMetric}>
            <Text style={styles.localMetricLabel}>{t('pages-devices:local-device-card.online-devices')}</Text>
            <Text style={styles.localMetricValue}>
              {onlineDeviceCount}
              <Text style={styles.localMetricUnit}> {t('pages-devices:index.unit-devices')}</Text>
            </Text>
          </View>
          <View style={styles.localMetric}>
            <Text style={styles.localMetricLabel}>{t('pages-devices:local-device-card.lan-devices')}</Text>
            <Text style={styles.localMetricValue}>
              {lanDevices?.length ?? 0}
              <Text style={styles.localMetricUnit}> {t('pages-devices:index.unit-devices')}</Text>
            </Text>
          </View>
          <View style={styles.localMetric}>
            <Text style={styles.localMetricLabel}>{t('pages-devices:local-device-card.server-access')}</Text>
            <Text style={styles.localMetricValue} numberOfLines={1}>
              {serverStatus.label}
            </Text>
          </View>
        </View>
      </Card>

      <Card
        eyebrow={t('pages-devices:index.peers-device-list')}
        title={
          <View style={ui.row}>
            <Text style={[ui.sectionTitle, styles.cardTitle]}>{t('pages-devices:index.device-list')}</Text>
            <Tag size="medium" shape="circle">
              {hideOffline ? visibleDevices.length : snapshot.devices.length}
            </Tag>
          </View>
        }
        extra={
          <Checkbox
            checked={hideOffline}
            onChange={setHideOffline}
            accessibilityLabel={t('pages-devices:index.hide-offline-devices')}
          >
            <Text style={styles.hideOfflineText}>{t('pages-devices:index.hide-offline-devices')}</Text>
          </Checkbox>
        }
      >
        {snapshot.devices.length === 0 ? (
          <Empty
            illustration="devices"
            title={t('pages-devices:index.no-device-list-received-yet')}
            description={t('pages-devices:index.pair-nearby-devices-below-or-connect-via-server-connection-other')}
          />
        ) : visibleDevices.length === 0 ? (
          <Empty
            illustration="devices"
            title={t('pages-devices:index.no-other-devices-are-online-right-now')}
            description={t('pages-devices:index.offline-devices-are-hidden')}
            action={
              <Button
                fill="none"
                color="primary"
                label={t('pages-devices:index.show-offline-devices')}
                onPress={() => setHideOffline(false)}
              />
            }
          />
        ) : (
          visibleDevices.map((device, index) => {
            const id = hexOf(device.deviceId);
            return (
              <React.Fragment key={id}>
                {index > 0 ? <Divider spacing="small" /> : null}
                <PeerRow
                  device={device}
                  connections={snapshot.deviceConnections?.[id]}
                  links={snapshot.deviceLinks?.[id]}
                  onOpen={
                    onOpenDevice
                      ? (target) => {
                          const targetId = hexOf(target.deviceId);
                          onOpenDevice(targetId, lanById.get(targetId)?.address);
                        }
                      : undefined
                  }
                />
              </React.Fragment>
            );
          })
        )}
      </Card>

      {lanSupported ? (
        <Card
          eyebrow={t('pages-devices:index.nearby-nearby-devices')}
          title={
            <View style={ui.row}>
              <Text style={[ui.sectionTitle, styles.cardTitle]}>{t('pages-devices:index.nearby-devices')}</Text>
              <Tag size="medium" shape="circle">
                {lanDevices?.length ?? 0}
              </Tag>
            </View>
          }
          extra={
            <Button
              label={lanScanning ? t('common:scanning') : t('common:scan-again')}
              icon={<Icon name="refresh" size={14} color={C.ink} />}
              size="small"
              disabled={lanScanning}
              onPress={() => void scanLan()}
            />
          }
        >
          {lanError ? <Alert message={lanError} /> : null}
          {lanDevices === null ? (
            <Empty
              illustration="search"
              title={
                lanScanning
                  ? t('pages-devices:index.scanning-current-wi-fi')
                  : t('pages-devices:index.waiting-for-a-lan-scan')
              }
              description={t('pages-devices:index.if-the-other-device-also-has-necto-open-it-should-appear-here')}
            />
          ) : lanDevices.length === 0 ? (
            <Empty
              illustration="devices"
              title={t('pages-devices:index.no-lan-devices-found')}
              description={t('pages-devices:index.make-sure-the-other-device-has-necto-open-and-is-connected-to-th')}
            />
          ) : (
            lanDevices.map((lan, index) => {
              const existing = snapshot.devices.find((device) => hexOf(device.deviceId) === lan.deviceId);
              const hasLocalAccess = Boolean(snapshot.deviceConnections?.[lan.deviceId]?.local);
              const displayName = existing?.name || lan.name?.trim() || t('pages-devices:index.nearby-devices');
              const accessLabel = hasLocalAccess
                ? t('pages-devices:index.paired')
                : existing
                  ? t('pages-devices:index.connected-via-server')
                  : t('pages-devices:index.not-paired-yet');
              return (
                <React.Fragment key={lan.deviceId}>
                  {index > 0 ? <Divider spacing="small" /> : null}
                  <View style={styles.lanRow}>
                    <View style={styles.lanGlyph}>
                      <Icon name={deviceIconName(existing?.platform ?? -1)} size={18} color={C.vermilion} />
                    </View>
                    <View style={styles.peerBody}>
                      <Text style={styles.peerName} numberOfLines={1}>
                        {displayName}
                      </Text>
                      <Text style={styles.peerMeta}>
                        {existing ? platformLabel(existing.platform) : shortId(lan.deviceId)}
                      </Text>
                    </View>
                    <Tag size="small" tone={hasLocalAccess ? 'success' : existing ? 'neutral' : 'gold'}>
                      {accessLabel}
                    </Tag>
                    {!hasLocalAccess ? (
                      <Button
                        color="primary"
                        size="small"
                        label={t('common:pair')}
                        loadingText={t('common:pairing')}
                        loading={pairingLanId === lan.deviceId}
                        disabled={pairingLanId !== null}
                        accessibilityLabel={t('pages-devices:index.pair-with-nearby-device-over-lan', {
                          0: shortId(lan.deviceId),
                        })}
                        onPress={() => void pairLan(lan.deviceId)}
                      />
                    ) : null}
                  </View>
                </React.Fragment>
              );
            })
          )}
          {lanScannedAt ? (
            <Text style={ui.footnote}>
              {t('pages-devices:index.last-scan')}
              {new Date(lanScannedAt).toLocaleTimeString()} {t('pages-devices:index.found-now')}{' '}
              {lanDevices?.length ?? 0} {t('pages-devices:index.unit-devices')}
            </Text>
          ) : null}
        </Card>
      ) : null}

      <Card
        eyebrow={t('pages-devices:index.server-server-connection')}
        title={
          <View style={ui.row}>
            <Text style={[ui.sectionTitle, styles.cardTitle]}>{t('pages-devices:index.server-connection')}</Text>
          </View>
        }
        extra={
          hasServerAccess ? (
            <Button
              label={t('pages-devices:index.server-settings')}
              size="small"
              accessibilityLabel={t('pages-devices:index.server-settings')}
              onPress={() => onOpenServer?.()}
            />
          ) : undefined
        }
      >
        {hasServerAccess ? (
          <View
            style={styles.serverStatusRow}
            accessibilityRole="text"
            accessibilityLabel={t('pages-devices:index.server-connection-2', {
              0: serverStatus.label,
              1: serverStatus.hint,
            })}
          >
            <Tag variant="outlined" dot tone={serverStatus.tone}>
              {serverStatus.label}
            </Tag>
            <Text style={styles.serverStatusHint} numberOfLines={1}>
              {serverStatus.hint}
            </Text>
          </View>
        ) : (
          <Empty
            illustration="link"
            title={serverStatus.label}
            description={
              snapshot.revoked
                ? t('pages-devices:server-panel.server-access-has-been-removed-local-use-and-other-connections-a')
                : t('pages-devices:server-panel.not-connected-description')
            }
            action={
              <Button
                color="primary"
                label={t('pages-devices:server-panel.join-server-device-network')}
                icon={<Icon name="plus" size={15} color={C.white} />}
                onPress={() => {
                  setServerJoinError(null);
                  setServerJoinOpen(true);
                }}
              />
            }
          />
        )}
      </Card>
      <Dialog
        visible={serverJoinOpen}
        onRequestClose={() => {
          if (!serverJoinBusy) setServerJoinOpen(false);
        }}
        eyebrow={t('pages-devices:server-panel.remote-server-remote-access')}
        title={t('pages-devices:server-panel.join-server-device-network')}
        description={`${t('pages-devices:server-panel.this-is-the-second-way-to-connect-a-device-use-a-pairing-code-ge')} ${t('pages-devices:server-panel.ask-the-other-device-for-a-server-pairing-code')}`}
        actions={
          <>
            <Button label={t('common:close')} disabled={serverJoinBusy} onPress={() => setServerJoinOpen(false)} />
            <Button
              label={
                serverJoinBusy
                  ? t('pages-devices:server-panel.joining')
                  : t('pages-devices:server-panel.connect-to-server-device-network')
              }
              color="primary"
              loading={serverJoinBusy}
              loadingText={t('pages-devices:server-panel.joining')}
              disabled={!serverJoinURI.trim()}
              onPress={() => void joinServer()}
            />
          </>
        }
      >
        {serverJoinError ? <Alert message={serverJoinError} /> : null}
        <Text style={ui.body}>{t('pages-devices:server-panel.server-pairing-code')}</Text>
        <Input
          accessibilityLabel={t('pages-devices:server-panel.server-pairing-code')}
          value={serverJoinURI}
          onChangeText={setServerJoinURI}
          placeholder={t('pages-devices:server-panel.paste-server-pairing-code')}
          editable={!serverJoinBusy}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.serverJoinInput}
        />
      </Dialog>
    </PageScroll>
  );
}

/** A local-only QR invitation owned by the current-device module. */
function LocalQrPairing({ snapshot }: { snapshot: RuntimeSnapshot }) {
  const { t } = useTranslation();
  const [invite, setInvite] = useState<{
    uri: string;
    expiresAtMs: number;
    png: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const { acknowledgedSas, reviewSas } = usePairingPrompts();
  const [visible, setVisible] = useState(false);
  const handledOutcome = useRef<number | null>(null);

  useEffect(() => {
    if (!invite) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [invite]);

  useEffect(() => {
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === handledOutcome.current) return;
    handledOutcome.current = outcome.id;
    setInvite(null);
    setError(null);
    setVisible(false);
  }, [snapshot.pairingOutcome]);

  const remaining = invite ? Math.max(0, invite.expiresAtMs - nowMs) : 0;
  const expired = invite !== null && remaining <= 0;
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  const sas = invite ? snapshot.pairingSas : null;
  const sasAcknowledged = sas !== null && acknowledgedSas === sas;
  const candidateName = snapshot.pairingCandidateName?.trim() || shortId(snapshot.pairingCandidateId);

  useEffect(() => {
    if (sas) setVisible(false);
  }, [sas]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await runtime.createLocalPairingInvitation();
      let png: string | null = null;
      if (nectoNative?.encodeQr) {
        try {
          png = await nectoNative.encodeQr(created.uri, 640);
        } catch {
          png = null;
        }
      }
      if (!png) {
        runtime.cancelPairingInvitation();
        setInvite(null);
        setError(t('pages-devices:index.cant-show-this-devices-qr-code-update-necto-and-try-again'));
        return;
      }
      setInvite({ ...created, png });
      setNowMs(Date.now());
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  const open = async () => {
    setError(null);
    setNowMs(Date.now());
    setVisible(true);
    if (invite && invite.expiresAtMs > Date.now()) return;
    await create();
  };

  const close = () => {
    setVisible(false);
    setError(null);
  };

  return (
    <>
      <Button
        iconOnly
        label={t('pages-devices:index.this-devices-qr-code')}
        loading={busy}
        icon={<Icon name="qr-code" size={19} color={C.accent} />}
        onPress={() => void open()}
      />
      <Dialog
        visible={visible}
        onRequestClose={close}
        title={t('pages-devices:index.this-devices-qr-code')}
        description={t('pages-devices:index.open-necto-on-another-device-tap-scan-in-the-top-right-and-scan')}
      >
        {error ? <Alert message={error} /> : null}
        <View style={styles.qrStage} testID="local-qr-stage">
          {busy || !invite ? (
            <Text style={styles.qrModalStatus} role="status">
              {busy
                ? t('pages-devices:index.generating-this-devices-qr-code')
                : t('pages-devices:index.tap-the-button-below-to-generate-this-devices-qr-code')}
            </Text>
          ) : (
            <View style={styles.inviteBox}>
              {invite.png && !expired ? (
                <Image
                  accessibilityLabel={t('pages-devices:index.this-devices-pairing-qr-code')}
                  source={{ uri: `data:image/png;base64,${invite.png}` }}
                  style={styles.inviteQr}
                />
              ) : null}
              <View style={styles.inviteMetaRow}>
                <Text style={[styles.inviteMeta, expired && { color: C.danger }]}>
                  {expired
                    ? t('common:expired-generate-a-new-one')
                    : t('common:expires-in', {
                        0: minutes,
                        1: seconds.toString().padStart(2, '0'),
                      })}
                </Text>
              </View>
              {sas ? (
                <View style={styles.pendingRow}>
                  <Text style={styles.pendingText}>
                    {t('common:new-device-is-pairing-check-the-6-digit-verification-code', { 0: candidateName })}
                  </Text>
                  {sasAcknowledged ? (
                    <Button
                      fill="none"
                      color="primary"
                      size="small"
                      label={t('common:view-verification-code')}
                      onPress={reviewSas}
                    />
                  ) : null}
                </View>
              ) : (
                <Text style={[styles.inviteHint, expired && { color: C.danger }]}>
                  {expired
                    ? t('pages-devices:index.this-devices-qr-code-has-expired-generate-a-new-one')
                    : t('pages-devices:index.waiting-for-another-device-to-scan')}
                </Text>
              )}
            </View>
          )}
        </View>
        <Button
          label={
            invite
              ? t('pages-devices:index.regenerate-this-devices-qr-code')
              : t('pages-devices:index.generate-this-devices-qr-code')
          }
          color="primary"
          loading={busy}
          loadingText={t('common:generating')}
          onPress={() => void create()}
          block
          style={styles.fullButton}
        />
        <Button label={t('common:close')} onPress={close} disabled={busy} block style={styles.fullButton} />
      </Dialog>
    </>
  );
}

export default DevicesPage;
