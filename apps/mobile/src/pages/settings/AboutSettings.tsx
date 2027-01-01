import React from 'react';
import { Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { ui } from '@/styles/common.styles';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import styles from './AboutSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function AboutSection({ snapshot, onBack }: { snapshot: RuntimeSnapshot; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:about-settings.settings-about')}
      title={t('common:about-necto')}
      description={t('pages-settings:about-settings.local-first-end-to-end-encrypted-sync-your-clipboard-files-and-n')}
      onBack={onBack}
      card
    >
      <Text style={ui.eyebrow}>{t('pages-settings:about-settings.about-about')}</Text>
      <Text style={ui.sectionTitle}>{t('pages-settings:about-settings.necto-mobile')}</Text>
      <Text style={ui.body}>
        {t('pages-settings:about-settings.tie-your-devices-into-a-knot-data-on')} {snapshot.deviceName}{' '}
        {t('pages-settings:about-settings.is-encrypted-in-transit-only-between-this-device-and-paired-devi')}
      </Text>
      <View style={styles.aboutFooter}>
        <Text style={styles.aboutBrand}>Necto</Text>
        <Text style={styles.aboutTagline}>{t('pages-settings:about-settings.tie-your-devices-into-a-knot')}</Text>
      </View>
    </SettingsSectionShell>
  );
}

export default AboutSection;
