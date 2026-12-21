import React, {useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import type {HistoryEntry} from '@/services/serialization';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {historySourceText, errorText, formatBytes, formatWhen} from '@/utils';
import {
  Button,
  DirectionTag,
  EmptyState,
  ErrorBanner,
  Panel,
  PageHeading,
} from '@/components';
import styles from './FileHistory.styles';

type DirectionFilter = 'all' | 'in' | 'out';

const FILTERS: Array<{key: DirectionFilter; label: string}> = [
  {key: 'all', label: '全部'},
  {key: 'in', label: '收到'},
  {key: 'out', label: '发送'},
];

function FileRow({
  entry,
  source,
  busy,
  onCopyPath,
}: {
  entry: HistoryEntry;
  source: string;
  busy: boolean;
  onCopyPath: () => void;
}) {
  const outgoing = entry.direction === 'out';
  return (
    <View style={styles.entry}>
      <View style={styles.entryTop}>
        <DirectionTag outgoing={outgoing} />
        <Text style={styles.fileName} numberOfLines={2}>
          {entry.name || '未命名文件'}
        </Text>
      </View>
      <Text style={styles.meta}>
        {formatWhen(entry.atMs)}
        {entry.size ? ` · ${formatBytes(entry.size)}` : ''}
        {` · ${source}`}
      </Text>
      {entry.path ? (
        <View style={styles.pathBox}>
          <Text style={styles.pathLabel}>已保存到</Text>
          <Text style={styles.path} selectable>
            {entry.path}
          </Text>
        </View>
      ) : null}
      {entry.path ? (
        <View style={styles.entryActions}>
          <Button
            label={busy ? '复制中…' : '复制路径'}
            variant="secondary"
            compact
            disabled={busy}
            accessibilityLabel="复制这个文件的保存路径"
            onPress={onCopyPath}
          />
        </View>
      ) : null}
    </View>
  );
}

function SummaryTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint: string;
}) {
  return (
    <View style={styles.summaryTile}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>{value}</Text>
      <Text style={styles.summaryHint}>{hint}</Text>
    </View>
  );
}

export function FileHistoryPage({
  snapshot,
  embedded = false,
}: {
  snapshot: RuntimeSnapshot;
  embedded?: boolean;
}) {
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const files = snapshot.history.filter(entry => entry.kind === 'file');
  const incoming = files.filter(entry => entry.direction === 'in').length;
  const outgoing = files.filter(entry => entry.direction === 'out').length;
  const filtered =
    direction === 'all'
      ? files
      : files.filter(entry => entry.direction === direction);

  const copyPath = async (entry: HistoryEntry) => {
    if (!entry.path || busyId !== null) return;
    setBusyId(entry.id);
    setError(null);
    setNotice(null);
    try {
      await runtime.copyToClipboard(entry.path);
      setNotice('已复制文件的保存路径。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      {!embedded ? (
        <PageHeading
          eyebrow="FILES · 文件"
          title="文件历史"
          description="查看本机发送和收到的文件记录与保存位置。"
        />
      ) : null}

      <View style={styles.summaryRow}>
        <SummaryTile label="收到" value={incoming} hint="已保存到本机" />
        <SummaryTile label="发送" value={outgoing} hint="发送给其他设备" />
      </View>

      <View style={styles.filterRow}>
        {FILTERS.map(filter => {
          const active = filter.key === direction;
          return (
            <Pressable
              key={filter.key}
              accessibilityRole="button"
              accessibilityState={{selected: active}}
              accessibilityLabel={
                filter.key === 'all'
                  ? '显示全部文件'
                  : filter.key === 'in'
                  ? '只看收到的文件'
                  : '只看发送的文件'
              }
              onPress={() => setDirection(filter.key)}
              style={[styles.filter, active && styles.filterActive]}>
              <Text
                style={[styles.filterText, active && styles.filterTextActive]}>
                {filter.label}
              </Text>
            </Pressable>
          );
        })}
        <Text style={styles.filterCount}>
          {direction === 'all'
            ? `共 ${files.length} 个`
            : `${filtered.length} 个`}
        </Text>
      </View>

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {error ? <ErrorBanner message={error} /> : null}

      <Panel style={styles.listPanel}>
        {filtered.length === 0 ? (
          <EmptyState
            glyph="▤"
            title={
              files.length === 0 ? '还没有文件记录。' : '当前筛选下没有文件。'
            }
            description={
              files.length === 0
                ? '收到或发送文件后，文件记录会显示在这里。'
                : '切换筛选项可查看其他文件。'
            }
          />
        ) : (
          filtered.map((entry, index) => (
            <View
              key={`${entry.id}-${entry.atMs}`}
              style={index > 0 ? styles.entryBorder : undefined}>
              <FileRow
                entry={entry}
                source={historySourceText(snapshot, entry)}
                busy={busyId !== null}
                onCopyPath={() => void copyPath(entry)}
              />
            </View>
          ))
        )}
      </Panel>
    </>
  );
}

export default FileHistoryPage;
