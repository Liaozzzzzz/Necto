import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {ShareTransferProgress} from '../runtime';
import {C} from '../theme';
import {formatBytes} from '../ui';

/** Progress for an in-flight system share, visible above every tab. */
export function ShareProgressBanner({
  transfer,
  onCancel,
}: {
  transfer: ShareTransferProgress;
  onCancel: () => void;
}) {
  const awaitingConfirmation = Boolean(transfer.awaitingConfirmation);
  const percent =
    transfer.size > 0
      ? Math.max(
          0,
          Math.min(
            100,
            Math.floor((transfer.transferredBytes / transfer.size) * 100),
          ),
        )
      : 0;

  return (
    <View
      style={styles.shareProgress}
      accessibilityRole="progressbar"
      accessibilityLabel={
        awaitingConfirmation
          ? `已发送 ${transfer.name}，等待对方确认`
          : `正在发送 ${transfer.name}`
      }
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <View style={styles.shareProgressHead}>
        <View style={styles.shareProgressCopy}>
          <Text style={styles.shareProgressEyebrow}>
            {awaitingConfirmation
              ? 'SHARING · 等待对方确认'
              : 'SHARING · 分享发送中'}
          </Text>
          <Text style={styles.shareProgressName} numberOfLines={1}>
            {transfer.name}
          </Text>
        </View>
        <Text style={styles.shareProgressPercent}>
          {transfer.transferredBytes > 0 ? `${percent}%` : '准备中'}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={transfer.cancelling ? '正在取消分享' : '取消分享'}
          accessibilityState={{disabled: Boolean(transfer.cancelling)}}
          disabled={Boolean(transfer.cancelling)}
          hitSlop={8}
          onPress={onCancel}
          style={[
            styles.shareCancel,
            transfer.cancelling && styles.shareCancelDisabled,
          ]}>
          <Text style={styles.shareCancelText}>
            {transfer.cancelling ? '正在取消…' : '取消'}
          </Text>
        </Pressable>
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
        {awaitingConfirmation
          ? '文件已上传，正在等待对方确认接收…'
          : transfer.transferredBytes > 0
          ? `${formatBytes(transfer.transferredBytes)} / ${formatBytes(
              transfer.size,
            )} · 发送时可继续使用其他页面`
          : `${formatBytes(
              transfer.size,
            )} · 正在准备文件，发送时可继续使用其他页面`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  shareProgress: {
    marginHorizontal: 14,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    elevation: 2,
    shadowColor: C.ink,
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
  },
  shareProgressHead: {flexDirection: 'row', alignItems: 'center', gap: 10},
  shareProgressCopy: {flex: 1},
  shareProgressEyebrow: {
    fontSize: 9,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.accent,
  },
  shareProgressName: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '700',
    color: C.ink,
    marginTop: 2,
  },
  shareProgressPercent: {
    fontSize: 12,
    fontWeight: '800',
    color: C.accent,
    fontVariant: ['tabular-nums'],
  },
  shareCancel: {
    marginLeft: 2,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  shareCancelDisabled: {opacity: 0.55},
  shareCancelText: {fontSize: 10.5, fontWeight: '700', color: C.muted},
  shareProgressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: C.divider,
    marginTop: 9,
  },
  shareProgressFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: C.accent,
  },
  shareProgressMeta: {
    fontSize: 10,
    lineHeight: 14,
    color: C.faint,
    marginTop: 6,
  },
});
