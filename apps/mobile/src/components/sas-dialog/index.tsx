import React from 'react';
import {Modal, Pressable, Text, View} from 'react-native';
import {shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';

/**
 * The six-digit short-authentication-string prompt used on both sides of
 * pairing. The desktop renders the same dialog in JoinSasDialog and
 * DevicesPage; wording and available actions follow those two flows.
 */
export function SasDialog({
  mode,
  sas,
  candidateId = null,
  candidateName = null,
  inviterName = null,
  inviterId = null,
  viaInvitation = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  mode: 'join' | 'invite';
  sas: string | null;
  candidateId?: string | null;
  candidateName?: string | null;
  inviterName?: string | null;
  inviterId?: string | null;
  /** True only when another device actively invited this one. */
  viaInvitation?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  const joining = mode === 'join';
  const showCancel = joining && typeof onCancel === 'function';
  const inviter = inviterName?.trim() || (inviterId ? `设备 ${shortId(inviterId)}` : '');
  const candidate = candidateName?.trim() || shortId(candidateId);
  return (
    <Modal
      transparent
      visible={sas !== null}
      animationType="fade"
      onRequestClose={() => {
        if (busy) return;
        if (joining) onCancel?.();
        // The inviter dialog has no cancel action, matching the desktop.
      }}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={ui.eyebrow}>SECURITY · 安全验证</Text>
          <Text style={styles.title}>
            {joining ? '核对另一台设备上的验证码' : '请核对新设备的验证码'}
          </Text>
          {joining && inviter ? (
            <Text style={styles.inviter}>
              {viaInvitation
                ? `来自 ${inviter} 的邀请`
                : `加入「${inviter}」的设备网络`}
            </Text>
          ) : null}
          <Text style={styles.body}>
            {joining
              ? '这台手机正在加入设备网络。请确认另一台设备上显示的 6 位验证码与下方完全一致；不一致时请取消，以免连到错误的设备。'
              : `新设备 ${candidate} 请求加入这个设备网络。请确认它显示的 6 位验证码与下方一致。`}
          </Text>
          <View style={styles.codeBox}>
            <Text style={styles.codeLabel}>
              {joining ? '6 位验证码' : '一次性验证码'}
            </Text>
            <Text
              style={styles.code}
              accessibilityLabel={`6 位验证码 ${sas ?? ''}`}>
              {sas}
            </Text>
            {!joining ? (
              <Text style={styles.hint}>
                电脑端也会显示这组数字；核对一致后点“确认”。
              </Text>
            ) : null}
          </View>
          <View style={styles.actions}>
            {showCancel ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="不一致，取消"
                accessibilityState={{disabled: busy}}
                disabled={busy}
                onPress={onCancel}
                style={({pressed}) => [
                  styles.button,
                  styles.buttonQuiet,
                  busy && styles.buttonDisabled,
                  pressed && !busy && styles.buttonPressed,
                ]}>
                <Text style={styles.buttonQuietText}>不一致，取消</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={joining ? '确认一致' : '确认'}
              accessibilityState={{disabled: busy}}
              disabled={busy}
              onPress={onConfirm}
              style={({pressed}) => [
                styles.button,
                styles.buttonPrimary,
                busy && styles.buttonDisabled,
                pressed && !busy && styles.buttonPressed,
              ]}>
              <Text style={styles.buttonPrimaryText}>
                {busy ? '处理中…' : joining ? '确认一致' : '确认'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default SasDialog;
