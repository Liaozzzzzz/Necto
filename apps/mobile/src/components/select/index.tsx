import React, {useState} from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {Icon} from '@/components/icons';
import {C} from '@/constants/theme';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * Mobile counterpart of the desktop Listbox. The trigger keeps the same field
 * shape and vermilion open/focus state; options open in a compact sheet with
 * radio marks instead of the platform's native picker.
 */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
  disabled = false,
  style,
}: {
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.value === value) ?? options[0];

  function close() {
    setOpen(false);
  }

  function choose(next: T) {
    setOpen(false);
    if (next !== value) onChange(next);
  }

  return (
    <View style={style}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{text: selected?.label ?? t('components:select.index.select')}}
        accessibilityState={{disabled, expanded: open}}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({pressed}) => [
          styles.trigger,
          (open || pressed) && !disabled && styles.triggerOpen,
          disabled && styles.disabled,
        ]}>
        <Text style={styles.value} numberOfLines={1}>
          {selected?.label ?? t('components:select.index.select')}
        </Text>
        <View style={[styles.chevronBox, open && styles.chevronBoxOpen]}>
          <Icon
            name="chevron-right"
            color={open ? C.vermilion : C.faint}
            size={16}
            style={open ? styles.chevronOpen : styles.chevronClosed}
          />
        </View>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={close}>
        <Pressable
          accessibilityLabel={t('components:select.index.close-dropdown-menu')}
          style={styles.overlay}
          onPress={close}>
          <View
            style={styles.sheet}
            accessibilityViewIsModal
            onStartShouldSetResponder={() => true}>
            <Text style={styles.sheetTitle}>{label}</Text>
            <ScrollView
              style={styles.options}
              contentContainerStyle={styles.optionsContent}
              keyboardShouldPersistTaps="handled">
              {options.map(option => {
                const isSelected = option.value === value;
                return (
                  <Pressable
                    key={String(option.value)}
                    testID={`select-option-${String(option.value)}`}
                    accessibilityRole="radio"
                    accessibilityLabel={option.label}
                    accessibilityState={{selected: isSelected}}
                    onPress={() => choose(option.value)}
                    style={({pressed}) => [
                      styles.option,
                      pressed && styles.optionPressed,
                    ]}>
                    <View
                      style={[
                        styles.radio,
                        isSelected && styles.radioSelected,
                      ]}>
                      {isSelected ? (
                        <Icon
                          name="check"
                          size={12}
                          color={C.white}
                          strokeWidth={2.4}
                        />
                      ) : null}
                    </View>
                    <View style={styles.optionBody}>
                      <Text
                        style={[
                          styles.optionLabel,
                          isSelected && styles.optionLabelSelected,
                        ]}>
                        {option.label}
                      </Text>
                      {option.hint ? (
                        <Text style={styles.optionHint}>{option.hint}</Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

export default Select;
