import { cn } from "../lib/cn";

export type Tone = "success" | "neutral" | "warning" | "danger" | "accent" | "info";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vermilion/40 focus-visible:ring-offset-2 focus-visible:ring-offset-paper";

const buttonBase = cn(
  "inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-transparent",
  "px-4 py-2 text-[13px] font-semibold leading-none transition duration-150",
  "disabled:cursor-not-allowed disabled:opacity-50 enabled:hover:-translate-y-px",
  focusRing,
);

export const buttonPrimary = cn(
  buttonBase,
  "bg-pine-900 text-paper-raised shadow-lg shadow-pine-900/15 enabled:hover:bg-pine-800",
);
export const buttonQuiet = cn(
  buttonBase,
  "border-line text-ink-soft enabled:hover:border-line-strong enabled:hover:bg-paper",
);
export const buttonLight = cn(
  buttonBase,
  "bg-paper text-pine-900 shadow-lg shadow-black/10 enabled:hover:bg-[#fffdf9]",
);
export const buttonWide = "min-h-[50px] w-full rounded-[13px] px-5 py-3 text-sm";
export const buttonSmall = "min-h-[34px] px-3 py-1.5 text-xs";

export const iconButton = cn(
  "inline-grid size-[38px] shrink-0 place-items-center rounded-full border border-line bg-paper-raised text-ink-soft",
  "transition hover:border-line-strong hover:bg-paper hover:text-ink disabled:opacity-55",
  focusRing,
);

export const panel = "rounded-[20px] border border-line bg-paper-raised p-5 shadow-card sm:p-6 xl:p-7";
export const panelHeading =
  "mb-5 flex items-start justify-between gap-4";
export const eyebrow =
  "mb-2.5 font-mono text-[11px] font-semibold uppercase leading-[1.4] tracking-[0.15em] text-muted";
export const eyebrowLight = cn(eyebrow, "text-[#d7b998]");

export const textLink =
  "inline-flex items-center gap-1.5 py-1 text-xs font-semibold text-pine-700 transition hover:text-vermilion-dark " +
  focusRing;

export const fieldLabel = "text-xs font-semibold tracking-[0.01em] text-ink-soft";
export const inputShell =
  "flex items-center rounded-xl border border-line bg-[#fffdf8] transition focus-within:border-pine-700 focus-within:ring-4 focus-within:ring-pine-700/10";
export const inputBase = "h-[50px] w-full bg-transparent px-4 text-ink outline-none placeholder:text-faint";

export const badgeBase =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-[3px] text-[10px] font-semibold leading-[1.7]";
export const badgeTones: Record<Tone, string> = {
  success: "bg-moss-soft text-[#376149]",
  neutral: "bg-paper-deep text-muted",
  warning: "bg-gold-soft text-[#79591e]",
  danger: "bg-danger-soft text-danger",
  accent: "bg-vermilion-soft text-vermilion-dark",
  info: "bg-info-soft text-info",
};

export function badgeClass(tone: Tone = "neutral"): string {
  return cn(badgeBase, badgeTones[tone]);
}

export const cardMutedNote = "text-xs leading-[1.75] text-muted";
