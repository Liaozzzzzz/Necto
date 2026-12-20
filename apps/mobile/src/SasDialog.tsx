import React from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {C} from './theme';
import {shortId, ui} from './ui';

/**
 * The six-digit short-authentication-string prompt used on both sides of
 * pairing. The desktop renders the same dialog in JoinSasDialog and
 * DevicesPage; wording and available actions follow those two flows.
 */
export function SasDialog({
  mode,
  sas,
  candidateId = null,
  busy = false,
  onConfirm,
  onCancel,
}: {
  mode: 'join' | 'invite';
  sas: string | null;
  candidateId?: string | null;
  busy?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  const joining = mode === 'join';
  const showCancel = joining && typeof onCancel === 'function';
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
          <Text style={styles.body}>
            {joining
              ? '这台手机正在加入设备组。请确认另一台设备上显示的 6 位验证码与下方完全一致；不一致时请取消，以免连到错误的设备。'
              : `新设备 ${shortId(candidateId)} 请求加入这个设备组。请确认它显示的 6 位验证码与下方一致。`}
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

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,30,25,0.45)',
    justifyContent: 'center',
    padding: 22,
  },
  card: {backgroundColor: C.card, borderRadius: 18, padding: 20},
  title: {
    fontSize: 20,
    lineHeight: 27,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  codeBox: {
    marginTop: 10,
    borderRadius: 16,
    backgroundColor: C.paperInput,
    borderWidth: 1,
    borderColor: C.line,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  codeLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.faint,
  },
  code: {
    fontSize: 40,
    lineHeight: 48,
    fontWeight: '800',
    letterSpacing: 8,
    textAlign: 'center',
    color: C.ink,
    marginVertical: 6,
  },
  hint: {
    fontSize: 10.5,
    lineHeight: 16,
    color: C.muted,
    textAlign: 'center',
  },
  actions: {flexDirection: 'row', gap: 10, marginTop: 16},
  button: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
  },
  buttonPrimary: {backgroundColor: C.accent},
  buttonQuiet: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  buttonPrimaryText: {color: C.white, fontWeight: '700', fontSize: 13},
  buttonQuietText: {color: C.ink, fontWeight: '600', fontSize: 12},
  buttonDisabled: {opacity: 0.45},
  buttonPressed: {opacity: 0.75},
});
