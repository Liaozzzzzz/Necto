/* eslint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the palette keeps focus in its search input and handles arrow/Enter navigation on the listbox. */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '@/components/icon';
import '@/i18n';
import { useTranslation } from 'react-i18next';

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: IconName;
  /** Extra search terms (e.g. the English label or page id) not shown in the list. */
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

/**
 * Global ⌘K / Ctrl+K palette: filter pages, actions and appearance commands,
 * then run one with Enter or a click. Owns its keyboard loop, scroll lock is
 * the parent Modal's job elsewhere so this overlay just sits on top.
 */
export function CommandPalette({ open, commands, onClose }: CommandPaletteProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<Element | null>(null);
  const listId = useId();

  // Reset the query and focus the input each time the palette opens; restore
  // focus to whatever was focused before when it closes.
  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement;
    setQuery('');
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      const previous = restoreRef.current as HTMLElement | null;
      if (previous && typeof previous.focus === 'function') previous.focus();
    };
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    const tokens = needle.split(/\s+/).filter(Boolean);
    return commands.filter((command) => {
      const haystack =
        `${command.label} ${command.hint ?? ''} ${command.keywords ?? ''} ${command.group}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [commands, query]);

  const groups = useMemo(() => {
    const result: Array<{ label: string; items: Array<{ command: PaletteCommand; index: number }> }> = [];
    filtered.forEach((command, index) => {
      const last = result[result.length - 1];
      if (last && last.label === command.group) last.items.push({ command, index });
      else result.push({ label: command.group, items: [{ command, index }] });
    });
    return result;
  }, [filtered]);

  // Keep the keyboard-selected row visible inside the scrolling list.
  useEffect(() => {
    if (!open) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open, query]);

  if (!open) return null;

  function runCommand(command: PaletteCommand | undefined) {
    if (!command) return;
    onClose();
    command.run();
  }

  return (
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center bg-pine-950/35 px-6 pt-[11vh] backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t('command-palette:title')}
        className="w-full max-w-[580px] animate-fade-up overflow-hidden rounded-[24px] border border-line bg-paper-raised shadow-float"
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            // Only the search field is tabbable; keep focus there.
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
      >
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <Icon name="search" size={17} className="shrink-0 text-faint" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={filtered.length > 0 ? listId : undefined}
            aria-activedescendant={filtered.length > 0 ? `${listId}-opt-${active}` : undefined}
            aria-label={t('command-palette:placeholder')}
            placeholder={t('command-palette:placeholder')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (filtered.length > 0) setActive((current) => (current + 1) % filtered.length);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (filtered.length > 0) setActive((current) => (current - 1 + filtered.length) % filtered.length);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                runCommand(filtered[active]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-faint"
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common:close')}
            title={t('common:close')}
            onClick={onClose}
            className="grid size-7 shrink-0 place-items-center rounded-full text-faint transition hover:bg-paper hover:text-ink"
          >
            <Icon name="close" size={13} />
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-body font-medium text-ink-soft">{t('command-palette:no-results')}</p>
            <p className="mt-1 text-caption text-faint">{t('command-palette:no-results-hint')}</p>
          </div>
        ) : (
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={t('command-palette:title')}
            className="max-h-[380px] overflow-y-auto p-2"
          >
            {groups.map((group) => (
              <div key={group.label} className="pb-1 last:pb-0">
                <p className="px-3 pb-1 pt-2 text-caption font-semibold uppercase tracking-[0.16em] text-faint">
                  {group.label}
                </p>
                {group.items.map(({ command, index }) => {
                  const selected = index === active;
                  return (
                    <div
                      key={command.id}
                      id={`${listId}-opt-${index}`}
                      data-index={index}
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => runCommand(command)}
                      className={`flex cursor-pointer items-center gap-3 rounded-[14px] px-3 py-2.5 transition-colors ${
                        selected ? 'bg-vermilion-soft text-vermilion-dark' : 'text-ink-soft'
                      }`}
                    >
                      <span
                        className={`grid size-8 shrink-0 place-items-center rounded-full ${
                          selected ? 'bg-paper-raised text-vermilion' : 'bg-paper text-faint'
                        }`}
                      >
                        <Icon name={command.icon} size={15} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">{command.label}</span>
                        {command.hint && (
                          <span className="mt-0.5 block truncate text-caption text-muted">{command.hint}</span>
                        )}
                      </span>
                      {selected && <Icon name="arrowRight" size={13} className="shrink-0" />}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-line bg-paper px-5 py-2.5 text-caption text-faint">
          <span>{t('command-palette:footer-hint')}</span>
          <kbd className="rounded-md border border-line bg-paper-raised px-1.5 py-0.5 font-mono text-caption leading-none">
            Esc
          </kbd>
        </div>
      </section>
    </div>
  );
}
