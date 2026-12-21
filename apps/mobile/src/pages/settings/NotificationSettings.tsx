import React from 'react';
import {Text} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {useAppToast, Button, Panel} from '@/components';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import {SettingsSectionShell} from '@/pages/settings/components/settings-section-shell';

export function NotificationsSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const notificationsOn = snapshot.notificationListenerEnabled === true;
  const title =
    snapshot.notificationListenerEnabled === null
      ? '正在检查通知使用权'
      : notificationsOn
      ? '通知同步已开启'
      : '通知同步未开启';

  const openNotificationSettings = async () => {
    try {
      await runtime.openNotificationListenerSettings();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  };

  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 通知同步"
      title="通知同步"
      description="开启后，手机收到的通知会加密同步到其他已配对设备；支持直接回复的通知可在桌面回复。"
      onBack={onBack}>
      <Panel>
        <Text style={ui.eyebrow}>NOTIFY · 通知同步</Text>
        <Text style={ui.sectionTitle}>{title}</Text>
        <Text style={ui.body}>
          通知正文不会写入服务器日志。通知使用权由系统管理，可以随时在这里打开系统设置修改。
        </Text>
        <Button
          label={notificationsOn ? '管理通知使用权' : '开启通知使用权'}
          variant="secondary"
          onPress={() => void openNotificationSettings()}
        />
      </Panel>
    </SettingsSectionShell>
  );
}

export default NotificationsSection;
