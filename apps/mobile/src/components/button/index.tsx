import React, {type ReactNode, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import styles from './styles';

export type ButtonColor =
  | 'default'
  | 'primary'
  | 'success'
  | 'warning'
  | 'danger';
export type ButtonFill = 'solid' | 'outline' | 'none';
export type ButtonSize = 'mini' | 'small' | 'middle' | 'large';
export type ButtonShape = 'default' | 'rounded' | 'rectangular';

const DEFAULT_DEBOUNCE_MS = 0;

interface ButtonTone {
  text: string;
  solidBackground: string;
  solidText: string;
  softBackground: string;
  border: string;
  hoverSolid: string;
}

function toneFor(color: ButtonColor): ButtonTone {
  switch (color) {
    case 'primary':
    case 'success':
      return {
        text: C.accent,
        solidBackground: C.accent,
        solidText: C.white,
        softBackground: C.accentSoft,
        border: C.accent,
        hoverSolid: C.accentStrong,
      };
    case 'warning':
      return {
        text: C.gold,
        solidBackground: C.gold,
        solidText: C.white,
        softBackground: C.goldSoft,
        border: C.gold,
        hoverSolid: C.gold,
      };
    case 'danger':
      return {
        text: C.danger,
        solidBackground: C.danger,
        solidText: C.white,
        softBackground: C.dangerSoft,
        border: C.danger,
        hoverSolid: C.danger,
      };
    default:
      return {
        text: C.ink,
        solidBackground: C.card,
        solidText: C.ink,
        softBackground: C.accentSoft,
        border: C.line,
        hoverSolid: C.accentSoft,
      };
  }
}

export interface ButtonProps {
  /** Visible text. Required for text buttons; optional when `iconOnly` is used. */
  label?: string;
  onPress: () => void | Promise<void>;
  color?: ButtonColor;
  fill?: ButtonFill;
  size?: ButtonSize;
  shape?: ButtonShape;
  /** Stretch the button to the full width of its parent. */
  block?: boolean;
  disabled?: boolean;
  /** Render the icon or loading indicator without a visible text label. */
  iconOnly?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  icon?: ReactNode;
  iconPosition?: 'left' | 'right';
  /**
   * Explicit loading state. `'auto'` matches Ant Design Mobile's API; async
   * presses are also tracked automatically in this project.
   */
  loading?: boolean | 'auto';
  loadingText?: string;
  loadingIcon?: ReactNode;
  /** Ignore repeated presses within this window; set 0 to disable. */
  debounceMs?: number;
  testID?: string;
}

/**
 * Shared action button. It follows Ant Design Mobile's color / fill / size /
 * shape model while keeping Necto's theme colors and async-safe press
 * handling. Text buttons use `label`; icon-only buttons set `iconOnly` and
 * provide an accessible name with `accessibilityLabel` (or `label`).
 */
export function Button({
  label,
  onPress,
  color = 'default',
  fill = 'solid',
  size = 'middle',
  shape = 'default',
  block = false,
  disabled = false,
  iconOnly = false,
  style,
  accessibilityLabel,
  accessibilityHint,
  icon,
  iconPosition = 'left',
  loading = false,
  loadingText,
  loadingIcon,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  testID,
}: ButtonProps) {
  const [pending, setPending] = useState(false);
  const [hovered, setHovered] = useState(false);
  const lastPressAt = useRef(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const isDisabled = disabled || loading === true || pending;
  const showLoading = loading === true || pending;
  const displayLabel = showLoading && loadingText ? loadingText : label;
  const tone = toneFor(color);
  const textColor = fill === 'solid' ? tone.solidText : tone.text;
  const surfaceColor =
    fill === 'solid'
      ? {backgroundColor: tone.solidBackground, borderColor: tone.border}
      : fill === 'outline'
      ? {
          backgroundColor: 'transparent',
          borderColor: color === 'default' ? C.lineStrong : tone.border,
        }
      : {backgroundColor: 'transparent', borderColor: 'transparent'};
  const hoverColor =
    fill === 'solid'
      ? color === 'default'
        ? {backgroundColor: tone.softBackground, borderColor: C.accent}
        : {backgroundColor: tone.hoverSolid}
      : {backgroundColor: tone.softBackground};
  const labelNode = displayLabel ? (
    <Text
      style={[
        styles.buttonText,
        size !== 'middle' && styles[`buttonText_${size}`],
        {color: textColor},
      ]}>
      {displayLabel}
    </Text>
  ) : null;
  const displayIcon = showLoading
    ? loadingIcon ?? <ActivityIndicator size="small" color={textColor} />
    : icon;
  const hasIcon = displayIcon !== null && displayIcon !== undefined;
  const accessibleName =
    accessibilityLabel ?? (iconOnly ? label : displayLabel ?? label);
  const handlePress = () => {
    if (isDisabled) return;
    const now = Date.now();
    if (debounceMs > 0 && now - lastPressAt.current < debounceMs) return;
    lastPressAt.current = now;
    const result = onPress();
    if (result && typeof result.then === 'function') {
      setPending(true);
      void result
        .catch(() => undefined)
        .finally(() => {
          if (mounted.current) setPending(false);
        });
    }
  };
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibleName}
      accessibilityHint={accessibilityHint}
      hitSlop={iconOnly ? 10 : undefined}
      accessibilityState={{disabled: isDisabled, busy: showLoading}}
      disabled={isDisabled}
      onPress={handlePress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({pressed}) => [
        styles.button,
        styles[`size_${size}`],
        shape !== 'default' && styles[`shape_${shape}`],
        block && styles.block,
        surfaceColor,
        fill === 'none' && styles.borderless,
        iconOnly && styles[`iconOnly_${size}`],
        hovered && !isDisabled && hoverColor,
        isDisabled && styles.disabled,
        pressed && !isDisabled && styles.pressed,
        style,
      ]}>
      {iconOnly ? (
        displayIcon
      ) : hasIcon ? (
        <View style={styles.content}>
          {iconPosition === 'left' ? displayIcon : null}
          {labelNode}
          {iconPosition === 'right' ? displayIcon : null}
        </View>
      ) : (
        labelNode
      )}
    </Pressable>
  );
}

export default Button;
