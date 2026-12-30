import React, {useEffect, useState} from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {useAppToast, Button, Checkbox, Panel, Select} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import {nectoNative, type LanInterfaceInfo} from '@/services/native';
import {useHideOfflinePreference} from '@/services/device-list-preference';
import styles from './SyncSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function SyncSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<'pause' | 'catchup' | null>(null);
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [lanInterfaces, setLanInterfaces] = useState<LanInterfaceInfo[]>([]);
  const [lanBusy, setLanBusy] = useState(false);
  const [hideOfflineDevices, setHideOfflineDevices] =
    useHideOfflinePreference();

  const togglePause = async () => {
    if (busy) return;
    setBusy('pause');
    try {
      if (snapshot.phase === 'paused') {
        await runtime.resume();
        showToast(t('pages-settings:sync-settings.sync-resumed'));
      } else {
        await runtime.pause(pauseMinutes > 0 ? pauseMinutes : undefined);
        showToast(t('pages-settings:sync-settings.sync-is-paused-saved-history-remains-on-this-phone'));
      }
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
      showToast(
        next
          ? t('pages-settings:sync-settings.after-reconnecting-missed-content-will-be-caught-up')
          : t('pages-settings:sync-settings.after-reconnecting-queued-items-from-offline-periods-will-be-dec'),
      );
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
      showToast(
        enabled
          ? t('pages-settings:sync-settings.lan-direct-connection-is-on')
          : t('pages-settings:sync-settings.lan-direct-connection-is-off-server-connections-are-unaffected'),
      );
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

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:sync-settings.settings-sync-lan')}
      title={t('common:sync-lan')}
      description={t('pages-settings:sync-settings.manage-sync-switches-lan-direct-connections-and-reconnect-catch')}
      onBack={onBack}>
      <Panel>
        <Text style={ui.eyebrow}>{t('pages-settings:sync-settings.sync-this-device-sync')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-settings:sync-settings.sync-switch')}</Text>
        <Text style={ui.body}>
          {t('pages-settings:sync-settings.while-paused-no-new-content-is-sent-or-received-existing-history')}</Text>
        {snapshot.phase === 'paused' && (snapshot.pausedUntilMs ?? 0) > 0 ? (
          <Text style={ui.footnote}>
            {t('pages-settings:sync-settings.sync-resumes-automatically-at', {
              0: new Date(snapshot.pausedUntilMs ?? 0).toLocaleString(),
            })}
          </Text>
        ) : null}
        {snapshot.phase !== 'paused' ? (
          <Select
            label={t('pages-settings:sync-settings.pause-duration')}
            value={pauseMinutes}
            options={[
              {value: 5, label: t('pages-settings:sync-settings.pause-for-5-minutes')},
              {value: 15, label: t('pages-settings:sync-settings.pause-for-15-minutes')},
              {value: 30, label: t('pages-settings:sync-settings.pause-for-30-minutes')},
              {value: 60, label: t('pages-settings:sync-settings.pause-for-1-hour')},
              {value: 240, label: t('pages-settings:sync-settings.pause-for-4-hours')},
              {value: 1440, label: t('pages-settings:sync-settings.pause-for-24-hours')},
              {value: 0, label: t('pages-settings:sync-settings.pause-until-manually-resumed')},
            ]}
            onChange={setPauseMinutes}
            disabled={busy !== null}
          />
        ) : null}
        <Button
          label={
            busy === 'pause'
              ? snapshot.phase === 'paused'
                ? t('common:resuming')
                : t('common:pausing')
              : snapshot.phase === 'paused'
              ? t('common:resume-sync')
              : t('common:pause-sync')
          }
          disabled={busy !== null}
          onPress={() => void togglePause()}
          block
          style={styles.fullButton}
        />
      </Panel>
      <Panel>
        <Text style={ui.eyebrow}>{t('pages-settings:sync-settings.lan-lan-direct')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-settings:sync-settings.lan-mode')}</Text>
        <Text style={ui.body}>
          {t('pages-settings:sync-settings.when-enabled-lan-connections-and-pairing-are-used-only-on-the-ne')}</Text>
        <Button
          label={
            lanBusy
              ? t('pages-settings:sync-settings.applying')
              : snapshot.lanEnabled === false
              ? t('pages-settings:sync-settings.turn-on-lan')
              : t('pages-settings:sync-settings.turn-off-lan')
          }
          disabled={lanBusy}
          onPress={() => void toggleLan(snapshot.lanEnabled === false)}
          block
          style={styles.fullButton}
        />
        {snapshot.lanEnabled !== false ? (
          <>
            <Text style={[ui.eyebrow, styles.lanSectionLabel]}>
              {t('pages-settings:sync-settings.allowed-networks')}</Text>
            {lanInterfaces.length === 0 ? (
              <Text style={ui.footnote}>
                {t('pages-settings:sync-settings.no-network-is-available-or-this-version-cant-read-the-network-li')}</Text>
            ) : (
              lanInterfaces.map(item => {
                const all = lanInterfaces
                  .filter(candidate => candidate.up)
                  .map(candidate => candidate.id);
                const selected =
                  snapshot.lanNetworks == null
                    ? all.includes(item.id)
                    : snapshot.lanNetworks.includes(item.id);
                return (
                  <Checkbox
                    key={item.id}
                    checked={selected}
                    accessibilityLabel={t('pages-settings:sync-settings.allow-lan-direct-connection-on-network', {0: item.id})}
                    disabled={lanBusy || !item.up}
                    onChange={() => void toggleLanNetwork(item.id)}
                    style={[
                      styles.lanNetworkRow,
                      selected && styles.lanNetworkRowSelected,
                    ]}>
                    <View style={styles.flex}>
                      <Text style={styles.lanNetworkName}>
                        {item.name}
                        {item.active ? t('pages-settings:sync-settings.active-now') : ''}
                      </Text>
                      <Text style={styles.lanNetworkAddresses}>
                        {item.addresses.length === 0
                          ? t('pages-settings:sync-settings.no-address-yet')
                          : item.addresses
                              .map(address => {
                                if (!selected || !snapshot.lanPort)
                                  return address;
                                const host = address.includes(':')
                                  ? `[${address}]`
                                  : address;
                                return `${host}:${snapshot.lanPort}`;
                              })
                              .join(' / ')}
                      </Text>
                      {!item.up ? (
                        <Text style={ui.footnote}>{t('pages-settings:sync-settings.waiting-for-this-network')}</Text>
                      ) : null}
                    </View>
                  </Checkbox>
                );
              })
            )}
            <Text style={ui.footnote}>
              {snapshot.lanPort
                ? t('pages-settings:sync-settings.actual-listening-port-udp', {0: snapshot.lanPort})
                : t('pages-settings:sync-settings.not-listening-on-a-lan-port-right-now')}{' '}
              {t('pages-settings:sync-settings.the-checked-list-and-port-are-live-values-your-selections-are-ke')}</Text>
          </>
        ) : null}
      </Panel>
      <Panel>
        <Text style={ui.eyebrow}>{t('pages-settings:sync-settings.catch-up-reconnect-catch-up')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-settings:sync-settings.catch-up-on-missed-content')}</Text>
        <Text style={ui.body}>
          {t('pages-settings:sync-settings.when-enabled-reconnecting-to-the-server-or-lan-devices-receives')}</Text>
        <Button
          label={
            busy === 'catchup'
              ? t('pages-settings:sync-settings.saving')
              : snapshot.catchUpEnabled === false
              ? t('pages-settings:sync-settings.enable-catch-up')
              : t('pages-settings:sync-settings.disable-catch-up')
          }
          disabled={busy !== null}
          onPress={() => void toggleCatchUp()}
          block
          style={styles.fullButton}
        />
      </Panel>
      <Panel>
        <Text style={ui.eyebrow}>
          {t('pages-settings:sync-settings.device-list-devices')}
        </Text>
        <Text style={ui.sectionTitle}>
          {t('pages-settings:sync-settings.device-list-display')}
        </Text>
        <Text style={ui.body}>
          {t('pages-settings:sync-settings.device-list-display-description')}
        </Text>
        <Checkbox
          checked={hideOfflineDevices}
          onChange={setHideOfflineDevices}
          accessibilityLabel={t('pages-devices:index.hide-offline-devices')}
          style={styles.hideOfflineRow}>
          <Text style={styles.hideOfflineText}>
            {t('pages-devices:index.hide-offline-devices')}
          </Text>
        </Checkbox>
      </Panel>
    </SettingsSectionShell>
  );
}

export default SyncSection;
