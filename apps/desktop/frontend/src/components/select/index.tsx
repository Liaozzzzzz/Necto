import { useId } from "react";
import {
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from "@headlessui/react";
import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";

import "@/i18n";
import { useTranslation } from "react-i18next";

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
}

interface SelectProps<T extends string | number> {
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  label: string;
  hideLabel?: boolean;
  align?: "left" | "right";
  className?: string;
  buttonClassName?: string;
  disabled?: boolean;
}

/**
 * Tailwind-styled, accessible Listbox used for every Necto dropdown. It avoids
 * the operating system's tiny native select popup and keeps keyboard support.
 */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
  hideLabel = true,
  align = "left",
  className,
  buttonClassName,
  disabled = false,
}: SelectProps<T>) {
  const { t } = useTranslation();
  const labelId = useId();
  const selected = options.find((option) => option.value === value) ?? options[0];

  return (
    <div className={cn("relative", className)}>
      <span id={labelId} className={hideLabel ? "sr-only" : "mb-1.5 block text-caption font-medium text-muted"}>
        {label}
      </span>
      <Listbox value={value} onChange={onChange} disabled={disabled}>
        <ListboxButton
          aria-label={label}
          aria-labelledby={labelId}
          className={cn(
            "group flex h-9 w-full items-center justify-between gap-3 rounded-[10px] border border-line bg-paper-raised px-3 text-left text-body font-medium text-ink-soft outline-none transition",
            "hover:border-line-strong hover:bg-paper focus-visible:border-vermilion/60 focus-visible:ring-2 focus-visible:ring-vermilion/10",
            "data-[open]:border-vermilion/60 data-[open]:ring-2 data-[open]:ring-vermilion/10",
            "disabled:cursor-not-allowed disabled:opacity-45",
            buttonClassName,
          )}
        >
          <span className="min-w-0 truncate">{selected?.label ?? t("components:select.select")}</span>
          <span className="grid size-5 shrink-0 place-items-center rounded-md bg-paper-deep/70 text-muted transition-[background-color,color,transform] duration-200 ease-out group-data-[open]:rotate-180 group-data-[open]:bg-vermilion-soft group-data-[open]:text-vermilion-dark">
            <Icon name="chevronDown" size={13} />
          </span>
        </ListboxButton>
        <ListboxOptions
          transition
          className={cn(
            "absolute top-[calc(100%+7px)] z-[120] max-h-[300px] min-w-full overflow-y-auto rounded-[12px] border border-line bg-paper-raised p-1.5 text-body shadow-float outline-none",
            "origin-top transition duration-150 ease-out data-[closed]:scale-95 data-[closed]:opacity-0",
            align === "right" ? "right-0 left-auto" : "left-0",
          )}
        >
          {options.map((option) => (
            <ListboxOption
              key={String(option.value)}
              value={option.value}
              className={({ focus, selected: isSelected }) =>
                cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left leading-snug outline-none transition",
                  focus ? "bg-paper-deep/80" : "bg-transparent",
                  isSelected ? "text-ink" : "text-ink-soft",
                )
              }
            >
              {({ selected: isSelected }) => (
                <>
                  <span
                    className={cn(
                      "grid size-4 shrink-0 place-items-center rounded-full border transition",
                      isSelected
                        ? "border-vermilion bg-vermilion text-white"
                        : "border-line-strong bg-transparent text-transparent",
                    )}
                  >
                    <Icon name="check" size={10} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{option.label}</span>
                    {option.hint && (
                      <span className="mt-0.5 block truncate text-caption font-normal text-faint">{option.hint}</span>
                    )}
                  </span>
                </>
              )}
            </ListboxOption>
          ))}
        </ListboxOptions>
      </Listbox>
    </div>
  );
}
