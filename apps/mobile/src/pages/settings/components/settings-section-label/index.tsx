import React from 'react';
import { Text, View } from 'react-native';
import styles from './styles';

/** Small uppercase section label used above settings cards instead of inside them. */
export function SettingsSectionLabel({ children }: { children: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{children}</Text>
    </View>
  );
}

export default SettingsSectionLabel;
