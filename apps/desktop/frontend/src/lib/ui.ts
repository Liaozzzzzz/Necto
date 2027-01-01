import { buttonClassName } from "@/components/button/styles";

/**
 * Shared desktop surface + control recipes ("First Light" / 晨光).
 * Airy bento cards (20–24px corners) with soft shadows; controls are pills.
 */
export const panel =
  "rounded-[24px] border border-line bg-paper-raised shadow-card";

export const buttonPrimary = buttonClassName({ variant: "primary" });

export const buttonVermilion =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-vermilion px-4 text-body font-semibold text-white transition hover:bg-vermilion-dark active:bg-vermilion-dark disabled:pointer-events-none disabled:opacity-40";

export const buttonSecondary = buttonClassName({ variant: "default" });

export const buttonGhost = buttonClassName({ variant: "text", size: "sm" });

export const inputClass =
  "w-full rounded-[14px] border border-line bg-paper-raised px-3.5 py-2 text-body text-ink outline-none transition placeholder:text-faint focus:border-vermilion/60 focus:ring-2 focus:ring-vermilion/12 disabled:opacity-50";

export const eyebrow =
  "text-caption font-semibold uppercase tracking-[0.16em] text-faint";
