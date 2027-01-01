import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import styles from './styles';

export interface DividerProps {
  style?: StyleProp<ViewStyle>;
  vertical?: boolean;
  /** Ant's horizontal divider gets 24px block spacing; card chrome opts out. */
  spacing?: 'default' | 'small' | 'none';
}

/** Ant Design-style hairline; length and inset are controlled by the caller. */
export function Divider({ style, vertical = false, spacing = 'default' }: DividerProps) {
  return (
    <View
      accessible={false}
      style={[
        vertical ? styles.vertical : styles.horizontal,
        spacing === 'default' && (vertical ? styles.spacingVertical : styles.spacingHorizontal),
        spacing === 'small' && styles.spacingSmall,
        style,
      ]}
    />
  );
}

export default Divider;
