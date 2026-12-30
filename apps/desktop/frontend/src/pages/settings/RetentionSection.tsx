import { cn } from "../../lib/cn";
import type { DesktopSettings } from "../../lib/types";
import { eyebrow, panel } from "../../lib/ui";

import "../../i18n";
import { useTranslation } from "react-i18next";

/** 保留策略展示（只读，可在配置文件中调整）。 */
export function RetentionSection({ settings }: { settings: DesktopSettings }) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, "p-6")} data-testid="retention-card">
      <p className={eyebrow}>{t("pages-settings:retention-section.retention-policy-eyebrow")}</p>
      <h2 className="mt-1.5 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">
        {t("pages-settings:retention-section.retention-policy")}
      </h2>
      <dl className="mt-4 divide-y divide-line/60">
        <div className="flex items-center justify-between gap-3 py-3 first:pt-0">
          <dt className="text-muted">{t("pages-settings:retention-section.keep-unpinned-content-for-up-to")}</dt>
          <dd className="shrink-0 text-[13px] font-semibold tabular-nums text-ink">
            {settings.retain_days} {t("pages-settings:retention-section.days")}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
          <dt className="text-muted">{t("pages-settings:retention-section.max-unpinned-items")}</dt>
          <dd className="shrink-0 text-[13px] font-semibold tabular-nums text-ink">
            {settings.retain_items} {t("common:unit-entries")}
          </dd>
        </div>
      </dl>
      <p className="mt-4 text-[11px] leading-relaxed text-faint">
        {t("pages-settings:retention-section.adjustable-in-the-config-file-pinned-entries-arent-removed-autom")}</p>
    </section>
  );
}
