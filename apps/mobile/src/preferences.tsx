import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import {setActiveTheme, type ThemeName} from '@/constants/theme';
import {setActiveLocale, type Locale} from '@/i18n';
import {
  DEFAULT_PREFERENCES,
  loadAppPreferences,
  normalizePreferences,
  saveAppPreferences,
  type AppPreferences,
} from '@/services/preferences';

interface PreferencesContextValue {
  preferences: AppPreferences;
  hydrated: boolean;
  setTheme: (theme: ThemeName) => void;
  setLocale: (locale: Locale) => void;
}

const fallbackContext: PreferencesContextValue = {
  preferences: DEFAULT_PREFERENCES,
  hydrated: true,
  setTheme: () => undefined,
  setLocale: () => undefined,
};

const AppPreferencesContext =
  createContext<PreferencesContextValue>(fallbackContext);

export function AppPreferencesProvider({
  children,
  initial,
}: PropsWithChildren<{initial?: AppPreferences}>) {
  const [preferences, setPreferences] = useState<AppPreferences>(
    () => initial ?? DEFAULT_PREFERENCES,
  );
  const [hydrated, setHydrated] = useState(Boolean(initial));

  useEffect(() => {
    if (initial) {
      return;
    }
    let cancelled = false;
    void loadAppPreferences()
      .then(stored => {
        if (cancelled) {
          return;
        }
        setPreferences(normalizePreferences(stored));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setHydrated(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initial]);

  // Theme and language read through module-level helpers (theme styles,
  // runtime/utils i18n calls). Sync them after commit so i18next's
  // `languageChanged` event never updates subscribers while React is still
  // rendering this provider.
  setActiveTheme(preferences.theme);
  useLayoutEffect(() => {
    setActiveLocale(preferences.locale);
  }, [preferences.locale]);

  useEffect(() => {
    if (!hydrated) {
      return;
    }
    void saveAppPreferences(preferences).catch(() => undefined);
  }, [preferences, hydrated]);

  const setTheme = useCallback((theme: ThemeName) => {
    setPreferences(current =>
      current.theme === theme ? current : {...current, theme},
    );
  }, []);
  const setLocale = useCallback((locale: Locale) => {
    setPreferences(current =>
      current.locale === locale ? current : {...current, locale},
    );
  }, []);

  const value = useMemo(
    () => ({preferences, hydrated, setTheme, setLocale}),
    [preferences, hydrated, setTheme, setLocale],
  );

  return (
    <AppPreferencesContext.Provider value={value}>
      {children}
    </AppPreferencesContext.Provider>
  );
}

export function useAppPreferences(): PreferencesContextValue {
  return useContext(AppPreferencesContext);
}
