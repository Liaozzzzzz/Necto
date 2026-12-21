import React from 'react';
import {Text} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {Panel} from '@/components';
import {ui} from '@/styles/common.styles';
import {InfoRow} from '@/pages/settings/components/info-row';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';

export function DeviceSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 本机"
      title="这台手机"
      description="查看设备名称、型号和设备 ID。"
      onBack={onBack}>
      <Panel>
        <InfoRow label="设备名称" value={snapshot.deviceName} />
        <InfoRow label="设备型号" value={snapshot.model} />
        <InfoRow label="设备 ID" value={snapshot.deviceId || '—'} mono />
        <Text style={ui.footnote}>
          设备名称会显示在其他设备的列表中。设备密钥由系统安全存储加密，只保存在这台手机上。
        </Text>
      </Panel>
    </SettingsSectionShell>
  );
}

export default DeviceSection;
