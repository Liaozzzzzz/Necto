import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { HistoryEntry } from '@/services/serialization';
import { CONTENT_CATEGORY_LABELS, contentCategoryOf, formatWhen } from '@/utils';
import { C } from '@/constants/theme';
import { Icon, SwipeAction, Tag, type SwipeActionItem } from '@/components';
import { ContentVisual } from '@/pages/history/components/content-visual';
import {
  transferReceiveStatusColor,
  transferReceiveStatusLabel,
  transferStatusColor,
  transferStatusLabel,
} from '@/utils/transfer-status';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

type ActionKind = 'copy' | 'share' | 'pin' | 'delete';

interface ContentHistoryRowProps {
  entry: HistoryEntry;
  source: string;
  busy: string | null;
  actionsOpen: boolean;
  onActionsOpenChange: (open: boolean) => void;
  onActionsSwipeStart?: () => void;
  onOpen?: () => void;
  onCopy?: () => void;
  onShare?: () => void;
  onDelete: () => void;
  onTogglePin: () => void;
}

function ActionGlyph({ kind, color, pinned = false }: { kind: ActionKind; color: string; pinned?: boolean }) {
  return <Icon name={kind} size={16} color={color} active={kind === 'pin' && pinned} />;
}

/**
 * Content-specific row content. The gesture, tray and action button layout
 * live in the shared SwipeAction; this component only supplies the content
 * visual, the three information rows and the content-specific actions.
 */
