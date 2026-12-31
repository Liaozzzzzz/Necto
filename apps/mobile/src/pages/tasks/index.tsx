import React, {useState} from 'react';
import {Pressable, ScrollView, Text, View} from 'react-native';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import type {TFunction} from 'i18next';
import type {RuntimeSnapshot} from '@/services/runtime';
import {useConnectedSnapshot} from '@/connected-context';
import {useAppPreferences} from '@/preferences';
import type {RootStackParamList} from '@/types';
import {
  DirectionTag,
  EmptyState,
  Icon,
  PageHeading,
  PageScroll,
  Panel,
  Tag,
  type IconName,
  type TagTone,
} from '@/components';
import {C} from '@/constants/theme';
import {
  CONTENT_CATEGORY_LABELS,
  formatBytes,
  formatDateTime,
  type ContentCategory,
} from '@/utils';
import {deliveryReasonText, transferStatusLabel} from '@/utils/transfer-status';
import {
  buildSyncTasks,
  DEFAULT_SYNC_TASK_FILTERS,
  SYNC_TASK_BUCKETS,
  type SyncTask,
  type SyncTaskBucket,
} from '@/utils/sync-tasks';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

const FILTER_LABEL_KEYS: Record<SyncTaskBucket, string> = {
  active: 'pages-tasks:index.filter-active',
  retrying: 'pages-tasks:index.filter-retrying',
  completed: 'pages-tasks:index.filter-completed',
  failed: 'pages-tasks:index.filter-failed',
  cancelled: 'pages-tasks:index.filter-cancelled',
};

const TASK_CATEGORY_ICONS: Record<ContentCategory, IconName> = {
  text: 'text',
  link: 'link',
  html: 'html',
  rtf: 'rich-text',
  image: 'image',
  color: 'color',
  file: 'file',
};

function taskCategoryTone(category: ContentCategory): {
  backgroundColor: string;
  color: string;
} {
  if (category === 'link' || category === 'rtf') {
    return {backgroundColor: C.goldSoft, color: C.gold};
  }
  if (category === 'html') {
    return {backgroundColor: C.infoSoft, color: C.info};
  }
  if (category === 'file') {
    return {backgroundColor: C.vermilionSoft, color: C.vermilion};
  }
  if (category === 'text' || category === 'image') {
    return {backgroundColor: C.accentSoft, color: C.accent};
  }
  return {backgroundColor: C.paperQuiet, color: C.muted};
}

function TaskTypeIcon({category}: {category: ContentCategory}) {
  const tone = taskCategoryTone(category);
  return (
    <View style={[styles.taskTypeIcon, {backgroundColor: tone.backgroundColor}]}>
      <Icon name={TASK_CATEGORY_ICONS[category]} size={20} color={tone.color} />
    </View>
  );
}

/** The same semantic colors as the delivery state shown in content details. */
function taskStatusTone(task: SyncTask): TagTone {
  switch (task.state) {
    case 'delivered':
      return 'accent';
    case 'pending':
    case 'sending':
    case 'receiving':
    case 'partial_delivered':
      return 'gold';
    case 'failed':
    case 'rejected':
    case 'declined':
    case 'cancelled':
    case 'expired':
    case 'partial_expired':
      return 'danger';
    default:
      return 'neutral';
  }
}

function taskStatusLabel(t: TFunction, task: SyncTask): string {
  if (task.state === 'receiving') return t('pages-tasks:index.receiving');
  if (task.direction === 'in' && task.state === 'delivered') {
    return t('pages-history:components.content-detail.index.received');
  }
  return transferStatusLabel(t, task.state, task.reason);
}

