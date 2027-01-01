import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";
import { DEFAULT_LOCALE, isLocale, setActiveLocale, type Locale } from "@/i18n";

/**
 * Desktop appearance + language preferences. These are device-local UI
 * choices, so they live in localStorage instead of the synced Go settings.
 */
export type ThemeName = "pine" | "blue" | "teal" | "violet" | "cocoa" | "yuzu";

/**
 * Stored ids stay stable for existing localStorage; labels describe the six
 * "First Light" palettes: 晨光 / 晴空 / 薄荷 / 紫藤 / 可可 / 柚子.
 */

export interface ThemeOption {
  id: ThemeName;
  /** Chinese source label, translated with t() at render time. */
  label: string;
  description: string;
  /** Small preview colours for the bento theme swatch. */
  preview: { paper: string; accent: string; tints: [string, string, string] };
  /** Browser chrome colour, matching the theme's canvas. */
  chrome: string;
}

export const THEMES: ReadonlyArray<ThemeOption> = [
  {
    id: "pine",
    label: "preferences:pine",
    description: "preferences:warm-paper-tones-and-a-pine-accent-nectos-classic-look",
    preview: {
      paper: "#f7f4ee",
      accent: "#b84a2c",
      tints: ["#f9e8df", "#fff2d2", "#e0f4e8"],
    },
    chrome: "#f7f4ee",
  },
  {
    id: "blue",
    label: "preferences:blue",
    description: "preferences:calm-mist-blue-paper-and-a-navy-sidebar-made-for-long-work-sessi",
    preview: {
      paper: "#f2f6fb",
      accent: "#3b72a4",
      tints: ["#e4edf7", "#fdf1d6", "#e0f2ea"],
    },
    chrome: "#f2f6fb",
  },
  {
    id: "teal",
    label: "preferences:teal",
    description: "preferences:crisp-teal-paper-and-a-deep-teal-accent-keep-information-clear-a",
    preview: {
      paper: "#f2f7f3",
      accent: "#0e8a80",
      tints: ["#dff3ef", "#fbf0d4", "#e0f1e6"],
    },
    chrome: "#f2f7f3",
  },
  {
    id: "violet",
    label: "preferences:violet",
    description: "preferences:violet-description",
    preview: {
      paper: "#f6f3fb",
      accent: "#6d55c0",
      tints: ["#eee9fb", "#fff2d2", "#e0f4e8"],
    },
    chrome: "#f6f3fb",
  },
  {
    id: "cocoa",
    label: "preferences:cocoa",
    description: "preferences:cocoa-description",
    preview: {
      paper: "#f8f2e9",
      accent: "#855537",
      tints: ["#f3e6dc", "#fbf0d4", "#e0f1e6"],
    },
    chrome: "#f8f2e9",
  },
  {
    id: "yuzu",
    label: "preferences:yuzu",
    description: "preferences:yuzu-description",
    preview: {
      paper: "#f8f5e8",
      accent: "#71651b",
      tints: ["#f1edd3", "#f6e9c9", "#e0f1e6"],
    },
    chrome: "#f8f5e8",
  },
];

export interface AppPreferences {
  theme: ThemeName;
  locale: Locale;
}

export const DEFAULT_PREFERENCES: AppPreferences = {
  theme: "pine",
  locale: DEFAULT_LOCALE,
};

const STORAGE_KEY = "necto.appearance";

function isTheme(value: unknown): value is ThemeName {
  return (
    value === "pine" ||
    value === "blue" ||
    value === "teal" ||
    value === "violet" ||
    value === "cocoa" ||
    value === "yuzu"
  );
}

/** Read preferences defensively: private WebViews may deny localStorage. */
export function loadPreferences(): AppPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<AppPreferences> | null;
    return {
      theme: isTheme(parsed?.theme) ? parsed.theme : DEFAULT_PREFERENCES.theme,
      locale: isLocale(parsed?.locale) ? parsed.locale : DEFAULT_PREFERENCES.locale,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

/** Apply theme + language to the document root and browser chrome. */
export function applyPreferences(preferences: AppPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = preferences.theme;
  root.lang = preferences.locale;
  const theme = THEMES.find((item) => item.id === preferences.theme) ?? THEMES[0];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme.chrome);
}

interface PreferencesContextValue {
  preferences: AppPreferences;
  setTheme: (theme: ThemeName) => void;
  setLocale: (locale: Locale) => void;
}

const fallbackContext: PreferencesContextValue = {
  preferences: DEFAULT_PREFERENCES,
  setTheme: () => undefined,
  setLocale: () => undefined,
};

const PreferencesContext = createContext<PreferencesContextValue>(fallbackContext);

export function AppPreferencesProvider({
  children,
  initial,
}: PropsWithChildren<{ initial?: AppPreferences }>) {
  const [preferences, setPreferences] = useState<AppPreferences>(
    () => initial ?? loadPreferences(),
  );

  // Sync i18next after commit; calling changeLanguage during render emits
  // `languageChanged`, and the react-i18next subscribers would setState while
  // this provider is still rendering.
  useLayoutEffect(() => {
    setActiveLocale(preferences.locale);
  }, [preferences.locale]);

  useEffect(() => {
    applyPreferences(preferences);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // A private WebView may refuse localStorage; the choice still applies
      // for the current session.
    }
  }, [preferences]);

  const setTheme = useCallback((theme: ThemeName) => {
    setPreferences((current) => (current.theme === theme ? current : { ...current, theme }));
  }, []);
  const setLocale = useCallback((locale: Locale) => {
    setPreferences((current) => (current.locale === locale ? current : { ...current, locale }));
  }, []);

  const value = useMemo(
    () => ({ preferences, setTheme, setLocale }),
    [preferences, setTheme, setLocale],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
