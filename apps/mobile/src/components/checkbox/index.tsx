import React, { type ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { C } from '@/constants/theme';
import { Icon } from '../icons';
import styles from './styles';

/**
 * A square check control that can also carry a full row of content. The whole
 * row is pressable, so callers do not need to wrap another Pressable around it.
 */
export function Checkbox({
  checked,
  indeterminate = false,
  onChange,
  disabled = false,
  accessibilityLabel,
  testID,
  style,
  children,
}: {
  checked: boolean;
  /** Draws the half-checked state while keeping `checked` under the caller's control. */
  indeterminate?: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const active = checked || indeterminate;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: indeterminate ? 'mixed' : checked, disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onChange(!checked);
      }}
      style={({ pressed }) => [styles.row, disabled && styles.disabled, style, pressed && !disabled && styles.pressed]}
    >
      <View style={[styles.box, active && styles.boxChecked]}>
        {active ? <Icon name={indeterminate ? 'minus' : 'check'} size={11} color={C.white} strokeWidth={1.8} /> : null}
      </View>
      {children}
    </Pressable>
  );
}

export default Checkbox;
