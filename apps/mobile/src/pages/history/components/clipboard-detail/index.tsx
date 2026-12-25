import React, {useState} from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {clipboardKindLabel, historySourceName, formatDateTime} from '@/utils';
import {C} from '@/constants/theme';
import {
  Button,
  Chevron,
  ConfirmDialog,
  DirectionTag,
  EmptyState,
  PageHeading,
  Panel,
} from '@/components';
import {ui} from '@/styles/common.styles';
import {useClipboardHistoryActions} from '@/hooks';
import styles from './styles';

function BackButton({onPress}: {onPress: () => void}) {
  return (
    <View style={styles.backRow}>
      <Button
        label="返回历史"
        variant="ghost"
        compact
        accessibilityLabel="返回剪贴板历史"
        icon={<Chevron direction="left" color={C.accent} size={6} />}
        onPress={onPress}
      />
    </View>
  );
}

function MetaRow({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.metaRow}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue} selectable>
        {value}
      </Text>
    </View>
  );
}

/**
 * Clipboard detail page, mirroring the desktop detail pane: full content,
 * source device, format and the copy/pin/delete actions in one place.
 */
export function ClipboardDetail({
  snapshot,
  entryId,
  onBack,
  onDeleted,
}: {
  snapshot: RuntimeSnapshot;
  entryId: string;
  onBack: () => void;
  onDeleted?: () => void;
}) {
  const entry = snapshot.history.find(
    candidate => candidate.id === entryId && candidate.kind === 'text',
  );
  const actions = useClipboardHistoryActions();
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  if (!entry) {
    return (
      <>
        <BackButton onPress={onBack} />
        <PageHeading
          eyebrow="HISTORY · 剪贴板详情"
          title="剪贴板详情"
          description="查看完整内容，并将它放回系统剪贴板。"
        />
        <Panel>
          <EmptyState
            glyph="○"
            title="这条记录已经不在历史中。"
            description="它可能已被删除或清理，请返回剪贴板历史查看其他记录。"
          />
        </Panel>
      </>
    );
  }

  const outgoing = entry.direction === 'out';
  const copyBusy = actions.busy === `copy:${entry.id}`;
  const pinBusy = actions.busy === `pin:${entry.id}`;
  const deleteBusy = actions.busy === `delete:${entry.id}`;
  const kind = clipboardKindLabel(entry.clipKind);
  const hasContent = Boolean(entry.text || entry.payloadBase64);
  const deliveryLabel = entry.deliveryState === 'rejected'
    ? '已拒绝'
    : entry.deliveryState === 'delivered'
      ? '已送达'
      : entry.deliveryState === 'skipped'
      ? '已跳过'
      : entry.deliveryState === 'failed'
        ? '发送失败'
        : entry.deliveryState === 'expired'
          ? '已过期'
          : entry.deliveryState === 'partial_expired'
            ? '部分过期'
            : entry.direction === 'out' && entry.deliveryState === 'pending' ? '待发送' : '';
  const deliveryReason = entry.deliveryReason?.startsWith('catch_up_disabled')
    ? '接收方关闭了重连补齐。'
    : entry.deliveryReason?.startsWith('partial_expired')
      ? '部分设备副本已过期。'
      : entry.deliveryReason?.startsWith('delivery_expired')
        ? '投递已过期。'
    : entry.deliveryReason?.startsWith('receive_disabled')
      ? '接收方关闭了这类内容的接收。'
      : entry.deliveryReason?.startsWith('send_disabled')
        ? '本机关闭了这类内容的发送。'
        : entry.deliveryReason?.startsWith('recipient_removed')
          ? '收件人已移出设备网络。' : '';

  const deleteEntry = async () => {
    if (actions.busy !== null) return;
    const deleted = await actions.deleteEntry(entry);
    setConfirmingDelete(false);
    if (deleted) {
      (onDeleted ?? onBack)();
    }
  };

  return (
    <>
      <BackButton onPress={onBack} />
      <PageHeading
        eyebrow="HISTORY · 剪贴板详情"
        title="剪贴板详情"
        description="查看完整内容，并将它放回系统剪贴板。"
      />

      <Panel>
        <View style={styles.badgeRow}>
          <DirectionTag outgoing={outgoing} />
          <View style={styles.kindBadge}>
            <Text style={styles.kindBadgeText}>{kind}</Text>
          </View>
          {entry.pinned ? <Text style={styles.pinnedBadge}>已置顶</Text> : null}
        </View>

        {entry.sensitive ? (
          <View style={styles.sensitiveBox}>
            <Text style={styles.sensitiveText}>
              敏感内容：已保存在本机历史中，但不会自动写入剪贴板或发送；可点「复制」手动放回。
            </Text>
          </View>
        ) : null}

        <Text style={styles.content} selectable>
          {entry.text || '（空）'}
        </Text>

        <View style={styles.metaBox}>
          <MetaRow label="来源" value={historySourceName(snapshot, entry)} />
          <MetaRow label="收录时间" value={formatDateTime(entry.atMs)} />
          <MetaRow label="格式" value={kind} />
          {deliveryLabel ? (
            <MetaRow
              label="送达状态"
              value={deliveryReason ? `${deliveryLabel} · ${deliveryReason}` : deliveryLabel}
            />
          ) : null}
        </View>

        <View style={styles.primaryAction}>
          <Button
            label={copyBusy ? '复制中…' : '复制'}
            variant="primary"
            disabled={!hasContent || actions.busy !== null}
            accessibilityLabel="复制这条记录到剪贴板"
            onPress={() => void actions.copyEntry(entry)}
            style={styles.flexButton}
          />
        </View>
        <View style={styles.secondaryActions}>
          <Button
            label={pinBusy ? '正在更新…' : entry.pinned ? '取消置顶' : '置顶'}
            variant="secondary"
            disabled={actions.busy !== null}
            accessibilityLabel={
              entry.pinned ? '取消置顶这条记录' : '置顶这条记录'
            }
            onPress={() => void actions.togglePin(entry)}
            style={styles.flexButton}
          />
          <Button
            label={deleteBusy ? '删除中…' : '删除'}
            variant="danger"
            disabled={actions.busy !== null}
            accessibilityLabel="删除这条记录"
            onPress={() => setConfirmingDelete(true)}
            style={styles.flexButton}
          />
        </View>

        <Text style={ui.footnote}>
          「复制」只会写入系统剪贴板，不会自动粘贴到其他应用，也不会发送到其他设备。
        </Text>
      </Panel>

      <ConfirmDialog
        visible={confirmingDelete}
        title="删除这条记录？"
        description="删除后将从本机剪贴板历史中移除，且无法恢复。"
        confirmLabel={deleteBusy ? '删除中…' : '确认删除'}
        busy={actions.busy !== null}
        onConfirm={() => void deleteEntry()}
        onCancel={() => {
          if (actions.busy === null) {
            setConfirmingDelete(false);
          }
        }}
      />
    </>
  );
}
