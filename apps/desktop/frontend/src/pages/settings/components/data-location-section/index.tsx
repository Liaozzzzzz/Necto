import { cn } from '@/lib/cn';
import type { DesktopSettings } from '@/lib/types';
import { eyebrow, panel } from '@/lib/ui';

import '@/i18n';
import { useTranslation } from 'react-i18next';

function ReadonlyPath({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-line/60 py-3 first:pt-0 last:border-b-0 last:pb-0">
      <dt className="text-caption text-faint">{label}</dt>
      <dd className="mt-1 break-all font-mono text-caption leading-relaxed text-ink">{value}</dd>
    </div>
  );
}

/** 本机数据位置：配置文件、数据目录与服务器地址（只读）。 */
export function DataLocationSection({ settings }: { settings: DesktopSettings }) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-settings:data-location-section.files-local-files')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('pages-settings:data-location-section.this-devices-data-location')}
      </h2>
      <dl className="mt-4">
        <ReadonlyPath label={t('pages-settings:data-location-section.config-file')} value={settings.config_path} />
        <ReadonlyPath label={t('pages-settings:data-location-section.data-directory')} value={settings.data_dir} />
        <ReadonlyPath
          label={t('common:server-address')}
          value={
            settings.hub_url ||
            (settings.hub_enabled
              ? t('pages-settings:data-location-section.not-configured-direct-lan-only')
              : t('pages-settings:data-location-section.disabled'))
          }
        />
      </dl>
      <p className="mt-4 text-caption leading-relaxed text-faint">
        {t('pages-settings:data-location-section.after-editing-the-config-file-manually-restart-necto-saving-this')}
      </p>
    </section>
  );
}
