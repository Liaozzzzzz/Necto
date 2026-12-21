import React from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {C} from '@/constants/theme';
import {statusColor, statusLabel} from '@/utils';
import styles from './styles';

export function StatusBadge({snapshot}: {snapshot: RuntimeSnapshot}) {
  const color = snapshot.revoked ? C.danger : statusColor(snapshot.phase);
  return (
    <View
      style={[styles.badge, {borderColor: color}]}
      accessibilityLabel={`连接状态：${statusLabel(snapshot)}`}>
      <View style={[styles.dot, {backgroundColor: color}]} />
      <Text style={[styles.badgeText, {color}]}>{statusLabel(snapshot)}</Text>
    </View>
  );
}

export default StatusBadge;
