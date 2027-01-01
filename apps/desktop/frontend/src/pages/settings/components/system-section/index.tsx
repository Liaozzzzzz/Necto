import type { Dispatch, SetStateAction } from 'react';
import { cn } from '@/lib/cn';
import type { DesktopSettings } from '@/lib/types';
import { eyebrow, panel } from '@/lib/ui';
import { FormRow } from '@/pages/settings/components/form-row';
import { Switch } from '@/components/switch';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 启动与后台：登录自启与托盘行为说明。 */
export function SystemSection({
  draft,
  setDraft,
  settings,
  trayAvailable,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  trayAvailable: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-settings:system-section.system-system-integration')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('pages-settings:system-section.startup-background')}
      </h2>
      <div className="mt-4">
        <FormRow
          title={t('pages-settings:system-section.launch-at-login')}
          description={
            settings.autostart_supported
              ? t('pages-settings:system-section.at-login-necto-starts-automatically-and-stays-in-the-system-tray')
              : t('pages-settings:system-section.this-platform-doesnt-support-setting-launch-at-login-in-the-app')
          }
        >
          <Switch
            label={t('pages-settings:system-section.launch-at-login')}
            checked={draft.autostart_enabled}
            disabled={!settings.autostart_supported}
            onChange={(value) => setDraft((current) => ({ ...current, autostart_enabled: value }))}
          />
        </FormRow>
      </div>
      {trayAvailable && (
        <p className="mt-2 text-caption leading-relaxed text-faint">
          {t('pages-settings:system-section.when-you-close-the-main-window-necto-stays-in-the-tray-and-keeps')}
        </p>
      )}
      {!trayAvailable && (
        <p className="mt-2 rounded-xl border border-gold/20 bg-gold-soft/60 px-3 py-2.5 text-caption leading-relaxed text-ink-soft">
          {t('pages-settings:system-section.the-system-tray-isnt-available-in-this-environment-closing-the-m')}
        </p>
      )}
    </section>
  );
}
