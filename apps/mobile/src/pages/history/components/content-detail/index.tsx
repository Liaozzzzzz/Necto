import React, {useEffect, useState} from 'react';
import {Image, Pressable, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {toHex, type DeliveryOutcome, type HistoryEntry} from '@/services/serialization';
import {
  CONTENT_CATEGORY_LABELS,
  clipboardKindLabel,
  contentCategoryOf,
  errorText,
  formatBytes,
  formatDateTime,
  historySourceName,
  peerDisplayName,
  shortId,
} from '@/utils';
import {
  deliveryReasonText,
  transferStatusColor as deliveryStateColor,
  transferStatusLabel as deliveryStateLabel,
} from '@/utils/transfer-status';
import {
  Button,
  ConfirmDialog,
  DirectionTag,
  EmptyState,
  PageHeading,
  PageScroll,
  Panel,
  Tag,
  useAppToast,
} from '@/components';
import {ui} from '@/styles/common.styles';
import {useClipboardHistoryActions, useHistoryImageUri} from '@/hooks';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

function transferPercent(done: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((done / total) * 100)));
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

function receiveStateLabel(
  t: (key: string) => string,
  state: NonNullable<HistoryEntry['receiveState']>,
): string {
  switch (state) {
    case 'received':
      return t('pages-history:components.content-detail.index.received');
    case 'declined':
      return t('pages-history:components.content-detail.index.receiver-declined');
    case 'cancelled':
      return t('pages-history:components.content-detail.index.cancelled');
    default:
      return t('pages-history:components.content-detail.index.send-failed');
  }
}

/**
 * Detail page shared by every local content type. The header and metadata come
 * first, followed by delivery records and the full format-specific content.
 * Actions live in PageScroll's fixed footer so a long clip never pushes them
 * out of reach. Text-like entries show the full content, images and saved image
 * files show a full preview, and non-image files show their saved path.
 */
