import React, {type PropsWithChildren} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {C} from '../../theme';
import {Button, PageHeading} from '../../ui';

/** Shared back header for the settings sub-pages opened from the menu. */
export function SettingsSectionShell({
  eyebrow,
  title,
  description,
  onBack,
  children,
}: PropsWithChildren<{
  eyebrow: string;
  title: string;
  description: string;
  onBack: () => void;
}>) {
  return (
    <>
      <View style={styles.backRow}>
        <Button
          label="‹ 返回设置"
          variant="ghost"
          compact
          accessibilityLabel="返回设置"
          onPress={onBack}
        />
      </View>
      <PageHeading eyebrow={eyebrow} title={title} description={description} />
      {children}
    </>
  );
}

export function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.mono]} selectable>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backRow: {alignItems: 'flex-start', marginLeft: -6, marginBottom: 2},
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
    paddingVertical: 9,
  },
  infoLabel: {fontSize: 11, color: C.faint, paddingTop: 1},
  infoValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    color: C.ink,
  },
  mono: {fontFamily: 'monospace', fontSize: 10.5, lineHeight: 16},
});
