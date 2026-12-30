/**
 * Shared desktop surface + control recipes ("First Light" / 晨光).
 * Airy bento cards (20–24px corners) with soft shadows; controls are pills.
 */
export const panel =
  "rounded-[24px] border border-line bg-paper-raised shadow-card";

export const buttonPrimary =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-pine-900 px-4 text-[12.5px] font-semibold text-paper transition hover:bg-pine-800 active:bg-pine-950 disabled:pointer-events-none disabled:opacity-40";

export const buttonVermilion =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-vermilion px-4 text-[12.5px] font-semibold text-white transition hover:bg-vermilion-dark active:bg-vermilion-dark disabled:pointer-events-none disabled:opacity-40";

export const buttonSecondary =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-line bg-paper-raised px-3.5 text-[12px] font-medium text-ink-soft transition hover:border-line-strong hover:bg-paper hover:text-ink disabled:pointer-events-none disabled:opacity-40";

export const buttonGhost =
  "inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium text-muted transition hover:bg-paper-deep hover:text-ink disabled:pointer-events-none disabled:opacity-40";

export const inputClass =
  "w-full rounded-[14px] border border-line bg-paper-raised px-3.5 py-2 text-[13px] text-ink outline-none transition placeholder:text-faint focus:border-vermilion/60 focus:ring-2 focus:ring-vermilion/12 disabled:opacity-50";

export const eyebrow =
  "text-[10.5px] font-semibold uppercase tracking-[0.16em] text-faint";
