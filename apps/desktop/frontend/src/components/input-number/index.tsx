import { useEffect, useState, type KeyboardEvent } from 'react';
import { Input } from '@headlessui/react';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/icon';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface NumberInputProps {
  value: number;
  onChange: (value: number) => void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
}

function clamp(value: number, min?: number, max?: number) {
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;
  return value;
}

function parseInteger(text: string): number | null {
  if (!/^-?\d+$/.test(text.trim())) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Integer number input with accessible stepper buttons, keyboard support and
 * min/max clamping. Built on the Headless UI Input used by the rest of the
 * settings controls so focus and invalid states match the component library.
 */
export function InputNumber({
  value,
  onChange,
  label,
  min,
  max,
  step = 1,
  disabled = false,
  className,
}: NumberInputProps) {
  const { t } = useTranslation();
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setText(String(value));
    setInvalid(false);
  }, [value]);

  function inRange(candidate: number) {
    return (min === undefined || candidate >= min) && (max === undefined || candidate <= max);
  }

  function apply(next: number) {
    const bounded = clamp(next, min, max);
    setText(String(bounded));
    setInvalid(false);
    if (bounded !== value) onChange(bounded);
  }

  function handleChange(next: string) {
    setText(next);
    const parsed = parseInteger(next);
    if (parsed === null) {
      setInvalid(next.trim() !== '');
      return;
    }
    if (!inRange(parsed)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) onChange(parsed);
  }

  function stepBy(delta: number) {
    const parsed = parseInteger(text);
    const base = clamp(parsed ?? value, min, max);
    apply(base + delta * step);
  }

  function commit() {
    const parsed = parseInteger(text);
    if (parsed === null) {
      setText(String(value));
      setInvalid(false);
      return;
    }
    apply(parsed);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      stepBy(1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      stepBy(-1);
      return;
    }
    if (event.key === 'Home' && min !== undefined) {
      event.preventDefault();
      apply(min);
      return;
    }
    if (event.key === 'End' && max !== undefined) {
      event.preventDefault();
      apply(max);
      return;
    }
    if (event.key === 'Enter') commit();
  }

  const atMin = min !== undefined && value <= min;
  const atMax = max !== undefined && value >= max;

  return (
    <div
      className={cn(
        'inline-flex h-10 items-stretch overflow-hidden rounded-xl border border-line-strong bg-paper-raised shadow-[0_1px_2px_rgb(23_37_31/3%)] transition',
        'focus-within:border-vermilion/60 focus-within:ring-2 focus-within:ring-vermilion/10',
        invalid && 'border-danger/55 focus-within:border-danger/70 focus-within:ring-danger/10',
        disabled && 'opacity-45',
        className,
      )}
    >
      <button
        type="button"
        aria-label={t('components:number-input.decrease', { 0: label })}
        disabled={disabled || atMin}
        onClick={() => stepBy(-1)}
        className="grid w-8 shrink-0 place-items-center text-muted transition hover:bg-paper-deep/70 hover:text-ink disabled:pointer-events-none disabled:opacity-30"
      >
        <Icon name="minus" size={13} />
      </button>
      <Input
        type="number"
        inputMode="numeric"
        aria-label={label}
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        invalid={invalid}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        className={cn(
          'h-full w-14 min-w-0 border-x border-line/70 bg-transparent p-0 text-center text-body font-medium tabular-nums text-ink outline-none',
          '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
        )}
      />
      <button
        type="button"
        aria-label={t('components:number-input.increase', { 0: label })}
        disabled={disabled || atMax}
        onClick={() => stepBy(1)}
        className="grid w-8 shrink-0 place-items-center text-muted transition hover:bg-paper-deep/70 hover:text-ink disabled:pointer-events-none disabled:opacity-30"
      >
        <Icon name="plus" size={13} />
      </button>
    </div>
  );
}
