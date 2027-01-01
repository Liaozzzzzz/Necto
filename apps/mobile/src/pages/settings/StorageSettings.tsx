import React, { useState } from 'react';
import { Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { Button, Card, List, ListItem, useToast } from '@/components';
import { errorText, formatBytes } from '@/utils';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import { EditableSettingRow } from '@/pages/settings/components/editable-setting-row';
import { QuantityEditDialog, type QuantityEditField } from '@/pages/settings/components/quantity-edit-dialog';
import { SettingsSectionLabel } from '@/pages/settings/components/settings-section-label';
import styles from './StorageSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function StorageSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const spoolMaxMiB = Math.round((snapshot.spoolMaxBytes ?? 1024 * 1024 * 1024) / (1024 * 1024));
  const spoolTtlHours = snapshot.spoolTtlHours ?? 24;
  const spoolUsedBytes = snapshot.spoolUsedBytes ?? 0;
  const spoolReclaimableBytes = snapshot.spoolReclaimableBytes ?? 0;
  const spoolLastCleanupMs = snapshot.spoolLastCleanupMs ?? 0;
  const spoolOverLimit = snapshot.spoolOverLimit ?? false;

  const spoolFields: QuantityEditField[] = [
    {
      key: 'maxMiB',
      label: t('pages-settings:limit-settings.spool-max-mib'),
      value: spoolMaxMiB,
      min: 64,
      max: 8192,
      unit: 'MiB',
      error: t('pages-settings:limit-settings.spool-max-error'),
    },
    {
      key: 'ttlHours',
      label: t('pages-settings:limit-settings.spool-ttl-hours'),
      value: spoolTtlHours,
      min: 1,
      max: 720,
      unit: t('pages-settings:limit-settings.unit-hours'),
      error: t('pages-settings:limit-settings.spool-ttl-error'),
    },
  ];

  function closeEditor() {
    if (!busy) setEditing(false);
  }

  async function saveSpoolPolicy(values: Record<string, number>) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setSpoolPolicy(values.maxMiB * 1024 * 1024, values.ttlHours);
      setEditing(false);
      showToast(t('pages-settings:limit-settings.spool-policy-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function cleanupSpool() {
    if (cleaning) return;
    setCleaning(true);
    try {
      await runtime.maintainTransferSpool();
      showToast(t('pages-settings:limit-settings.spool-cleaned'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setCleaning(false);
    }
  }

  return (
    <>
      <SettingsSectionShell
        eyebrow={t('pages-settings:storage-settings.settings-storage')}
        title={t('pages-settings:limit-settings.storage-management')}
        onBack={onBack}
      >
        <SettingsSectionLabel>{t('pages-settings:limit-settings.spool-storage')}</SettingsSectionLabel>
        <Card style={styles.cardBody}>
          <List style={styles.inlineList}>
            <EditableSettingRow
              testID="settings-edit-spool"
              title={t('pages-settings:storage-settings.spool-policy')}
              value={`${formatBytes(spoolUsedBytes)} / ${spoolMaxMiB} MiB · ${spoolTtlHours} ${t('pages-settings:limit-settings.unit-hours')}`}
              onPress={() => setEditing(true)}
              divider
            />
            <ListItem
              title={t('pages-settings:limit-settings.spool-usage')}
              divider
              extra={
                <Text style={styles.spoolStatValue}>
                  {formatBytes(spoolUsedBytes)} / {formatBytes(spoolMaxMiB * 1024 * 1024)}
                </Text>
              }
            />
            <ListItem
              title={t('pages-settings:limit-settings.spool-reclaimable')}
              divider
              extra={<Text style={styles.spoolStatValue}>{formatBytes(spoolReclaimableBytes)}</Text>}
            />
            <ListItem
              title={t('pages-settings:limit-settings.spool-last-cleanup')}
              extra={
                <Text style={styles.spoolStatValue}>
                  {spoolLastCleanupMs > 0
                    ? new Date(spoolLastCleanupMs).toLocaleString()
                    : t('pages-settings:limit-settings.never-cleaned')}
                </Text>
              }
            />
          </List>
          {spoolOverLimit ? (
            <Text style={styles.spoolOverLimit}>{t('pages-settings:limit-settings.spool-over-limit')}</Text>
          ) : null}
          <View style={styles.spoolAction}>
            <Button
              testID="settings-cleanup-spool"
              label={t('pages-settings:limit-settings.clean-spool-now')}
              fill="outline"
              size="small"
              loading={cleaning}
              onPress={() => void cleanupSpool()}
            />
          </View>
        </Card>
      </SettingsSectionShell>

      {editing ? (
        <QuantityEditDialog
          visible
          testID="settings-spool-dialog"
          title={t('pages-settings:limit-settings.spool-storage')}
          description={t('pages-settings:limit-settings.spool-storage-description')}
          fields={spoolFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-spool-policy')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveSpoolPolicy(values)}
        />
      ) : null}
    </>
  );
}

export default StorageSection;
