import type { Dispatch, SetStateAction } from 'react';
import { cn } from '@/lib/cn';
import type { DesktopSettings } from '@/lib/types';
import { eyebrow, panel } from '@/lib/ui';
import { Icon } from '@/components/icon';
import { InputNumber } from '@/components/input-number';
import { Select } from '@/components/select';
import { FormRow } from '@/pages/settings/components/form-row';
import { Switch } from '@/components/switch';
import { POLL_OPTIONS, type SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 剪贴板监听：开关、检查间隔、补同步策略。 */
export function ClipboardSection({
  draft,
  setDraft,
  settings,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
}) {
  const { t } = useTranslation();
  const pollOptions = POLL_OPTIONS.includes(settings.poll_interval_ms)
    ? POLL_OPTIONS
    : [...POLL_OPTIONS, settings.poll_interval_ms].sort((a, b) => a - b);
  return (
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-settings:clipboard-section.listen-watching')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('pages-settings:clipboard-section.clipboard-watching')}
      </h2>
      <div className="mt-4">
        <FormRow
          title={t('pages-settings:clipboard-section.watch-system-clipboard-automatically')}
          description={t(
            'pages-settings:clipboard-section.when-on-newly-copied-text-is-added-to-this-devices-history-autom',
          )}
        >
          <Switch
            label={t('pages-settings:clipboard-section.watch-system-clipboard-automatically')}
            checked={draft.clipboard_enabled}
            onChange={(value) => setDraft((current) => ({ ...current, clipboard_enabled: value }))}
          />
        </FormRow>
        <FormRow
          title={t('common:check-interval')}
          description={t(
            'pages-settings:clipboard-section.how-often-necto-checks-for-clipboard-changes-shorter-intervals-r',
          )}
        >
          <Select
            label={t('pages-settings:clipboard-section.clipboard-check-interval')}
            value={draft.poll_interval_ms}
            options={pollOptions.map((value) => ({ value, label: t('common:ms', { 0: value }) }))}
            onChange={(value) => setDraft((current) => ({ ...current, poll_interval_ms: value }))}
            className="w-[150px]"
          />
        </FormRow>
        <FormRow
          title={t('pages-settings:clipboard-section.catch-up-sync-only-auto-applies-recent-clipboard-content')}
          description={t(
            'pages-settings:clipboard-section.when-a-device-reconnects-and-catches-up-clipboard-content-older',
          )}
        >
          <div className="flex items-center gap-2">
            <InputNumber
              label={t('pages-settings:clipboard-section.auto-apply-clipboard-from-the-last-minutes')}
              value={draft.auto_apply_max_age_minutes}
              min={0}
              max={10080}
              onChange={(value) => setDraft((current) => ({ ...current, auto_apply_max_age_minutes: value }))}
            />
            <span className="text-caption text-muted">{t('pages-settings:clipboard-section.min')}</span>
          </div>
        </FormRow>
        <FormRow
          title={t('pages-settings:clipboard-section.catch-up-on-missed-content-after-reconnecting')}
          description={t(
            'pages-settings:clipboard-section.when-on-server-or-lan-reconnect-receives-clipboard-content-and-f',
          )}
        >
          <Switch
            label={t('pages-settings:clipboard-section.catch-up-on-missed-content-after-reconnecting')}
            checked={draft.catch_up_enabled}
            onChange={(value) => setDraft((current) => ({ ...current, catch_up_enabled: value }))}
          />
        </FormRow>
      </div>
      <p className="mt-4 flex items-start gap-2 rounded-[12px] bg-pine-100/60 px-3.5 py-3 text-caption leading-relaxed text-pine-700">
        <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
        <span>{t('pages-settings:clipboard-section.pausing-watching-note')}</span>
      </p>
    </section>
  );
}
