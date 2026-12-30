import React, {useState} from 'react';
import {Text} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {Button, Dialog, TextField, useAppToast} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {InfoRow} from '@/pages/settings/components/info-row';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import {EditableSettingRow} from '@/pages/settings/components/editable-setting-row';
import styles from './DeviceSettings.styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

export function DeviceSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {t} = useTranslation();
  const {showToast} = useAppToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(snapshot.deviceName);
  const [saving, setSaving] = useState(false);

  const trimmed = draft.trim();
  const nameError =
    editing && trimmed.length === 0
      ? t('services:runtime.the-device-name-cant-be-empty')
      : null;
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
      showToast(
        t('pages-settings:device-settings.device-name-saved-but-the-other-device-may-need-a-refresh'),
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SettingsSectionShell
        eyebrow={t('pages-settings:device-settings.settings-this-device')}
        title={t('common:this-phone')}
        description={t('pages-settings:device-settings.view-device-name-model-and-device-id')}
        onBack={onBack}
        card>
        <EditableSettingRow
          testID="settings-edit-device-name"
          title={t('pages-settings:device-settings.device-name')}
          description={t(
            'pages-settings:device-settings.the-name-is-shown-to-paired-devices-and-does-not-change-this-devic',
          )}
          value={snapshot.deviceName}
          onPress={openEditor}
          divider
          flush
        />
        <InfoRow label={t('pages-settings:device-settings.device-model')} value={snapshot.model} />
        <InfoRow label={t('common:device-id')} value={snapshot.deviceId || '—'} mono last />
        <Text style={ui.footnote}>
          {t('pages-settings:device-settings.the-device-key-does-not-change-and-the-existing-pairing-keeps-working')}</Text>
      </SettingsSectionShell>

      <Dialog
        visible={editing}
        onRequestClose={closeEditor}
        testID="settings-device-name-dialog"
        title={t('pages-settings:device-settings.device-name')}
        description={t(
          'pages-settings:device-settings.the-name-is-shown-to-paired-devices-and-does-not-change-this-devic',
        )}
        actions={
          <>
            <Button
              label={t('common:cancel')}
              disabled={saving}
              onPress={closeEditor}
              style={styles.dialogAction}
            />
            <Button
              label={t('pages-settings:device-settings.save-name')}
              accessibilityLabel={t(
                'pages-settings:device-settings.save-device-name',
              )}
              color="primary"
              disabled={!canSave}
              loading={saving}
              loadingText={t('pages-settings:device-settings.saving')}
              onPress={() => void saveName()}
              style={styles.dialogAction}
            />
          </>
        }>
        <TextField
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
      </Dialog>
    </>
  );
}

export default DeviceSection;
