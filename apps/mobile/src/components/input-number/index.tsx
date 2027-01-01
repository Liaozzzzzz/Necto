import React, {useEffect, useState} from 'react';
import {
  Pressable,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import {Icon} from '../icons';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

function clamp(value: number, min?: number, max?: number) {
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;
  return value;
}

function parseInteger(text: string): number | null {
  if (!/^-?\d+$/.test(text.trim())) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Mobile port of the desktop InputNumber: a numeric text field flanked by
 * minus/plus steppers, with min/max clamping, an invalid state and the same
 * vermilion focus ring as other inputs.
 */
export function InputNumber({
  value,
  onChange,
  label,
  min,
  max,
  step = 1,
  disabled = false,
  style,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    setText(String(value));
    setInvalid(false);
  }, [value]);

  function inRange(candidate: number) {
    return (
      (min === undefined || candidate >= min) &&
      (max === undefined || candidate <= max)
    );
  }

  function apply(next: number) {
    const bounded = clamp(next, min, max);
    setText(String(bounded));
    setInvalid(false);
    if (bounded !== value) onChange(bounded);
  }

  function handleChange(next: string) {
    setText(next);
    const parsed = parseInteger(next);
    if (parsed === null) {
      setInvalid(next.trim() !== '');
      return;
    }
    if (!inRange(parsed)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) onChange(parsed);
  }

  function stepBy(delta: number) {
    const parsed = parseInteger(text);
    const base = clamp(parsed ?? value, min, max);
    apply(base + delta * step);
  }

  function commit() {
    const parsed = parseInteger(text);
    if (parsed === null) {
      setText(String(value));
      setInvalid(false);
      return;
    }
    apply(parsed);
  }

  const atMin = min !== undefined && value <= min;
  const atMax = max !== undefined && value >= max;

  return (
    <View
      style={[
        styles.field,
        focused && !disabled && styles.fieldFocused,
        invalid && styles.fieldInvalid,
        disabled && styles.disabled,
        style,
      ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('components:input-number.index.decrease', {0: label})}
        accessibilityState={{disabled: disabled || atMin}}
        disabled={disabled || atMin}
        onPress={() => stepBy(-1)}
        hitSlop={4}
        style={({pressed}) => [
          styles.step,
          pressed && !disabled && !atMin && styles.stepPressed,
        ]}>
        <Icon
          name="minus"
          size={16}
          color={C.muted}
          style={atMin && styles.stepIconDisabled}
        />
      </Pressable>
      <TextInput
        accessibilityLabel={label}
        style={styles.input}
        value={text}
        editable={!disabled}
        keyboardType="number-pad"
        selectTextOnFocus
        onChangeText={handleChange}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        selectionColor={C.vermilion}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('components:input-number.index.increase', {0: label})}
        accessibilityState={{disabled: disabled || atMax}}
        disabled={disabled || atMax}
        onPress={() => stepBy(1)}
        hitSlop={4}
        style={({pressed}) => [
          styles.step,
          pressed && !disabled && !atMax && styles.stepPressed,
        ]}>
        <Icon
          name="plus"
          size={16}
          color={C.muted}
          style={atMax && styles.stepIconDisabled}
        />
      </Pressable>
    </View>
  );
}

export default InputNumber;
