import AsyncStorage from '@react-native-async-storage/async-storage';
import {isThemeName, type ThemeName} from '@/constants/theme';
import {DEFAULT_LOCALE, isLocale, type Locale} from '@/i18n';

/**
 * Device-local appearance preferences. They are not synced to other devices
 * and never enter the encrypted clipboard/settings data.
 */
export interface AppPreferences {
  theme: ThemeName;
  locale: Locale;
}

export const DEFAULT_PREFERENCES: AppPreferences = {
  theme: 'pine',
  locale: DEFAULT_LOCALE,
};

export const PREFERENCES_KEY = 'necto.appearance.mobile';

export function normalizePreferences(value: unknown): AppPreferences {
  const parsed = (value ?? {}) as Partial<AppPreferences>;
  return {
    theme: isThemeName(parsed.theme)
      ? parsed.theme
      : DEFAULT_PREFERENCES.theme,
    locale: isLocale(parsed.locale)
      ? parsed.locale
      : DEFAULT_PREFERENCES.locale,
  };
}

export async function loadAppPreferences(): Promise<AppPreferences> {
  try {
    const raw = await AsyncStorage.getItem(PREFERENCES_KEY);
    return raw ? normalizePreferences(JSON.parse(raw)) : DEFAULT_PREFERENCES;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export async function saveAppPreferences(
  preferences: AppPreferences,
): Promise<void> {
  await AsyncStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
}