export function ContentDetail({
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
  const {t} = useTranslation();
  const {showToast} = useAppToast();
  const entry = snapshot.history.find(candidate => candidate.id === entryId);
  const actions = useClipboardHistoryActions();
  const imageUri = useHistoryImageUri(entry);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [declining, setDeclining] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [entry?.id, imageUri]);

  useEffect(() => {
    setDeclining(false);
  }, [entry?.id]);

  if (!entry) {
    return (
      <PageScroll
        header={
          <PageHeading
            eyebrow={t('pages-history:components.content-detail.index.clipboard-clipboard-details')}
            title={t('pages-history:components.content-detail.index.clipboard-details')}
            description={t('pages-history:components.content-detail.index.view-the-full-content-and-put-it-back-on-the-system-clipboard')}
            showBack
            onBack={onBack}
            backLabel={t('common:back-to-content')}
          />
        }>
        <Panel>
          <EmptyState
            icon="inbox"
            title={t('pages-history:components.content-detail.index.this-record-is-no-longer-in-clipboard-history')}
            description={t('pages-history:components.content-detail.index.it-may-have-been-deleted-or-cleared-go-back-to-clipboard-history')}
          />
        </Panel>
      </PageScroll>
    );
  }

  const category = contentCategoryOf(entry);
  const isFile = entry.kind === 'file';
  const outgoing = entry.direction === 'out';
  const copyBusy = actions.busy === `copy:${entry.id}`;
  const pathBusy = actions.busy === `path:${entry.id}`;
  const shareBusy = actions.busy === `share:${entry.id}`;
  const pinBusy = actions.busy === `pin:${entry.id}`;
  const deleteBusy = actions.busy === `delete:${entry.id}`;
  const confirmSendBusy = actions.busy === `confirm-send:${entry.id}`;
  const resendBusy = actions.busy === `resend:${entry.id}`;
  const categoryLabel = t(CONTENT_CATEGORY_LABELS[category]);
  const format = isFile
    ? entry.mime || t('common:files')
    : clipboardKindLabel(entry.clipKind);
  const hasContent = Boolean(entry.text || entry.payloadBase64);
  // Terminal incoming files are kept in the durable file-transfer projection
  // even when the legacy history row was created before its final callback.
  // Resolve the receiver status from that projection as a fallback so the
  // detail page never loses its receive-state/reason rows or shows a blank
  // duplicate transfer-id record.
  const liveIncomingFile = isFile && !outgoing
    ? (snapshot.fileTransfers ?? []).find(item =>
        item.direction === 'in' &&
        (item.originId === (entry.originId ?? entry.id) ||
          item.transferIds.includes(entry.id) ||
          item.transferId === entry.id)) ?? null
    : null;
  const receiveState = entry.receiveState ?? liveIncomingFile?.receiveState;
  const receiveReasonToken = entry.receiveReason ?? liveIncomingFile?.receiveReason;
  const deliveryLabel = outgoing
    ? deliveryStateLabel(t, entry.deliveryState, entry.deliveryReason)
    : '';
  const incomingReason = !outgoing && receiveReasonToken
    ? deliveryReasonText(t, receiveReasonToken)
    : '';
  const liveFile = isFile && outgoing
    ? (snapshot.fileTransfers ?? []).find(item =>
        item.direction === 'out' &&
        (item.originId === (entry.originId ?? entry.id) ||
          item.transferIds.includes(entry.id) ||
          item.transferId === entry.id)) ?? null
    : null;
  const liveTargetFor = (peerId: string) =>
    liveFile?.targets.find(target => target.peerId === peerId);
  const deliveryRecords = outgoing
    ? Object.entries(liveFile ? liveFile.deliveryPeers : entry.deliveryPeers ?? {})
    : [];
  // A freshly planned direct send can expose targets before the aggregated
  // deliveryPeers projection is refreshed. Keep the connected recipient
  // visible from the target rows instead of falling back to “all devices”.
  const deliveryRows: [string, {state?: DeliveryOutcome; reason?: string; retryCount?: number}][] =
    deliveryRecords.length > 0
    ? deliveryRecords
    : liveFile?.targets.map(target => [
        target.peerId,
        {
          state: target.state,
          reason: target.reason,
          retryCount: target.retryCount,
        },
      ]) ?? [];
  const liveIncoming =
    isFile && entry.direction === 'in'
      ? (snapshot.incomingTransfers ?? []).find(
          transfer =>
            transfer.id === entry.id ||
            liveIncomingFile?.transferIds.includes(transfer.id) ||
            liveIncomingFile?.transferId === transfer.id,
        ) ?? null
      : null;
  const incomingStatusLabel = !outgoing
    ? receiveState
      ? receiveStateLabel(t, receiveState)
      : liveIncoming
        ? liveIncoming.phase === 'saving'
          ? t('components:incoming-file-progress-banner.index.saving')
          : t('components:incoming-file-progress-banner.index.receiving')
        : ''
    : '';
  const liveFileActive = Boolean(liveFile?.targets.some(target =>
    target.state === 'pending' || target.state === 'sending'));
  const deliveredCount = deliveryRows.filter(
    ([peerId, record]) =>
      (liveTargetFor(peerId)?.state ?? record.state ?? 'pending') ===
      'delivered',
  ).length;
  const deliveryPeerName = (peerId: string): string => {
    const device = snapshot.devices.find(
      candidate => toHex(candidate.deviceId) === peerId,
    );
    return device ? peerDisplayName(device) : shortId(peerId);
  };
  const primaryBusy = isFile ? shareBusy : copyBusy;
  const primaryDisabled =
    actions.busy !== null || (isFile ? !entry.path : !hasContent);
  const primaryLabel = isFile
    ? primaryBusy
      ? t('pages-history:components.content-detail.index.sharing-file')
      : t('pages-history:components.content-detail.index.share-file')
    : primaryBusy
    ? t('common:copying')
    : t('common:copy');
  const primaryAccessibilityLabel = isFile
    ? `${t('common:share')} ${entry.name || t('common:files')}`
    : t('common:copy-this-entry-to-the-clipboard');
  const entryOrigin = (entry.originDevice ?? '').toLowerCase();
  const canResend =
    !isFile &&
    entry.direction !== 'in' &&
    !entry.sensitive &&
    (entryOrigin === '' || entryOrigin === (snapshot.deviceId ?? '').toLowerCase());

  const declineLiveIncoming = async () => {
    if (declining) return;
    setDeclining(true);
    try {
      const declined = await runtime.declineIncomingTransfer(entry.id);
      if (!declined) {
        showToast(
          t('pages-history:components.content-detail.index.could-not-decline-the-incoming-file'),
          'danger',
        );
      }
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setDeclining(false);
    }
  };

  const deleteEntry = async () => {
    if (actions.busy !== null) return;
    const deleted = await actions.deleteEntry(entry);
    setConfirmingDelete(false);
    if (deleted) {
      (onDeleted ?? onBack)();
    }
  };

  const fileInfo = isFile ? (
    <View style={styles.fileBlock}>
      <Text style={styles.fileName} selectable>
        {entry.name || t('common:unnamed-file')}
      </Text>
      {entry.path ? (
        <View style={styles.pathBox}>
          <Text style={styles.pathLabel}>
            {t('pages-history:components.content-detail.index.file-path')}
          </Text>
          <Text style={styles.path} selectable>
            {entry.path}
          </Text>
        </View>
      ) : null}
    </View>
  ) : null;

  const content =
    category === 'image' && imageUri && !imageFailed ? (
      <>
        <Image
          testID="content-detail-image"
          source={{uri: imageUri}}
          style={styles.imagePreview}
          resizeMode="contain"
          accessibilityRole="image"
          accessibilityLabel={t('pages-history:components.content-detail.index.image-preview')}
          onError={() => setImageFailed(true)}
        />
        {fileInfo}
      </>
    ) : category === 'color' && entry.text?.trim() ? (
      <View style={styles.colorPreview}>
        <View
          testID="content-detail-color-swatch"
          style={[
            styles.colorSwatch,
            {backgroundColor: entry.text.trim()},
          ]}
        />
        <Text style={styles.colorValue} selectable>
          {entry.text}
        </Text>
      </View>
    ) : fileInfo ? (
      fileInfo
    ) : (
      <Text style={styles.content} selectable>
        {entry.text || t('common:empty')}
      </Text>
    );

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-history:components.content-detail.index.clipboard-clipboard-details')}
          title={t('pages-history:components.content-detail.index.clipboard-details')}
          description={
            isFile
              ? t('pages-history:components.content-detail.index.view-the-files-save-path-and-available-actions')
              : t('pages-history:components.content-detail.index.view-the-full-content-and-put-it-back-on-the-system-clipboard')
          }
          showBack
          onBack={onBack}
          backLabel={t('common:back-to-content')}
        />
      }
      footer={
        <View testID="content-detail-actions">
          <View style={styles.primaryAction}>
            <Button
              label={primaryLabel}
              color="primary"
              disabled={primaryDisabled}
              accessibilityLabel={primaryAccessibilityLabel}
              onPress={() =>
                isFile
                  ? void actions.shareEntry(entry)
                  : void actions.copyEntry(entry)
              }
              style={styles.flexButton}
            />
          </View>
          <View style={styles.secondaryActions}>
            {isFile ? (
              <Button
                label={
                  pathBusy
                    ? t('common:copying')
                    : t('pages-history:components.content-row.index.copy-path')
                }
                disabled={actions.busy !== null || !entry.path}
                accessibilityLabel={t('pages-history:components.content-row.index.copy-this-files-save-path')}
                onPress={() => void actions.copyPath(entry)}
                style={styles.flexButton}
              />
            ) : null}
            {!isFile && entry.sensitive && entry.direction !== 'in' ? (
              <Button
                label={
                  confirmSendBusy
                    ? t('pages-history:components.content-detail.index.sending')
                    : t('pages-history:components.content-detail.index.confirm-send')
                }
                disabled={actions.busy !== null}
                accessibilityLabel={t('pages-history:components.content-detail.index.confirm-sending-this-sensitive-record-once')}
                onPress={() => void actions.confirmSendEntry(entry)}
                style={styles.flexButton}
              />
            ) : null}
            {canResend ? (
              <Button
                label={
                  resendBusy
                    ? t('pages-history:components.content-detail.index.sending')
                    : t('pages-history:components.content-detail.index.send-again')
                }
                disabled={actions.busy !== null || !hasContent}
                accessibilityLabel={t('pages-history:components.content-detail.index.send-this-record-again')}
                onPress={() => void actions.resendEntry(entry)}
                style={styles.flexButton}
              />
            ) : null}
            <Button
              label={
                pinBusy
                  ? t('common:updating')
                  : entry.pinned
                  ? t('common:unpin')
                  : t('common:pin')
              }
              disabled={actions.busy !== null}
              accessibilityLabel={
                entry.pinned
                  ? t('common:unpin-this-entry')
                  : t('common:pin-this-record')
              }
              onPress={() => void actions.togglePin(entry)}
              style={styles.flexButton}
            />
            <Button
              label={
                deleteBusy ? t('common:deleting') : t('common:delete')
              }
              color="danger"
              fill="outline"
              disabled={actions.busy !== null}
              accessibilityLabel={t('common:delete-this-record')}
              onPress={() => setConfirmingDelete(true)}
              style={styles.flexButton}
            />
          </View>
        </View>
      }>
      <Panel testID="content-detail-content">
        <View style={styles.badgeRow}>
          <DirectionTag
            outgoing={outgoing}
            local={entry.direction === 'local'}
          />
          <Tag>{categoryLabel}</Tag>
          {entry.pinned ? (
            <Tag tone="gold" size="small" style={styles.pinnedBadge}>
              {t('common:pinned')}
            </Tag>
          ) : null}
        </View>

        {entry.sensitive ? (
          <View style={styles.sensitiveBox}>
            <Text style={styles.sensitiveText}>
              {t('pages-history:components.content-detail.index.sensitive-content-saved-in-this-devices-history-but-not-written')}
            </Text>
          </View>
        ) : null}

        {content}
        <Text style={ui.footnote}>
          {isFile
            ? t('pages-history:components.content-detail.index.file-actions-note')
            : t('pages-history:components.content-detail.index.copy-only-writes-to-the-system-clipboard-it-does-not-paste-into')}
        </Text>
      </Panel>

      <Panel testID="content-detail-info">
        <View style={styles.metaBox}>
          <MetaRow
            label={t('pages-history:components.content-detail.index.source')}
            value={historySourceName(snapshot, entry)}
          />
          <MetaRow
            label={t('pages-history:components.content-detail.index.captured')}
            value={formatDateTime(entry.atMs)}
          />
          <MetaRow
            label={t('pages-history:components.content-detail.index.format')}
            value={format}
          />
          {isFile && entry.size ? (
            <MetaRow
              label={t('common:size')}
              value={formatBytes(entry.size)}
            />
          ) : null}
          {!outgoing && incomingStatusLabel ? (
            <MetaRow
              label={t('pages-history:components.content-detail.index.receive-state')}
              value={incomingStatusLabel}
            />
          ) : null}
          {!outgoing && incomingReason ? (
            <MetaRow
              label={t('pages-history:components.content-detail.index.reason')}
              value={incomingReason}
            />
          ) : null}
        </View>
      </Panel>

      {liveIncoming ? (
        <Panel testID="content-incoming-progress">
          <Text style={ui.eyebrow}>
            {liveIncoming.phase === 'saving'
              ? t('components:incoming-file-progress-banner.index.saving')
              : t('components:incoming-file-progress-banner.index.receiving')}
          </Text>
          <View style={styles.progressHeader}>
            <Text style={styles.progressTitle}>
              {liveIncoming.phase === 'saving'
                ? t('components:incoming-file-progress-banner.index.saving-file', {0: liveIncoming.name})
                : t('components:incoming-file-progress-banner.index.receiving-file', {0: liveIncoming.name})}
            </Text>
            <Text style={styles.progressPercent}>
              {transferPercent(liveIncoming.receivedBytes, liveIncoming.size)}%
            </Text>
          </View>
          <View
            accessibilityRole="progressbar"
            accessibilityValue={{
              min: 0,
              max: 100,
              now: transferPercent(liveIncoming.receivedBytes, liveIncoming.size),
            }}
            style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.max(
                    2,
                    transferPercent(liveIncoming.receivedBytes, liveIncoming.size),
                  )}%`,
                },
              ]}
            />
          </View>
          <Text style={styles.progressMeta}>
            {formatBytes(liveIncoming.receivedBytes)} / {formatBytes(liveIncoming.size)}
            {' · '}
            {t('pages-history:components.content-detail.index.chunks', {
              0: liveIncoming.receivedChunks,
              1: liveIncoming.chunkCount,
            })}
            {' · '}
            {liveIncoming.source === 'server'
              ? t('components:incoming-file-progress-banner.index.source-server')
              : t('components:incoming-file-progress-banner.index.source-lan')}
          </Text>
          <Text style={styles.progressMeta}>
            {t('components:incoming-file-progress-banner.index.from', {
              0: liveIncoming.senderName,
            })}
          </Text>
          <View style={styles.liveActionRow}>
            <Button
              label={
                declining
                  ? t('pages-history:components.content-detail.index.declining')
                  : t('components:incoming-file-progress-banner.index.decline')
              }
              color="danger"
              size="small"
              disabled={declining}
              accessibilityLabel={t('components:incoming-file-progress-banner.index.decline-file', {
                0: liveIncoming.name,
              })}
              onPress={() => void declineLiveIncoming()}
            />
          </View>
        </Panel>
      ) : null}

      {outgoing && (deliveryRows.length > 0 || deliveryLabel || liveFile) ? (
        <Panel testID="content-delivery-records">
          <View style={styles.deliveryHeader}>
            <Text style={ui.eyebrow}>
              {t('pages-history:components.content-detail.index.delivery-records')}
            </Text>
            {deliveryRows.length > 0 ? (
              <Text style={styles.deliverySummary}>
                {t('components:share-progress-banner.index.delivered-count', {
                  0: deliveredCount,
                  1: deliveryRows.length,
                })}
              </Text>
            ) : null}
          </View>
          {liveFile && liveFileActive ? (
            <View style={styles.liveShareHeader}>
              <Text style={styles.liveShareLabel}>
                {t('components:share-progress-banner.index.sharing-sending-share')}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('components:share-progress-banner.index.cancel-share')}
                onPress={() => runtime.cancelFileTransfer(liveFile.originId ?? liveFile.transferId)}
                hitSlop={8}
                testID="content-cancel-share">
                <Text style={styles.cancelTransferText}>
                  {t('components:share-progress-banner.index.cancel-share')}
                </Text>
              </Pressable>
            </View>
          ) : null}
          {deliveryRows.length > 0 ? (
            deliveryRows.map(([peerId, record]) => {
              const liveTarget = liveTargetFor(peerId);
              const state = liveTarget?.state ?? record.state ?? 'pending';
              const liveReason = liveTarget?.reason ?? record.reason;
              const retryCount = Math.min(
                record.retryCount ?? 0,
                snapshot.fileRetryCount ?? 5,
              );
              const label = deliveryStateLabel(t, state, liveReason);
              const livePercent = liveTarget && liveFile
                ? transferPercent(liveTarget.bytesDone, liveFile.size)
                : 0;
              const canCancelTarget = Boolean(
                liveFile &&
                  liveTarget &&
                  (liveTarget.state === 'pending' || liveTarget.state === 'sending'),
              );
              return (
                <View key={peerId} testID={`content-delivery-peer-${peerId}`}>
                  <View style={styles.deliveryRow}>
                    <Text style={styles.deliveryPeer} numberOfLines={1}>
                      {liveTarget?.peerName || deliveryPeerName(peerId)}
                    </Text>
                    <View style={styles.deliveryResult}>
                      <Text
                        style={[
                          styles.deliveryState,
                          {color: deliveryStateColor(state)},
                        ]}>
                        {label}
                      </Text>
                      {state !== 'delivered' && retryCount > 0 ? (
                        <Text style={styles.deliveryReason}>
                          {t(
                            'pages-history:components.content-detail.index.retry-count-value',
                            {0: retryCount},
                          )}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  {liveTarget && state === 'sending' && liveFile && liveFile.size > 0 ? (
                    <View
                      accessibilityRole="progressbar"
                      accessibilityValue={{min: 0, max: 100, now: livePercent}}
                      style={styles.targetProgressTrack}>
                      <View
                        style={[
                          styles.targetProgressFill,
                          {width: `${Math.max(2, livePercent)}%`},
                        ]}
                      />
                    </View>
                  ) : null}
                  {canCancelTarget && liveFile ? (
                    <View style={styles.targetActionRow}>
                      <Text style={styles.targetProgressMeta}>
                        {liveTarget && state === 'sending' && liveFile && liveFile.size > 0
                          ? `${livePercent}%`
                          : ''}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t(
                          'components:share-progress-banner.index.cancel-target',
                          {0: deliveryPeerName(peerId)},
                        )}
                        hitSlop={8}
                        onPress={() =>
                          runtime.cancelFileTarget(
                            liveFile.originId ?? liveFile.transferId, peerId,
                          )
                        }
                        testID={`content-cancel-target-${peerId}`}>
                        <Text style={styles.cancelTargetText}>
                          {t('common:cancel')}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {liveTarget && liveFile && state === 'failed' ? (
                    <View style={styles.targetActionRow}>
                      <Text style={styles.targetProgressMeta} />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('components.content-detail.index.retry-send')}
                        hitSlop={8}
                        onPress={() =>
                          void runtime.retryFileTarget(
                            liveFile.originId ?? liveFile.transferId, peerId,
                          )
                        }
                        testID={`content-retry-target-${peerId}`}>
                        <Text style={styles.cancelTargetText}>
                          {t('components.content-detail.index.retry-send')}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })
          ) : (
            <View style={styles.deliveryRow} testID="content-delivery-all">
              <Text style={styles.deliveryPeer}>
                {t('pages-history:components.content-detail.index.all-devices')}
              </Text>
              <View style={styles.deliveryResult}>
                <Text
                  style={[
                    styles.deliveryState,
                    {color: deliveryStateColor(entry.deliveryState)},
                  ]}>
                  {deliveryLabel}
                </Text>
                {liveFile ? (
                  <View style={styles.liveShareFallback}>
                    <View
                      accessibilityRole="progressbar"
                      accessibilityValue={{
                        min: 0,
                        max: 100,
                        now: transferPercent(liveFile.bytesDone, liveFile.size),
                      }}
                      style={styles.targetProgressTrack}>
                      <View
                        style={[
                          styles.targetProgressFill,
                          {
                            width: `${Math.max(
                              2,
                              transferPercent(liveFile.bytesDone, liveFile.size),
                            )}%`,
                          },
                        ]}
                      />
                    </View>
                    <Text style={styles.deliveryReason}>
                      {formatBytes(liveFile.bytesDone)} / {formatBytes(liveFile.size)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          )}
        </Panel>
      ) : null}

      <ConfirmDialog
        visible={confirmingDelete}
        title={t('common:delete-this-record-2')}
        description={
          isFile
            ? t('pages-history:history-list.this-will-remove-this-file-record-files-already-saved-on-this-de')
            : t('common:it-will-be-removed-from-this-devices-clipboard-history-and-cant')
        }
        confirmLabel={
          deleteBusy ? t('common:deleting') : t('common:confirm-delete')
        }
        busy={actions.busy !== null}
        onConfirm={() => void deleteEntry()}
        onCancel={() => {
          if (actions.busy === null) {
            setConfirmingDelete(false);
          }
        }}
      />
    </PageScroll>
  );
}

export default ContentDetail;
