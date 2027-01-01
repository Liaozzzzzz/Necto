import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  children?: ReactNode;
  indeterminate?: boolean;
}

/**
 * Ant-style checkbox: a real native input keeps keyboard/form semantics;
 * the drawn box adds the 150ms check-scale animation and focus ring.
 */
export function Checkbox({
  children,
  indeterminate = false,
  checked,
  disabled,
  className,
  ...rest
}: CheckboxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const active = Boolean(checked) || indeterminate;
  return (
    <label
      className={cn(
        "group/checkbox inline-flex cursor-pointer select-none items-start gap-2 text-body leading-[22px] text-muted",
        disabled && "pointer-events-none cursor-not-allowed opacity-50",
        className,
      )}
    >
      <input
        ref={inputRef}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        className="peer sr-only"
        {...rest}
      />
      <span
        aria-hidden="true"
        className={cn(
          "mt-px grid size-4 shrink-0 place-items-center rounded-[4px] border transition-[background-color,border-color,box-shadow] duration-150 ease-out",
          active
            ? "border-vermilion bg-vermilion text-white"
            : "border-line-strong bg-paper-raised text-transparent group-hover/checkbox:border-vermilion/60",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-vermilion/30 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-paper",
        )}
      >
        <Icon
          name={indeterminate ? "minus" : "check"}
          size={11}
          className={cn(
            "transition-transform duration-150 ease-out",
            active ? "scale-100" : "scale-50",
          )}
        />
      </span>
      {children ? <span className="min-w-0">{children}</span> : null}
    </label>
  );
}
