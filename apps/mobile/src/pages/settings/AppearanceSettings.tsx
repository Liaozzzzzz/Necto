import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { C, PALETTES, THEME_OPTIONS, type ThemeName } from '@/constants/theme';
import { LOCALES, type Locale } from '@/i18n';
import { useAppPreferences } from '@/preferences';
import { Icon, Card } from '@/components';
import { ui } from '@/styles/common.styles';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import styles from './AppearanceSettings.styles';
import { useTranslation } from 'react-i18next';

function ThemeChoice({ theme }: { theme: (typeof THEME_OPTIONS)[number] }) {
  const { t } = useTranslation();
  const { preferences, setTheme } = useAppPreferences();
  const selected = preferences.theme === theme.id;
  const palette = PALETTES[theme.id as ThemeName];

  return (
    <Pressable
      testID={`appearance-theme-${theme.id}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={t(theme.label)}
      accessibilityHint={t(theme.description)}
      onPress={() => setTheme(theme.id)}
      style={({ pressed }) => [styles.choice, selected && styles.choiceActive, pressed && styles.choicePressed]}
    >
      <View
        style={[styles.swatch, { backgroundColor: palette.bg }]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <View style={[styles.swatchAccent, { backgroundColor: palette.accent }]} />
        <View style={[styles.swatchTint, { backgroundColor: palette.accentSoft }]} />
        <View style={[styles.swatchWarm, { backgroundColor: palette.goldSoft }]} />
      </View>
      <View style={styles.choiceCopy}>
        <Text style={styles.choiceTitle}>{t(theme.label)}</Text>
        <Text style={styles.choiceDescription} numberOfLines={2}>
          {t(theme.description)}
        </Text>
      </View>
      {selected ? (
        <View style={styles.check}>
          <Icon name="check" size={12} color={C.white} strokeWidth={2.4} />
        </View>
      ) : null}
    </Pressable>
  );
}

function LanguageChoice({ locale }: { locale: (typeof LOCALES)[number] }) {
  const { preferences, setLocale } = useAppPreferences();
  const selected = preferences.locale === locale.id;

  return (
    <Pressable
      testID={`appearance-language-${locale.id}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={locale.label}
      onPress={() => setLocale(locale.id as Locale)}
      style={({ pressed }) => [styles.languageChoice, selected && styles.choiceActive, pressed && styles.choicePressed]}
    >
      <Text style={styles.languageText}>{locale.label}</Text>
      {selected ? (
        <View style={styles.check}>
          <Icon name="check" size={12} color={C.white} strokeWidth={2.4} />
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * Device-local appearance and language preferences. Changes apply instantly
 * and are persisted in AsyncStorage; they are not synced between devices.
 */
export function AppearanceSection({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const { preferences } = useAppPreferences();
  const themeLabel = t(THEME_OPTIONS.find((theme) => theme.id === preferences.theme)?.label ?? 'common:pine');
  const localeLabel =
    LOCALES.find((locale) => locale.id === preferences.locale)?.label ?? t('common:simplified-chinese');

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:appearance-settings.settings-appearance-language')}
      title={t('common:appearance-language')}
      description={t(
        'pages-settings:appearance-settings.theme-and-language-are-saved-only-on-this-device-and-take-effect',
      )}
      onBack={onBack}
    >
      <Card>
        <View style={styles.block}>
          <View style={styles.blockHeader}>
            <Text style={styles.blockTitle}>{t('pages-settings:appearance-settings.theme')}</Text>
          </View>
          <Text style={styles.blockCopy}>
            {t('pages-settings:appearance-settings.choose-a-color-scheme-buttons-cards-status-colors-and-charts-swi')}
          </Text>
          <View accessibilityRole="radiogroup" accessibilityLabel={t('pages-settings:appearance-settings.theme')}>
            {THEME_OPTIONS.map((theme) => (
              <ThemeChoice key={theme.id} theme={theme} />
            ))}
          </View>
        </View>

        <View style={styles.block}>
          <View style={styles.blockHeader}>
            <Text style={styles.blockTitle}>{t('pages-settings:appearance-settings.display-language')}</Text>
          </View>
          <Text style={styles.blockCopy}>
            {t('pages-settings:appearance-settings.after-switching-interface-text-prompts-and-time-format-all-chang')}
          </Text>
          <View
            style={styles.languageRow}
            accessibilityRole="radiogroup"
            accessibilityLabel={t('pages-settings:appearance-settings.display-language')}
          >
            {LOCALES.map((locale) => (
              <LanguageChoice key={locale.id} locale={locale} />
            ))}
          </View>
        </View>

        <Text style={ui.footnote}>
          {t('pages-settings:appearance-settings.current-appearance-current-language-these-preferences-arent-sync', {
            theme: themeLabel,
            locale: localeLabel,
          })}
        </Text>
      </Card>
    </SettingsSectionShell>
  );
}

export default AppearanceSection;
