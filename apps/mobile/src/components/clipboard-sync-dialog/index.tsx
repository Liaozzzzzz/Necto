import React from 'react';
import {Modal, Pressable, Text, View} from 'react-native';
import type {ClipboardSyncCandidate} from '@/services/clipboard-prompt';
import {ui} from '@/styles/common.styles';
import styles from './styles';

/**
 * Foreground-only clipboard prompt. Android 10+ does not let a background
 * app watch the clipboard, so the paired shell checks when it becomes active
 * and offers the new content here instead.
 */
export function ClipboardSyncDialog({
  candidate,
  syncing,
  error,
  onSync,
  onDismiss,
}: {
  candidate: ClipboardSyncCandidate | null;
  syncing: boolean;
  error: string | null;
  onSync: () => void;
  onDismiss: () => void;
}) {
  return (
    <Modal
      transparent
      visible={candidate !== null}
      animationType="fade"
      onRequestClose={() => {
        if (!syncing) onDismiss();
      }}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={ui.eyebrow}>CLIPBOARD · 剪贴板</Text>
          <Text accessibilityRole="header" style={styles.title}>
            同步当前剪贴板？
          </Text>
          <Text style={styles.body}>
            检测到剪贴板里有尚未出现在最近记录中的内容。同步后会发送给同一设备网络的其他设备，并保存在剪贴板历史里。
          </Text>
          <View style={styles.previewBox}>
            <Text style={styles.previewKind}>
              {candidate?.kindLabel ?? '剪贴板内容'}
            </Text>
            <Text style={styles.preview} numberOfLines={5}>
              {candidate?.preview}
            </Text>
          </View>
          <Text style={styles.note}>
            选择「暂不同步」后，本机会记住这条内容，之后不再弹窗；仍可在「主动发送」页手动发送。
          </Text>
          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="暂不同步"
              accessibilityHint="本机记住这条内容，之后不再弹窗提示"
              accessibilityState={{disabled: syncing}}
              disabled={syncing}
              onPress={onDismiss}
              style={({pressed}) => [
                styles.button,
                styles.buttonQuiet,
                syncing && styles.buttonDisabled,
                pressed && !syncing && styles.buttonPressed,
              ]}>
              <Text style={styles.buttonQuietText}>暂不同步</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="同步到其他设备"
              accessibilityState={{disabled: syncing}}
              disabled={syncing}
              onPress={onSync}
              style={({pressed}) => [
                styles.button,
                styles.buttonPrimary,
                syncing && styles.buttonDisabled,
                pressed && !syncing && styles.buttonPressed,
              ]}>
              <Text style={styles.buttonPrimaryText}>
                {syncing ? '正在同步…' : '同步到其他设备'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default ClipboardSyncDialog;
