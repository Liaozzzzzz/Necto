import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '../../runtime';
import {C} from '../../theme';
import {Panel, ui} from '../../ui';
import {SettingsSectionShell} from './SettingsSectionShell';

export function AboutSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 关于"
      title="关于 Necto"
      description="本地优先，端到端加密。同步剪贴板、文件和通知。"
      onBack={onBack}>
      <Panel>
        <Text style={ui.eyebrow}>ABOUT · 关于</Text>
        <Text style={ui.sectionTitle}>Necto 手机版</Text>
        <Text style={ui.body}>
          把设备系成一个结。设备 {snapshot.deviceName}{' '}
          上的数据只在本机与已配对设备之间加密传输。
        </Text>
        <View style={styles.aboutFooter}>
          <Text style={styles.aboutBrand}>Necto</Text>
          <Text style={styles.aboutTagline}>把设备系成一个结。</Text>
        </View>
      </Panel>
    </SettingsSectionShell>
  );
}

const styles = StyleSheet.create({
  aboutFooter: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    paddingTop: 12,
    marginTop: 4,
  },
  aboutBrand: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 2.2,
    color: C.ink,
  },
  aboutTagline: {fontSize: 10, color: C.faint, marginTop: 2},
});
