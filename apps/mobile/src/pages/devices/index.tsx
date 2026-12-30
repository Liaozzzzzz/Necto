import {useAppPreferences} from '@/preferences';
import React, {useEffect, useRef, useState} from 'react';
import {Image, Pressable, Text, View} from 'react-native';
import {
  parsePairingURI,
  type DevicePeerRecord,
  type PairingPeerInfo,
} from '@necto/core-ts';
import {
  isLocalOnlyPairingURI,
  type LanDeviceInfo,
  type RuntimeSnapshot,
} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative} from '@/services/native';
import {
  SasDialog,
  Button,
  deviceIconName,
  Dialog,
  ErrorBanner,
  Icon,
  Panel,
  PageHeading,
  PageScroll,
  Tag,
  useAppToast,
} from '@/components';
import {C} from '@/constants/theme';
import {errorText, hexOf, platformLabel, shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';
import { t } from '@/i18n';
import {useHideOfflinePreference} from '@/services/device-list-preference';
import { useTranslation } from 'react-i18next';

function localDeviceStatus(snapshot: RuntimeSnapshot): {
  label: string;
  hint: string;
  dot: string;
} {
  if (snapshot.phase === 'paused') {
    return {
      label: t('common:sync-paused'),
      hint: t('pages-devices:index.history-still-available'),
      dot: C.gold,
    };
  }
  if (snapshot.localReady === false) {
    return {
      label: t('pages-devices:index.starting-local-service'),
      hint: t('pages-devices:index.reading-this-devices-info'),
      dot: C.faint,
    };
  }
  return {
    label: t('pages-devices:index.this-device-is-running'),
    hint: t('pages-devices:index.this-device-is-ready-no-internet-needed'),
    dot: C.accent,
  };
}

/** Remote server access state shown in the「服务器连接」section. */
function serverConnectionStatus(snapshot: RuntimeSnapshot): {
  label: string;
  hint: string;
  dot: string;
} {
  if (snapshot.revoked) {
    return {
      label: t('pages-devices:index.removed'),
      hint: t('pages-devices:index.server-access-was-removed-pair-again-to-reconnect'),
      dot: C.gold,
    };
  }
  if (!snapshot.paired || snapshot.localOnly === true) {
    return {
      label: t('pages-devices:index.not-connected-2'),
      hint: t('pages-devices:index.sync-remotely-and-invite-other-devices-after-connecting'),
      dot: C.faint,
    };
  }
  if (snapshot.phase === 'online') {
    return {
      label: t('common:connected'),
      hint: t('pages-devices:index.remote-access-is-on-you-can-manage-server-devices'),
      dot: C.accent,
    };
  }
  if (snapshot.phase === 'connecting') {
    return {label: t('common:connecting'), hint: t('pages-devices:index.connecting-to-server'), dot: C.gold};
  }
  if (snapshot.phase === 'paused') {
    return {label: t('common:paused'), hint: t('pages-devices:index.sync-paused-reconnects-automatically-after-resuming'), dot: C.gold};
  }
  return {
    label: t('pages-devices:index.temporarily-offline'),
    hint: t('pages-devices:index.connected-to-server-reconnects-automatically-when-the-network-re'),
    dot: C.faint,
  };
}

function PeerRow({
  device,
  last,
  connections,
  links,
  onOpen,
}: {
  device: DevicePeerRecord;
  last: boolean;
  connections?: {shared: boolean; local: boolean};
  links?: {server: boolean; local: boolean};
  onOpen?: (device: DevicePeerRecord) => void;
}) {
  const { t } = useTranslation();
  const id = hexOf(device.deviceId);
  const name = device.name || shortId(id);
  return (
    <View style={[styles.peerRow, !last && styles.peerBorder]}>
      <View style={styles.peerGlyph}>
        <Icon
          name={deviceIconName(device.platform)}
          size={20}
          color={C.accent}
        />
      </View>
      <View style={styles.peerBody}>
        <Text style={styles.peerName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.peerMeta}>
          {platformLabel(device.platform)} · {shortId(id)}
        </Text>
        {connections?.shared || connections?.local ? (
          <Text style={styles.peerMeta}>
            {t('pages-devices:index.connection-source', {0: [
              connections.local ? t('pages-devices:index.lan') : null,
              connections.shared ? t('common:server') : null,
            ]
              .filter(Boolean)
              .join(' · ')})}
          </Text>
        ) : null}
        {device.online ? (
          <Text style={styles.peerMeta}>
            {t('pages-devices:index.current-connection', {0: [links?.local ? t('pages-devices:index.lan') : null, links?.server ? t('common:server') : null]
                .filter(Boolean)
                .join(' · ') || t('common:connected')})}
          </Text>
        ) : (
          <Text style={styles.peerMeta}>{t('pages-devices:index.not-connected')}</Text>
        )}
      </View>
      <Tag
        size="small"
        tone={device.online ? 'accent' : 'neutral'}
        icon={
          <View
            style={[
              styles.peerDot,
              {backgroundColor: device.online ? C.accent : C.faint},
            ]}
          />
        }>
        {device.online ? t('common:online') : t('common:offline')}
      </Tag>
      {onOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('pages-devices:index.view-device-details', {0: name})}
          hitSlop={8}
          onPress={() => onOpen(device)}
          style={styles.manageButton}>
          <Text style={styles.manageButtonText}>{t('common:details')}</Text>
        </Pressable>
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
  const {showToast} = useAppToast();
  const [lanDevices, setLanDevices] = useState<LanDeviceInfo[] | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [qrScanning, setQrScanning] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const [lanScannedAt, setLanScannedAt] = useState<number | null>(null);
  const [pairingLanId, setPairingLanId] = useState<string | null>(null);
  const [lanSasRequest, setLanSasRequest] = useState<{
    sas: string;
    inviterName?: string;
    inviterId?: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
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
      setLanDevices(current => current ?? []);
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
      await runtime.pairLanDiscovered(
        deviceId,
        (sas, peer: PairingPeerInfo) =>
          new Promise<boolean>(resolve => {
            setLanSasRequest({
              sas,
              inviterName: peer?.name,
              inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
              resolve,
            });
          }),
      );
      showToast(t('pages-devices:index.lan-pairing-started-check-the-6-digit-verification-code'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setPairingLanId(null);
    }
  };

  const answerLanSas = (ok: boolean) => {
    const request = lanSasRequest;
    setLanSasRequest(null);
    request?.resolve(ok);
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
      const confirmSAS = (sas: string, peer: PairingPeerInfo) =>
        new Promise<boolean>(resolve => {
          setLanSasRequest({
            sas,
            inviterName: peer?.name,
            inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
            resolve,
          });
        });
      if (!isLocalOnlyPairingURI(scanned)) {
        showToast(t('pages-devices:index.use-the-server-pairing-code-in-server-connection-on-this-page'));
        return;
      }
      await runtime.pair(scanned, confirmSAS, {allowLocalGroup: true});
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setQrScanning(false);
    }
  };

  const lanById = new Map(
    (lanDevices ?? []).map(device => [device.deviceId, device]),
  );
  const devicesWithPresence = snapshot.devices;
  const visibleDevices = hideOffline
    ? devicesWithPresence.filter(device => device.online)
    : devicesWithPresence;
  const localStatus = localDeviceStatus(snapshot);
  const serverStatus = serverConnectionStatus(snapshot);

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-devices:index.devices-devices')}
          title={t('common:devices')}
          description={t('pages-devices:index.manage-this-device-lan-devices-and-server-connections')}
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
      }>
      <Panel>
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
              Android · {snapshot.model}
            </Text>
          </View>
          <LocalQrPairing snapshot={snapshot} />
        </View>

        <View
          style={styles.localStatusRow}
          accessibilityRole="text"
          accessibilityLabel={t('pages-devices:index.this-device', {0: localStatus.label, 1: localStatus.hint})}>
          <View
            style={[styles.localStatusDot, {backgroundColor: localStatus.dot}]}
          />
          <Text style={styles.localStatusTitle}>{localStatus.label}</Text>
          <Text style={styles.localStatusHint} numberOfLines={1}>
            {localStatus.hint}
          </Text>
        </View>

        <View style={styles.identityFooter}>
          <Text style={styles.identityIdLabel}>{t('common:device-id')}</Text>
          <Text style={styles.identityId} selectable numberOfLines={1}>
            {snapshot.deviceId || '—'}
          </Text>
        </View>
      </Panel>

      <Panel style={styles.peerPanel}>
        <View style={styles.peerHead}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>{t('pages-devices:index.peers-device-list')}</Text>
            <Text style={ui.sectionTitle}>{t('pages-devices:index.device-list')}</Text>
          </View>
          <Text style={styles.peerCount}>
            {hideOffline
              ? t('pages-devices:index.showing-devices', {count: snapshot.devices.length, 0: visibleDevices.length, 1: snapshot.devices.length})
              : t('pages-devices:index.devices', {count: snapshot.devices.length, 0: snapshot.devices.length})}
          </Text>
        </View>
        <Text style={[ui.body, styles.peerIntro]}>
          {t('pages-devices:index.each-device-row-shows-whether-it-came-from-lan-pairing-or-remote')}</Text>
        {snapshot.devices.length === 0 ? (
          <View style={styles.peerEmpty}>
            <Text style={styles.peerEmptyTitle}>{t('pages-devices:index.no-device-list-received-yet')}</Text>
            <Text style={styles.peerEmptyText}>
              {t('pages-devices:index.pair-nearby-devices-below-or-connect-via-server-connection-other')}</Text>
          </View>
        ) : visibleDevices.length === 0 ? (
          <View style={styles.peerEmpty}>
            <Text style={styles.peerEmptyTitle}>{t('pages-devices:index.no-other-devices-are-online-right-now')}</Text>
            <Pressable onPress={() => setHideOffline(false)} hitSlop={8}>
              <Text style={styles.reviewLink}>{t('pages-devices:index.show-offline-devices')}</Text>
            </Pressable>
          </View>
        ) : (
          visibleDevices.map((device, index) => {
            const id = hexOf(device.deviceId);
            return (
              <PeerRow
                key={id}
                device={device}
                last={index === visibleDevices.length - 1}
                onOpen={
                  onOpenDevice
                    ? target => {
                        const targetId = hexOf(target.deviceId);
                        onOpenDevice(targetId, lanById.get(targetId)?.address);
                      }
                    : undefined
                }
                connections={snapshot.deviceConnections?.[id]}
                links={snapshot.deviceLinks?.[id]}
              />
            );
          })
        )}
      </Panel>

      {lanSupported ? (
        <Panel>
          <View style={styles.lanHead}>
            <View style={styles.flex}>
              <Text style={ui.eyebrow}>{t('pages-devices:index.nearby-nearby-devices')}</Text>
              <Text style={ui.sectionTitle}>{t('pages-devices:index.lan-pairing')}</Text>
            </View>
            <Button
              label={lanScanning ? t('common:scanning') : t('common:scan-again')}
              size="small"
              disabled={lanScanning}
              onPress={() => void scanLan()}
            />
          </View>
          <Text style={ui.body}>
            {t('pages-devices:index.this-lists-nearby-devices-with-necto-open-on-the-same-wi-fi-tap')}</Text>
          {lanError ? <ErrorBanner message={lanError} /> : null}
          {lanDevices === null ? (
            <View style={styles.lanEmpty}>
              <Text style={styles.lanEmptyTitle}>
                {lanScanning ? t('pages-devices:index.scanning-current-wi-fi') : t('pages-devices:index.waiting-for-a-lan-scan')}
              </Text>
              <Text style={styles.lanEmptyText}>
                {t('pages-devices:index.if-the-other-device-also-has-necto-open-it-should-appear-here')}</Text>
            </View>
          ) : lanDevices.length === 0 ? (
            <View style={styles.lanEmpty}>
              <Text style={styles.lanEmptyTitle}>{t('pages-devices:index.no-lan-devices-found')}</Text>
              <Text style={styles.lanEmptyText}>
                {t('pages-devices:index.make-sure-the-other-device-has-necto-open-and-is-connected-to-th')}</Text>
            </View>
          ) : (
            lanDevices.map((lan, index) => {
              const existing = snapshot.devices.find(
                device => hexOf(device.deviceId) === lan.deviceId,
              );
              const hasLocalAccess = Boolean(
                snapshot.deviceConnections?.[lan.deviceId]?.local,
              );
              const displayName =
                existing?.name || lan.name?.trim() || t('pages-devices:index.nearby-devices');
              const accessLabel = hasLocalAccess
                ? t('pages-devices:index.paired')
                : existing
                ? t('pages-devices:index.connected-via-server')
                : t('pages-devices:index.not-paired-yet');
              return (
                <View
                  key={lan.deviceId}
                  style={[
                    styles.lanRow,
                    index < lanDevices.length - 1 && styles.lanRowBorder,
                  ]}>
                  <View style={styles.lanGlyph}>
                    <Icon
                      name={deviceIconName(existing?.platform ?? -1)}
                      size={18}
                      color={C.vermilion}
                    />
                  </View>
                  <View style={styles.peerBody}>
                    <Text style={styles.peerName} numberOfLines={1}>
                      {displayName}
                    </Text>
                    <Text style={styles.peerMeta}>
                      {existing
                        ? platformLabel(existing.platform)
                        : shortId(lan.deviceId)}
                    </Text>
                  </View>
                  <Tag size="small" tone={hasLocalAccess ? 'accent' : 'neutral'}>
                    {accessLabel}
                  </Tag>
                  {!hasLocalAccess ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('pages-devices:index.pair-with-nearby-device-over-lan', {0: shortId(
                        lan.deviceId,
                      )})}
                      disabled={pairingLanId !== null}
                      onPress={() => void pairLan(lan.deviceId)}
                      style={styles.inviteInlineButton}>
                      <Text style={styles.inviteInlineText}>
                        {pairingLanId === lan.deviceId ? t('common:pairing') : t('common:pair')}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })
          )}
          {lanScannedAt ? (
            <Text style={ui.footnote}>
              {t('pages-devices:index.last-scan')}{new Date(lanScannedAt).toLocaleTimeString()} {t('pages-devices:index.found-now')}{' '}
              {lanDevices?.length ?? 0} {t('pages-devices:index.unit-devices')}</Text>
          ) : null}
        </Panel>
      ) : null}

      <Panel>
        <View style={styles.serverHead}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>{t('pages-devices:index.server-server-connection')}</Text>
            <Text style={ui.sectionTitle}>{t('pages-devices:index.server-connection')}</Text>
          </View>
          <Button
            label={t('pages-devices:index.server-settings')}
            size="small"
            accessibilityLabel={t('pages-devices:index.server-settings')}
            onPress={() => onOpenServer?.()}
          />
        </View>
        <Text style={ui.body}>
          {t('pages-devices:index.once-connected-to-a-server-devices-not-on-the-same-wi-fi-can-syn')}</Text>
        <View
          style={styles.serverStatusRow}
          accessibilityRole="text"
          accessibilityLabel={t('pages-devices:index.server-connection-2', {0: serverStatus.label, 1: serverStatus.hint})}>
          <View
            style={[
              styles.serverStatusDot,
              {backgroundColor: serverStatus.dot},
            ]}
          />
          <Text style={styles.serverStatusTitle}>{serverStatus.label}</Text>
          <Text style={styles.serverStatusHint} numberOfLines={1}>
            {serverStatus.hint}
          </Text>
        </View>
      </Panel>

      <SasDialog
        mode="join"
        sas={lanSasRequest?.sas ?? null}
        inviterName={lanSasRequest?.inviterName ?? null}
        inviterId={lanSasRequest?.inviterId ?? null}
        onCancel={() => answerLanSas(false)}
        onConfirm={() => answerLanSas(true)}
      />
    </PageScroll>
  );
}

/** A local-only QR invitation owned by the current-device module. */
function LocalQrPairing({snapshot}: {snapshot: RuntimeSnapshot}) {
  const { t } = useTranslation();
  const [invite, setInvite] = useState<{
    uri: string;
    expiresAtMs: number;
    png: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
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
    setAcknowledgedSas(null);
    setError(null);
    setVisible(false);
  }, [snapshot.pairingOutcome]);

  const remaining = invite ? Math.max(0, invite.expiresAtMs - nowMs) : 0;
  const expired = invite !== null && remaining <= 0;
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  const sas = invite ? snapshot.pairingSas : null;
  const sasAcknowledged = sas !== null && acknowledgedSas === sas;
  const candidateName =
    snapshot.pairingCandidateName?.trim() ||
    shortId(snapshot.pairingCandidateId);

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
      setInvite({...created, png});
      setAcknowledgedSas(null);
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
        description={t(
          'pages-devices:index.open-necto-on-another-device-tap-scan-in-the-top-right-and-scan',
        )}>
        {error ? <ErrorBanner message={error} /> : null}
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
                  source={{uri: `data:image/png;base64,${invite.png}`}}
                  style={styles.inviteQr}
                />
              ) : null}
              <View style={styles.inviteMetaRow}>
                <Text style={[styles.inviteMeta, expired && {color: C.danger}]}>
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
                    {t(
                      'common:new-device-is-pairing-check-the-6-digit-verification-code',
                      {0: candidateName},
                    )}
                  </Text>
                  {sasAcknowledged ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('common:view-verification-code')}
                      onPress={() => setAcknowledgedSas(null)}
                      hitSlop={8}>
                      <Text style={styles.reviewLink}>
                        {t('common:view-verification-code')}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <Text style={[styles.inviteHint, expired && {color: C.danger}]}>
                  {expired
                    ? t(
                        'pages-devices:index.this-devices-qr-code-has-expired-generate-a-new-one',
                      )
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
        <Button
          label={t('common:close')}
          onPress={close}
          disabled={busy}
          block
          style={styles.fullButton}
        />
      </Dialog>
      <SasDialog
        mode="invite"
        sas={sas && !sasAcknowledged ? sas : null}
        candidateId={snapshot.pairingCandidateId}
        candidateName={snapshot.pairingCandidateName}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
    </>
  );
}

export default DevicesPage;
