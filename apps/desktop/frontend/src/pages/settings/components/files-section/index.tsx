import { useState, type Dispatch, type SetStateAction } from 'react';
import { cn } from '@/lib/cn';
import type { DesktopSettings, SpoolReport } from '@/lib/types';
import { formatBytes } from '@/lib/format';
import { buttonSecondary, eyebrow, inputClass, panel } from '@/lib/ui';
import { Icon } from '@/components/icon';
import { InputNumber } from '@/components/input-number';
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
  onCleanupStorage,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  canChooseDirectory: boolean;
  choosingDirectory: boolean;
  saving: boolean;
  onChooseDirectory: () => void;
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
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-settings:files-section.files-file-receiving')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('pages-settings:files-section.file-receiving-save-location')}
      </h2>
      <div className="mt-4">
        <FormRow
          title={t('pages-settings:files-section.files-received-at-once')}
          description={t(
            'pages-settings:files-section.maximum-number-of-files-downloaded-at-a-time-files-over-the-limi',
          )}
        >
          <InputNumber
            label={t('pages-settings:files-section.files-received-at-once')}
            value={draft.max_concurrent_incoming}
            min={0}
            max={32}
            onChange={(value) => setDraft((current) => ({ ...current, max_concurrent_incoming: value }))}
          />
        </FormRow>
        <div className="mt-4">
          <FormRow
            title={t('pages-settings:files-section.max-file-size-mib')}
            description={t('pages-settings:files-section.max-file-size-description')}
          >
            <InputNumber
              label={t('pages-settings:files-section.max-file-size-mib')}
              value={draft.max_file_bytes_mib}
              min={0}
              max={102400}
              onChange={(value) => setDraft((current) => ({ ...current, max_file_bytes_mib: value }))}
            />
          </FormRow>
        </div>
        <div className="mt-4">
          <FormRow
            title={t('pages-settings:files-section.files-sent-at-once')}
            description={t(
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
        </div>
        <div className="mt-4">
          <FormRow
            title={t('pages-settings:files-section.upload-policy')}
            description={t('pages-settings:files-section.upload-policy-description')}
          >
            <button
              type="button"
              className={buttonSecondary}
              aria-label={t('pages-settings:files-section.upload-policy')}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  upload_policy: current.upload_policy === 'eager' ? 'lazy' : 'eager',
                }))
              }
            >
              {t(`pages-settings:files-section.upload-policy-${draft.upload_policy}`)}
            </button>
          </FormRow>
        </div>
        <div className="mt-4">
          <FormRow
            title={t('pages-settings:files-section.auto-accept-files')}
            description={t('pages-settings:files-section.auto-accept-files-description')}
          >
            <button
              type="button"
              className={buttonSecondary}
              aria-label={t('pages-settings:files-section.auto-accept-files')}
              aria-pressed={draft.auto_accept}
              onClick={() => setDraft((current) => ({ ...current, auto_accept: !current.auto_accept }))}
            >
              {t(
                draft.auto_accept
                  ? 'pages-settings:files-section.auto-accept-files-on'
                  : 'pages-settings:files-section.auto-accept-files-off',
              )}
            </button>
          </FormRow>
        </div>
        <div className="mt-4">
          <FormRow
            title={t('pages-settings:files-section.outgoing-file-retry-count')}
            description={t(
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
        </div>
      </div>
      <div className="mt-4 border-b border-line/60 pb-5">
        <label htmlFor="download-dir" className="text-body font-medium text-ink-soft">
          {t('pages-settings:files-section.save-received-files-to')}
        </label>
        <p className="mt-1 max-w-[620px] text-caption leading-relaxed text-muted">
          {t('pages-settings:files-section.uses-the-system-downloads-folder-by-default-already-received-fil')}
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            id="download-dir"
            type="text"
            aria-label={t('pages-settings:files-section.save-received-files-to')}
            value={draft.download_dir}
            onChange={(event) => setDraft((current) => ({ ...current, download_dir: event.target.value }))}
            className={cn(inputClass, 'min-w-0 flex-1 font-mono text-caption')}
            spellCheck={false}
            autoComplete="off"
          />
          {canChooseDirectory && (
            <button
              type="button"
              className={buttonSecondary}
              disabled={choosingDirectory || saving}
              onClick={onChooseDirectory}
            >
              <Icon
                name={choosingDirectory ? 'spinner' : 'folder'}
                size={14}
                className={choosingDirectory ? 'animate-spin' : ''}
              />
              {choosingDirectory
                ? t('pages-settings:files-section.choosing')
                : t('pages-settings:files-section.choose-folder')}
            </button>
          )}
        </div>
        {draft.download_dir !== settings.default_download_dir && (
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1.5 text-caption font-medium text-muted transition hover:text-vermilion-dark"
            onClick={() =>
              setDraft((current) => ({
                ...current,
                download_dir: settings.default_download_dir,
              }))
            }
          >
            <Icon name="refresh" size={12} />
            {t('pages-settings:files-section.restore-default-location')}
          </button>
        )}
      </div>
      <div className="mt-4 border-t border-line/60 pt-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-body font-semibold text-ink-soft">
              {t('pages-settings:files-section.storage-management')}
            </h3>
            <p className="mt-1 max-w-[620px] text-caption leading-relaxed text-muted">
              {t('pages-settings:files-section.storage-management-description')}
            </p>
          </div>
          {onCleanupStorage && (
            <button
              type="button"
              className={buttonSecondary}
              disabled={cleaning || saving}
              onClick={() => void cleanup()}
            >
              <Icon name={cleaning ? 'spinner' : 'trash'} size={14} className={cleaning ? 'animate-spin' : ''} />
              {t('pages-settings:files-section.clean-now')}
            </button>
          )}
        </div>
        <div className="mt-3 grid gap-3 rounded-[14px] border border-line bg-paper-deep/40 p-4 sm:grid-cols-3">
          <div>
            <p className="text-caption text-muted">{t('pages-settings:files-section.spool-usage')}</p>
            <p className="mt-1 text-body font-semibold tabular-nums text-ink">
              {formatBytes(spool.usedBytes)} / {formatBytes(spool.maxBytes)}
            </p>
            {spool.overLimit && (
              <p className="mt-1 text-caption text-danger">{t('pages-settings:files-section.spool-over-limit')}</p>
            )}
          </div>
          <div>
            <p className="text-caption text-muted">{t('pages-settings:files-section.spool-reclaimable')}</p>
            <p className="mt-1 text-body font-semibold tabular-nums text-ink">{formatBytes(spool.reclaimableBytes)}</p>
          </div>
          <div>
            <p className="text-caption text-muted">{t('pages-settings:files-section.spool-last-cleanup')}</p>
            <p className="mt-1 text-body font-semibold tabular-nums text-ink">
              {spool.lastCleanupMs > 0
                ? new Date(spool.lastCleanupMs).toLocaleString()
                : t('pages-settings:files-section.never-cleaned')}
            </p>
          </div>
        </div>
        <FormRow
          title={t('pages-settings:files-section.spool-limit')}
          description={t('pages-settings:files-section.spool-limit-description')}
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
          description={t('pages-settings:files-section.spool-ttl-description')}
        >
          <InputNumber
            label={t('pages-settings:files-section.spool-ttl')}
            value={draft.spool_ttl_hours}
            min={1}
            max={720}
            onChange={(value) => setDraft((current) => ({ ...current, spool_ttl_hours: value }))}
          />
        </FormRow>
        {cleanupError && (
          <p role="alert" className="mt-2 text-caption text-danger">
            {cleanupError}
          </p>
        )}
      </div>
      <p className="mt-4 flex items-start gap-2 text-caption leading-relaxed text-faint">
        <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
        <span>
          {t('pages-settings:files-section.file-contents-are-always-transferred-end-to-end-encrypted-this-l')}
        </span>
      </p>
    </section>
  );
}
