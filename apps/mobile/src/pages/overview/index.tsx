import {useAppPreferences} from '@/preferences';
import React, {useState} from 'react';
import {Text, View} from 'react-native';
import type {HistoryEntry} from '@/services/serialization';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {historySourceText, errorText, formatBytes, formatWhen} from '@/utils';
import {
  Button,
  DirectionTag,
  EmptyState,
  ErrorBanner,
  Icon,
  ListItem,
  PageScroll,
  Panel,
  PageHeading,
  Tag,
} from '@/components';
import {C} from '@/constants/theme';
import {ui} from '@/styles/common.styles';
import type {ConnectedTab} from '@/constants/tabs';
import styles from './styles';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

const WEEKDAY_INITIALS = ['pages-overview:index.sun', 'pages-overview:index.mon', 'pages-overview:index.tue', 'pages-overview:index.wed', 'pages-overview:index.thu', 'pages-overview:index.fri', 'pages-overview:index.sat'];

function startOfDay(date = new Date()): Date {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

function buildSevenDays(history: HistoryEntry[]) {
  const today = startOfDay();
  return Array.from({length: 7}, (_, index) => {
    const start = new Date(today);
    start.setDate(today.getDate() - (6 - index));
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    const dayStart = start.getTime();
    const dayEnd = end.getTime();
    return {
      dayStart,
      isToday: index === 6,
      label: index === 6 ? t('pages-overview:index.today') : t(WEEKDAY_INITIALS[start.getDay()]),
      count: history.filter(
        entry => entry.atMs >= dayStart && entry.atMs < dayEnd,
      ).length,
    };
  });
}

function heroCopy(snapshot: RuntimeSnapshot): {title: string; note: string} {
  if (snapshot.phase === 'paused') {
    return {
      title: t('pages-overview:index.sync-is-paused-on-this-device'),
      note: (snapshot.pausedUntilMs ?? 0) > 0
        ? t('pages-overview:index.sync-resumes-automatically-at', {
            0: new Date(snapshot.pausedUntilMs ?? 0).toLocaleString(),
          })
        : t('pages-overview:index.saved-history-wont-be-affected-you-can-resume-here-when-needed'),
    };
  }
  return {
    title: t('pages-overview:index.sync-is-on-for-this-device'),
    note: t('pages-overview:index.content-is-saved-on-this-device-first-connection-status-is-on-th'),
  };
}

function DataCell({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number;
  hint: string;
  tone: 'indigo' | 'butter' | 'sky';
}) {
  const background =
    tone === 'indigo'
      ? C.accentSoft
      : tone === 'butter'
      ? C.goldSoft
      : C.infoSoft;
  return (
    <View style={[styles.dataTile, {backgroundColor: background}]}>
      <Text style={styles.dataLabel}>{label}</Text>
      <Text style={styles.dataValue}>{value}</Text>
      <Text style={styles.dataHint}>{hint}</Text>
    </View>
  );
}

type RuntimeTone = 'ok' | 'warn' | 'muted';

function RuntimeRow({
  label,
  hint,
  value,
  tone,
  last,
}: {
  label: string;
  hint: string;
  value: string;
  tone: RuntimeTone;
  last?: boolean;
}) {
  return (
    <ListItem
      title={label}
      description={hint}
      extra={
        <Tag
          size="small"
          tone={tone === 'ok' ? 'accent' : tone === 'warn' ? 'gold' : 'neutral'}
          icon={
            <View
              style={[
                styles.runtimeDot,
                {
                  backgroundColor:
                    tone === 'ok'
                      ? C.accent
                      : tone === 'warn'
                      ? C.gold
                      : C.faint,
                },
              ]}
            />
          }>
          {value}
        </Tag>
      }
      divider={!last}
      style={styles.runtimeRow}
    />
  );
}

function RecentRow({
  entry,
  source,
  last,
  onPress,
}: {
  entry: HistoryEntry;
  source: string;
  last: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const outgoing = entry.direction === 'out';
  const secondary = [
    formatWhen(entry.atMs),
    entry.kind === 'file' && entry.size ? formatBytes(entry.size) : null,
    source,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <ListItem
      prefix={
        <DirectionTag outgoing={outgoing} local={entry.direction === 'local'} />
      }
      title={
        entry.kind === 'file' ? (
          <View style={styles.recentFileTitle}>
            <Icon name="file" size={14} color={C.faint} />
            <Text style={[styles.recentText, styles.recentFileText]} numberOfLines={1}>
              {entry.name || t('common:unnamed-file')}
            </Text>
          </View>
        ) : (
          entry.text || t('common:empty')
        )
      }
      description={secondary}
      descriptionNumberOfLines={1}
      titleStyle={styles.recentText}
      titleNumberOfLines={entry.kind === 'file' ? undefined : 2}
      suffix={<Icon name="chevron-right" size={16} color={C.faint} />}
      divider={!last}
      onPress={onPress}
    />
  );
}

export function OverviewPage({
  snapshot,
  onNavigate,
}: {
  snapshot: RuntimeSnapshot;
  onNavigate: (tab: ConnectedTab, entryId?: string) => void;
}) {
  const { t } = useTranslation();
  useAppPreferences();
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const todayStart = startOfDay();
  const todayEntries = snapshot.history.filter(
    entry => entry.atMs >= todayStart.getTime(),
  );
  const todayTextCount = todayEntries.filter(
    entry => entry.kind === 'text',
  ).length;
  const todayFileCount = todayEntries.length - todayTextCount;
  const pinnedCount = snapshot.history.filter(entry => entry.pinned).length;
  const sensitiveCount = snapshot.history.filter(
    entry => entry.sensitive,
  ).length;
  const sevenDays = buildSevenDays(snapshot.history);
  const weeklyTotal = sevenDays.reduce((total, day) => total + day.count, 0);
  const chartMax = Math.max(1, ...sevenDays.map(day => day.count));
  const copy = heroCopy(snapshot);
  const paused = snapshot.phase === 'paused';
  const latest = snapshot.history[0];

  const togglePause = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    try {
      if (paused) await runtime.resume();
      else await runtime.pause();
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setActionBusy(false);
    }
  };

  const notificationTone: RuntimeTone =
    snapshot.notificationListenerEnabled === true
      ? 'ok'
      : snapshot.notificationListenerEnabled === false
      ? 'warn'
      : 'muted';
  const notificationValue =
    snapshot.notificationListenerEnabled === null
      ? t('pages-overview:index.not-checked')
      : snapshot.notificationListenerEnabled
      ? t('common:on')
      : t('common:off');
  const batteryTone: RuntimeTone =
    snapshot.batteryIgnored === true
      ? 'ok'
      : snapshot.batteryIgnored === false
      ? 'warn'
      : 'muted';
  const batteryValue =
    snapshot.batteryIgnored === null
      ? t('pages-overview:index.not-checked')
      : snapshot.batteryIgnored
      ? t('common:no-limit')
      : t('common:may-sleep');

  const recent = snapshot.history.slice(0, 4);

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-overview:index.overview-overview')}
          title={t('common:overview')}
          description={t('pages-overview:index.local-runtime-status-capture-cadence-and-recent-records')}
        />
      }>
      <View style={styles.hero}>
        <View pointerEvents="none" style={styles.heroOrbLarge} />
        <View pointerEvents="none" style={styles.heroOrbSmall} />
        <View style={styles.heroTop}>
          <Text style={styles.heroEyebrow}>{t('pages-overview:index.local-runtime-local-runtime')}</Text>
          <View style={styles.heroStatus}>
            <View
              style={[
                styles.heroStatusDot,
                {backgroundColor: paused ? C.gold : C.accent},
              ]}
            />
            <Text style={styles.heroStatusText}>
              {paused ? t('common:paused') : t('pages-overview:index.recording')}
            </Text>
          </View>
        </View>
        <Text style={styles.heroTitle}>{copy.title}</Text>
        <Text style={styles.heroNote}>{copy.note}</Text>
        <View style={styles.heroActions}>
          <Button
            label={paused ? t('common:resume-sync') : t('common:pause-sync')}
            disabled={actionBusy}
            onPress={() => void togglePause()}
            style={styles.heroButton}
          />
        </View>
        <View style={styles.heroDivider} />
        <View style={styles.heroFoot}>
          <View style={styles.heroTodayTile}>
            <Text style={styles.heroFootLabel}>{t('pages-overview:index.captured-today')}</Text>
            <Text style={styles.heroFootValue}>
              {todayEntries.length}
              <Text style={styles.heroFootUnit}> {t('pages-overview:index.unit-entries')}</Text>
            </Text>
            <Text style={styles.heroFootHint}>
              {t('common:text-2')}{" "}{todayTextCount} {t('pages-overview:index.files')}{" "}{todayFileCount}
            </Text>
          </View>
          <View style={styles.heroFootCell}>
            <Text style={styles.heroFootLabel}>{t('pages-overview:index.last-captured')}</Text>
            <Text style={styles.heroFootTime} numberOfLines={1}>
              {latest ? formatWhen(latest.atMs) : t('pages-overview:index.waiting-for-the-first-capture')}
            </Text>
            <Text style={styles.heroFootHint}>
              {latest ? t('pages-overview:index.saved-on-this-device') : t('pages-overview:index.try-copying-some-text')}
            </Text>
          </View>
        </View>
      </View>

      {actionError ? (
        <ErrorBanner message={actionError} style={styles.errorBeforeStats} />
      ) : null}

      <View style={styles.dataGrid}>
        <DataCell
          tone="indigo"
          label={t('pages-overview:index.records-on-this-device')}
          value={snapshot.history.length}
          hint={t('pages-overview:index.text-files')}
        />
        <DataCell
          tone="butter"
          label={t('common:pinned')}
          value={pinnedCount}
          hint={t('pages-overview:index.excluded-from-cleanup')}
        />
        <DataCell
          tone="sky"
          label={t('pages-overview:index.sensitive-flag')}
          value={sensitiveCount}
          hint={t('pages-overview:index.this-device-only-by-default')}
        />
      </View>

      <Panel style={styles.pulsePanel}>
        <View style={styles.panelHead}>
          <View>
            <Text style={ui.eyebrow}>{t('pages-overview:index.rhythm-capture-rhythm')}</Text>
            <Text style={styles.panelTitle}>{t('pages-overview:index.last-7-days')}</Text>
          </View>
          <View style={styles.pulseTotal}>
            <Text style={styles.pulseTotalValue}>{weeklyTotal}</Text>
            <Text style={styles.pulseTotalLabel}>{t('pages-overview:index.items-last-7-days')}</Text>
          </View>
        </View>
        <View
          style={styles.chart}
          accessibilityLabel={t('pages-overview:index.entries-captured-in-the-last-7-days', {count: weeklyTotal, 0: weeklyTotal})}>
          {sevenDays.map(day => {
            const barHeight =
              day.count > 0
                ? Math.max(4, Math.round((day.count / chartMax) * 54))
                : 0;
            return (
              <View key={day.dayStart} style={styles.chartColumn}>
                <Text
                  style={[
                    styles.chartCount,
                    day.count === 0 && styles.chartCountEmpty,
                  ]}>
                  {day.count > 0 ? day.count : '·'}
                </Text>
                <View style={styles.chartTrack}>
                  {barHeight > 0 ? (
                    <View
                      style={[
                        styles.chartBar,
                        {height: barHeight},
                        day.isToday && styles.chartBarToday,
                      ]}
                    />
                  ) : (
                    <View style={styles.chartEmpty} />
                  )}
                </View>
                <Text
                  style={[
                    styles.chartLabel,
                    day.isToday && styles.chartLabelToday,
                  ]}>
                  {day.label}
                </Text>
              </View>
            );
          })}
        </View>
        {weeklyTotal === 0 ? (
          <Text style={styles.chartEmptyHint}>
            {t('pages-overview:index.once-you-receive-or-send-content-daily-capture-counts-will-appea')}</Text>
        ) : null}
      </Panel>

      <Panel style={styles.runtimePanel}>
        <View style={styles.panelHead}>
          <View>
            <Text style={ui.eyebrow}>{t('pages-overview:index.runtime-runtime-info')}</Text>
            <Text style={styles.panelTitle}>{t('pages-overview:index.on-this-device')}</Text>
          </View>
          <Button
            label={t('common:settings')}
            color="primary"
            fill="none"
            size="small"
            icon={<Icon name="chevron-right" color={C.accent} size={16} />}
            iconPosition="right"
            onPress={() => onNavigate('settings')}
          />
        </View>
        <View style={styles.runtimeList}>
          <RuntimeRow
            label={t('common:notification-sync')}
            hint={t('common:phone-notifications-sync-encrypted-to-other-devices')}
            value={notificationValue}
            tone={notificationTone}
          />
          <RuntimeRow
            label={t('pages-overview:index.background-keep-alive')}
            hint={t('common:system-sleep-may-delay-incoming-messages')}
            value={batteryValue}
            tone={batteryTone}
          />
          <RuntimeRow
            label={t('pages-overview:index.clipboard-reading')}
            hint={t('pages-overview:index.checked-when-you-return-to-the-app-you-can-also-send-from-the-sh')}
            value={t('pages-overview:index.manually-triggered')}
            tone="muted"
            last
          />
        </View>
      </Panel>

      <Panel style={styles.recentPanel}>
        <View style={styles.recentHead}>
          <View style={styles.recentHeadCopy}>
            <Text style={ui.eyebrow}>{t('pages-overview:index.recent-recent')}</Text>
            <Text style={ui.sectionTitle}>{t('pages-overview:index.recent-records')}</Text>
          </View>
          <View style={styles.recentHeadActions}>
            <Button
              label={t('common:content')}
              color="primary"
              fill="none"
              size="small"
              icon={<Icon name="chevron-right" color={C.accent} size={16} />}
              iconPosition="right"
              onPress={() => onNavigate('content')}
            />
          </View>
        </View>
        {recent.length === 0 ? (
          <EmptyState
            icon="inbox"
            title={t('pages-overview:index.no-records-yet')}
            description={t('pages-overview:index.once-you-receive-or-send-content-recent-records-will-appear-here')}
          />
        ) : (
          recent.map((entry, index) => (
            <RecentRow
              key={`${entry.id}-${entry.atMs}`}
              entry={entry}
              source={historySourceText(snapshot, entry)}
              last={index === recent.length - 1}
              onPress={() => onNavigate('content', entry.id)}
            />
          ))
        )}
      </Panel>
    </PageScroll>
  );
}

export default OverviewPage;
