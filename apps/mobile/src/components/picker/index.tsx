import React, { useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '@/components/icons';
import { C } from '@/constants/theme';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export interface PickerOption<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * Mobile option picker following Ant Design Mobile's Picker flow. The trigger
 * is just the caller's own text/arrow content; selecting stages a value and
 * Confirm applies it.
 */
export function Picker<T extends string | number>({
  value,
  options,
  onChange,
  label,
  disabled = false,
  children,
}: {
  value: T;
  options: Array<PickerOption<T>>;
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(value);
  const selected = options.find((option) => option.value === value) ?? options[0];

  function show() {
    setPending(value);
    setOpen(true);
  }

  function close() {
    setOpen(false);
  }

  function confirm() {
    setOpen(false);
    if (pending !== value) onChange(pending);
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: selected?.label ?? t('components:picker.select') }}
        accessibilityState={{ disabled, expanded: open }}
        disabled={disabled}
        hitSlop={8}
        onPress={show}
        style={({ pressed }) => [
          styles.trigger,
          pressed && !disabled && styles.triggerPressed,
          disabled && styles.disabled,
        ]}
      >
        {children}
        <Icon name="chevron-right" color={disabled ? C.faint : C.muted} size={15} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" statusBarTranslucent onRequestClose={close}>
        <View style={styles.overlay}>
          <Pressable
            accessibilityLabel={t('components:picker.close')}
            style={StyleSheet.absoluteFill}
            onPress={close}
          />
          <View
            accessibilityViewIsModal
            style={[styles.sheet, { paddingBottom: Math.max(12, insets.bottom + 8) }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.toolbar}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common:cancel')}
                onPress={close}
                style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
              >
                <Text style={styles.actionText}>{t('common:cancel')}</Text>
              </Pressable>
              <Text accessibilityRole="header" style={styles.sheetTitle} numberOfLines={1}>
                {label}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common:confirm')}
                onPress={confirm}
                style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
              >
                <Text style={[styles.actionText, styles.actionTextConfirm]}>{t('common:confirm')}</Text>
              </Pressable>
            </View>
            <ScrollView style={styles.options} contentContainerStyle={styles.optionsContent}>
              {options.map((option) => {
                const active = option.value === pending;
                return (
                  <Pressable
                    key={String(option.value)}
                    testID={`picker-option-${String(option.value)}`}
                    accessibilityRole="radio"
                    accessibilityLabel={option.label}
                    accessibilityState={{ checked: active }}
                    onPress={() => setPending(option.value)}
                    style={({ pressed }) => [
                      styles.option,
                      active && styles.optionSelected,
                      pressed && styles.optionPressed,
                    ]}
                  >
                    <View style={styles.optionBody}>
                      <Text style={[styles.optionLabel, active && styles.optionLabelSelected]}>{option.label}</Text>
                      {option.hint ? <Text style={styles.optionHint}>{option.hint}</Text> : null}
                    </View>
                    {active ? <Icon name="check" color={C.accent} size={16} strokeWidth={2.2} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

export default Picker;
