import React, {type PropsWithChildren, type ReactNode} from 'react';
import {Modal, Text, View, type StyleProp, type ViewStyle} from 'react-native';
import {ui} from '@/styles/common.styles';
import styles from './styles';

/**
 * Shared modal surface. The common dialog skeleton (eyebrow, title, body and
 * an action row) is declarative so feature dialogs only supply their content.
 */
export function Dialog({
  visible,
  onRequestClose,
  eyebrow,
  title,
  description,
  actions,
  children,
  style,
  testID,
}: PropsWithChildren<{
  visible: boolean;
  onRequestClose: () => void;
  eyebrow?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>) {
  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      onRequestClose={onRequestClose}>
      <View style={styles.backdrop}>
        <View
          testID={testID}
          accessibilityViewIsModal
          style={[styles.card, style]}>
          {eyebrow ? <Text style={ui.eyebrow}>{eyebrow}</Text> : null}
          {title ? (
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
          ) : null}
          {description ? <Text style={styles.body}>{description}</Text> : null}
          {children}
          {actions ? <View style={styles.actions}>{actions}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

export default Dialog;
