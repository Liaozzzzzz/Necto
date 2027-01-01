/**
 * i18next setup for the desktop shell.
 *
 * Messages use semantic ids with i18next namespaces (for example
 * `common:cancel` or `pages-settings:appearance-section.theme`). Both
 * catalogues are bundled as i18next resources, with single-brace interpolation
 * matching the message syntax. Missing entries fall back to the other
 * language, then to the key. Catalogue entries use the standard i18next
 * `_one` / `_other` suffixes for plural rules.
 */
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { enResources } from "@/i18n/messages.en";
import { zhResources } from "@/i18n/messages.zh";

export type Locale = "zh-CN" | "en-US";

export interface LocaleOption {
  id: Locale;
  /** Endonym shown in the language picker. */
  label: string;
}

export const LOCALES: ReadonlyArray<LocaleOption> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en-US", label: "English" },
];

export const DEFAULT_LOCALE: Locale = "zh-CN";

export type MessageParams =
  | Readonly<Record<string, string | number>>
  | ReadonlyArray<string | number>;

export const i18n = i18next;

void i18n.use(initReactI18next).init({
  resources: {
    "zh-CN": zhResources,
    "en-US": enResources,
  },
  lng: DEFAULT_LOCALE,
  defaultNS: "common",
  ns: Object.keys(enResources),
  fallbackLng: ["zh-CN", "en-US"],
  fallbackNS: false,
  supportedLngs: ["zh-CN", "en-US"],
  // Namespaces use the standard `namespace:key` form. Keys inside a namespace
  // are flat and may contain dots, so the key separator stays disabled.
  keySeparator: false,
  nsSeparator: ":",
  interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
  initAsync: false,
  returnNull: false,
  // `version-suffix` and other intentional fragments translate to an empty
  // string in English; i18next v27 would otherwise fall back to Chinese.
  returnEmptyString: true,
  react: { useSuspense: false },
});

export function isLocale(value: unknown): value is Locale {
  return value === "zh-CN" || value === "en-US";
}

function messageOptions(params?: MessageParams): Record<string, string | number> {
  if (!params) return {};
  if (Array.isArray(params)) {
    const options: Record<string, string | number> = {};
    params.forEach((value, index) => {
      options[String(index)] = value;
    });
    return options;
  }
  return { ...(params as Record<string, string | number>) };
}

/** Set the language used by `t()` and by react-i18next hooks. */
export function setActiveLocale(locale: Locale): void {
  void i18n.changeLanguage(locale);
}

export function getActiveLocale(): Locale {
  return isLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE;
}

export function translate(locale: Locale, source: string, params?: MessageParams): string {
  return i18n.t(source, { lng: locale, ...messageOptions(params) }) as string;
}

/** Translate using the active i18next language. */
export function t(source: string, params?: MessageParams): string {
  return i18n.t(source, messageOptions(params)) as string;
}

/** Exposed for tests and catalog checks. */
export function hasEnglishMessage(source: string): boolean {
  const separator = source.indexOf(":");
  const namespace = separator >= 0 ? source.slice(0, separator) : "common";
  const key = separator >= 0 ? source.slice(separator + 1) : source;
  return Object.prototype.hasOwnProperty.call(enResources[namespace] ?? {}, key);
}
