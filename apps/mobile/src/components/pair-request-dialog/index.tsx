import React from 'react';
import {Modal, Pressable, Text, View} from 'react-native';
import {shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';

/**
 * A LAN device asked to pair over the local network. No invitation (and so no
 * group key) is issued until the local user allows this exact device id.
 */
export function PairRequestDialog({
  request,
  busy = false,
  onAccept,
  onReject,
}: {
  request: {deviceId: string; deviceName: string} | null;
  busy?: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  if (!request) return null;
  const name = request.deviceName.trim() || `设备 ${shortId(request.deviceId)}`;
  return (
    <Modal
      transparent
      visible
      animationType="fade"
      onRequestClose={() => {
        if (!busy) onReject();
      }}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={ui.eyebrow}>PAIRING · 局域网配对</Text>
          <Text style={styles.title}>允许这台设备配对？</Text>
          <Text style={styles.body}>
            它请求从局域网加入你的设备网络。只有你认识这台设备时才允许；请先核对下面的设备 ID。
            允许后它还会显示一组验证码，需要再次核对。
          </Text>
          <View style={styles.deviceBox}>
            <Text style={styles.deviceName}>{name}</Text>
            <Text style={styles.deviceId} selectable>
              {request.deviceId}
            </Text>
          </View>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="拒绝配对请求"
              accessibilityState={{disabled: busy}}
              disabled={busy}
              onPress={onReject}
              style={({pressed}) => [
                styles.button,
                styles.buttonQuiet,
                busy && styles.buttonDisabled,
                pressed && !busy && styles.buttonPressed,
              ]}>
              <Text style={styles.buttonQuietText}>拒绝</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="允许这台设备配对"
              accessibilityState={{disabled: busy}}
              disabled={busy}
              onPress={onAccept}
              style={({pressed}) => [
                styles.button,
                styles.buttonPrimary,
                busy && styles.buttonDisabled,
                pressed && !busy && styles.buttonPressed,
              ]}>
              <Text style={styles.buttonPrimaryText}>{busy ? '处理中…' : '允许配对'}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default PairRequestDialog;
