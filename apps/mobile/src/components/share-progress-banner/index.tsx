import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type {
  IncomingTransferProgress,
  ShareTransferProgress,
  ShareTransferTarget,
} from '@/services/runtime';
import {formatBytes} from '@/utils';
import {C} from '@/constants/theme';
import {
  transferStatusColor as targetStateColor,
  transferStatusLabel as targetStateLabel,
} from '@/utils/transfer-status';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

function progressPercent(transferredBytes: number, size: number): number {
  if (size <= 0) return 0;
  return Math.max(
    0,
    Math.min(100, Math.floor((transferredBytes / size) * 100)),
  );
}

/** Progress for an in-flight system share, visible above every tab. */
export function ShareProgressBanner({
  transfer,
  onCancel,
  cardWidth,
}: {
  transfer: ShareTransferProgress;
  onCancel: () => void;
  cardWidth?: number;
}) {
  const {t} = useTranslation();
  const targets = transfer.targets ?? [];
  const hasTargets = targets.length > 0;
  const awaitingConfirmation = !hasTargets && Boolean(transfer.awaitingConfirmation);
  const totalBytes = hasTargets
    ? targets.reduce((total, target) => total + Math.max(0, target.size), 0)
    : transfer.size;
  const completedBytes = hasTargets
    ? targets.reduce((total, target) => {
        if (target.state === 'delivered') return total + Math.max(0, target.size);
        if (target.state === 'sending') return total + Math.max(0, target.transferredBytes);
        return total;
      }, 0)
    : transfer.transferredBytes;
  const percent =
    totalBytes > 0
      ? Math.max(
          0,
          Math.min(
            100,
            Math.floor((completedBytes / totalBytes) * 100),
          ),
        )
      : 0;
  const deliveredCount = targets.filter(target => target.state === 'delivered').length;

  return (
    <View
      style={[
        styles.shareProgress,
        cardWidth === undefined ? null : {width: cardWidth},
      ]}
      accessibilityRole="progressbar"
      accessibilityLabel={
        awaitingConfirmation
          ? t(
              'components:share-progress-banner.index.sent-waiting-for-confirmation',
              {0: transfer.name},
            )
          : t('components:share-progress-banner.index.sending', {
              0: transfer.name,
            })
      }
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {awaitingConfirmation
              ? t(
                  'components:share-progress-banner.index.sharing-waiting-for-confirmation',
                )
              : t(
                  'components:share-progress-banner.index.sharing-sending-share',
                )}
          </Text>
          <Text style={styles.shareProgressName} numberOfLines={1}>
            {transfer.name}
          </Text>
        </View>
        <Text style={styles.shareProgressPercent}>
          {hasTargets
            ? t(
                'components:share-progress-banner.index.delivered-count',
                {0: deliveredCount, 1: targets.length},
              )
            : transfer.transferredBytes > 0
            ? `${percent}%`
            : t('components:share-progress-banner.index.preparing')}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            transfer.cancelling
              ? t('components:share-progress-banner.index.cancelling-share')
              : t('components:share-progress-banner.index.cancel-share')
          }
          accessibilityState={{disabled: Boolean(transfer.cancelling)}}
          disabled={Boolean(transfer.cancelling)}
          hitSlop={8}
          onPress={onCancel}
          style={[
            styles.shareCancel,
            transfer.cancelling && styles.shareCancelDisabled,
          ]}>
          <Text style={styles.shareCancelText}>
            {transfer.cancelling
              ? t('components:share-progress-banner.index.cancelling')
              : t('common:cancel')}
          </Text>
        </Pressable>
      </View>
      {hasTargets ? (
        <View style={styles.shareTargets}>
          {targets.map(target => {
            const targetPercent =
              target.size > 0
                ? Math.max(
                    0,
                    Math.min(
                      100,
                      Math.floor((target.transferredBytes / target.size) * 100),
                    ),
                  )
                : 0;
            return (
              <View
                key={target.peerId}
                testID={`share-target-${target.peerId}`}
                style={styles.shareTarget}>
                <View style={styles.shareTargetHead}>
                  <Text style={styles.shareTargetName} numberOfLines={1}>
                    {target.name}
                  </Text>
                  <Text
                    style={[
                      styles.shareTargetState,
                      {color: targetStateColor(target.state)},
                    ]}>
                    {target.state === 'sending' && targetPercent > 0
                      ? t(
                          'components:share-progress-banner.index.sending-now-percent',
                          {0: targetPercent},
                        )
                      : targetStateLabel(t, target.state)}
                  </Text>
                </View>
                {target.state === 'sending' && target.size > 0 ? (
                  <View style={styles.shareTargetTrack}>
                    <View
                      style={[
                        styles.shareTargetFill,
                        {width: `${Math.max(2, targetPercent)}%`},
                      ]}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : (
        <>
          <View style={styles.shareProgressTrack}>
            <View
              style={[
                styles.shareProgressFill,
                {width: `${Math.max(2, percent)}%`},
              ]}
            />
          </View>
          <Text style={styles.shareProgressMeta}>
            {awaitingConfirmation
              ? t(
                  'components:share-progress-banner.index.file-uploaded-waiting-for-the-recipient-to-accept',
                )
              : transfer.transferredBytes > 0
              ? t(
                  'components:share-progress-banner.index.you-can-use-other-pages-while-sending',
                  {
                    0: formatBytes(transfer.transferredBytes),
                    1: formatBytes(transfer.size),
                  },
                )
              : t(
                  'components:share-progress-banner.index.preparing-files-you-can-use-other-pages-while-sending',
                  {0: formatBytes(transfer.size)},
                )}
          </Text>
        </>
      )}
    </View>
  );
}

export default ShareProgressBanner;

/** Live receiver-side file progress, visible on every tab while bytes arrive. */
export function IncomingFileProgressBanner({
  transfers,
}: {
  transfers: IncomingTransferProgress[];
}) {
  const {t} = useTranslation();
  return (
    <View style={styles.incomingList}>
      {transfers.map(transfer => {
        const saving = transfer.phase === 'saving';
        const percent =
          transfer.size > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  Math.floor((transfer.receivedBytes / transfer.size) * 100),
                ),
              )
            : 0;
        return (
          <View
            key={transfer.id}
            testID={`incoming-file-${transfer.id}`}
            style={styles.shareProgress}
            accessibilityRole="progressbar"
            accessibilityLabel={
              saving
                ? t(
                    'components:incoming-file-progress-banner.index.saving-file',
                    {0: transfer.name},
                  )
                : t(
                    'components:incoming-file-progress-banner.index.receiving-file',
                    {0: transfer.name},
                  )
            }
            accessibilityValue={{min: 0, max: 100, now: percent}}>
            <View style={styles.shareProgressHead}>
              <View style={styles.shareProgressCopy}>
                <Text style={styles.shareProgressEyebrow}>
                  {saving
                    ? t(
                        'components:incoming-file-progress-banner.index.saving',
                      )
                    : t(
                        'components:incoming-file-progress-banner.index.receiving',
                      )}
                </Text>
                <Text style={styles.shareProgressName} numberOfLines={1}>
                  {transfer.name}
                </Text>
              </View>
              <Text style={styles.shareProgressPercent}>{percent}%</Text>
            </View>
            <View style={styles.shareProgressTrack}>
              <View
                style={[
                  styles.shareProgressFill,
                  {width: `${Math.max(2, percent)}%`},
                ]}
              />
            </View>
            <Text style={styles.shareProgressMeta}>
              {t(
                'components:incoming-file-progress-banner.index.from',
                {0: transfer.senderName},
              )}{' '}
              · {formatBytes(transfer.receivedBytes)} /{' '}
              {formatBytes(transfer.size)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function ShareTargetCard({
  transfer,
  target,
  onCancel,
  cardWidth,
}: {
  transfer: ShareTransferProgress;
  target: ShareTransferTarget;
  onCancel: (transferId: string, peerId: string) => void;
  cardWidth: number;
}) {
  const {t} = useTranslation();
  const percent =
    target.state === 'delivered'
      ? 100
      : progressPercent(target.transferredBytes, target.size);
  const active = target.state === 'pending' || target.state === 'sending';
  const label =
    target.state === 'sending' && percent > 0
      ? t('components:share-progress-banner.index.sending-now-percent', {
          0: percent,
        })
      : targetStateLabel(t, target.state);
  const fillPercent = percent > 0 ? Math.max(2, percent) : 0;
  return (
    <View
      testID={`share-target-${target.peerId}`}
      style={[styles.shareProgress, {width: cardWidth}]}
      accessibilityRole="progressbar"
      accessibilityLabel={`${t('components:share-progress-banner.index.sending', {
        0: transfer.name,
      })} → ${target.name}`}
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {target.via === 'lan'
              ? t('components:share-progress-banner.index.lan-sending')
              : t('components:share-progress-banner.index.sharing-sending-share')}
          </Text>
          <Text style={styles.shareProgressName} numberOfLines={1}>
            {transfer.name}
          </Text>
        </View>
        {active ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              'components:share-progress-banner.index.cancel-target',
              {0: target.name},
            )}
            hitSlop={8}
            onPress={() => onCancel(transfer.id, target.peerId)}
            style={styles.shareCancel}>
            <Text style={styles.shareCancelText}>{t('common:cancel')}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.shareTargetHead}>
        <Text style={styles.shareTargetName} numberOfLines={1}>
          {target.name}
        </Text>
        <Text
          style={[
            styles.shareTargetState,
            {color: targetStateColor(target.state)},
          ]}>
          {label}
        </Text>
      </View>
      <View
        testID={`share-target-track-${target.peerId}`}
        style={styles.shareProgressTrack}>
        <View
          style={[
            styles.shareProgressFill,
            {width: `${fillPercent}%`},
          ]}
        />
      </View>
      <Text style={styles.shareProgressMeta}>
        {formatBytes(target.transferredBytes)} / {formatBytes(target.size)}
      </Text>
    </View>
  );
}

function ServerUploadCard({
  transfer,
  cardWidth,
}: {
  transfer: ShareTransferProgress;
  cardWidth: number;
}) {
  const {t} = useTranslation();
  const upload = transfer.serverUpload;
  if (!upload) return null;
  const percent = progressPercent(upload.uploadedBytes, upload.size);
  const waiting = upload.phase === 'waiting';
  return (
    <View
      testID="server-upload-card"
      style={[styles.shareProgress, {width: cardWidth}]}
      accessibilityRole="progressbar"
      accessibilityLabel={t(
        'components:share-progress-banner.index.server-upload-target',
      )}
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {waiting
              ? t('components:share-progress-banner.index.server-upload-waiting')
              : t('components:share-progress-banner.index.server-upload-eyebrow')}
          </Text>
          <Text style={styles.shareProgressName} numberOfLines={1}>
            {transfer.name}
          </Text>
        </View>
        <Text style={styles.shareProgressPercent}>{percent}%</Text>
      </View>
      <View style={styles.shareTargetHead}>
        <Text style={styles.shareTargetName} numberOfLines={1}>
          {t('components:share-progress-banner.index.server-upload-target')}
        </Text>
        <Text style={[styles.shareTargetState, {color: C.gold}]}>
          {waiting
            ? t('components:share-progress-banner.index.server-upload-waiting-state')
            : t('components:share-progress-banner.index.sending-now')}
        </Text>
      </View>
      <View testID="server-upload-track" style={styles.shareProgressTrack}>
        <View
          style={[
            styles.shareProgressFill,
            {width: `${percent}%`},
          ]}
        />
      </View>
      <Text style={styles.shareProgressMeta}>
        {formatBytes(upload.uploadedBytes)} / {formatBytes(upload.size)}
      </Text>
    </View>
  );
}

function IncomingFileCard({
  transfer,
  cardWidth,
  onDecline,
}: {
  transfer: IncomingTransferProgress;
  cardWidth: number;
  onDecline: (transferId: string) => void;
}) {
  const {t} = useTranslation();
  const saving = transfer.phase === 'saving';
  const percent = progressPercent(transfer.receivedBytes, transfer.size);
  const fillPercent = percent > 0 ? Math.max(2, percent) : 0;
  return (
    <View
      testID={`incoming-file-${transfer.id}`}
      style={[styles.shareProgress, {width: cardWidth}]}
      accessibilityRole="progressbar"
      accessibilityLabel={
        saving
          ? t('components:incoming-file-progress-banner.index.saving-file', {
              0: transfer.name,
            })
          : t(
              'components:incoming-file-progress-banner.index.receiving-file',
              {0: transfer.name},
            )
      }
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {saving
              ? t('components:incoming-file-progress-banner.index.saving')
              : t('components:incoming-file-progress-banner.index.receiving')}
          </Text>
          <Text style={styles.shareProgressName} numberOfLines={1}>
            {transfer.name}
          </Text>
        </View>
        {saving ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              'components:incoming-file-progress-banner.index.decline-file',
              {0: transfer.name},
            )}
            hitSlop={8}
            onPress={() => onDecline(transfer.id)}
            style={styles.shareCancel}>
            <Text style={styles.shareCancelText}>
              {t('components:incoming-file-progress-banner.index.decline')}
            </Text>
          </Pressable>
        )}
      </View>
      <View style={styles.shareTargetHead}>
        <Text style={styles.shareTargetName} numberOfLines={1}>
          {t('components:incoming-file-progress-banner.index.from', {
            0: transfer.senderName,
          })}{' '}
          ·{' '}
          {t(
            transfer.source === 'lan'
              ? 'components:incoming-file-progress-banner.index.source-lan'
              : 'components:incoming-file-progress-banner.index.source-server',
          )}
        </Text>
        <Text style={[styles.shareTargetState, {color: C.accent}]}>
          {percent}%
        </Text>
      </View>
      <View
        testID={`incoming-file-track-${transfer.id}`}
        style={styles.shareProgressTrack}>
        <View
          style={[
            styles.shareProgressFill,
            {width: `${fillPercent}%`},
          ]}
        />
      </View>
      <Text style={styles.shareProgressMeta}>
        {formatBytes(transfer.receivedBytes)} / {formatBytes(transfer.size)}
      </Text>
    </View>
  );
}

/** One horizontal strip for all outgoing recipients and incoming files. */
export function TransferProgressStrip({
  shareTransfer,
  incomingTransfers,
  onCancelTarget,
  onCancelShare,
  onDeclineIncoming,
}: {
  shareTransfer?: ShareTransferProgress | null;
  incomingTransfers: IncomingTransferProgress[];
  onCancelTarget: (transferId: string, peerId: string) => void;
  onCancelShare: () => void;
  onDeclineIncoming: (transferId: string) => void;
}) {
  const {width: windowWidth} = useWindowDimensions();
  const targets = shareTransfer?.targets ?? [];
  const activeTargets = targets.filter(target =>
    (target.state === 'pending' || target.state === 'sending') &&
    target.via !== 'server',
  );
  const serverUpload = shareTransfer?.serverUpload;
  const showLegacySummary = Boolean(shareTransfer) && targets.length === 0;
  const hasCards =
    showLegacySummary ||
    activeTargets.length > 0 ||
    Boolean(serverUpload) ||
    incomingTransfers.length > 0;
  if (!hasCards) return null;
  const cardWidth = Math.max(0, windowWidth - 28);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.transferStrip}
      contentContainerStyle={styles.transferStripContent}
      snapToInterval={cardWidth + 10}
      snapToAlignment="start"
      decelerationRate="fast"
      disableIntervalMomentum
      testID="transfer-progress-strip">
      {showLegacySummary ? (
        <ShareProgressBanner
          transfer={shareTransfer!}
          onCancel={onCancelShare}
          cardWidth={cardWidth}
        />
      ) : null}
      {shareTransfer
        ? activeTargets.map(target => (
            <ShareTargetCard
              key={target.peerId}
              transfer={shareTransfer}
              target={target}
              onCancel={onCancelTarget}
              cardWidth={cardWidth}
            />
          ))
        : null}
      {shareTransfer && serverUpload ? (
        <ServerUploadCard
          transfer={shareTransfer}
          cardWidth={cardWidth}
        />
      ) : null}
      {incomingTransfers.map(transfer => (
        <IncomingFileCard
          key={transfer.id}
          transfer={transfer}
          cardWidth={cardWidth}
          onDecline={onDeclineIncoming}
        />
      ))}
    </ScrollView>
  );
}
