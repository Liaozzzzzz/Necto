import React, {useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'react-native';
import type {HistoryEntry} from '../serialization';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {C} from '../theme';
import {
  Button,
  DirectionTag,
  EmptyState,
  ErrorBanner,
  Panel,
  PageHeading,
  errorText,
  formatWhen,
  ui,
} from '../ui';

function HistoryRow({
  entry,
  busy,
  onCopy,
  onDelete,
  onTogglePin,
}: {
  entry: HistoryEntry;
  busy: string | null;
  onCopy: () => void;
  onDelete: () => void;
  onTogglePin: () => void;
}) {
  const outgoing = entry.direction === 'out';
  const copyBusy = busy === `copy:${entry.id}`;
  const deleteBusy = busy === `delete:${entry.id}`;
  const pinBusy = busy === `pin:${entry.id}`;
  return (
    <View style={styles.entry}>
      <View style={styles.entryTop}>
        <DirectionTag outgoing={outgoing} />
        <Text style={styles.meta}>{formatWhen(entry.atMs)}</Text>
      </View>
      <Text style={styles.entryText} selectable numberOfLines={6}>
        {entry.text || '（空）'}
      </Text>
      <Text style={styles.meta}>
        {entry.from ? `来自 ${entry.from}` : '发送给同一设备组的其他设备'}
        {entry.clipKind && entry.clipKind !== 'text' ? ` · ${entry.clipKind.toUpperCase()}` : ''}
        {entry.sensitive ? ' · 敏感' : ''}
        {entry.pinned ? ' · 已置顶' : ''}
      </Text>
      <View style={styles.entryActions}>
        <Button
          label={copyBusy ? '复制中…' : '复制'}
          variant="secondary"
          compact
          disabled={(!entry.text && !entry.payloadBase64) || busy !== null}
          accessibilityLabel="复制这条记录到剪贴板"
          onPress={onCopy}
        />
        <Button
          label={
            pinBusy ? '正在更新…' : entry.pinned ? '取消置顶' : '置顶'
          }
          variant="ghost"
          compact
          disabled={busy !== null}
          accessibilityLabel={entry.pinned ? '取消置顶这条记录' : '置顶这条记录'}
          onPress={onTogglePin}
        />
        <Button
          label={deleteBusy ? '删除中…' : '删除'}
          variant="ghost"
          compact
          disabled={busy !== null}
          accessibilityLabel="删除这条记录"
          onPress={onDelete}
        />
      </View>
    </View>
  );
}

export function HistoryTab({
  snapshot,
  embedded = false,
}: {
  snapshot: RuntimeSnapshot;
  embedded?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const textEntries = snapshot.history.filter(entry => entry.kind === 'text');
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? textEntries.filter(
        entry =>
          (entry.text || '').toLowerCase().includes(needle) ||
          (entry.from || '').toLowerCase().includes(needle),
      )
    : textEntries;
  const filtering = needle.length > 0;

  const copyEntry = async (entry: HistoryEntry) => {
    if ((!entry.text && !entry.payloadBase64) || busy !== null) return;
    setBusy(`copy:${entry.id}`);
    setError(null);
    setNotice(null);
    try {
      await runtime.copyHistoryEntry(entry);
      setNotice('已复制到系统剪贴板。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const deleteEntry = async (entry: HistoryEntry) => {
    if (busy !== null) return;
    setBusy(`delete:${entry.id}`);
    setError(null);
    setNotice(null);
    try {
      await runtime.removeHistoryEntry(entry.id);
      setNotice('已删除这条剪贴板记录。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const togglePin = async (entry: HistoryEntry) => {
    if (busy !== null) return;
    setBusy(`pin:${entry.id}`);
    setError(null);
    try {
      await runtime.toggleHistoryPin(entry.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  };

  const clearText = async () => {
    if (busy !== null) return;
    setBusy('clear');
    setError(null);
    setNotice(null);
    try {
      const removed = await runtime.clearTextHistory();
      setConfirmingClear(false);
      setNotice(`已清空 ${removed} 条剪贴板记录；文件历史不受影响。`);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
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
          placeholder="搜索文字内容或设备 ID…"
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

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {error ? <ErrorBanner message={error} /> : null}

      <Panel style={styles.listPanel}>
        {filtered.length === 0 ? (
          <EmptyState
            glyph={filtering ? '⌕' : '☰'}
            title={filtering ? '没有找到匹配的内容。' : '剪贴板历史还是空的。'}
            description={
              filtering
                ? '换一个关键词试试；搜索只会在本机已保存的文字中进行。'
                : '收到或发出的文本会出现在这里；从其他应用分享文本给 Necto 也会记入剪贴板历史。'
            }
          />
        ) : (
          filtered.map((entry, index) => (
            <View
              key={`${entry.id}-${entry.atMs}`}
              style={index > 0 ? styles.entryBorder : undefined}>
              <HistoryRow
                entry={entry}
                busy={busy}
                onCopy={() => void copyEntry(entry)}
                onDelete={() => void deleteEntry(entry)}
                onTogglePin={() => void togglePin(entry)}
              />
            </View>
          ))
        )}
      </Panel>

      <Text style={styles.footnote}>
        收到的文字会自动放进系统剪贴板；如果剪贴板中的重要内容被覆盖，可以在上方找到并再次复制。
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
  notice: {fontSize: 11, lineHeight: 16, color: C.accent, marginTop: 9},
  listPanel: {padding: 0, marginTop: 12, overflow: 'hidden'},
  entry: {paddingHorizontal: 16, paddingVertical: 14},
  entryBorder: {borderTopWidth: 1, borderTopColor: C.divider},
  entryTop: {flexDirection: 'row', alignItems: 'center', gap: 8},
  entryText: {fontSize: 13, lineHeight: 20, color: C.ink, marginTop: 8},
  meta: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 5},
  entryActions: {flexDirection: 'row', gap: 4, marginTop: 9, marginLeft: -6},
  footnote: {
    fontSize: 10,
    lineHeight: 16,
    color: C.faint,
    paddingHorizontal: 4,
  },
});
