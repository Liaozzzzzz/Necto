import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { ContentType } from '@necto/core-ts';
import type { RuntimeSnapshot, SyncPermissions } from '@/services/runtime';
import { normalizeSyncPermissions } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { Switch, useToast, Card } from '@/components';
import { errorText } from '@/utils';
import { ui } from '@/styles/common.styles';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import styles from './PermissionSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

const CATEGORIES: Array<{ type: number; label: string }> = [
  { type: ContentType.Text, label: 'common:text' },
  { type: ContentType.Link, label: 'common:link' },
  { type: ContentType.HTML, label: 'HTML' },
  { type: ContentType.RichText, label: 'common:rich-text' },
  { type: ContentType.Image, label: 'common:images' },
  { type: ContentType.File, label: 'common:files' },
  { type: ContentType.Color, label: 'common:color' },
];

function allows(mask: number, type: number): boolean {
  return ((mask >>> type) & 1) === 1;
}

/**
 * Device-wide category permissions. Every paired device is governed by these
 * global switches; the per-device detail page only narrows each direction.
 */
export function PermissionSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [permissions, setPermissions] = useState<SyncPermissions>(() =>
    normalizeSyncPermissions(snapshot.syncPermissions),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setPermissions(normalizeSyncPermissions(snapshot.syncPermissions));
  }, [snapshot.syncPermissions]);

  const toggle = async (direction: 'send' | 'recv', category: { type: number; label: string }) => {
    if (busyKey !== null) return;
    const field = direction === 'send' ? 'sendMask' : 'recvMask';
    const bit = 1 << category.type;
    const next = { ...permissions, [field]: permissions[field] ^ bit };
    setBusyKey(`${direction}:${category.type}`);
    try {
      await runtime.setSyncPermissions(next);
      setPermissions(next);
      const action = direction === 'send' ? t('common:send') : t('pages-settings:permission-settings.receive');
      showToast(
        t('pages-settings:permission-settings.text', {
          0:
            next[field] & bit
              ? t('pages-settings:permission-settings.allowed')
              : t('pages-settings:permission-settings.off'),
          1: action,
          2: t(category.label),
        }),
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:permission-settings.settings-sync-permissions')}
      title={t('common:sync-permissions')}
      description={t(
        'pages-settings:permission-settings.these-are-global-settings-applied-to-all-paired-devices-on-this',
      )}
      onBack={onBack}
    >
      <Card>
        <View style={styles.headRow}>
          <Text style={[styles.headLabel, styles.flex]}>{t('common:content-types')}</Text>
          <Text style={styles.headColumn}>{t('common:send')}</Text>
          <Text style={styles.headColumn}>{t('pages-settings:permission-settings.receive')}</Text>
        </View>
        {CATEGORIES.map((item) => {
          const sendChecked = allows(permissions.sendMask, item.type);
          const recvChecked = allows(permissions.recvMask, item.type);
          return (
            <View key={item.type} style={styles.row}>
              <Text style={[styles.categoryName, styles.flex]}>{t(item.label)}</Text>
              <View style={styles.column}>
                <Switch
                  accessibilityLabel={t('pages-settings:permission-settings.allow-sending', { 0: t(item.label) })}
                  checked={sendChecked}
                  disabled={busyKey !== null}
                  loading={busyKey === `send:${item.type}`}
                  onChange={() => void toggle('send', item)}
                />
              </View>
              <View style={styles.column}>
                <Switch
                  accessibilityLabel={t('pages-settings:permission-settings.allow-receiving', { 0: t(item.label) })}
                  checked={recvChecked}
                  disabled={busyKey !== null}
                  loading={busyKey === `recv:${item.type}`}
                  onChange={() => void toggle('recv', item)}
                />
              </View>
            </View>
          );
        })}
        <Text style={ui.footnote}>
          {t('pages-settings:permission-settings.sending-requires-this-device-to-allow-sending-and-the-other-devi')}
        </Text>
      </Card>
    </SettingsSectionShell>
  );
}

export default PermissionSection;
