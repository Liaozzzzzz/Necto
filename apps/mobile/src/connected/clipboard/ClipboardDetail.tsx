import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '../../runtime';
import {clipboardKindLabel, historySourceName} from '../../deviceNames';
import {C} from '../../theme';
import {
  Button,
  DirectionTag,
  EmptyState,
  PageHeading,
  Panel,
  formatDateTime,
  ui,
} from '../../ui';
import {useClipboardHistoryActions} from './useClipboardHistoryActions';

function BackButton({onPress}: {onPress: () => void}) {
  return (
    <View style={styles.backRow}>
      <Button
        label="‹ 返回历史"
        variant="ghost"
        compact
        accessibilityLabel="返回剪贴板历史"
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

  const deleteEntry = async () => {
    if (await actions.deleteEntry(entry)) {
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
            onPress={() => void deleteEntry()}
            style={styles.flexButton}
          />
        </View>

        <Text style={ui.footnote}>
          「复制」只会写入系统剪贴板，不会自动粘贴到其他应用，也不会发送到其他设备。
        </Text>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  backRow: {alignItems: 'flex-start', marginLeft: -8, marginBottom: 2},
  badgeRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  kindBadge: {
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    backgroundColor: C.paperQuiet,
    borderWidth: 1,
    borderColor: C.line,
  },
  kindBadgeText: {fontSize: 10, fontWeight: '700', color: C.muted},
  pinnedBadge: {
    fontSize: 10,
    fontWeight: '700',
    color: C.gold,
    marginLeft: 'auto',
  },
  sensitiveBox: {
    backgroundColor: C.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(164,70,54,0.18)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginTop: 12,
  },
  sensitiveText: {fontSize: 11, lineHeight: 17, color: C.danger},
  content: {
    fontSize: 14,
    lineHeight: 22,
    color: C.ink,
    marginTop: 14,
    marginBottom: 4,
  },
  metaBox: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: C.divider,
    marginTop: 12,
    paddingVertical: 4,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    paddingVertical: 6,
  },
  metaLabel: {fontSize: 10.5, color: C.faint},
  metaValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
    color: C.ink,
  },
  primaryAction: {flexDirection: 'row', marginTop: 14},
  secondaryActions: {flexDirection: 'row', gap: 10, marginTop: 10},
  flexButton: {flex: 1},
});
