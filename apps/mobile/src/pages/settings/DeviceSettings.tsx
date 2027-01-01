import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { nectoNative } from '@/services/native';
import { Input, useToast } from '@/components';
import { errorText } from '@/utils';
import { InfoRow } from '@/pages/settings/components/info-row';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import { EditableSettingRow } from '@/pages/settings/components/editable-setting-row';
import { SettingEditDialog } from '@/pages/settings/components/setting-edit-dialog';
import styles from './DeviceSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function DeviceSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(snapshot.deviceName);
  const [saving, setSaving] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const version = nectoNative?.getAppVersion?.();
    if (!version) return;
    void version
      .then((value) => {
        if (!cancelled) setAppVersion(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const trimmed = draft.trim();
  const nameError = editing && trimmed.length === 0 ? t('services:runtime.the-device-name-cant-be-empty') : null;
  const canSave = !saving && trimmed.length > 0 && trimmed !== snapshot.deviceName;

  function openEditor() {
    if (saving) return;
    setDraft(snapshot.deviceName);
    setEditing(true);
  }

  function closeEditor() {
    if (!saving) setEditing(false);
  }

  async function saveName() {
    if (!canSave) return;
    setSaving(true);
    try {
      await runtime.setDeviceName(trimmed);
      setEditing(false);
      showToast(t('pages-settings:device-settings.device-name-saved'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SettingsSectionShell
        eyebrow={t('pages-settings:device-settings.settings-this-device-about')}
        title={t('common:this-device-about')}
        onBack={onBack}
        card
      >
        <EditableSettingRow
          testID="settings-edit-device-name"
          title={t('pages-settings:device-settings.device-name')}
          value={snapshot.deviceName}
          onPress={openEditor}
          divider
          flush
        />
        <InfoRow label={t('pages-settings:device-settings.device-model')} value={snapshot.model} />
        <InfoRow label={t('common:device-id')} value={snapshot.deviceId || '—'} mono />
        <InfoRow label={t('common:app-version')} value={appVersion ? `v${appVersion}` : '—'} last />
      </SettingsSectionShell>

      <SettingEditDialog
        visible={editing}
        testID="settings-device-name-dialog"
        title={t('pages-settings:device-settings.device-name')}
        busy={saving}
        confirmLabel={t('pages-settings:device-settings.save-name')}
        confirmAccessibilityLabel={t('pages-settings:device-settings.save-device-name')}
        confirmDisabled={!canSave}
        onCancel={closeEditor}
        onConfirm={() => void saveName()}
      >
        <Input
          accessibilityLabel={t('pages-settings:device-settings.device-name')}
          value={draft}
          onChangeText={setDraft}
          editable={!saving}
          autoFocus
          selectTextOnFocus
          maxLength={120}
          autoComplete="off"
          style={styles.input}
        />
        {nameError ? (
          <Text style={styles.error} accessibilityRole="alert">
            {nameError}
          </Text>
        ) : null}
      </SettingEditDialog>
    </>
  );
}

export default DeviceSection;
