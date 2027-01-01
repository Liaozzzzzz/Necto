import type { Dispatch, SetStateAction } from 'react';
import type { DesktopSettings, DesktopStatus } from '@/lib/types';
import { platformLabel } from '@/lib/format';
import { Card } from '@/components/card';
import { Input } from '@/components/input';
import { Switch } from '@/components/switch';
import { FormRow } from '@/pages/settings/components/form-row';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 关于本机：设备名称、系统、设备 ID、App 版本与启动设置。 */
export function ProfileSection({
  draft,
  setDraft,
  settings,
  status,
  trayAvailable,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  status?: DesktopStatus;
  trayAvailable: boolean;
}) {
  const { t } = useTranslation();
  const valueClass = 'max-w-[420px] break-all text-right text-body font-semibold text-ink';
  return (
    <Card
      eyebrow={t('pages-settings:profile-section.profile-this-device')}
      title={t('pages-settings:profile-section.this-device-about')}
    >
      <div>
        <FormRow title={t('pages-settings:profile-section.device-name')}>
          <Input
            type="text"
            aria-label={t('pages-settings:profile-section.device-name')}
            value={draft.device_name}
            maxLength={120}
            onChange={(event) => setDraft((current) => ({ ...current, device_name: event.target.value }))}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('pages-settings:profile-section.e-g-study-pc')}
            className="w-[320px] max-w-full"
          />
        </FormRow>
        <FormRow title={t('pages-settings:profile-section.device-system')}>
          <span className={valueClass}>{status ? platformLabel(status.platform) : '—'}</span>
        </FormRow>
        <FormRow title={t('common:device-id')}>
          <span className={`${valueClass} font-mono text-caption`}>{status?.device_id || '—'}</span>
        </FormRow>
        <FormRow title={t('pages-settings:profile-section.app-version')}>
          <span className={`${valueClass} tabular-nums`}>{status?.version ? `v${status.version}` : '—'}</span>
        </FormRow>
        <FormRow
          title={t('pages-settings:system-section.launch-at-login')}
          description={
            settings.autostart_supported
              ? undefined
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
      {!trayAvailable && (
        <p className="mt-3 rounded-xl border border-gold/20 bg-gold-soft/60 px-3 py-2.5 text-caption leading-relaxed text-ink-soft">
          {t('pages-settings:system-section.the-system-tray-isnt-available-in-this-environment-closing-the-m')}
        </p>
      )}
    </Card>
  );
}
