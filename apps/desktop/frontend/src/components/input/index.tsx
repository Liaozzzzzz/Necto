import {
  forwardRef,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";

export type InputSize = "sm" | "md" | "lg";
export type InputStatus = "error" | "warning";

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  size?: InputSize;
  status?: InputStatus;
  prefix?: ReactNode;
  suffix?: ReactNode;
  /** Shows Ant-style clear button while the value is non-empty. */
  allowClear?: boolean;
  onClear?: () => void;
  clearLabel?: string;
}

const HEIGHT: Record<InputSize, string> = {
  sm: "h-8",
  md: "h-9",
  lg: "h-11",
};

const STATUS: Record<InputStatus, string> = {
  error:
    "border-danger/50 focus-within:border-danger/70 focus-within:ring-danger/15",
  warning:
    "border-gold/45 focus-within:border-gold/70 focus-within:ring-gold/15",
};

/**
 * Ant-style input field with prefix/suffix slots, clear button and status.
 * Focus ring transition matches the other controls; the wrapper owns the
 * border so addons never jump when focus moves to the clear button.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    size = "md",
    status,
    prefix,
    suffix,
    allowClear = false,
    onClear,
    clearLabel = "清除",
    className,
    disabled,
    readOnly,
    value,
    ...rest
  },
  ref,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hasValue = value !== undefined && value !== null && String(value).length > 0;
  const showClear = allowClear && hasValue && !disabled && !readOnly;

  function assignRef(node: HTMLInputElement | null) {
    inputRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }

  function clear() {
    if (onClear) {
      onClear();
    } else {
      const node = inputRef.current;
      if (!node) return;
      node.value = "";
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }
    inputRef.current?.focus();
  }

  return (
    <span
      className={cn(
        "group/input flex w-full items-center gap-2 rounded-[14px] border border-line bg-paper-raised px-3 text-body text-ink transition-[border-color,box-shadow,background-color] duration-150 ease-out focus-within:border-vermilion/60 focus-within:ring-2 focus-within:ring-vermilion/12",
        HEIGHT[size],
        status && STATUS[status],
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      {prefix ? (
        <span className="pointer-events-none shrink-0 text-faint">{prefix}</span>
      ) : null}
      <input
        ref={assignRef}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={status === "error" || undefined}
        className="h-full min-w-0 flex-1 bg-transparent p-0 text-body text-ink outline-none placeholder:text-faint disabled:cursor-not-allowed"
        {...rest}
      />
      {showClear ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={clearLabel}
          title={clearLabel}
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
          className="grid size-5 shrink-0 place-items-center rounded-full text-faint transition-colors duration-150 hover:bg-paper-deep hover:text-ink active:scale-90"
        >
          <Icon name="close" size={12} />
        </button>
      ) : null}
      {suffix ? (
        <span className="pointer-events-none shrink-0 text-faint">{suffix}</span>
      ) : null}
    </span>
  );
});
