import React, {useState} from 'react';
import {Text, View} from 'react-native';
import {Button, Dialog, TextField} from '@/components';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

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
  const {t} = useTranslation();
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map(field => [field.key, String(field.value)])),
  );

  const parsedFields = fields.map(field => ({
    field,
    value: parseQuantity(
      drafts[field.key] ?? '',
      field.min,
      field.max,
    ),
  }));
  const allValid = parsedFields.every(item => item.value !== null);
  const changed = parsedFields.some(
    item => item.value !== null && item.value !== item.field.value,
  );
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
    <Dialog
      visible={visible}
      onRequestClose={() => {
        if (!busy) onCancel();
      }}
      title={title}
      description={description}
      testID={testID}
      actions={
        <>
          <Button
            label={t('common:cancel')}
            disabled={busy}
            onPress={onCancel}
            style={styles.dialogAction}
          />
          <Button
            label={t('pages-settings:limit-settings.save')}
            accessibilityLabel={confirmAccessibilityLabel}
            color="primary"
            disabled={!canConfirm}
            loading={busy}
            loadingText={t('pages-settings:limit-settings.saving')}
            onPress={submit}
            style={styles.dialogAction}
          />
        </>
      }>
      <View style={styles.fields}>
        {parsedFields.map(({field, value}, index) => (
          <View
            key={field.key}
            style={[styles.field, index > 0 && styles.fieldSpacing]}>
            <Text style={styles.label}>{field.label}</Text>
            <View style={styles.inputRow}>
              <TextField
                accessibilityLabel={field.label}
                value={drafts[field.key] ?? ''}
                onChangeText={text =>
                  setDrafts(current => ({...current, [field.key]: text}))
                }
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
    </Dialog>
  );
}

export default QuantityEditDialog;
