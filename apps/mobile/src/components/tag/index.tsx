import React, {type ReactNode} from 'react';
import {
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import styles from './styles';

/** Semantic colors shared by every Tag in the app. */
export type TagTone = 'neutral' | 'accent' | 'gold' | 'danger' | 'info';
export type TagSize = 'small' | 'medium' | 'large';
export type TagVariant = 'filled' | 'outlined';

function toneColors(tone: TagTone): {
  background: string;
  border: string;
  text: string;
} {
  switch (tone) {
    case 'accent':
      return {background: C.accentSoft, border: C.accent, text: C.accent};
    case 'gold':
      return {background: C.goldSoft, border: C.gold, text: C.gold};
    case 'info':
      return {background: C.infoSoft, border: C.info, text: C.info};
    case 'danger':
      return {background: C.dangerSoft, border: C.danger, text: C.danger};
    default:
      return {background: C.paperQuiet, border: C.line, text: C.muted};
  }
}

/**
 * Shared Ant-Design-style tag: one box shape, one typography scale and one
 * set of semantic tones. Callers only choose tone/size rather than recreating
 * border, padding and color styles for every label.
 */
export function Tag({
  children,
  tone = 'neutral',
  size = 'medium',
  variant = 'filled',
  icon,
  style,
  textStyle,
  testID,
  accessibilityLabel,
}: {
  children: ReactNode;
  tone?: TagTone;
  size?: TagSize;
  variant?: TagVariant;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const colors = toneColors(tone);
  return (
    <View
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.tag,
        styles[size],
        variant === 'outlined'
          ? {backgroundColor: 'transparent', borderColor: colors.border}
          : {backgroundColor: colors.background, borderColor: colors.background},
        style,
      ]}>
      {icon}
      <Text
        style={[
          styles.text,
          styles[`${size}Text`],
          {color: colors.text},
          textStyle,
        ]}>
        {children}
      </Text>
    </View>
  );
}

export default Tag;
