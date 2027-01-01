import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { Card, Checkbox, List, ListItem, Picker, useToast } from '@/components';
import { errorText } from '@/utils';
import { SettingSwitchRow } from '@/pages/settings/components/setting-switch-row';
import { SettingsSectionLabel } from '@/pages/settings/components/settings-section-label';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import { nectoNative, type LanInterfaceInfo } from '@/services/native';
import styles from './SyncSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

const PAUSE_OPTIONS = [
  { value: 5, key: 'pages-settings:sync-settings.pause-for-5-minutes' },
  { value: 15, key: 'pages-settings:sync-settings.pause-for-15-minutes' },
  { value: 30, key: 'pages-settings:sync-settings.pause-for-30-minutes' },
  { value: 60, key: 'pages-settings:sync-settings.pause-for-1-hour' },
  { value: 240, key: 'pages-settings:sync-settings.pause-for-4-hours' },
  { value: 1440, key: 'pages-settings:sync-settings.pause-for-24-hours' },
  { value: 0, key: 'pages-settings:sync-settings.pause-until-manually-resumed' },
] as const;

export function SyncSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<'pause' | 'catchup' | null>(null);
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [lanInterfaces, setLanInterfaces] = useState<LanInterfaceInfo[]>([]);
  const [lanBusy, setLanBusy] = useState(false);

  const pausedUntil = snapshot.phase === 'paused' ? (snapshot.pausedUntilMs ?? 0) : 0;
  const pauseOptions = PAUSE_OPTIONS.map((option) => ({ value: option.value, label: t(option.key) }));
  const pauseLabel =
    pauseOptions.find((option) => option.value === pauseMinutes)?.label ??
    t('pages-settings:sync-settings.pause-for-1-hour');
  const hasSyncDetails = snapshot.phase !== 'paused' || pausedUntil > 0;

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
    const all = lanInterfaces.filter((item) => item.up).map((item) => item.id);
    const selected = snapshot.lanNetworks == null ? all : snapshot.lanNetworks;
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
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
      onBack={onBack}
    >
      <SettingsSectionLabel>{t('pages-settings:sync-settings.sync-this-device-sync')}</SettingsSectionLabel>
      <Card testID="settings-sync-card" style={styles.cardBody}>
        <List style={styles.inlineList}>
          <SettingSwitchRow
            testID="settings-sync-switch"
            title={t('pages-settings:sync-settings.sync-switch')}
            checked={snapshot.phase !== 'paused'}
            loading={busy === 'pause'}
            disabled={busy !== null}
            onChange={() => void togglePause()}
            divider={hasSyncDetails}
          />
          {snapshot.phase !== 'paused' ? (
            <ListItem
              testID="settings-sync-pause-duration"
              title={t('pages-settings:sync-settings.pause-duration')}
              extra={
                <Picker
                  label={t('pages-settings:sync-settings.pause-duration')}
                  value={pauseMinutes}
                  options={pauseOptions}
                  onChange={setPauseMinutes}
                  disabled={busy !== null}
                >
                  <Text style={styles.pickerValue}>{pauseLabel}</Text>
                </Picker>
              }
            />
          ) : null}
        </List>
        {pausedUntil > 0 ? (
          <Text style={styles.pauseHint}>
            {t('pages-settings:sync-settings.sync-resumes-automatically-at', {
              0: new Date(pausedUntil).toLocaleString(),
            })}
          </Text>
        ) : null}
      </Card>

      <SettingsSectionLabel>{t('pages-settings:sync-settings.lan-lan-direct')}</SettingsSectionLabel>
      <Card testID="settings-lan-card" style={styles.cardBody}>
        <List style={styles.inlineList}>
          <SettingSwitchRow
            testID="settings-lan-switch"
            title={t('pages-settings:sync-settings.lan-mode')}
            checked={snapshot.lanEnabled !== false}
            loading={lanBusy}
            disabled={lanBusy}
            onChange={(enabled) => void toggleLan(enabled)}
            divider={snapshot.lanEnabled !== false}
          />
          {snapshot.lanEnabled !== false ? (
            <View style={styles.networkSection}>
              <View style={styles.networkHeader}>
                <Text style={styles.groupLabel}>{t('pages-settings:sync-settings.allowed-networks')}</Text>
                <Text style={styles.networkPort}>
                  {snapshot.lanPort ? `UDP ${snapshot.lanPort}` : t('pages-settings:sync-settings.not-listening-short')}
                </Text>
              </View>
              {lanInterfaces.length === 0 ? (
                <Text style={styles.emptyText}>
                  {t('pages-settings:sync-settings.no-network-is-available-or-this-version-cant-read-the-network-li')}
                </Text>
              ) : (
                <View>
                  {lanInterfaces.map((item, index) => {
                    const all = lanInterfaces.filter((candidate) => candidate.up).map((candidate) => candidate.id);
                    const selected =
                      snapshot.lanNetworks == null ? all.includes(item.id) : snapshot.lanNetworks.includes(item.id);
                    return (
                      <Checkbox
                        key={item.id}
                        checked={selected}
                        accessibilityLabel={t('pages-settings:sync-settings.allow-lan-direct-connection-on-network', {
                          0: item.id,
                        })}
                        disabled={lanBusy || !item.up}
                        onChange={() => void toggleLanNetwork(item.id)}
                        style={[styles.lanNetworkRow, index < lanInterfaces.length - 1 && styles.lanNetworkRowDivider]}
                      >
                        <View style={styles.flex}>
                          <Text style={styles.lanNetworkName}>
                            {item.name}
                            {item.active ? t('pages-settings:sync-settings.active-now') : ''}
                          </Text>
                          <Text style={styles.lanNetworkAddresses}>
                            {item.addresses.length === 0
                              ? t('pages-settings:sync-settings.no-address-yet')
                              : item.addresses
                                  .map((address) => {
                                    if (!selected || !snapshot.lanPort) return address;
                                    const host = address.includes(':') ? `[${address}]` : address;
                                    return `${host}:${snapshot.lanPort}`;
                                  })
                                  .join(' / ')}
                          </Text>
                          {!item.up ? (
                            <Text style={styles.lanNetworkWaiting}>
                              {t('pages-settings:sync-settings.waiting-for-this-network')}
                            </Text>
                          ) : null}
                        </View>
                      </Checkbox>
                    );
                  })}
                </View>
              )}
            </View>
          ) : null}
        </List>
      </Card>

      <SettingsSectionLabel>{t('pages-settings:sync-settings.catch-up-reconnect-catch-up')}</SettingsSectionLabel>
      <Card testID="settings-catchup-card" style={styles.cardBody}>
        <List style={styles.inlineList}>
          <SettingSwitchRow
            testID="settings-catchup-switch"
            title={t('pages-settings:sync-settings.catch-up-on-missed-content')}
            checked={snapshot.catchUpEnabled !== false}
            loading={busy === 'catchup'}
            disabled={busy !== null}
            onChange={() => void toggleCatchUp()}
          />
        </List>
      </Card>
    </SettingsSectionShell>
  );
}

export default SyncSection;
