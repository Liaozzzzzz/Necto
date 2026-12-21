import React, {useState} from 'react';
import {Text, TextInput, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import type {HistoryEntry} from '@/services/serialization';
import {historySourceName, historySourceText} from '@/utils';
import {C} from '@/constants/theme';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Panel,
  PageHeading,
} from '@/components';
import {ui} from '@/styles/common.styles';
import {ClipboardHistoryRow} from '@/pages/history/components/clipboard-row';
import {useClipboardHistoryActions} from '@/hooks';
import styles from './ClipboardHistory.styles';

export function ClipboardHistoryPage({
  snapshot,
  embedded = false,
  onOpenEntry = () => undefined,
}: {
  snapshot: RuntimeSnapshot;
  embedded?: boolean;
  onOpenEntry?: (entryId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<HistoryEntry | null>(null);
  const actions = useClipboardHistoryActions();
  const busy = actions.busy;

  const textEntries = snapshot.history.filter(entry => entry.kind === 'text');
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? textEntries.filter(
        entry =>
          (entry.text || '').toLowerCase().includes(needle) ||
          historySourceName(snapshot, entry).toLowerCase().includes(needle),
      )
    : textEntries;
  const filtering = needle.length > 0;

  const clearText = async () => {
    if (busy !== null) return;
    await actions.clearText();
    setConfirmingClear(false);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || busy !== null) return;
    await actions.deleteEntry(deleteTarget);
    setDeleteTarget(null);
  };

  return (
    <>
      {!embedded ? (
        <PageHeading
          eyebrow="HISTORY · 剪贴板"
          title="剪贴板历史"
          description="查看、搜索和管理本机保存的剪贴板历史。置顶条目不会被自动清理。"
        />
      ) : null}

      <View style={styles.toolbar}>
        <TextInput
          style={[ui.input, styles.search]}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索文字内容或设备名称…"
          placeholderTextColor={C.faint}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="搜索剪贴板历史"
        />
        <Button
          label="清空历史"
          variant="ghost"
          compact
          disabled={busy !== null || textEntries.length === 0}
          accessibilityLabel="清空剪贴板历史"
          onPress={() => setConfirmingClear(true)}
        />
      </View>
      <Text style={styles.count}>
        {filtering
          ? `筛选出 ${filtered.length} 条`
          : `本机保存 ${textEntries.length} 条剪贴板记录`}
      </Text>

      <Panel style={styles.listPanel}>
        {filtered.length === 0 ? (
          <EmptyState
            glyph={filtering ? '⌕' : '☰'}
            title={filtering ? '没有找到匹配的内容。' : '剪贴板历史还是空的。'}
            description={
              filtering
                ? '换一个关键词试试；搜索会在本机已保存的文字和设备名称中进行。'
                : '收到或发出的文本会出现在这里；从其他应用分享文本给 Necto 也会记入剪贴板历史。'
            }
          />
        ) : (
          filtered.map((entry, index) => (
            <View
              key={`${entry.id}-${entry.atMs}`}
              style={index > 0 ? styles.entryBorder : undefined}>
              <ClipboardHistoryRow
                entry={entry}
                source={historySourceText(snapshot, entry)}
                busy={busy}
                onOpen={() => onOpenEntry(entry.id)}
                onCopy={() => void actions.copyEntry(entry)}
                onDelete={() => setDeleteTarget(entry)}
                onTogglePin={() => void actions.togglePin(entry)}
              />
            </View>
          ))
        )}
      </Panel>

      <Text style={styles.footnote}>
        收到的普通文字会自动放进系统剪贴板；敏感内容只保存在历史里，可点「复制」手动放回。
      </Text>

      <ConfirmDialog
        visible={confirmingClear}
        title="清空剪贴板历史？"
        description="将清空这台手机保存的未置顶剪贴板记录，已置顶条目和文件历史不受影响。此操作无法撤销。"
        confirmLabel={busy === 'clear' ? '正在清空…' : '确认清空'}
        busy={busy !== null}
        onConfirm={() => void clearText()}
        onCancel={() => {
          if (busy === null) {
            setConfirmingClear(false);
          }
        }}
      />

      <ConfirmDialog
        visible={deleteTarget !== null}
        title="删除这条记录？"
        description="删除后将从本机剪贴板历史中移除，且无法恢复。"
        confirmLabel={
          busy === `delete:${deleteTarget?.id}` ? '删除中…' : '确认删除'
        }
        busy={busy !== null}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (busy === null) {
            setDeleteTarget(null);
          }
        }}
      />
    </>
  );
}

export default ClipboardHistoryPage;
