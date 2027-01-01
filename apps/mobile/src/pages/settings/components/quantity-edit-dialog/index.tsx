import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Input } from '@/components';
import { SettingEditDialog } from '../setting-edit-dialog';
import styles from './styles';

export interface QuantityEditField {
  key: string;
  label: string;
  value: number;
  min: number;
  max: number;
  /** Unit shown after the input; pluralized by the caller for its current value. */
  unit: string;
  /** Validation copy shown below the input. */
  error: string;
}

function parseQuantity(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

/**
 * Modal editor for one or more integer settings. Text only lives in local
 * state; the caller is notified solely when the user confirms a valid change.
 */
export function QuantityEditDialog({
  visible,
  title,
  description,
  note,
  fields,
  confirmAccessibilityLabel,
  busy,
  onCancel,
  onConfirm,
  testID,
}: {
  visible: boolean;
  title: string;
  description?: string;
  note?: string;
  fields: QuantityEditField[];
  confirmAccessibilityLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (values: Record<string, number>) => void;
  testID?: string;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.key, String(field.value)])),
  );
  const showFieldLabels = fields.length > 1;

  const parsedFields = fields.map((field) => ({
    field,
    value: parseQuantity(drafts[field.key] ?? '', field.min, field.max),
  }));
  const allValid = parsedFields.every((item) => item.value !== null);
  const changed = parsedFields.some((item) => item.value !== null && item.value !== item.field.value);
  const canConfirm = allValid && changed && !busy;

  function submit() {
    if (!canConfirm) return;
    const values: Record<string, number> = {};
    for (const item of parsedFields) {
      if (item.value !== null) values[item.field.key] = item.value;
    }
    onConfirm(values);
  }

  return (
    <SettingEditDialog
      visible={visible}
      testID={testID}
      title={title}
      description={description}
      busy={busy}
      confirmAccessibilityLabel={confirmAccessibilityLabel}
      confirmDisabled={!canConfirm}
      onCancel={onCancel}
      onConfirm={submit}
    >
      <View style={styles.fields}>
        {parsedFields.map(({ field, value }, index) => (
          <View key={field.key} style={[styles.field, index > 0 && styles.fieldSpacing]}>
            {showFieldLabels ? <Text style={styles.label}>{field.label}</Text> : null}
            <View style={[styles.inputRow, !showFieldLabels && styles.inputRowNoLabel]}>
              <Input
                accessibilityLabel={field.label}
                value={drafts[field.key] ?? ''}
                onChangeText={(text) => setDrafts((current) => ({ ...current, [field.key]: text }))}
                editable={!busy}
                keyboardType="number-pad"
                autoFocus={index === 0}
                selectTextOnFocus
                maxLength={6}
                style={styles.input}
              />
              <Text style={styles.unit}>{field.unit}</Text>
            </View>
            {value === null ? (
              <Text style={styles.error} accessibilityRole="alert">
                {field.error}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </SettingEditDialog>
  );
}

export default QuantityEditDialog;
