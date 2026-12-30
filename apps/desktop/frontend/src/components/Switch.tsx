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
          ? "border-vermilion bg-vermilion"
          : "border-line-strong bg-paper-deep",
      )}
    >
      <span
        className={cn(
          "inline-block size-[18px] rounded-full bg-paper-raised shadow-[0_1px_3px_rgba(15,17,19,0.28)] transition-transform duration-200",
          checked ? "translate-x-[21px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}
