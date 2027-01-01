import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/card';
import { Checkbox } from '@/components/checkbox';
import { Icon } from '@/components/icon';
import { Select, type SelectOption } from '@/components/select';
import type { HistoryPanelProps } from '@/lib/content';
import { cn } from '@/lib/cn';
import { shortDeviceId } from '@/lib/format';
import { TASK_CATEGORY_LABEL_KEYS, type TaskCategory } from '@/lib/tasks';
import { buttonGhost, inputClass } from '@/lib/ui';

export type ChipKey = 'all' | TaskCategory;

const CHIPS: Array<{ key: ChipKey; label: string }> = [
  { key: 'all', label: 'pages-content-page:chip-all' },
  { key: 'text', label: TASK_CATEGORY_LABEL_KEYS.text },
  { key: 'link', label: TASK_CATEGORY_LABEL_KEYS.link },
  { key: 'html', label: TASK_CATEGORY_LABEL_KEYS.html },
  { key: 'rtf', label: TASK_CATEGORY_LABEL_KEYS.rtf },
  { key: 'image', label: TASK_CATEGORY_LABEL_KEYS.image },
  { key: 'file', label: TASK_CATEGORY_LABEL_KEYS.file },
  { key: 'color', label: TASK_CATEGORY_LABEL_KEYS.color },
];

interface ContentFiltersProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  history: HistoryPanelProps;
  chip: ChipKey;
  onChipChange: (chip: ChipKey) => void;
  counts: { total: number; counts: Record<TaskCategory, number> };
  filtering: boolean;
  onClearFilters: () => void;
  isEmpty: boolean;
  onClearUnpinned: () => void;
}

/** Search, source/time/sensitive filters and the shared content-category chips. */
export function ContentFilters({
  search,
  onSearchChange,
  searchRef,
  history,
  chip,
  onChipChange,
  counts,
  filtering,
  onClearFilters,
  isEmpty,
  onClearUnpinned,
}: ContentFiltersProps) {
  const { t: tr } = useTranslation();
  const countFor = (key: ChipKey) => (key === 'all' ? counts.total : counts.counts[key]);
  const visibleChips = CHIPS.filter((item) => item.key === 'all' || item.key === chip || countFor(item.key) > 0);
  const originOptions: Array<SelectOption<string>> = [
    { value: '', label: tr('pages-history-page:all-source-devices') },
    ...(history.originOptions ?? []).map((origin) => {
      const name = history.originLabels?.[origin];
      const local = origin === history.localDeviceId;
      return {
        value: origin,
        label: name || (local ? tr('common:this-device') : shortDeviceId(origin)),
        hint: name ? `${local ? tr('pages-history-page:this-device-2') : ''}${shortDeviceId(origin)}` : undefined,
      };
    }),
  ];

  return (
    <Card className="mb-3" bodyClassName="p-3.5" aria-label={tr('pages-content-page:filters')}>
      {/* One row at every desktop width: search takes what is left and the
          filter controls shrink (labels truncate) instead of wrapping. */}
      <div className="flex flex-nowrap items-center gap-2.5">
        <label className="relative min-w-[140px] flex-[1_1_200px] max-w-[430px]">
          <span className="sr-only">{tr('pages-content-page:search-content')}</span>
          <Icon
            name="search"
            size={16}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint"
          />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={tr('pages-content-page:search-clipboard-text-and-file-names')}
            className={cn(
              inputClass,
              'h-9 py-0 pl-9 pr-10 text-body [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none',
            )}
            aria-label={tr('pages-content-page:search-content')}
          />
          {search ? (
            <button
              type="button"
              aria-label={tr('common:clear-search')}
              title={tr('common:clear-search')}
              onClick={() => onSearchChange('')}
              className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-faint transition hover:bg-paper-deep hover:text-ink"
            >
              <Icon name="close" size={12} />
            </button>
          ) : (
            <kbd
              aria-hidden="true"
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-paper px-1.5 py-0.5 font-mono text-caption leading-none text-faint"
            >
              /
            </kbd>
          )}
        </label>
        <div className="flex min-w-0 flex-auto flex-nowrap items-center gap-2.5">
          {history.onTimeFilterChange && (
            <Select
              label={tr('pages-history-page:filter-by-time')}
              value={history.timeFilter ?? 'all'}
              options={[
                { value: 'all', label: tr('common:all-time') },
                { value: 'today', label: tr('common:today') },
                { value: '7d', label: tr('common:last-7-days') },
                { value: '30d', label: tr('common:last-30-days') },
              ]}
              onChange={history.onTimeFilterChange}
              className="min-w-0 flex-[0_1_128px]"
            />
          )}
          {history.onOriginFilterChange && (history.originOptions?.length ?? 0) > 0 && (
            <Select
              label={tr('pages-history-page:filter-by-source-device')}
              value={history.originFilter ?? ''}
              options={originOptions}
              onChange={history.onOriginFilterChange}
              className="min-w-0 flex-[0_1_196px]"
            />
          )}
          {history.onExcludeSensitiveChange && (
            <Checkbox
              className="shrink-0 whitespace-nowrap rounded-xl border border-line bg-paper-raised px-3 py-2 hover:border-line-strong"
              checked={Boolean(history.excludeSensitive)}
              onChange={(event) => history.onExcludeSensitiveChange?.(event.target.checked)}
            >
              {tr('pages-history-page:exclude-sensitive-entries')}
            </Checkbox>
          )}
        </div>
      </div>

      <div
        className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-3"
        role="group"
        aria-label={tr('pages-content-page:category')}
      >
        {visibleChips.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onChipChange(item.key)}
            aria-current={chip === item.key ? 'true' : undefined}
            className={cn(
              'rounded-full border px-3 py-1.5 text-caption font-medium transition',
              chip === item.key
                ? 'border-vermilion/45 bg-vermilion-soft text-vermilion-dark'
                : 'border-line bg-paper text-muted hover:text-ink',
            )}
          >
            {tr(item.label)} {countFor(item.key)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={history.pinnedOnly}
          onClick={() => history.onPinnedOnlyChange(!history.pinnedOnly)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-caption font-medium transition',
            history.pinnedOnly
              ? 'border-gold/50 bg-gold-soft text-ink'
              : 'border-line bg-paper text-muted hover:text-ink',
          )}
        >
          <Icon
            name={history.pinnedOnly ? 'pinFilled' : 'pin'}
            size={12}
            className={history.pinnedOnly ? 'text-gold' : ''}
          />
          {tr('pages-history-page:pinned-only')}
        </button>
        <button
          type="button"
          className={cn(buttonGhost, 'ml-1', !filtering && 'invisible')}
          onClick={onClearFilters}
          aria-hidden={!filtering}
          tabIndex={filtering ? undefined : -1}
        >
          <Icon name="close" size={12} />
          {tr('common:clear-filters')}
        </button>
        <button
          type="button"
          className={cn(buttonGhost, 'ml-auto text-danger hover:bg-danger-soft hover:text-danger')}
          disabled={isEmpty && !filtering}
          onClick={onClearUnpinned}
        >
          <Icon name="trash" size={13} />
          {tr('pages-history-page:clear-unpinned')}
        </button>
      </div>
    </Card>
  );
}
