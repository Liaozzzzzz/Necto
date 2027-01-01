import { useState, type Dispatch, type SetStateAction } from 'react';
import type { DesktopSettings, SpoolReport } from '@/lib/types';
import { formatBytes } from '@/lib/format';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { InputNumber } from '@/components/input-number';
import { FormRow } from '@/pages/settings/components/form-row';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 存储管理：本机文件暂存的使用情况、上限与清理。 */
export function StorageSection({
  draft,
  setDraft,
  settings,
  saving,
  onCleanupStorage,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  saving: boolean;
  onCleanupStorage?: () => Promise<SpoolReport>;
}) {
  const { t } = useTranslation();
  const [cleanupReport, setCleanupReport] = useState<SpoolReport | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupError, setCleanupError] = useState('');
  const spool = cleanupReport
    ? {
        usedBytes: cleanupReport.used_bytes,
        maxBytes: cleanupReport.max_bytes,
        reclaimableBytes: cleanupReport.reclaimable_bytes,
        lastCleanupMs: cleanupReport.last_cleanup_ms,
        overLimit: cleanupReport.over_limit,
      }
    : {
        usedBytes: settings.spool_used_bytes ?? 0,
        maxBytes: settings.spool_max_bytes ?? 0,
        reclaimableBytes: settings.spool_reclaimable_bytes ?? 0,
        lastCleanupMs: settings.spool_last_cleanup_ms ?? 0,
        overLimit: settings.spool_over_limit ?? false,
      };
  async function cleanup() {
    if (!onCleanupStorage || cleaning) return;
    setCleaning(true);
    setCleanupError('');
    try {
      setCleanupReport(await onCleanupStorage());
    } catch (caught) {
      setCleanupError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCleaning(false);
    }
  }
  return (
    <Card
      eyebrow={t('pages-settings:files-section.storage-management-eyebrow')}
      title={t('pages-settings:files-section.storage-management')}
      extra={
        onCleanupStorage ? (
          <Button icon="trash" loading={cleaning} disabled={saving} onClick={() => void cleanup()}>
            {t('pages-settings:files-section.clean-now')}
          </Button>
        ) : undefined
      }
    >
      <FormRow
        title={t('pages-settings:files-section.spool-usage')}
        hint={spool.overLimit ? t('pages-settings:files-section.spool-over-limit') : undefined}
      >
        <span className="text-body font-semibold tabular-nums text-ink">
          {formatBytes(spool.usedBytes)} / {formatBytes(spool.maxBytes)}
        </span>
      </FormRow>
      <FormRow title={t('pages-settings:files-section.spool-reclaimable')}>
        <span className="text-body font-semibold tabular-nums text-ink">{formatBytes(spool.reclaimableBytes)}</span>
      </FormRow>
      <FormRow title={t('pages-settings:files-section.spool-last-cleanup')}>
        <span className="text-body font-semibold tabular-nums text-ink">
          {spool.lastCleanupMs > 0
            ? new Date(spool.lastCleanupMs).toLocaleString()
            : t('pages-settings:files-section.never-cleaned')}
        </span>
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.spool-limit')}
        hint={t('pages-settings:files-section.spool-limit-description')}
      >
        <InputNumber
          label={t('pages-settings:files-section.spool-limit')}
          value={draft.spool_max_mib}
          min={64}
          max={8192}
          step={64}
          onChange={(value) => setDraft((current) => ({ ...current, spool_max_mib: value }))}
        />
      </FormRow>
      <FormRow
        title={t('pages-settings:files-section.spool-ttl')}
        hint={t('pages-settings:files-section.spool-ttl-description')}
      >
        <InputNumber
          label={t('pages-settings:files-section.spool-ttl')}
          value={draft.spool_ttl_hours}
          min={1}
          max={720}
          onChange={(value) => setDraft((current) => ({ ...current, spool_ttl_hours: value }))}
        />
      </FormRow>
      {cleanupError ? (
        <p role="alert" className="mt-2 text-caption text-danger">
          {cleanupError}
        </p>
      ) : null}
    </Card>
  );
}
