import React, {type ReactNode} from 'react';
import {
  Pressable,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import {Icon} from '../icons';
import styles from './styles';

/**
 * A square check control that can also carry a full row of content. The whole
 * row is pressable, so callers do not need to wrap another Pressable around it.
 */
export function Checkbox({
  checked,
  onChange,
  disabled = false,
  accessibilityLabel,
  testID,
  style,
  children,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{checked, disabled}}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onChange(!checked);
      }}
      style={({pressed}) => [
        styles.row,
        disabled && styles.disabled,
        style,
        pressed && !disabled && styles.pressed,
      ]}>
      <View style={[styles.box, checked && styles.boxChecked]}>
        {checked ? (
          <Icon name="check" size={14} color={C.card} strokeWidth={2.4} />
        ) : null}
      </View>
      {children}
    </Pressable>
  );
}

export default Checkbox;
