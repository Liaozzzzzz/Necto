import type { ReactNode } from 'react';
import { formatBytes, formatPauseRemaining, formatRelativeTime, formatShortDate } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopDayCount, DesktopSettings, DesktopStatus, HistoryEvent, PageKey } from '@/lib/types';
import { buttonGhost, buttonPrimary, buttonSecondary, eyebrow, panel } from '@/lib/ui';
import { Icon, type IconName } from '@/components/icon';
import { PageHeader } from '@/components/page-header';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

interface OverviewPageProps {
  status: DesktopStatus;
  settings: DesktopSettings;
  recent: HistoryEvent[];
  pauseBusy: boolean;
  onNavigate: (page: PageKey) => void;
  onPauseFor: (minutes: number) => void;
  onOpenEvent: (id: string) => void;
  /** Jump to the content page and open the text composer. */
  onCompose: () => void;
}

const WEEKDAYS = [
  'pages-overview-page:sun',
  'pages-overview-page:mon',
  'pages-overview-page:tue',
  'pages-overview-page:wed',
  'pages-overview-page:thu',
  'pages-overview-page:fri',
  'pages-overview-page:sat',
];

function startOfToday(now = new Date()): number {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

function sameLocalDay(ms: number, dayStartMs: number): boolean {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime() === dayStartMs;
}

function buildSevenDays(status: DesktopStatus): DesktopDayCount[] {
  const supplied = status.daily_counts ?? [];
  if (supplied.length >= 7) return supplied.slice(-7);
  const today = startOfToday();
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today);
    day.setDate(day.getDate() - (6 - index));
    const previous = supplied.find((item) => sameLocalDay(item.day_start_ms, day.getTime()));
    return {
      day_start_ms: day.getTime(),
      count: previous?.count ?? (index === 6 ? status.today_count : 0),
    };
  });
}

function formatMonthDay(ms: number): string {
  const date = new Date(ms);
  return t('pages-overview-page:text', { 0: date.getMonth() + 1, 1: date.getDate() });
}

function formatInterval(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return t('common:ms', { 0: ms });
  return t('pages-overview-page:s', { 0: Number((ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 2)) });
}

function formatRetention(days: number, items: number): string {
  if (days <= 0 && items <= 0) return t('pages-overview-page:no-auto-cleanup');
  const age =
    days > 0 ? t('pages-overview-page:days', { count: days, 0: days }) : t('pages-overview-page:no-time-limit');
  const count =
    items > 0
      ? t('common:entries', { count: items, 0: items.toLocaleString('zh-CN') })
      : t('pages-overview-page:unlimited-entries');
  return `${age} / ${count}`;
}

function shortKind(kind: number): string {
  switch (kind) {
    case 0:
      return t('common:text');
    case 1:
      return t('pages-overview-page:web');
    case 2:
      return t('common:rich-text');
    case 3:
      return t('common:image');
    case 4:
      return t('common:files');
    default:
      return t('common:content');
  }
}

function heroCopy(status: DesktopStatus): { title: string; note: string } {
  if (status.paused) {
    const until = status.paused_until_ms
      ? t('pages-overview-page:will-resume-automatically-in', { 0: formatPauseRemaining(status.paused_until_ms) })
      : t('pages-overview-page:monitoring-resumes-only-after-you-resume-it-manually');
    return {
      title: t('pages-overview-page:clipboard-watching-is-paused'),
      note: t('pages-overview-page:no-new-content-is-captured-while-paused-existing-history-is-unaf', { 0: until }),
    };
  }
  if (!status.clipboard_enabled) {
    return {
      title: t('pages-overview-page:clipboard-watching-is-off'),
      note: t('pages-overview-page:you-can-turn-this-back-on-in-settings-or-manually-add-the-curren'),
    };
  }
  if (status.last_error) {
    return {
      title: t('pages-overview-page:cant-read-clipboard'),
      note: t('pages-overview-page:necto-retries-automatically-and-you-can-also-read-it-again-manua'),
    };
  }
  return {
    title: t('pages-overview-page:clipboard-watching-is-on'),
    note: t('pages-overview-page:every-copy-is-saved-on-this-device-first-once-a-device-is-connec'),
  };
}

