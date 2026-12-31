import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type {IncomingTransferProgress} from '@/services/runtime';
import type {ProjectedFileTransfer, ProjectedFileTarget} from '@necto/core-ts';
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

function fileTransferKey(transfer: ProjectedFileTransfer): string {
  return transfer.originId ?? transfer.transferId;
}

/** Item-level progress view for transfers without recipient targets. */
export function ShareProgressBanner({
  transfer,
  onCancel,
  cardWidth,
}: {
  transfer: ProjectedFileTransfer;
  onCancel: () => void;
  cardWidth?: number;
}) {
  const {t} = useTranslation();
  const percent = progressPercent(transfer.bytesDone, transfer.size);
  const awaitingConfirmation = transfer.deliveryState === 'sending' &&
    transfer.size > 0 && transfer.bytesDone >= transfer.size;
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
          {transfer.bytesDone > 0 ? `${percent}%` : t('components:share-progress-banner.index.preparing')}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('components:share-progress-banner.index.cancel-share')}
          hitSlop={8}
          onPress={onCancel}
          style={styles.shareCancel}>
          <Text style={styles.shareCancelText}>{t('common:cancel')}</Text>
        </Pressable>
      </View>
      <View style={styles.shareProgressTrack}>
        <View style={[styles.shareProgressFill, {width: `${Math.max(2, percent)}%`}]} />
      </View>
      <Text style={styles.shareProgressMeta}>
        {formatBytes(transfer.bytesDone)} / {formatBytes(transfer.size)}
      </Text>
    </View>
  );
}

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
  transfer: ProjectedFileTransfer;
  target: ProjectedFileTarget;
  onCancel: (transferId: string, peerId: string) => void;
  cardWidth: number;
}) {
  const {t} = useTranslation();
  const percent =
    target.state === 'delivered'
      ? 100
      : progressPercent(target.bytesDone, transfer.size);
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
      })} → ${target.peerName}`}
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {target.route === 'lan'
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
              {0: target.peerName},
            )}
            hitSlop={8}
            onPress={() => onCancel(fileTransferKey(transfer), target.peerId)}
            style={styles.shareCancel}>
            <Text style={styles.shareCancelText}>{t('common:cancel')}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.shareTargetHead}>
        <Text style={styles.shareTargetName} numberOfLines={1}>
          {target.peerName}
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
        {formatBytes(target.bytesDone)} / {formatBytes(transfer.size)}
      </Text>
    </View>
  );
}

function ServerUploadCard({
  transfer,
  cardWidth,
}: {
  transfer: ProjectedFileTransfer;
  cardWidth: number;
}) {
  const {t} = useTranslation();
  const percent = progressPercent(transfer.bytesDone, transfer.size);
  const waiting = transfer.size > 0 && transfer.bytesDone >= transfer.size;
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
        <View style={[styles.shareProgressFill, {width: `${percent}%`}]} />
      </View>
      <Text style={styles.shareProgressMeta}>
        {formatBytes(transfer.bytesDone)} / {formatBytes(transfer.size)}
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
  transfers,
  incomingTransfers,
  onCancelTarget,
  onCancelShare,
  onDeclineIncoming,
}: {
  transfers: ProjectedFileTransfer[];
  incomingTransfers: IncomingTransferProgress[];
  onCancelTarget: (transferId: string, peerId: string) => void;
  onCancelShare: (transferId: string) => void;
  onDeclineIncoming: (transferId: string) => void;
}) {
  const {width: windowWidth} = useWindowDimensions();
  const activeItems = transfers.filter(item =>
    item.direction === 'out' &&
    (item.targets.some(target => target.state === 'pending' || target.state === 'sending') ||
      (!item.targets.length && (item.deliveryState === 'pending' || item.deliveryState === 'sending'))));
  const hasCards = activeItems.length > 0 || incomingTransfers.length > 0;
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
      {activeItems.flatMap(transfer => {
        const key = fileTransferKey(transfer);
        const targets = transfer.targets.filter(target =>
          target.state === 'pending' || target.state === 'sending');
        if (targets.length === 0) {
          return [
            <ShareProgressBanner
              key={`summary:${key}`}
              transfer={transfer}
              onCancel={() => onCancelShare(key)}
              cardWidth={cardWidth}
            />,
          ];
        }
        return [
          ...targets.map(target => (
            <ShareTargetCard
              key={`${key}:${target.peerId}`}
              transfer={transfer}
              target={target}
              onCancel={onCancelTarget}
              cardWidth={cardWidth}
            />
          )),
          ...(targets.some(target => target.route === 'hub') && transfer.bytesDone > 0
            ? [<ServerUploadCard key={`upload:${key}`} transfer={transfer} cardWidth={cardWidth} />]
            : []),
        ];
      })}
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
