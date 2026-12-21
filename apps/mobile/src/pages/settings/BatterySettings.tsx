import React from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {useAppToast, Button, Panel} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';
import styles from './BatterySettings.styles';

export function BatterySection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const openBatterySettings = async () => {
    try {
      await runtime.openBatterySettings();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  };

  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 后台运行"
      title="后台运行"
      description="忽略电池优化可以减少锁屏后被系统休眠的概率。部分厂商系统还需要在系统设置里允许 Necto 自启动。"
      onBack={onBack}>
      <Panel>
        <View style={[ui.rowBetween, styles.permissionRow]}>
          <View style={styles.flex}>
            <Text style={styles.permissionLabel}>电池优化</Text>
            <Text style={styles.permissionValue}>
              {snapshot.batteryIgnored === null
                ? '正在检查…'
                : snapshot.batteryIgnored
                ? '已忽略电池优化'
                : '未忽略电池优化（可能被系统休眠）'}
            </Text>
          </View>
          <Button
            label={snapshot.batteryIgnored === false ? '去设置' : '管理'}
            variant="secondary"
            compact
            onPress={() => void openBatterySettings()}
          />
        </View>
        <Text style={ui.footnote}>
          即使被系统休眠，服务器也会保留发来的文本与文件；下次连上时会补收。通知栏会显示同步状态。
        </Text>
      </Panel>
    </SettingsSectionShell>
  );
}

export default BatterySection;
