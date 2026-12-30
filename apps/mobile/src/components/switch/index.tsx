import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import styles from './styles';

/**
 * The single on/off control. It owns the checked, pressed, disabled and busy
 * visuals instead of making each settings page draw its own text pill.
 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  loading = false,
  accessibilityLabel,
  testID,
  style,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const blocked = disabled || loading;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{checked, disabled: blocked, busy: loading}}
      disabled={blocked}
      hitSlop={8}
      onPress={() => {
        if (!blocked) onChange(!checked);
      }}
      style={({pressed}) => [
        styles.hitArea,
        style,
        pressed && !blocked && styles.pressed,
      ]}>
      <View
        style={[
          styles.track,
          checked && styles.trackOn,
          disabled && styles.disabled,
        ]}>
        {loading ? (
          <ActivityIndicator
            size="small"
            color={checked ? C.white : C.muted}
          />
        ) : (
          <View style={[styles.thumb, checked && styles.thumbOn]} />
        )}
      </View>
    </Pressable>
  );
}

export default Switch;
