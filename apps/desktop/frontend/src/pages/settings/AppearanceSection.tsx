import { cn } from "../../lib/cn";
import { eyebrow, panel } from "../../lib/ui";
import { Icon } from "../../components/Icon";
import { LOCALES } from "../../i18n";
import { THEMES, usePreferences, type ThemeName } from "../../preferences";
import type { Locale } from "../../i18n";
import { useTranslation } from "react-i18next";

const THEME_TAGLINES: Record<ThemeName, string> = {
  pine: "pages-settings:appearance-section.classic-paper",
  blue: "pages-settings:appearance-section.calm-mist-blue",
  teal: "pages-settings:appearance-section.clear-teal",
  violet: "pages-settings:appearance-section.short-violet",
  cocoa: "pages-settings:appearance-section.short-cocoa",
  yuzu: "pages-settings:appearance-section.short-yuzu",
};

/**
 * A miniature bento: the theme's canvas, an accent tile and three pastel
 * tiles. Reads at a glance without relying on the theme name.
 */
function ThemeSwatch({ theme }: { theme: (typeof THEMES)[number] }) {
  const { paper, accent, tints } = theme.preview;
  return (
    <span
      aria-hidden="true"
      className="relative h-[46px] w-[62px] shrink-0 overflow-hidden rounded-[10px] border border-line"
      style={{ backgroundColor: paper }}
    >
      <span
        className="absolute left-[6px] top-[6px] h-[15px] w-[17px] rounded-[5px]"
        style={{ backgroundColor: accent }}
      />
      <span
        className="absolute left-[26px] top-[6px] h-[15px] w-[30px] rounded-[5px]"
        style={{ backgroundColor: tints[0] }}
      />
      <span
        className="absolute left-[6px] top-[24px] h-[15px] w-[22px] rounded-[5px]"
        style={{ backgroundColor: tints[1] }}
      />
      <span
        className="absolute left-[31px] top-[24px] h-[15px] w-[25px] rounded-[5px]"
        style={{ backgroundColor: tints[2] }}
      />
    </span>
  );
}

/**
 * Device-local appearance and language controls. Changes apply immediately and
 * are stored in localStorage rather than the synced Go settings.
 */
export function AppearanceSection() {
  const { t } = useTranslation();
  const { preferences, setTheme, setLocale } = usePreferences();
  const selectedTheme = THEMES.find((item) => item.id === preferences.theme) ?? THEMES[0];

  return (
    <section className={cn(panel, "p-5")} aria-labelledby="appearance-heading">
      <p className={eyebrow}>{t("pages-settings:appearance-section.appearance-language-theme-language")}</p>
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="appearance-heading"
          className="font-display text-[21px] font-semibold tracking-[-0.03em] text-ink"
        >
          {t("pages-settings:appearance-section.appearance-language")}
        </h2>
        <p className="text-[11.5px] text-muted">{t("pages-settings:appearance-section.saved-on-this-device-only-changes-take-effect-immediately")}</p>
      </div>

      <div className="mt-5 flex flex-col gap-6">
        <div>
          <div className="flex items-center gap-2">
            <Icon name="palette" size={15} className="text-vermilion-dark" />
            <h3 className="text-[12.5px] font-semibold text-ink-soft">{t("pages-settings:appearance-section.theme")}</h3>
          </div>
          <div
            role="radiogroup"
            aria-label={t("pages-settings:appearance-section.theme")}
            className="mt-2.5 grid gap-2 sm:grid-cols-3"
          >
            {THEMES.map((theme) => {
              const selected = preferences.theme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={t(theme.label)}
                  title={t(theme.description)}
                  onClick={() => setTheme(theme.id as ThemeName)}
                  className={cn(
                    "group relative flex items-center gap-2.5 rounded-[16px] border p-2 text-left transition",
                    selected
                      ? "border-vermilion/60 bg-vermilion-soft/55 shadow-card"
                      : "border-line bg-paper-raised hover:border-line-strong hover:bg-paper",
                  )}
                >
                  <ThemeSwatch theme={theme} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] font-semibold text-ink">{t(theme.label)}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted">
                      {t(THEME_TAGLINES[theme.id])}
                    </span>
                  </span>
                  {selected && (
                    <span className="absolute right-2 top-2 grid size-4 place-items-center rounded-full bg-vermilion text-white">
                      <Icon name="check" size={9} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{t(selectedTheme.description)}</p>
        </div>

        <div>
          <div className="flex items-center gap-2">
            <Icon name="globe" size={15} className="text-vermilion-dark" />
            <h3 className="text-[12.5px] font-semibold text-ink-soft">{t("pages-settings:appearance-section.display-language")}</h3>
          </div>
          <div
            role="radiogroup"
            aria-label={t("pages-settings:appearance-section.display-language")}
            className="mt-2.5 grid gap-2 sm:grid-cols-3"
          >
            {LOCALES.map((locale) => {
              const selected = preferences.locale === locale.id;
              return (
                <button
                  key={locale.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={locale.label}
                  onClick={() => setLocale(locale.id as Locale)}
                  className={cn(
                    "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[10px] border px-3 py-2.5 text-left text-[12.5px] font-semibold transition",
                    selected
                      ? "border-vermilion/60 bg-vermilion-soft/55 text-ink"
                      : "border-line bg-paper-raised text-ink-soft hover:border-line-strong hover:bg-paper",
                  )}
                >
                  <span className="truncate">{locale.label}</span>
                  {selected && <Icon name="check" size={12} className="shrink-0 text-vermilion-dark" />}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
            {t("pages-settings:appearance-section.the-interface-messages-and-time-format-switch-together-device-na")}
          </p>
        </div>
      </div>
    </section>
  );
}
