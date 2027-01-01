import type { Dispatch, SetStateAction } from 'react';
import { cn } from '@/lib/cn';
import { eyebrow, panel } from '@/lib/ui';
import { Input } from '@/components/input';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 这台设备：显示名称。 */
export function ProfileSection({
  draft,
  setDraft,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
}) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-settings:profile-section.profile-this-device')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('common:this-device-2')}
      </h2>
      <label className="mt-5 block">
        <span className="mb-1.5 block text-caption font-medium text-muted">
          {t('pages-settings:profile-section.device-name')}
        </span>
        <Input
          type="text"
          aria-label={t('pages-settings:profile-section.device-name')}
          value={draft.device_name}
          maxLength={120}
          onChange={(event) => setDraft((current) => ({ ...current, device_name: event.target.value }))}
          autoComplete="off"
          spellCheck={false}
          placeholder={t('pages-settings:profile-section.e-g-study-pc')}
        />
        <span className="mt-1.5 block text-caption text-faint">
          {t('pages-settings:profile-section.used-only-as-a-display-name-not-for-identity-or-security')}
        </span>
      </label>
    </section>
  );
}
