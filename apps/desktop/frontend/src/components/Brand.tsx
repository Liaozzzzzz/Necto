
import "../i18n";
import { useTranslation } from "react-i18next";
interface BrandProps {
  size?: number;
  /** Hide the wordmark so the rail can collapse to icons only. */
  compact?: boolean;
}

/**
 * Brand lockup: an accent tile with two linked rings (结绳) next to the
 * wordmark, on the white rail.
 */
export function Brand({ size = 36, compact = false }: BrandProps) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2.5 text-ink">
      <svg
        className="shrink-0"
        viewBox="0 0 64 64"
        width={size}
        height={size}
        role="img"
        aria-label={t("components:brand.necto-knot")}
      >
        <rect width="64" height="64" rx="18" fill="var(--n-vermilion)" />
        <ellipse cx="24" cy="32" rx="11" ry="11" fill="none" stroke="#ffffff" strokeWidth="4.5" />
        <ellipse cx="40" cy="32" rx="11" ry="11" fill="none" stroke="#ffffff" strokeWidth="4.5" />
        <circle cx="32" cy="32" r="2.4" fill="#ffffff" />
      </svg>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-heading font-semibold tracking-[-0.035em]">Necto</span>
          <span className="mt-1.5 text-caption font-semibold tracking-[0.36em] text-faint">
            {t("components:brand.knot")}
          </span>
        </span>
      )}
    </span>
  );
}
