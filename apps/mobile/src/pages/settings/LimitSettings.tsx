import React, { useState } from 'react';
import { Text } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { Card, List, ListItem, Picker, useToast } from '@/components';
import { errorText } from '@/utils';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import { EditableSettingRow } from '@/pages/settings/components/editable-setting-row';
import { QuantityEditDialog, type QuantityEditField } from '@/pages/settings/components/quantity-edit-dialog';
import { SettingSwitchRow } from '@/pages/settings/components/setting-switch-row';
import { SettingsSectionLabel } from '@/pages/settings/components/settings-section-label';
import styles from './LimitSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

type LimitEditor = 'retention' | 'files' | 'outgoing' | 'maxbytes' | 'retries' | 'clips';

export function LimitsSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [editing, setEditing] = useState<LimitEditor | null>(null);
  const [busy, setBusy] = useState(false);

  const fileLimit = snapshot.maxConcurrentIncomingFiles ?? 3;
  const outgoingLimit = snapshot.maxConcurrentOutgoingFiles ?? 3;
  const uploadPolicy = snapshot.uploadPolicy ?? 'eager';
  const autoAcceptFiles = snapshot.autoAcceptFiles ?? true;
  const maxFileMiB = Math.round((snapshot.maxFileBytes ?? 128 * 1024 * 1024) / (1024 * 1024));
  const clipAge = snapshot.autoApplyMaxAgeMinutes ?? 10;
  const retryCount = snapshot.fileRetryCount ?? 5;
  const retentionDays = snapshot.retentionDays ?? 30;
  const retentionItems = snapshot.retentionItems ?? 5000;

  const unit = (key: string, count: number) => t(`pages-settings:limit-settings.${key}`, { count });

  const retentionFields: QuantityEditField[] = [
    {
      key: 'days',
      label: t('pages-settings:limit-settings.keep-days'),
      value: retentionDays,
      min: 0,
      max: 3650,
      unit: t('pages-settings:limit-settings.unit-days'),
      error: t('pages-settings:limit-settings.retention-days-must-be-between-0-and-3650-0-means-unlimited'),
    },
    {
      key: 'items',
      label: t('pages-settings:limit-settings.keep-items'),
      value: retentionItems,
      min: 0,
      max: 50000,
      unit: t('pages-settings:limit-settings.unit-items'),
      error: t('pages-settings:limit-settings.retention-items-must-be-between-0-and-50000-0-means-unlimited'),
    },
  ];

  const fileLimitFields: QuantityEditField[] = [
    {
      key: 'files',
      label: t('pages-settings:limit-settings.simultaneous-file-limit'),
      value: fileLimit,
      min: 0,
      max: 32,
      unit: t('pages-settings:limit-settings.unit-files'),
      error: t('pages-settings:limit-settings.simultaneous-file-limit-must-be-between-0-and-32-0-means-no-limi'),
    },
  ];

  const retryFields: QuantityEditField[] = [
    {
      key: 'retries',
      label: t('pages-settings:limit-settings.outgoing-file-retry-count'),
      value: retryCount,
      min: 0,
      max: 20,
      unit: t('pages-settings:limit-settings.unit-retries'),
      error: t('pages-settings:limit-settings.file-retry-count-must-be-between-0-and-20'),
    },
  ];

  const outgoingFields: QuantityEditField[] = [
    {
      key: 'outgoing',
      label: t('pages-settings:limit-settings.simultaneous-outgoing-file-limit'),
      value: outgoingLimit,
      min: 0,
      max: 32,
      unit: t('pages-settings:limit-settings.unit-files'),
      error: t('pages-settings:limit-settings.simultaneous-outgoing-file-limit-error'),
    },
  ];

  const maxFileFields: QuantityEditField[] = [
    {
      key: 'maxMiB',
      label: t('pages-settings:limit-settings.max-file-size-mib'),
      value: maxFileMiB,
      min: 0,
      max: 102400,
      unit: 'MiB',
      error: t('pages-settings:limit-settings.max-file-size-error'),
    },
  ];

  const clipAgeFields: QuantityEditField[] = [
    {
      key: 'minutes',
      label: t('pages-settings:limit-settings.auto-apply-window-for-reconnect-catch-up-minutes'),
      value: clipAge,
      min: 0,
      max: 10080,
      unit: t('pages-settings:limit-settings.unit-minutes'),
      error: t('pages-settings:limit-settings.clipboard-auto-apply-time-must-be-between-0-and-10080-minutes-0'),
    },
  ];

  const closeEditor = () => {
    if (!busy) setEditing(null);
  };

  async function saveRetention(values: Record<string, number>) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setRetentionPolicy(values.days, values.items);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.clipboard-retention-policy-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveFileLimit(value: number) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setMaxConcurrentIncomingFiles(value);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.simultaneous-file-limit-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveRetryCount(value: number) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setFileRetryCount(value);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.file-retry-count-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveOutgoingLimit(value: number) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setMaxConcurrentOutgoingFiles(value);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.simultaneous-outgoing-file-limit-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveMaxFileBytes(value: number) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setMaxFileBytes(value * 1024 * 1024);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.max-file-size-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveUploadPolicy(policy: 'eager' | 'lazy') {
    if (busy || policy === uploadPolicy) return;
    setBusy(true);
    try {
      await runtime.setUploadPolicy(policy);
      showToast(t('pages-settings:limit-settings.upload-policy-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function setAutoAccept(enabled: boolean) {
    if (busy || enabled === autoAcceptFiles) return;
    setBusy(true);
    try {
      await runtime.setAutoAcceptFiles(enabled);
      showToast(t('pages-settings:limit-settings.auto-accept-files-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function saveClipAge(value: number) {
    if (busy) return;
    setBusy(true);
    try {
      await runtime.setAutoApplyMaxAgeMinutes(value);
      setEditing(null);
      showToast(t('pages-settings:limit-settings.clipboard-auto-apply-duration-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SettingsSectionShell
        eyebrow={t('pages-settings:limit-settings.settings-files-clipboard')}
        title={t('common:files-clipboard')}
        onBack={onBack}
      >
        <SettingsSectionLabel>{t('common:clipboard-clipboard')}</SettingsSectionLabel>
        <Card style={styles.cardBody}>
          <List style={styles.inlineList}>
            <EditableSettingRow
              testID="settings-edit-retention"
              title={t('pages-settings:limit-settings.clipboard-retention')}
              value={`${retentionDays} ${unit('unit-days', retentionDays)} · ${retentionItems} ${unit('unit-items', retentionItems)}`}
              onPress={() => setEditing('retention')}
              divider
            />
            <EditableSettingRow
              testID="settings-edit-clip-age"
              title={t('pages-settings:limit-settings.auto-apply-window-for-reconnect-catch-up-minutes')}
              value={`${clipAge} ${unit('unit-minutes', clipAge)}`}
              onPress={() => setEditing('clips')}
            />
          </List>
        </Card>

        <SettingsSectionLabel>{t('common:files-files')}</SettingsSectionLabel>
        <Card style={styles.cardBody}>
          <List style={styles.inlineList}>
            <EditableSettingRow
              testID="settings-edit-file-limit"
              title={t('pages-settings:limit-settings.simultaneous-file-limit')}
              value={`${fileLimit} ${unit('unit-files', fileLimit)}`}
              onPress={() => setEditing('files')}
              divider
            />
            <EditableSettingRow
              testID="settings-edit-outgoing-limit"
              title={t('pages-settings:limit-settings.simultaneous-outgoing-file-limit')}
              value={`${outgoingLimit} ${unit('unit-files', outgoingLimit)}`}
              onPress={() => setEditing('outgoing')}
              divider
            />
            <EditableSettingRow
              testID="settings-edit-max-file-bytes"
              title={t('pages-settings:limit-settings.max-file-size-mib')}
              value={`${maxFileMiB} MiB`}
              onPress={() => setEditing('maxbytes')}
              divider
            />
            <ListItem
              testID="settings-edit-upload-policy"
              title={t('pages-settings:limit-settings.upload-policy')}
              divider
              extra={
                <Picker
                  label={t('pages-settings:limit-settings.upload-policy')}
                  value={uploadPolicy}
                  options={(['eager', 'lazy'] as const).map((policy) => ({
                    value: policy,
                    label: t(`pages-settings:limit-settings.upload-policy-${policy}`),
                  }))}
                  onChange={(policy) => void saveUploadPolicy(policy)}
                  disabled={busy}
                >
                  <Text style={styles.pickerValue}>
                    {t(`pages-settings:limit-settings.upload-policy-${uploadPolicy}`)}
                  </Text>
                </Picker>
              }
            />
            <SettingSwitchRow
              testID="settings-edit-auto-accept"
              title={t('pages-settings:limit-settings.auto-accept-files')}
              checked={autoAcceptFiles}
              disabled={busy}
              onChange={(enabled) => void setAutoAccept(enabled)}
              divider
            />
            <EditableSettingRow
              testID="settings-edit-retry-count"
              title={t('pages-settings:limit-settings.outgoing-file-retry-count')}
              value={`${retryCount} ${unit('unit-retries', retryCount)}`}
              onPress={() => setEditing('retries')}
              divider
            />
          </List>
        </Card>
      </SettingsSectionShell>

      {editing === 'retention' ? (
        <QuantityEditDialog
          visible
          testID="settings-retention-dialog"
          title={t('pages-settings:limit-settings.clipboard-retention')}
          description={t(
            'pages-settings:limit-settings.unpinned-clipboard-entries-older-than-the-day-limit-or-beyond-the-item-li',
          )}
          note={t('pages-settings:limit-settings.pinned-entries-and-file-records-are-not-governed-by-this-limit-set-0')}
          fields={retentionFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-clipboard-retention-policy')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveRetention(values)}
        />
      ) : null}

      {editing === 'files' ? (
        <QuantityEditDialog
          visible
          testID="settings-file-limit-dialog"
          title={t('pages-settings:limit-settings.simultaneous-file-limit')}
          description={t(
            'pages-settings:limit-settings.the-maximum-number-of-files-received-at-once-extra-files-wait-in',
          )}
          fields={fileLimitFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-max-concurrent-incoming-files')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveFileLimit(values.files)}
        />
      ) : null}

      {editing === 'retries' ? (
        <QuantityEditDialog
          visible
          testID="settings-retry-count-dialog"
          title={t('pages-settings:limit-settings.outgoing-file-retry-count')}
          description={t(
            'pages-settings:limit-settings.after-a-file-share-fails-it-retries-automatically-with-growing-intervals',
          )}
          fields={retryFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-outgoing-file-retry-count')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveRetryCount(values.retries)}
        />
      ) : null}

      {editing === 'outgoing' ? (
        <QuantityEditDialog
          visible
          testID="settings-outgoing-limit-dialog"
          title={t('pages-settings:limit-settings.simultaneous-outgoing-file-limit')}
          description={t('pages-settings:limit-settings.simultaneous-outgoing-file-limit-description')}
          fields={outgoingFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-outgoing-file-limit')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveOutgoingLimit(values.outgoing)}
        />
      ) : null}

      {editing === 'maxbytes' ? (
        <QuantityEditDialog
          visible
          testID="settings-max-file-bytes-dialog"
          title={t('pages-settings:limit-settings.max-file-size-mib')}
          description={t('pages-settings:limit-settings.max-file-size-description')}
          fields={maxFileFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-max-file-size')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveMaxFileBytes(values.maxMiB)}
        />
      ) : null}

      {editing === 'clips' ? (
        <QuantityEditDialog
          visible
          testID="settings-clip-age-dialog"
          title={t('pages-settings:limit-settings.auto-apply-window-for-reconnect-catch-up-minutes')}
          description={t(
            'pages-settings:limit-settings.during-reconnect-catch-up-remote-clipboard-content-older-than-th',
          )}
          fields={clipAgeFields}
          confirmAccessibilityLabel={t('pages-settings:limit-settings.save-reconnect-catch-up-auto-apply-minutes')}
          busy={busy}
          onCancel={closeEditor}
          onConfirm={(values) => void saveClipAge(values.minutes)}
        />
      ) : null}
    </>
  );
}

export default LimitsSection;
