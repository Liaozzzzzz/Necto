import React from 'react';
import {Pressable, Text, View} from 'react-native';
import type {HistoryEntry} from '@/services/serialization';
import {clipboardKindLabel, formatWhen} from '@/utils';
import {C} from '@/constants/theme';
import {Button, Chevron, DirectionTag} from '@/components';
import styles from './styles';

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
          <Text style={styles.topMeta}>{formatWhen(entry.atMs)}</Text>
          <View style={styles.detailHint}>
            <Text style={styles.detailHintText}>详情</Text>
            <Chevron direction="right" color={C.accent} size={6} />
          </View>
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
          {entry.direction === 'out' && entry.deliveryState === 'rejected' ? ' · 已拒绝' : ''}
          {entry.direction === 'out' && entry.deliveryState === 'delivered' ? ' · 已送达' : ''}
          {entry.direction === 'out' && entry.deliveryState === 'pending' ? ' · 待发送' : ''}
          {entry.direction === 'out' && entry.deliveryState === 'expired' ? ' · 已过期' : ''}
          {entry.direction === 'out' && entry.deliveryState === 'partial_expired' ? ' · 部分过期' : ''}
        </Text>
      </Pressable>
      <View style={styles.entryActions}>
        <Button
          label={copyBusy ? '复制中…' : '复制'}
          variant="primary"
          compact
          style={styles.copyButton}
          disabled={(!entry.text && !entry.payloadBase64) || busy !== null}
          accessibilityLabel="复制这条记录到剪贴板"
          onPress={onCopy}
        />
        <Button
          label={pinBusy ? '正在更新…' : entry.pinned ? '取消置顶' : '置顶'}
          variant="secondary"
          compact
          disabled={busy !== null}
          accessibilityLabel={
            entry.pinned ? '取消置顶这条记录' : '置顶这条记录'
          }
          onPress={onTogglePin}
        />
        <Button
          label={deleteBusy ? '删除中…' : '删除'}
          variant="danger"
          compact
          disabled={busy !== null}
          accessibilityLabel="删除这条记录"
          onPress={onDelete}
        />
      </View>
    </View>
  );
}
