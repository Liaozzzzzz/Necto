import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  size?: "sm" | "md";
  loading?: boolean;
}

const TRACK = {
  sm: { track: "h-5 w-8", knob: "size-4", on: "translate-x-[15px]", off: "translate-x-[2px]" },
  md: { track: "h-6 w-11", knob: "size-[18px]", on: "translate-x-[21px]", off: "translate-x-[3px]" },
} as const;

/**
 * Ant-style switch: 200ms knob travel and track colour transition, an
 * explicit focus ring, and a spinner state while a change is being saved.
 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  size = "md",
  loading = false,
}: SwitchProps) {
  const geometry = TRACK[size];
  const blocked = disabled || loading;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={loading || undefined}
      disabled={blocked}
      onClick={() => onChange(!checked)}
      className={cn(
        "group/switch relative inline-flex shrink-0 items-center rounded-full border outline-none transition-[background-color,border-color,box-shadow] duration-200 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-vermilion/30 focus-visible:ring-offset-2 focus-visible:ring-offset-paper-raised disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transform-none",
        geometry.track,
        checked
          ? "border-vermilion bg-vermilion"
          : "border-line-strong bg-paper-deep",
      )}
    >
      <span
        className={cn(
          "inline-flex items-center justify-center rounded-full bg-paper-raised shadow-[0_1px_3px_rgba(15,17,19,0.28)] transition-transform duration-200 ease-[cubic-bezier(0.22,0.61,0.36,1)] motion-reduce:transition-none",
          geometry.knob,
          checked ? geometry.on : geometry.off,
          loading && "opacity-80",
        )}
      >
        {loading ? <Icon name="spinner" size={size === "sm" ? 10 : 12} className="animate-spin text-muted" /> : null}
      </span>
    </button>
  );
}
