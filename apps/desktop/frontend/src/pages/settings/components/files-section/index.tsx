import type { Dispatch, SetStateAction } from 'react';
import type { DesktopSettings } from '@/lib/types';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Input } from '@/components/input';
import { InputNumber } from '@/components/input-number';
import { Select } from '@/components/select';
import { Switch } from '@/components/switch';
import { FormRow } from '@/pages/settings/components/form-row';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 文件接收：并发数量与保存位置。 */
export function FilesSection({
  draft,
  setDraft,
  settings,
  canChooseDirectory,
  choosingDirectory,
  saving,
  onChooseDirectory,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  canChooseDirectory: boolean;
  choosingDirectory: boolean;
  saving: boolean;
  onChooseDirectory: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card
      eyebrow={t('pages-settings:files-section.files-file-receiving')}
      title={t('pages-settings:files-section.file-receiving-save-location')}
    >
      <FormRow
        title={t('pages-settings:files-section.files-received-at-once')}
        hint={t('pages-settings:files-section.maximum-number-of-files-downloaded-at-a-time-files-over-the-limi')}
      >
        <InputNumber
          label={t('pages-settings:files-section.files-received-at-once')}
          value={draft.max_concurrent_incoming}
          min={0}
          max={32}
          onChange={(value) => setDraft((current) => ({ ...current, max_concurrent_incoming: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.max-file-size-mib')}
        hint={t('pages-settings:files-section.max-file-size-description')}
      >
        <InputNumber
          label={t('pages-settings:files-section.max-file-size-mib')}
          value={draft.max_file_bytes_mib}
          min={0}
          max={102400}
          onChange={(value) => setDraft((current) => ({ ...current, max_file_bytes_mib: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.files-sent-at-once')}
        hint={t(
          'pages-settings:files-section.maximum-number-of-file-copies-sent-at-a-time-excess-tasks-wait-for-a-slot',
        )}
      >
        <InputNumber
          label={t('pages-settings:files-section.files-sent-at-once')}
          value={draft.max_concurrent_outgoing}
          min={0}
          max={32}
          onChange={(value) => setDraft((current) => ({ ...current, max_concurrent_outgoing: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.outgoing-file-retry-count')}
        hint={t(
          'pages-settings:files-section.after-a-file-share-fails-it-retries-automatically-with-growing-intervals',
        )}
      >
        <InputNumber
          label={t('pages-settings:files-section.outgoing-file-retry-count')}
          value={draft.file_retry_count}
          min={0}
          max={20}
          onChange={(value) => setDraft((current) => ({ ...current, file_retry_count: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.upload-policy')}
        hint={t('pages-settings:files-section.upload-policy-description')}
      >
        <Select
          label={t('pages-settings:files-section.upload-policy')}
          value={draft.upload_policy}
          options={(['eager', 'lazy'] as const).map((policy) => ({
            value: policy,
            label: t(`pages-settings:files-section.upload-policy-${policy}`),
          }))}
          onChange={(value) => setDraft((current) => ({ ...current, upload_policy: value }))}
          className="w-[180px]"
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.auto-accept-files')}
        hint={t('pages-settings:files-section.auto-accept-files-description')}
      >
        <Switch
          label={t('pages-settings:files-section.auto-accept-files')}
          checked={draft.auto_accept}
          onChange={(value) => setDraft((current) => ({ ...current, auto_accept: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.save-received-files-to')}
        hint={t('pages-settings:files-section.uses-the-system-downloads-folder-by-default-already-received-fil')}
      >
        <div className="flex max-w-[720px] flex-wrap items-center justify-end gap-2">
          <Input
            id="download-dir"
            type="text"
            aria-label={t('pages-settings:files-section.save-received-files-to')}
            value={draft.download_dir}
            onChange={(event) => setDraft((current) => ({ ...current, download_dir: event.target.value }))}
            className="w-[300px] max-w-full font-mono"
            spellCheck={false}
            autoComplete="off"
          />
          {canChooseDirectory && (
            <Button icon="folder" loading={choosingDirectory} disabled={saving} onClick={onChooseDirectory}>
              {choosingDirectory
                ? t('pages-settings:files-section.choosing')
                : t('pages-settings:files-section.choose-folder')}
            </Button>
          )}
          {draft.download_dir !== settings.default_download_dir ? (
            <Button
              variant="text"
              size="sm"
              icon="refresh"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  download_dir: settings.default_download_dir,
                }))
              }
            >
              {t('pages-settings:files-section.restore-default-location')}
            </Button>
          ) : null}
        </div>
      </FormRow>
    </Card>
  );
}