function statusBadge(status: DesktopStatus): { label: string; dot: string; shell: string; live?: boolean } {
  if (status.paused) {
    return { label: t('common:paused'), dot: 'bg-gold', shell: 'border-gold/25 bg-gold-soft text-gold' };
  }
  if (!status.clipboard_enabled) {
    return { label: t('common:watching-is-off'), dot: 'bg-faint', shell: 'border-line bg-paper-deep text-muted' };
  }
  if (status.last_error) {
    return {
      label: t('common:watching-error'),
      dot: 'bg-danger',
      shell: 'border-danger/25 bg-danger-soft text-danger',
    };
  }
  if (status.clipboard_watching) {
    return {
      label: t('pages-overview-page:watching-in-real-time'),
      dot: 'bg-moss',
      shell: 'border-moss/25 bg-moss-soft text-moss',
      live: true,
    };
  }
  return { label: t('common:preparing'), dot: 'bg-gold', shell: 'border-gold/25 bg-gold-soft text-gold' };
}

type TileTone = 'indigo' | 'butter' | 'mint' | 'sky';

const TILE_TONES: Record<TileTone, { card: string; icon: string }> = {
  indigo: { card: 'border-vermilion/15 bg-vermilion-soft', icon: 'text-vermilion-dark' },
  butter: { card: 'border-gold/25 bg-gold-soft', icon: 'text-gold' },
  mint: { card: 'border-moss/20 bg-moss-soft', icon: 'text-moss' },
  sky: { card: 'border-info/20 bg-info-soft', icon: 'text-info' },
};

/** Pastel KPI tile used in the overview bento stat row. */
function StatTile({
  icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: IconName;
  label: string;
  value: ReactNode;
  hint: string;
  tone: TileTone;
}) {
  const palette = TILE_TONES[tone];
  return (
    <div className={cn('flex min-w-0 flex-col rounded-[24px] border p-4 shadow-card', palette.card)}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 pt-0.5 text-caption font-semibold leading-snug text-ink-soft">{label}</p>
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-full bg-paper-raised/80', palette.icon)}>
          <Icon name={icon} size={15} />
        </span>
      </div>
      <p className="mt-3 font-display text-display font-bold leading-none tracking-[-0.03em] text-ink tabular-nums">
        {value}
      </p>
      <p className="mt-2 text-caption leading-snug text-muted">{hint}</p>
    </div>
  );
}

function RuntimeRow({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-paper-deep text-ink-soft">
        <Icon name={icon} size={15} />
      </span>
      <dt className="min-w-0 flex-1 text-caption text-muted">{label}</dt>
      <dd className="max-w-[62%] truncate text-right text-caption font-semibold tabular-nums text-ink" title={value}>
        {value}
      </dd>
    </div>
  );
}

