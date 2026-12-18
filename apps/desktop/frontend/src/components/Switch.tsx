import { cn } from "../lib/cn";

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}

export function Switch({ checked, onChange, disabled = false, label }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 disabled:opacity-35",
        checked
          ? "border-pine-700 bg-pine-700"
          : "border-line-strong bg-paper-deep",
      )}
    >
      <span
        className={cn(
          "inline-block size-[18px] rounded-full bg-paper-raised shadow-[0_1px_4px_rgba(23,37,31,0.25)] transition-transform duration-200",
          checked ? "translate-x-[21px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}
