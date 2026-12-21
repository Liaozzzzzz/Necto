import React from 'react';
import {Modal, Text, View} from 'react-native';
import {Button} from '../button';
import styles from './styles';

export function ConfirmDialog({
  visible,
  title,
  description,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      onRequestClose={() => {
        if (!busy) {
          onCancel();
        }
      }}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Text style={styles.description}>{description}</Text>
          <View style={styles.actions}>
            <Button
              label="取消"
              variant="ghost"
              disabled={busy}
              onPress={onCancel}
            />
            <Button
              label={confirmLabel}
              variant="danger"
              disabled={busy}
              accessibilityLabel={confirmLabel}
              onPress={onConfirm}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default ConfirmDialog;
