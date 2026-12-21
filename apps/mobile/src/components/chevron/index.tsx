import React from 'react';
import {View, type StyleProp, type ViewStyle} from 'react-native';
import {C} from '@/constants/theme';
import styles from './styles';

/** A border-drawn chevron so icons and labels share one centered line box. */
export function Chevron({
  direction = 'right',
  color = C.faint,
  size = 7,
  style,
}: {
  direction?: 'left' | 'right';
  color?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[
        styles.chevron,
        {width: size, height: size, borderColor: color},
        direction === 'left' ? styles.left : styles.right,
        style,
      ]}
    />
  );
}

export default Chevron;
