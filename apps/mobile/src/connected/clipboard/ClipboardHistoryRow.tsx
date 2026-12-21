import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {HistoryEntry} from '../../serialization';
import {clipboardKindLabel} from '../../deviceNames';
import {C} from '../../theme';
import {Button, DirectionTag, formatWhen} from '../../ui';

/**
 * One clipboard row: the content/meta block opens the detail page, while the
 * compact actions stay available without navigating away.
 */
export function ClipboardHistoryRow({
  entry,
  source,
  busy,
  onOpen,
  onCopy,
  onDelete,
  onTogglePin,
}: {
  entry: HistoryEntry;
  source: string;
  busy: string | null;
  onOpen: () => void;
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="查看剪贴板记录详情"
        onPress={onOpen}
        style={({pressed}) => [styles.content, pressed && styles.pressed]}>
        <View style={styles.entryTop}>
          <DirectionTag outgoing={outgoing} />
          <Text style={styles.meta}>{formatWhen(entry.atMs)}</Text>
          <Text style={styles.detailHint}>详情 ›</Text>
        </View>
        <Text style={styles.entryText} selectable numberOfLines={6}>
          {entry.text || '（空）'}
        </Text>
        <Text style={styles.meta}>
          {source}
          {entry.clipKind && entry.clipKind !== 'text'
            ? ` · ${clipboardKindLabel(entry.clipKind)}`
            : ''}
          {entry.sensitive ? ' · 敏感' : ''}
          {entry.pinned ? ' · 已置顶' : ''}
        </Text>
      </Pressable>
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
          label={pinBusy ? '正在更新…' : entry.pinned ? '取消置顶' : '置顶'}
          variant="ghost"
          compact
          disabled={busy !== null}
          accessibilityLabel={
            entry.pinned ? '取消置顶这条记录' : '置顶这条记录'
          }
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

const styles = StyleSheet.create({
  entry: {paddingHorizontal: 16, paddingVertical: 14},
  content: {borderRadius: 8},
  pressed: {opacity: 0.65},
  entryTop: {flexDirection: 'row', alignItems: 'center', gap: 8},
  detailHint: {
    marginLeft: 'auto',
    fontSize: 10.5,
    fontWeight: '600',
    color: C.accent,
  },
  entryText: {fontSize: 13, lineHeight: 20, color: C.ink, marginTop: 8},
  meta: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 5},
  entryActions: {flexDirection: 'row', gap: 4, marginTop: 9, marginLeft: -6},
});
