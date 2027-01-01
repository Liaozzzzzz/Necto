import type { Dispatch, SetStateAction } from 'react';
import { Card } from '@/components/card';
import { InputNumber } from '@/components/input-number';
import { FormRow } from '@/pages/settings/components/form-row';
import type { SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/** 保留策略：未置顶剪贴板内容的保留天数与数量上限。 */
export function RetentionSection({
  draft,
  setDraft,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
}) {
  const { t } = useTranslation();
  const hint = t('pages-settings:retention-section.retention-hint');
  return (
    <Card
      eyebrow={t('pages-settings:retention-section.retention-policy-eyebrow')}
      title={t('pages-settings:retention-section.retention-policy')}
    >
      <FormRow title={t('pages-settings:retention-section.keep-unpinned-content-for-up-to')} hint={hint}>
        <div className="flex items-center gap-2">
          <InputNumber
            label={t('pages-settings:retention-section.keep-unpinned-content-for-up-to')}
            value={draft.retain_days}
            min={0}
            max={3650}
            onChange={(value) => setDraft((current) => ({ ...current, retain_days: value }))}
          />
          <span className="text-caption text-muted">{t('pages-settings:retention-section.days')}</span>
        </div>
      </FormRow>
      <FormRow title={t('pages-settings:retention-section.max-unpinned-items')} hint={hint}>
        <div className="flex items-center gap-2">
          <InputNumber
            label={t('pages-settings:retention-section.max-unpinned-items')}
            value={draft.retain_items}
            min={0}
            max={50000}
            onChange={(value) => setDraft((current) => ({ ...current, retain_items: value }))}
          />
          <span className="text-caption text-muted">{t('common:unit-entries')}</span>
        </div>
      </FormRow>
    </Card>
  );
}
