import type { DesktopSettings } from '@/lib/types';
import { Card } from '@/components/card';
import { FormRow } from '@/pages/settings/components/form-row';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 本机数据位置：配置文件与数据目录（只读）。 */
export function DataLocationSection({ settings }: { settings: DesktopSettings }) {
  const { t } = useTranslation();
  const valueClass = 'max-w-[420px] break-all text-right font-mono text-caption leading-relaxed text-ink';
  return (
    <Card
      eyebrow={t('pages-settings:data-location-section.files-local-files')}
      title={t('pages-settings:data-location-section.this-devices-data-location')}
    >
      <FormRow
        title={t('pages-settings:data-location-section.config-file')}
        hint={t(
          'pages-settings:data-location-section.after-editing-the-config-file-manually-restart-necto-saving-this',
        )}
      >
        <span className={valueClass}>{settings.config_path}</span>
      </FormRow>
      <FormRow title={t('pages-settings:data-location-section.data-directory')}>
        <span className={valueClass}>{settings.data_dir}</span>
      </FormRow>
    </Card>
  );
}
