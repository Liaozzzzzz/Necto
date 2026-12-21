import React, {type ReactNode} from 'react';
import {
  Pressable,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import styles from './styles';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'secondary',
  disabled = false,
  compact = false,
  style,
  accessibilityLabel,
  icon,
  iconPosition = 'left',
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  icon?: ReactNode;
  iconPosition?: 'left' | 'right';
}) {
  const isDisabled = disabled;
  const labelNode = (
    <Text
      style={[
        styles.buttonText,
        styles[`buttonText_${variant}`],
        compact && styles.buttonTextCompact,
      ]}>
      {label}
    </Text>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{disabled: isDisabled}}
      disabled={isDisabled}
      onPress={onPress}
      style={({pressed}) => [
        styles.button,
        styles[`button_${variant}`],
        compact && styles.buttonCompact,
        isDisabled && styles.buttonDisabled,
        pressed && !isDisabled && styles.buttonPressed,
        style,
      ]}>
      {icon ? (
        <View style={styles.content}>
          {iconPosition === 'left' ? icon : null}
          {labelNode}
          {iconPosition === 'right' ? icon : null}
        </View>
      ) : (
        labelNode
      )}
    </Pressable>
  );
}

export default Button;
