import React, {useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'react-native';
import type {RuntimeSnapshot} from '../runtime';
import {historySourceName, historySourceText} from '../deviceNames';
import {C} from '../theme';
import {Button, EmptyState, Panel, PageHeading, ui} from '../ui';
import {ClipboardHistoryRow} from './clipboard/ClipboardHistoryRow';
import {useClipboardHistoryActions} from './clipboard/useClipboardHistoryActions';

export function HistoryTab({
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
    if (await actions.clearText()) setConfirmingClear(false);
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
          label={confirmingClear ? '取消' : '清空历史'}
          variant={confirmingClear ? 'secondary' : 'ghost'}
          compact
          disabled={
            busy !== null || (textEntries.length === 0 && !confirmingClear)
          }
          accessibilityLabel={confirmingClear ? '取消清空' : '清空剪贴板历史'}
          onPress={() => setConfirmingClear(value => !value)}
        />
      </View>
      <Text style={styles.count}>
        {filtering
          ? `筛选出 ${filtered.length} 条`
          : `本机保存 ${textEntries.length} 条剪贴板记录`}
      </Text>

      {confirmingClear ? (
        <View style={styles.confirmBox}>
          <Text style={styles.confirmText}>
            将清空这台手机保存的未置顶剪贴板记录，已置顶条目和文件历史不受影响。此操作无法撤销。
          </Text>
          <View style={ui.row}>
            <Button
              label="取消"
              variant="secondary"
              compact
              onPress={() => setConfirmingClear(false)}
              style={styles.flexButton}
            />
            <Button
              label={busy === 'clear' ? '正在清空…' : '确认清空'}
              variant="danger"
              compact
              disabled={busy !== null}
              onPress={() => void clearText()}
              style={styles.flexButton}
            />
          </View>
        </View>
      ) : null}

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
                onDelete={() => void actions.deleteEntry(entry)}
                onTogglePin={() => void actions.togglePin(entry)}
              />
            </View>
          ))
        )}
      </Panel>

      <Text style={styles.footnote}>
        收到的普通文字会自动放进系统剪贴板；敏感内容只保存在历史里，可点「复制」手动放回。
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  flexButton: {flex: 1},
  toolbar: {flexDirection: 'row', alignItems: 'center', gap: 8},
  search: {flex: 1, paddingVertical: 9},
  count: {fontSize: 10.5, color: C.faint, marginTop: 7, marginBottom: 2},
  confirmBox: {
    backgroundColor: C.goldSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(183,122,34,0.28)',
    padding: 12,
    marginTop: 10,
  },
  confirmText: {fontSize: 11.5, lineHeight: 17, color: C.ink, marginBottom: 9},
  listPanel: {padding: 0, marginTop: 12, overflow: 'hidden'},
  entryBorder: {borderTopWidth: 1, borderTopColor: C.divider},
  footnote: {
    fontSize: 10,
    lineHeight: 16,
    color: C.faint,
    paddingHorizontal: 4,
  },
});
