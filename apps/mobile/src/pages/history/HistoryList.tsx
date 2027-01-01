import React, { useEffect, useMemo, useState } from 'react';
import { BackHandler, Pressable, ScrollView, Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import type { HistoryEntry } from '@/services/serialization';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import {
  Button,
  ConfirmDialog,
  Empty,
  Icon,
  ListItem,
  PageHeader,
  PageList,
  Card,
  Input,
  useToast,
} from '@/components';
import { useClipboardHistoryActions } from '@/hooks';
import { CONTENT_CATEGORIES, CONTENT_CATEGORY_LABELS, contentCategoryOf, errorText, historySourceName } from '@/utils';
import { C } from '@/constants/theme';
import type { ContentCategory } from '@/utils';
import { ContentHistoryRow } from '@/pages/history/components/content-row';
import { buildSyncTasks } from '@/utils/sync-tasks';
import styles from './styles';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

type ContentFilter = 'all' | ContentCategory;

const FILTERS: Array<{ key: ContentFilter; label: string }> = [
  { key: 'all', label: 'pages-history:history-list.all' },
  ...CONTENT_CATEGORIES.map((key) => ({
    key,
    label: CONTENT_CATEGORY_LABELS[key],
  })),
];

function matchesQuery(snapshot: RuntimeSnapshot, entry: HistoryEntry, needle: string): boolean {
  if (!needle) return true;
  const fields =
    entry.kind === 'file'
      ? [entry.name, entry.path]
      : [entry.text, t(CONTENT_CATEGORY_LABELS[contentCategoryOf(entry)])];
  return [...fields, historySourceName(snapshot, entry)]
    .filter((value): value is string => typeof value === 'string')
    .some((value) => value.toLowerCase().includes(needle));
}

/**
 * The single local-content list. Clipboard entries and file records share the
 * same search, filters, history and row actions; the detail route renders the
 * selected entry regardless of its type.
 */
export function HistoryListPage({
  snapshot,
  onOpenEntry,
  onCompose,
  onOpenTasks,
}: {
  snapshot: RuntimeSnapshot;
  onOpenEntry?: (entryId: string) => void;
  onCompose?: () => void;
  onOpenTasks?: () => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [category, setCategory] = useState<ContentFilter>('all');
  const [query, setQuery] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [openActionsId, setOpenActionsId] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<HistoryEntry | null>(null);
  const [syncing, setSyncing] = useState(false);
  const actions = useClipboardHistoryActions();
  const needle = query.trim().toLowerCase();
  const filtering = category !== 'all' || needle.length > 0 || pinnedOnly;
  const entries = snapshot.history;
  const tasks = buildSyncTasks(snapshot);
  const activeTaskCount = tasks.filter((task) => task.bucket === 'active').length;
  const retryingTaskCount = tasks.filter((task) => task.bucket === 'retrying').length;
  const unpinnedCount = useMemo(() => entries.filter((entry) => !entry.pinned).length, [entries]);

  const countEntries = useMemo(
    () => (pinnedOnly ? entries.filter((entry) => entry.pinned) : entries),
    [entries, pinnedOnly],
  );
  const categoryCounts = useMemo(
    () =>
      countEntries.reduce<Record<ContentCategory, number>>(
        (counts, entry) => {
          const key = contentCategoryOf(entry);
          counts[key] += 1;
          return counts;
        },
        { text: 0, link: 0, html: 0, rtf: 0, image: 0, color: 0, file: 0 },
      ),
    [countEntries],
  );
  const countFor = (key: ContentFilter): number => (key === 'all' ? countEntries.length : categoryCounts[key]);
  const visibleFilters = useMemo(
    () => FILTERS.filter((item) => item.key === 'all' || item.key === category || categoryCounts[item.key] > 0),
    [category, categoryCounts],
  );

  // Source-name matching only matters while searching. Keeping the snapshot
  // out of the dependency list for an empty query lets frequent transfer
  // progress updates reuse the (expensive) filtered array.
  const sourceSnapshot = needle.length > 0 ? snapshot : null;
  const filtered = useMemo(
    () =>
      entries.filter((entry) => {
        if (pinnedOnly && !entry.pinned) {
          return false;
        }
        if (category !== 'all' && contentCategoryOf(entry) !== category) {
          return false;
        }
        return sourceSnapshot === null || matchesQuery(sourceSnapshot, entry, needle);
      }),
    [entries, pinnedOnly, category, needle, sourceSnapshot],
  );

  const selectCategory = (next: ContentFilter) => {
    setCategory(next);
    setOpenActionsId(null);
  };

  const resetFilters = () => {
    setCategory('all');
    setQuery('');
    setPinnedOnly(false);
    setOpenActionsId(null);
  };

  // On Android, back clears one layer of list state (open row actions → search
  // text → category) before it is allowed to leave the app.
  useEffect(() => {
    if (!filtering && openActionsId === null) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (openActionsId !== null) {
        setOpenActionsId(null);
        return true;
      }
      if (query !== '') {
        setQuery('');
        return true;
      }
      if (category !== 'all') {
        setCategory('all');
        return true;
      }
      if (pinnedOnly) {
        setPinnedOnly(false);
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [category, filtering, openActionsId, pinnedOnly, query]);

  const setActionsOpen = (entryId: string, open: boolean) => {
    // Only clear when the closing row is still the open one. A row that was
    // displaced by a newer swipe finishes its close animation later; without
    // this guard that late callback would collapse the newly opened row too.
    setOpenActionsId((current) => (open ? entryId : current === entryId ? null : current));
  };

  const syncClipboard = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await runtime.sendClipboardRich();
      if (result === 'saved-local') {
        showToast(t('common:sensitive-content-saved-locally'), 'info');
        return;
      }
      showToast(t('common:current-clipboard-content-synced'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSyncing(false);
    }
  };

  const clearUnpinned = async () => {
    if (actions.busy !== null) return;
    const cleared = await actions.clearUnpinned();
    if (cleared) setConfirmingClear(false);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || actions.busy !== null) return;
    const deleted = await actions.deleteEntry(deleteTarget);
    if (deleted) {
      setDeleteTarget(null);
      setOpenActionsId(null);
    }
  };

  return (
    <>
      <PageList
        header={
          <PageHeader
            eyebrow={t('common:content-content')}
            title={t('common:content')}
            description={t('pages-history:content-list.description')}
            action={
              <View style={styles.headActions}>
                <Button
                  label={t('pages-history:history-list.sync-clipboard')}
                  size="small"
                  loading={syncing}
                  loadingText={t('pages-history:history-list.syncing')}
                  accessibilityLabel={t('pages-history:history-list.sync-current-clipboard')}
                  onPress={() => void syncClipboard()}
                />
                <Button
                  label={t('common:content-to-send')}
                  color="primary"
                  size="small"
                  accessibilityLabel={t('common:content-to-send')}
                  onPress={() => onCompose?.()}
                />
              </View>
            }
          />
        }
        beforeList={
          <>
            {onOpenTasks ? (
              <Card style={styles.taskEntryPanel}>
                <ListItem
                  testID="content-open-task-manager"
                  title={t('pages-history:content-list.task-manager')}
                  description={
                    activeTaskCount + retryingTaskCount > 0
                      ? t('pages-history:content-list.task-manager-description', {
                          0: activeTaskCount,
                          1: retryingTaskCount,
                        })
                      : t('pages-history:content-list.task-manager-empty')
                  }
                  prefix={<Icon name="sync" size={18} color={C.accent} />}
                  arrow
                  accessibilityLabel={t('pages-history:content-list.open-task-manager')}
                  onPress={onOpenTasks}
                />
              </Card>
            ) : null}
            <View style={styles.toolbar} testID="content-search-toolbar">
              <View style={styles.searchWrap}>
                <Input
                  style={styles.search}
                  value={query}
                  onChangeText={(value) => {
                    setQuery(value);
                    setOpenActionsId(null);
                  }}
                  placeholder={t('pages-history:content-list.search-placeholder')}
                  placeholderTextColor={C.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  accessibilityLabel={t('pages-history:content-list.search-label')}
                />
                {query.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('pages-history:content-list.clear-search')}
                    hitSlop={8}
                    onPress={() => {
                      setQuery('');
                      setOpenActionsId(null);
                    }}
                    style={styles.searchClear}
                  >
                    <Icon name="close" size={13} color={C.muted} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            <View style={styles.categoryHead}>
              <Text style={styles.categoryLabel}>{t('common:content-types')}</Text>
              <View style={styles.categoryMeta}>
                <Pressable
                  testID="content-pinned-only"
                  accessibilityRole="button"
                  accessibilityLabel={t('pages-history:history-list.pinned-only')}
                  accessibilityState={{ selected: pinnedOnly }}
                  hitSlop={6}
                  onPress={() => {
                    setPinnedOnly((current) => !current);
                    setOpenActionsId(null);
                  }}
                  style={[styles.pinnedToggle, pinnedOnly && styles.pinnedToggleActive]}
                >
                  <Icon name="pin" size={11} color={pinnedOnly ? C.gold : C.muted} active={pinnedOnly} />
                  <Text style={[styles.pinnedToggleText, pinnedOnly && styles.pinnedToggleTextActive]}>
                    {t('pages-history:history-list.pinned-only')}
                  </Text>
                </Pressable>
                <Text style={styles.resultCount}>
                  {filtering
                    ? t('pages-history:history-list.filtered-to-items', {
                        count: filtered.length,
                        0: filtered.length,
                      })
                    : t('pages-history:history-list.this-device-stores-entries', {
                        count: entries.length,
                        0: entries.length,
                      })}
                </Text>
              </View>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              testID="content-category-scroll"
              accessibilityRole="tablist"
              accessibilityLabel={t('common:content-types')}
              style={styles.filterScroll}
              contentContainerStyle={styles.filterRow}
            >
              {visibleFilters.map((item) => {
                const active = category === item.key;
                const count = countFor(item.key);
                return (
                  <Pressable
                    key={item.key}
                    testID={`content-category-${item.key}`}
                    accessibilityRole="tab"
                    accessibilityLabel={t('pages-history:history-list.entries', {
                      count: count,
                      0: t(item.label),
                      1: count,
                    })}
                    accessibilityState={{ selected: active }}
                    onPress={() => selectCategory(item.key)}
                    style={[styles.filter, active && styles.filterActive]}
                  >
                    <Text style={[styles.filterText, active && styles.filterTextActive]}>
                      {t(item.label)} {count}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            {filtered.length > 0 ? <View style={styles.listTopGap} /> : null}
            {filtered.length === 0 ? (
              <Card style={styles.listPanel}>
                <Empty
                  illustration={filtering ? 'search' : 'content'}
                  title={
                    entries.length === 0
                      ? t('pages-history:content-list.no-content-yet')
                      : t('pages-history:content-list.no-content-matches')
                  }
                  description={
                    entries.length === 0
                      ? t('pages-history:content-list.no-content-yet-description')
                      : t('pages-history:content-list.no-content-matches-description')
                  }
                  action={
                    filtering ? (
                      <Button
                        label={t('pages-history:content-list.reset-filters')}
                        size="small"
                        onPress={resetFilters}
                      />
                    ) : undefined
                  }
                />
              </Card>
            ) : null}
          </>
        }
        data={filtered}
        keyExtractor={(entry) => `${entry.id}-${entry.atMs}`}
        itemHeight={70}
        renderItem={(entry, index) => (
          <View
            style={[
              styles.listRow,
              index === 0 ? styles.listRowFirst : null,
              index === filtered.length - 1 ? styles.listRowLast : null,
            ]}
          >
            <ContentHistoryRow
              entry={entry}
              source={historySourceName(snapshot, entry)}
              busy={actions.busy}
              actionsOpen={openActionsId === entry.id}
              onActionsOpenChange={(open) => setActionsOpen(entry.id, open)}
              onActionsSwipeStart={() => setOpenActionsId(null)}
              onOpen={
                onOpenEntry
                  ? () => {
                      setOpenActionsId(null);
                      onOpenEntry(entry.id);
                    }
                  : undefined
              }
              onCopy={() => void actions.copyEntry(entry)}
              onShare={() => void actions.shareEntry(entry)}
              onDelete={() => setDeleteTarget(entry)}
              onTogglePin={() => void actions.togglePin(entry)}
            />
          </View>
        )}
        afterList={
          <>
            {filtered.length > 0 ? <View style={styles.listBottomGap} /> : null}
            <View style={styles.clearRow}>
              <Button
                label={t('pages-history:history-list.clear-content-history')}
                color="danger"
                size="small"
                disabled={actions.busy !== null || unpinnedCount === 0}
                accessibilityLabel={t('pages-history:history-list.clear-content-history')}
                onPress={() => setConfirmingClear(true)}
              />
            </View>

            <Text style={styles.footnote}>{t('pages-history:content-list.footnote')}</Text>
          </>
        }
      />
      <ConfirmDialog
        visible={confirmingClear}
        title={t('pages-history:history-list.clear-content-history-2')}
        description={t('pages-history:history-list.this-will-clear-unpinned-content-history-saved-on-this-phone-inc')}
        confirmLabel={
          actions.busy === 'clear'
            ? t('pages-history:history-list.clearing')
            : t('pages-history:history-list.clear-all')
        }
        busy={actions.busy !== null}
        onConfirm={() => void clearUnpinned()}
        onCancel={() => {
          if (actions.busy === null) {
            setConfirmingClear(false);
          }
        }}
      />

      <ConfirmDialog
        visible={deleteTarget !== null}
        title={t('common:delete-this-record-2')}
        description={
          deleteTarget?.kind === 'file'
            ? t('pages-history:history-list.this-will-remove-this-file-record-files-already-saved-on-this-de')
            : t('common:it-will-be-removed-from-this-devices-clipboard-history-and-cant')
        }
        confirmLabel={actions.busy === `delete:${deleteTarget?.id}` ? t('common:deleting') : t('common:confirm-delete')}
        busy={actions.busy !== null}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (actions.busy === null) {
            setDeleteTarget(null);
          }
        }}
      />
    </>
  );
}

export default HistoryListPage;