export function OverviewPage({
  status,
  settings,
  recent,
  pauseBusy,
  onNavigate,
  onPauseFor,
  onOpenEvent,
  onCompose,
}: OverviewPageProps) {
  const { t } = useTranslation();
  const copy = heroCopy(status);
  const badge = statusBadge(status);
  const paused = status.paused;
  const sevenDays = buildSevenDays(status);
  const todayStart = startOfToday();
  const todayIndex = sevenDays.findIndex((day) => sameLocalDay(day.day_start_ms, todayStart));
  const chartMax = Math.max(1, ...sevenDays.map((day) => day.count));
  const weeklyTotal = sevenDays.reduce((total, day) => total + day.count, 0);
  const dailyAverage = weeklyTotal / 7;
  const previousDay = todayIndex > 0 ? sevenDays[todayIndex - 1] : null;
  const compared = previousDay
    ? t('pages-overview-page:yesterday-full-day-entries-today-00-00-to-now', {
        count: previousDay.count,
        0: previousDay.count,
      })
    : t('pages-overview-page:period-today-00-00-to-now');

  const todayText = status.today_text_count;
  const todayOther = todayText === undefined ? null : Math.max(0, status.today_count - todayText);
  const textShare =
    todayText !== undefined && status.today_count > 0
      ? Math.min(100, Math.max(0, (todayText / status.today_count) * 100))
      : 0;
  const otherShare =
    todayOther !== null && status.today_count > 0
      ? Math.min(100, Math.max(0, (todayOther / status.today_count) * 100))
      : 0;

  return (
    <div className="animate-fade-up">
      <PageHeader
        title={t('common:overview')}
        description={t('pages-overview-page:from-watching-status-to-the-last-seven-days-of-captures-see-this')}
      />

      {status.last_error && (
        <div className="mb-4 flex items-start gap-2.5 rounded-[12px] border border-danger/20 bg-danger-soft px-4 py-3 text-body text-danger">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-semibold">{t('pages-overview-page:clipboard-watching-error')}</span>
            <span className="break-all">{status.last_error}</span>
          </div>
        </div>
      )}

      {/* First Light deck: glowing white status card + butter "today" tile. */}
      <section className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_318px]">
        <div className={cn(panel, 'relative flex min-w-0 flex-col overflow-hidden p-6')}>
          <div
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_100%_0%,var(--n-accent-glow),transparent_58%)]"
            aria-hidden="true"
          />
          <div className="relative flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-caption font-semibold tracking-wide',
                badge.shell,
              )}
            >
              <span className={cn('size-1.5 rounded-full', badge.dot, badge.live && 'animate-pulse-dot')} />
              {badge.label}
            </span>
            <span className="text-caption text-faint">{t('common:this-device')}</span>
          </div>
          <h2 className="relative mt-3 max-w-[560px] font-display text-display font-bold leading-[1.12] tracking-[-0.04em] text-ink">
            {copy.title}
          </h2>
          <p className="relative mt-2 max-w-[560px] text-body leading-relaxed text-muted">{copy.note}</p>

          <div className="relative mt-6 flex flex-wrap items-center gap-2">
            <button type="button" onClick={onCompose} className={buttonPrimary}>
              <Icon name="send" size={14} />
              {t('pages-content-page:send-text')}
            </button>
            {!status.clipboard_enabled && !paused ? (
              <button type="button" onClick={() => onNavigate('settings')} className={buttonPrimary}>
                <Icon name="settings" size={15} />
                {t('pages-overview-page:go-to-settings')}
              </button>
            ) : null}
            {!paused && status.clipboard_enabled && (
              <button type="button" disabled={pauseBusy} onClick={() => onPauseFor(60)} className={buttonSecondary}>
                <Icon name="clock" size={14} />
                {t('pages-overview-page:pause-for-60-minutes')}
              </button>
            )}
            <button type="button" onClick={() => onNavigate('content')} className={cn(buttonGhost, 'h-9 px-3')}>
              {t('pages-overview-page:view-all-history')}
              <Icon name="arrowRight" size={13} />
            </button>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-[24px] border border-gold/25 bg-gold-soft p-5 text-ink shadow-card">
          <div className="signal-grid pointer-events-none absolute inset-0 opacity-70" aria-hidden="true" />
          <div className="relative flex h-full flex-col">
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption font-semibold uppercase tracking-[0.16em] text-ink-soft">
                {t('pages-overview-page:today-captured-today')}
              </p>
              <span className="rounded-full border border-gold/25 bg-paper-raised/70 px-2.5 py-0.5 text-caption text-ink-soft">
                {t('common:this-device')}
              </span>
            </div>
            <p className="mt-3 font-display text-metric font-bold leading-none tracking-[-0.05em] tabular-nums">
              {status.today_count}
              <span className="ml-2 align-[8px] font-sans text-caption font-medium tracking-normal text-ink-soft">
                {t('common:unit-entries')}
              </span>
            </p>

            {todayText !== undefined && todayOther !== null && status.today_count > 0 ? (
              <>
                <div className="mt-4 flex h-2 overflow-hidden rounded-full bg-paper-raised/70" aria-hidden="true">
                  {textShare > 0 ? <span className="bg-moss" style={{ width: `${textShare}%` }} /> : null}
                  {otherShare > 0 ? <span className="bg-vermilion" style={{ width: `${otherShare}%` }} /> : null}
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-caption text-ink-soft">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-moss" /> {t('pages-overview-page:text-2')} {todayText}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-vermilion" /> {t('pages-overview-page:other-content')}{' '}
                    {todayOther}
                  </span>
                </div>
              </>
            ) : todayText !== undefined ? (
              <div className="mt-4 flex h-2 rounded-full bg-paper-raised/70" aria-hidden="true" />
            ) : (
              <p className="mt-3 text-caption text-ink-soft">{t('pages-overview-page:new-local-records-today')}</p>
            )}

            <p className="mt-auto pt-3 text-caption leading-snug text-ink-soft">{compared}</p>
          </div>
        </div>
      </section>

      <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile
          tone="indigo"
          icon="history"
          label={t('common:this-devices-history')}
          value={status.history_count}
          hint={t('pages-overview-page:saved-on-this-device')}
        />
        <StatTile
          tone="butter"
          icon="pinFilled"
          label={t('common:pinned')}
          value={status.pinned_count}
          hint={t('pages-overview-page:never-auto-cleaned')}
        />
        <StatTile
          tone="mint"
          icon="spark"
          label={t('pages-overview-page:this-session')}
          value={status.captures_this_run}
          hint={t('pages-overview-page:new-captures-since-this-launch')}
        />
        <StatTile
          tone="sky"
          icon="shield"
          label={t('pages-overview-page:sensitive-skipped')}
          value={status.sensitive_skipped}
          hint={t('pages-overview-page:sensitive-system-content-not-read')}
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.65fr)]">
        <section
          className={cn(panel, 'flex min-h-[clamp(240px,34vh,360px)] flex-col p-5')}
          aria-labelledby="weekly-overview-title"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className={eyebrow}>{t('pages-overview-page:rhythm-capture-rate')}</p>
              <h2
                id="weekly-overview-title"
                className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
              >
                {t('pages-overview-page:captures-in-the-last-7-days')}
              </h2>
            </div>
            <div className="text-right">
              <p className="font-display text-display font-semibold leading-none tracking-[-0.04em] tabular-nums text-ink">
                {weeklyTotal}
                <span className="ml-1 font-sans text-caption font-medium tracking-normal text-muted">
                  {t('common:unit-entries')}
                </span>
              </p>
              <p className="mt-1.5 text-caption text-faint">
                {weeklyTotal === 0
                  ? t('pages-overview-page:nothing-captured-yet')
                  : t('pages-overview-page:daily-average', { 0: Number(dailyAverage.toFixed(1)) })}
              </p>
            </div>
          </div>

          <div
            className="mt-5 grid min-h-0 flex-1 grid-cols-7 items-stretch gap-2"
            aria-label={t('pages-overview-page:daily-captures-over-the-last-7-days')}
          >
            {sevenDays.map((day) => {
              const isToday = sameLocalDay(day.day_start_ms, todayStart);
              const date = new Date(day.day_start_ms);
              const label = isToday ? t('common:today') : t(WEEKDAYS[date.getDay()]);
              const height = day.count > 0 ? Math.max(8, Math.round((day.count / chartMax) * 100)) : 0;
              return (
                <div key={day.day_start_ms} className="flex h-full min-w-0 flex-col items-center gap-1.5">
                  <span
                    className={cn('h-4 text-caption tabular-nums', day.count > 0 ? 'text-muted' : 'text-transparent')}
                  >
                    {day.count}
                  </span>
                  <div
                    className="relative flex min-h-[88px] w-[56%] max-w-[56px] flex-1 items-end justify-center rounded-[10px] bg-paper-deep/80"
                    title={t('pages-overview-page:entries', {
                      count: day.count,
                      0: formatMonthDay(day.day_start_ms),
                      1: day.count,
                    })}
                    role="img"
                    aria-label={t('pages-overview-page:entries-2', {
                      count: day.count,
                      0: formatMonthDay(day.day_start_ms),
                      1: day.count,
                    })}
                  >
                    {height > 0 ? (
                      <span
                        className={cn(
                          'w-[52%] max-w-[28px] rounded-t-[8px] transition-[height] duration-500',
                          isToday ? 'bg-vermilion' : 'bg-vermilion/25',
                        )}
                        style={{ height: `${height}%` }}
                      />
                    ) : (
                      <span className="mb-2 h-px w-3 rounded-full bg-line-strong" aria-hidden="true" />
                    )}
                  </div>
                  <span
                    className={cn(
                      'text-caption leading-none',
                      isToday ? 'font-semibold text-vermilion-dark' : 'text-faint',
                    )}
                  >
                    {label}
                  </span>
                </div>
              );
            })}
          </div>
          {weeklyTotal === 0 ? (
            <p className="mt-3 text-center text-caption text-faint">
              {t('pages-overview-page:after-you-copy-content-daily-capture-counts-will-appear-here')}
            </p>
          ) : null}
        </section>

        <section className={cn(panel, 'p-5')} aria-labelledby="runtime-detail-title">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className={eyebrow}>{t('pages-overview-page:runtime-runtime-information')}</p>
              <h2
                id="runtime-detail-title"
                className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
              >
                {t('pages-overview-page:runtime')}
              </h2>
            </div>
            <button type="button" className={buttonGhost} onClick={() => onNavigate('settings')}>
              {t('common:settings')}
              <Icon name="chevronRight" size={13} />
            </button>
          </div>
          <dl className="mt-2 divide-y divide-line/70">
            <RuntimeRow
              icon="clock"
              label={t('pages-overview-page:last-captured')}
              value={
                status.last_capture_ms > 0
                  ? formatRelativeTime(status.last_capture_ms)
                  : t('pages-overview-page:waiting-for-first-capture')
              }
            />
            <RuntimeRow
              icon="refresh"
              label={t('common:check-interval')}
              value={formatInterval(status.clipboard_poll_ms)}
            />
            <RuntimeRow
              icon="shield"
              label={t('pages-overview-page:auto-cleanup')}
              value={formatRetention(settings.retain_days, settings.retain_items)}
            />
          </dl>
        </section>
      </div>

      <section className={cn(panel, 'mt-4 overflow-hidden')} aria-labelledby="recent-overview-title">
        <div className="flex items-center justify-between gap-4 px-5 pb-1 pt-5">
          <div>
            <p className={eyebrow}>{t('pages-overview-page:recent-recent')}</p>
            <h2
              id="recent-overview-title"
              className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
            >
              {t('common:recently-captured')}
            </h2>
          </div>
          <button type="button" className={buttonGhost} onClick={() => onNavigate('content')}>
            {t('common:all-history')}
            <Icon name="arrowRight" size={14} />
          </button>
        </div>

        {recent.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-11 text-center">
            <span className="grid size-12 place-items-center rounded-[12px] bg-paper-deep text-muted">
              <Icon name="history" size={21} />
            </span>
            <p className="mt-4 font-display text-title font-semibold text-ink">
              {t('pages-overview-page:no-captures-yet')}
            </p>
            <p className="mt-1.5 max-w-[320px] text-body leading-relaxed text-muted">
              {t('pages-overview-page:after-you-copy-some-text-the-entry-appears-here-automatically')}
            </p>
          </div>
        ) : (
          <ul className="mt-2 divide-y divide-line/70 px-2 pb-2">
            {recent.map((event) => (
              <li key={event.id}>
                <button
                  type="button"
                  onClick={() => onOpenEvent(event.id)}
                  className="group flex w-full items-start gap-3 rounded-[10px] px-3 py-3 text-left transition hover:bg-paper"
                >
                  <span className="mt-0.5 flex w-[46px] shrink-0 flex-col items-center gap-1">
                    <span className="grid size-8 place-items-center rounded-[9px] bg-paper-deep text-muted transition group-hover:bg-vermilion-soft group-hover:text-vermilion-dark">
                      <Icon name="copy" size={14} />
                    </span>
                    <span className="text-caption leading-none text-faint">{shortKind(event.kind)}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-body leading-relaxed text-ink-soft">
                      {event.preview || t('common:empty-content')}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-faint">
                      <span>{formatShortDate(event.received_at_ms)}</span>
                      <span className="size-0.5 rounded-full bg-faint" />
                      <span>{formatBytes(event.size_bytes)}</span>
                      <span className="size-0.5 rounded-full bg-faint" />
                      <span>{event.local ? t('common:this-device') : t('pages-overview-page:from-other-devices')}</span>
                      {event.pinned && (
                        <>
                          <span className="size-0.5 rounded-full bg-faint" />
                          <span className="inline-flex items-center gap-1 text-gold">
                            <Icon name="pinFilled" size={10} /> {t('common:pinned')}
                          </span>
                        </>
                      )}
                    </span>
                  </span>
                  <Icon
                    name="chevronRight"
                    size={14}
                    className="mt-1.5 shrink-0 text-faint/60 transition group-hover:translate-x-0.5 group-hover:text-vermilion"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