function ContentHistoryRowImpl({
  entry,
  source,
  busy,
  actionsOpen,
  onActionsOpenChange,
  onActionsSwipeStart,
  onOpen,
  onCopy,
  onShare,
  onDelete,
  onTogglePin,
}: ContentHistoryRowProps) {
  const { t } = useTranslation();
  const isFile = entry.kind === 'file';
  const copyBusy = busy === `copy:${entry.id}`;
  const shareBusy = busy === `share:${entry.id}`;
  const deleteBusy = busy === `delete:${entry.id}`;
  const pinBusy = busy === `pin:${entry.id}`;
  const category = contentCategoryOf(entry);
  const deliveryPeers = entry.direction === 'out' ? Object.values(entry.deliveryPeers ?? {}) : [];
  const deliveredPeers = deliveryPeers.filter((peer) => peer.state === 'delivered').length;
  const outgoingStatusText =
    entry.direction === 'out' && entry.deliveryState
      ? `${transferStatusLabel(t, entry.deliveryState, entry.deliveryReason)}${
          deliveryPeers.length > 1 && deliveredPeers > 0 && entry.deliveryState !== 'delivered'
            ? ` ${deliveredPeers}/${deliveryPeers.length}`
            : ''
        }`
      : '';
  const incomingState =
    entry.direction === 'in' ? (entry.receiveState ?? (entry.kind === 'file' ? undefined : 'received')) : undefined;
  const rowStatusText = entry.direction === 'in' ? transferReceiveStatusLabel(t, incomingState) : outgoingStatusText;
  const rowStatusColor =
    entry.direction === 'in' ? transferReceiveStatusColor(incomingState) : transferStatusColor(entry.deliveryState);

  const title = isFile
    ? entry.name || t('common:unnamed-file')
    : entry.text?.replace(/\s+/g, ' ').trim() || t(CONTENT_CATEGORY_LABELS[category]);
  const direction =
    entry.direction === 'local'
      ? t('common:this-device')
      : entry.direction === 'out'
        ? t('common:send')
        : t('components:direction-tag.index.received');
  const directionLabel = entry.direction === 'in' ? t('utils:device-names.from', { 0: source }) : direction;
  const kindLabel = t(CONTENT_CATEGORY_LABELS[category]);
  const accessibilityHint = `${title} · ${direction} · ${kindLabel}${entry.pinned ? ` · ${t('common:pinned')}` : ''}`;
  const firstActionAccessibilityLabel = isFile
    ? `${t('common:share')} ${entry.name || t('common:files')}`
    : t('common:copy-this-entry-to-the-clipboard');
  const pinAccessibilityLabel = isFile
    ? `${entry.pinned ? t('common:unpin') : t('common:pin')} ${entry.name || t('common:files')}`
    : entry.pinned
      ? t('common:unpin-this-entry')
      : t('common:pin-this-record');
  const deleteAccessibilityLabel = isFile
    ? t('pages-history:components.content-row.index.delete-record', {
        0: entry.name || t('common:files'),
      })
    : t('common:delete-this-record');
  const firstActionDisabled =
    busy !== null || (isFile ? !entry.path || !onShare : (!entry.text && !entry.payloadBase64) || !onCopy);

  const actions: SwipeActionItem[] = [
    {
      key: isFile ? 'share' : 'copy',
      label: isFile ? t('common:share') : t('common:copy'),
      accessibilityLabel: firstActionAccessibilityLabel,
      icon: (color) => <ActionGlyph kind={isFile ? 'share' : 'copy'} color={color} />,
      onPress: () => {
        onActionsOpenChange(false);
        if (isFile) {
          onShare?.();
        } else {
          onCopy?.();
        }
      },
      tone: 'primary',
      disabled: firstActionDisabled,
      busy: isFile ? shareBusy : copyBusy,
      testID: isFile ? `content-share-${entry.id}` : `content-copy-${entry.id}`,
    },
    {
      key: 'pin',
      label: entry.pinned ? t('common:unpin') : t('common:pin'),
      accessibilityLabel: pinAccessibilityLabel,
      icon: (color) => <ActionGlyph kind="pin" color={color} pinned={entry.pinned === true} />,
      onPress: () => {
        onActionsOpenChange(false);
        onTogglePin();
      },
      tone: entry.pinned ? 'gold' : 'secondary',
      disabled: busy !== null,
      busy: pinBusy,
      testID: `content-pin-${entry.id}`,
    },
    {
      key: 'delete',
      label: t('common:delete'),
      accessibilityLabel: deleteAccessibilityLabel,
      icon: (color) => <ActionGlyph kind="delete" color={color} />,
      onPress: () => {
        onActionsOpenChange(false);
        onDelete();
      },
      tone: 'danger',
      disabled: busy !== null,
      busy: deleteBusy,
      testID: `content-delete-${entry.id}`,
    },
  ];

  const content = (
    <>
      <ContentVisual entry={entry} />
      <View style={styles.info}>
        <View testID={`content-title-row-${entry.id}`} style={styles.titleRow}>
          <Text
            testID={`content-title-text-${entry.id}`}
            style={[styles.title, isFile && styles.fileName]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {title}
          </Text>
          {entry.pinned ? (
            <Icon testID={`content-pinned-${entry.id}`} name="pin" color={C.gold} size={13} active />
          ) : null}
        </View>
        <View style={styles.statusRow}>
          <Text style={styles.time}>{formatWhen(entry.atMs)}</Text>
          <Text style={styles.dot}>·</Text>
          {entry.direction !== 'local' ? (
            <Icon name={entry.direction === 'out' ? 'sent' : 'received'} color={C.muted} size={11} />
          ) : null}
          <Text style={styles.source} numberOfLines={1}>
            {directionLabel}
          </Text>
          {rowStatusText ? (
            <>
              <Text style={styles.dot}>·</Text>
              <Text
                testID={`content-row-status-${entry.id}`}
                style={[styles.transferStatus, { color: rowStatusColor }]}
                numberOfLines={1}
              >
                {rowStatusText}
              </Text>
            </>
          ) : null}
          {entry.sensitive ? (
            <Tag tone="danger" size="small" style={styles.sensitiveTag}>
              {t('pages-history:components.content-row.index.sensitive')}
            </Tag>
          ) : null}
        </View>
      </View>
      <View style={styles.detailsColumn} pointerEvents="none">
        {onOpen ? (
          <View testID={`content-detail-arrow-${entry.id}`} style={styles.detailArrow}>
            <Icon name="chevron-right" color={C.faint} size={16} />
          </View>
        ) : null}
      </View>
    </>
  );

  return (
    <View testID={`content-row-${entry.id}`} style={styles.swipeRow}>
      <SwipeAction
        actions={actions}
        open={actionsOpen}
        onOpenChange={onActionsOpenChange}
        onSwipeStart={onActionsSwipeStart}
        actionsTestID={`content-actions-${entry.id}`}
      >
        {onOpen ? (
          <Pressable
            testID={`content-row-body-${entry.id}`}
            accessibilityRole="button"
            accessibilityLabel={t('pages-history:components.content-row.index.view-details')}
            accessibilityHint={accessibilityHint}
            accessibilityState={{ expanded: actionsOpen }}
            accessibilityActions={
              actionsOpen
                ? undefined
                : [
                    {
                      name: 'longpress',
                      label: t('pages-history:components.content-row.index.show-actions'),
                    },
                  ]
            }
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === 'longpress' && !actionsOpen) {
                onActionsOpenChange(true);
              }
            }}
            onPress={() => {
              if (actionsOpen) {
                onActionsOpenChange(false);
              } else {
                onOpen();
              }
            }}
            style={({ pressed }) => [styles.content, pressed && styles.contentPressed]}
          >
            {content}
          </Pressable>
        ) : (
          <View style={styles.content}>{content}</View>
        )}
      </SwipeAction>
    </View>
  );
}

/**
 * Runtime snapshots often update transfer state while the list is stationary.
 * Keep unchanged rows out of that render pass; action callbacks are deliberately
 * ignored because they are recreated by the page but always close over the
 * same row id.
 */
export const ContentHistoryRow = React.memo(
  ContentHistoryRowImpl,
  (previous, next) =>
    previous.entry === next.entry &&
    previous.source === next.source &&
    previous.busy === next.busy &&
    previous.actionsOpen === next.actionsOpen,
);

export default ContentHistoryRow;