function TaskRow({task, t, first}: {task: SyncTask; t: TFunction; first: boolean}) {
  const progress = task.size && task.size > 0 && task.transferredBytes !== undefined
    ? Math.max(0, Math.min(100, Math.floor((task.transferredBytes / task.size) * 100)))
    : undefined;
  const retryText = task.bucket !== 'completed' && task.retryCount > 0
    ? t('pages-tasks:index.retry-count', {
        0: task.retryCount,
        1: task.retryLimit,
      })
    : '';
  const reasonText = task.reason ? deliveryReasonText(t, task.reason) : '';
  const target = task.peerName ||
    task.peerId ||
    t('pages-tasks:index.all-devices');
  const targetLabel = task.direction === 'in'
    ? t('utils:device-names.from', {0: target})
    : t('pages-tasks:index.to-target', {0: target});
  const kindLabel = t(CONTENT_CATEGORY_LABELS[task.category]);
  const showProgress = progress !== undefined && task.bucket === 'active';
  const updatedText = task.updatedAtMs > 0 ? formatDateTime(task.updatedAtMs) : '—';
  const nextText = task.nextAttemptAtMs ? formatDateTime(task.nextAttemptAtMs) : null;
  return (
    <View
      testID={`sync-task-${task.key}`}
      style={[styles.taskRow, !first && styles.taskDivider]}>
      <View style={styles.taskBody}>
        <TaskTypeIcon category={task.category} />
        <View style={styles.taskInfo}>
          <View style={styles.taskTitleRow}>
            <DirectionTag
              outgoing={task.direction === 'out'}
              size="small"
            />
            <Text style={styles.taskTitle} numberOfLines={1}>
              {task.name || t('common:content')}
            </Text>
            <Tag tone={taskStatusTone(task)} size="small">
              {taskStatusLabel(t, task)}
            </Tag>
          </View>
          <View style={styles.taskMetaRow}>
            <Text style={styles.taskMeta}>{kindLabel}</Text>
            {task.size !== undefined ? (
              <>
                <Text style={styles.taskMetaDot}>·</Text>
                <Text style={styles.taskMeta}>{formatBytes(task.size)}</Text>
              </>
            ) : null}
            <Text style={styles.taskMetaDot}>·</Text>
            <Text style={styles.taskMeta} numberOfLines={1}>{targetLabel}</Text>
          </View>
          {reasonText ? (
            <Text style={styles.taskReason} numberOfLines={2}>{reasonText}</Text>
          ) : null}
          {showProgress ? (
            <>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, {width: `${Math.max(2, progress ?? 0)}%`}]} />
              </View>
              <View style={styles.taskFoot}>
                <Text style={styles.taskDetail}>
                  {t('pages-tasks:index.task-progress', {
                    0: formatBytes(task.transferredBytes ?? 0),
                    1: formatBytes(task.size ?? 0),
                  })}
                </Text>
                <Text style={styles.taskDetail}>{progress}%</Text>
              </View>
            </>
          ) : null}
          <View style={styles.taskFoot}>
            <Text style={styles.taskDetail}>
              {t('pages-tasks:index.last-sent', {0: updatedText})}
            </Text>
            {nextText ? (
              <Text style={styles.taskDetail}>
                {t('pages-tasks:index.next-send', {0: nextText})}
              </Text>
            ) : null}
          </View>
          {retryText ? <Text style={styles.taskDetail}>{retryText}</Text> : null}
        </View>
      </View>
    </View>
  );
}

export function SyncTasksPage({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {t} = useTranslation();
  const tasks = buildSyncTasks(snapshot);
  const [selected, setSelected] = useState<Set<SyncTaskBucket>>(
    () => new Set(DEFAULT_SYNC_TASK_FILTERS),
  );
  const visible = tasks.filter(task => selected.has(task.bucket));
  const counts = Object.fromEntries(
    SYNC_TASK_BUCKETS.map(bucket => [
      bucket,
      tasks.filter(task => task.bucket === bucket).length,
    ]),
  ) as Record<SyncTaskBucket, number>;

  const toggle = (bucket: SyncTaskBucket) => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(bucket)) next.delete(bucket);
      else next.add(bucket);
      return next;
    });
  };

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-tasks:index.eyebrow')}
          title={t('pages-tasks:index.title')}
          description={t('pages-tasks:index.description')}
          showBack
          onBack={onBack}
          backLabel={t('common:back-to-content')}
        />
      }>
      <View testID="sync-tasks-screen">
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>
            {t('pages-tasks:index.status-filter')}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            testID="sync-task-filters"
            style={styles.filterScroll}
            contentContainerStyle={styles.filterRow}>
            {SYNC_TASK_BUCKETS.map(bucket => {
              const active = selected.has(bucket);
              return (
                <Pressable
                  key={bucket}
                  testID={`sync-task-filter-${bucket}`}
                  accessibilityRole="button"
                  accessibilityLabel={t(FILTER_LABEL_KEYS[bucket])}
                  accessibilityState={{selected: active}}
                  onPress={() => toggle(bucket)}
                  style={[styles.filter, active && styles.filterActive]}>
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {t(FILTER_LABEL_KEYS[bucket])} {counts[bucket]}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
        <Text style={styles.summary}>
          {t('pages-tasks:index.visible-summary', {
            0: visible.length,
            1: tasks.length,
          })}
        </Text>
        {visible.length === 0 ? (
          <Panel>
            <EmptyState
              icon="sync"
              title={t('pages-tasks:index.no-tasks')}
              description={t('pages-tasks:index.no-tasks-description')}
            />
          </Panel>
        ) : (
          <Panel style={styles.listPanel}>
            {visible.map((task, index) => (
              <TaskRow key={task.key} task={task} t={t} first={index === 0} />
            ))}
          </Panel>
        )}
      </View>
    </PageScroll>
  );
}

export function SyncTasksScreen({
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'SyncTasks'>) {
  useAppPreferences();
  const snapshot = useConnectedSnapshot();
  return (
    <SyncTasksPage snapshot={snapshot} onBack={() => navigation.goBack()} />
  );
}

export default SyncTasksPage;
