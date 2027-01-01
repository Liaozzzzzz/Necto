import { useAppPreferences } from '@/preferences';
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ContentMaskAll, ContentType } from '@necto/core-ts';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { Button, ConfirmDialog, Empty, PageScroll, PageHeader, Card, Switch, useToast } from '@/components';
import { C } from '@/constants/theme';
import { useConnectedSnapshot } from '@/connected-context';
import type { RootStackParamList } from '@/types';
import { errorText, formatBytes, formatDateTime, hexOf, platformLabel, shortId } from '@/utils';
import { ui } from '@/styles/common.styles';
import { InfoRow } from '@/pages/settings/components/info-row';
import styles from './DeviceDetail.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

const CONTENT_CATEGORIES: Array<{ type: number; label: string }> = [
  { type: ContentType.Text, label: 'common:text' },
  { type: ContentType.Link, label: 'common:link' },
  { type: ContentType.HTML, label: 'HTML' },
  { type: ContentType.RichText, label: 'common:rich-text' },
  { type: ContentType.Image, label: 'common:images' },
  { type: ContentType.File, label: 'common:files' },
  { type: ContentType.Color, label: 'common:color' },
];

function maskAllows(mask: number, type: number): boolean {
  return ((mask >>> type) & 1) === 1;
}

function Stat({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, accent && styles.statValueAccent]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

/**
 * Device detail: live presence, identity/platform metadata and the per-device
 * slice of history that can be derived on this phone.
 */
export function DeviceDetail({
  snapshot,
  deviceId,
  lanAddress = null,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  deviceId: string;
  lanAddress?: string | null;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [removeMode, setRemoveMode] = useState<'server' | 'local' | null>(null);
  const [removing, setRemoving] = useState(false);
  const id = deviceId.toLowerCase();
  const peerPermission = snapshot.peerPermissions?.[id];
  const [syncBusy, setSyncBusy] = useState<'send' | 'recv' | null>(null);
  const [categoryBusy, setCategoryBusy] = useState<string | null>(null);

  const device = snapshot.devices.find((candidate) => hexOf(candidate.deviceId) === id);

  if (!device) {
    return (
      <PageScroll
        header={
          <PageHeader
            eyebrow={t('pages-devices:device-detail.devices-device-details')}
            title={t('pages-devices:device-detail.device-details')}
            description={t('pages-devices:device-detail.view-this-devices-status-info-and-sync-statistics')}
            showBack
            onBack={onBack}
            backLabel={t('pages-devices:device-detail.back-to-device-list')}
          />
        }
      >
        <Card>
          <Empty
            illustration="devices"
            title={t('pages-devices:device-detail.this-device-is-no-longer-in-the-device-list')}
            description={t(
              'pages-devices:device-detail.it-may-have-been-removed-from-the-device-network-go-back-to-the',
            )}
          />
        </Card>
      </PageScroll>
    );
  }

  const name = device.name || shortId(id);
  const prefix = id.slice(0, 8);
  const received = snapshot.history.filter(
    (entry) => entry.direction === 'in' && entry.from?.toLowerCase().startsWith(prefix),
  );
  const clipboardCount = received.filter((entry) => entry.kind === 'text').length;
  const files = received.filter((entry) => entry.kind === 'file');
  const fileBytes = files.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  const lastAtMs = received.reduce((latest, entry) => Math.max(latest, entry.atMs), 0);
  const connections = snapshot.deviceConnections?.[id];
  const canRemoveServer = connections ? connections.shared : snapshot.localOnly !== true;
  const canRemoveLocal = connections ? connections.local : snapshot.localOnly === true;
  const lanHint = lanAddress?.trim() || null;
  const statusText = device.online
    ? t('common:online')
    : lanHint
      ? t('pages-devices:device-detail.available-on-lan')
      : t('common:offline');
  const statusColor = device.online ? C.accent : lanHint ? C.gold : C.muted;
  // Missing rows inherit the global default. Both masks in a row are the
  // effective per-device values after the direction switch is applied.
  const effectiveSendMask = peerPermission
    ? peerPermission.sendEnabled !== false
      ? (peerPermission.customSendMask ?? peerPermission.sendMask)
      : 0
    : (snapshot.syncPermissions?.sendMask ?? ContentMaskAll);
  const effectiveRecvMask = peerPermission
    ? peerPermission.recvEnabled !== false
      ? (peerPermission.customRecvMask ?? peerPermission.recvMask)
      : 0
    : (snapshot.syncPermissions?.recvMask ?? ContentMaskAll);
  // The direction switch is derived from its categories: any enabled
  // category keeps it on; clearing the last one turns it off.
  const sendEnabled = effectiveSendMask !== 0;
  const recvEnabled = effectiveRecvMask !== 0;
  const remoteRecvMask = peerPermission?.remoteRecvMask ?? ContentMaskAll;

  const toggleCategory = async (direction: 'send' | 'recv', type: number) => {
    const key = `${direction}:${type}`;
    if (categoryBusy !== null) return;
    const current = direction === 'send' ? maskAllows(effectiveSendMask, type) : maskAllows(effectiveRecvMask, type);
    setCategoryBusy(key);
    try {
      await runtime.setPeerContentPermission(id, direction, type, !current);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setCategoryBusy(null);
    }
  };

  const toggleDeviceSync = async (direction: 'send' | 'recv') => {
    if (syncBusy !== null) return;
    setSyncBusy(direction);
    try {
      if (direction === 'send') {
        const next = !sendEnabled;
        await runtime.setPeerSyncControl(id, { sendEnabled: next });
        showToast(
          next
            ? t('pages-devices:device-detail.sending-to-this-device-is-allowed')
            : t('pages-devices:device-detail.sending-to-this-device-is-off'),
        );
      } else {
        const next = !recvEnabled;
        await runtime.setPeerSyncControl(id, { recvEnabled: next });
        showToast(
          next
            ? t('pages-devices:device-detail.receiving-data-from-this-device-is-allowed')
            : t('pages-devices:device-detail.receiving-data-from-this-device-is-off'),
        );
      }
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSyncBusy(null);
    }
  };

  const remove = async () => {
    if (removing || !removeMode) return;
    setRemoving(true);
    try {
      if (removeMode === 'server') await runtime.removeServerAccess(id);
      else await runtime.unpairLocalDevice(id);
      const mode = removeMode;
      setRemoveMode(null);
      showToast(
        mode === 'server'
          ? t('pages-devices:device-detail.removed-server-access-for', {
              0: name,
              1: canRemoveLocal ? t('pages-devices:device-detail.lan-pairing-remains-available') : '。',
            })
          : t('pages-devices:device-detail.lan-pairing-with-removed', { 0: name }),
      );
      onBack();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <PageScroll
      header={
        <PageHeader
          eyebrow={t('pages-devices:device-detail.devices-device-details')}
          title={name}
          description={t('pages-devices:device-detail.view-this-devices-status-info-and-sync-statistics')}
          showBack
          onBack={onBack}
          backLabel={t('pages-devices:device-detail.back-to-device-list')}
        />
      }
    >
      <Card>
        <Text style={ui.eyebrow}>{t('pages-devices:device-detail.status-device-status')}</Text>
        <View style={styles.statusRow}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[styles.statusText, { color: statusColor }]}>{statusText}</Text>
        </View>
        <Text style={ui.body}>
          {device.online
            ? t('pages-devices:device-detail.at-least-one-connection-is-available')
            : lanHint
              ? t('pages-devices:device-detail.this-device-was-found-on-the-current-wi-fi-and-can-connect-direc')
              : t('pages-devices:device-detail.no-active-connection-detected-and-this-device-wasnt-found-on-the')}
        </Text>
        <InfoRow label={t('pages-devices:device-detail.platform')} value={platformLabel(device.platform)} />
        <InfoRow label={t('common:device-id')} value={id} mono last />
      </Card>

      <Card>
        <Text style={ui.eyebrow}>{t('pages-devices:device-detail.sync-control-sync-controls')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-devices:device-detail.sync-with-this-device')}</Text>
        <Text style={ui.body}>
          {t('pages-devices:device-detail.control-sending-to-and-receiving-from-this-device-separately-bel')}
        </Text>
        <View style={styles.controlRow}>
          <View style={styles.flex}>
            <Text style={styles.controlTitle}>{t('pages-devices:device-detail.send-to-this-device')}</Text>
            <Text style={styles.controlDescription}>
              {t('pages-devices:device-detail.allow-sending-clipboard-content-and-files-to-this-device')}
            </Text>
          </View>
          <Switch
            accessibilityLabel={t('pages-devices:device-detail.allow-sending-to-this-device')}
            checked={sendEnabled}
            disabled={syncBusy !== null}
            loading={syncBusy === 'send'}
            onChange={() => void toggleDeviceSync('send')}
          />
        </View>
        <View style={styles.controlRow}>
          <View style={styles.flex}>
            <Text style={styles.controlTitle}>
              {t('pages-devices:device-detail.receive-sync-data-from-this-device')}
            </Text>
            <Text style={styles.controlDescription}>
              {t('pages-devices:device-detail.receive-and-save-the-clipboard-and-files-sent-from-this-device')}
            </Text>
          </View>
          <Switch
            accessibilityLabel={t('pages-devices:device-detail.allow-receiving-sync-data-from-this-device')}
            checked={recvEnabled}
            disabled={syncBusy !== null}
            loading={syncBusy === 'recv'}
            onChange={() => void toggleDeviceSync('recv')}
          />
        </View>
        <View style={styles.matrix}>
          <View style={styles.matrixHead}>
            <Text style={[styles.matrixHeadText, styles.matrixLabel]}>{t('common:content-types')}</Text>
            <Text style={styles.matrixHeadText}>{t('pages-devices:device-detail.send-to-it')}</Text>
            <Text style={styles.matrixHeadText}>{t('pages-devices:device-detail.allow-it-to-send')}</Text>
          </View>
          {CONTENT_CATEGORIES.map((category) => {
            const canSend = maskAllows(effectiveSendMask, category.type);
            const canReceive = maskAllows(effectiveRecvMask, category.type);
            const remoteAllows = maskAllows(remoteRecvMask, category.type);
            return (
              <View key={category.type} style={styles.matrixRow}>
                <View style={styles.matrixLabel}>
                  <Text style={styles.matrixLabelText}>{t(category.label)}</Text>
                  {canSend && !remoteAllows ? (
                    <Text style={styles.matrixHint}>
                      {t('pages-devices:device-detail.the-other-device-hasnt-allowed-receiving')}
                      {t(category.label)}
                    </Text>
                  ) : null}
                </View>
                {(['send', 'recv'] as const).map((direction) => {
                  const checked = direction === 'send' ? canSend : canReceive;
                  const busy = categoryBusy === `${direction}:${category.type}`;
                  return (
                    <Switch
                      key={direction}
                      accessibilityLabel={`${
                        direction === 'send'
                          ? t('pages-devices:device-detail.allow-sending-to-this-device-2')
                          : t('pages-devices:device-detail.allow-this-device-to-send')
                      }${t(category.label)}`}
                      checked={checked}
                      disabled={categoryBusy !== null}
                      loading={busy}
                      onChange={() => void toggleCategory(direction, category.type)}
                      style={styles.matrixToggle}
                    />
                  );
                })}
              </View>
            );
          })}
        </View>
      </Card>

      <Card>
        <Text style={ui.eyebrow}>{t('pages-devices:device-detail.sync-sync-data')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-devices:device-detail.records-from-this-device')}</Text>
        <View style={styles.statGrid}>
          <Stat
            label={t('pages-devices:device-detail.received-clipboard')}
            value={t('pages-devices:device-detail.entries', { count: clipboardCount, 0: clipboardCount })}
          />
          <Stat
            label={t('pages-devices:device-detail.received-files')}
            value={t('pages-devices:device-detail.items', { count: files.length, 0: files.length })}
          />
          <Stat
            label={t('pages-devices:device-detail.total-file-size')}
            value={files.length > 0 ? formatBytes(fileBytes) : '—'}
            accent
          />
          <Stat
            label={t('pages-devices:device-detail.last-sync')}
            value={lastAtMs > 0 ? formatDateTime(lastAtMs) : t('pages-devices:device-detail.no-records-yet')}
          />
        </View>
        <Text style={ui.footnote}>
          {t('pages-devices:device-detail.stats-come-from-the-sync-history-currently-kept-on-this-device-a')}
        </Text>
      </Card>

      {canRemoveServer ? (
        <Button
          label={t('pages-devices:device-detail.remove-server-access')}
          color="danger"
          onPress={() => setRemoveMode('server')}
          style={styles.removeButton}
        />
      ) : null}
      {canRemoveLocal ? (
        <Button
          label={t('pages-devices:device-detail.remove-lan-pairing')}
          color="danger"
          onPress={() => setRemoveMode('local')}
          style={styles.removeButton}
        />
      ) : null}

      <ConfirmDialog
        visible={removeMode !== null}
        title={
          removeMode === 'server'
            ? t('pages-devices:device-detail.remove-server-access-for', { 0: name })
            : t('pages-devices:device-detail.remove-lan-pairing-with', { 0: name })
        }
        description={
          removeMode === 'server'
            ? t('pages-devices:device-detail.that-device-will-no-longer-be-able-to-access-this-devices-conten')
            : t('pages-devices:device-detail.this-only-removes-the-lan-pairing-between-this-phone-and-the-dev')
        }
        confirmLabel={
          removing ? t('pages-devices:device-detail.removing') : t('pages-devices:device-detail.confirm-removal')
        }
        busy={removing}
        onConfirm={() => void remove()}
        onCancel={() => {
          if (!removing) setRemoveMode(null);
        }}
      />
    </PageScroll>
  );
}

export function DeviceDetailScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, 'DeviceDetail'>) {
  useAppPreferences();
  const snapshot = useConnectedSnapshot();
  return (
    <DeviceDetail
      snapshot={snapshot}
      deviceId={route.params.deviceId}
      lanAddress={route.params.lanAddress}
      onBack={() => navigation.goBack()}
    />
  );
}

export default DeviceDetail;
