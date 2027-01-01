import type { NavigatorScreenParams } from '@react-navigation/native';
import type { SettingsSectionKey } from '@/pages/settings/SettingsMenu';

export type MainTabParamList = {
  overview: undefined;
  content: undefined;
  devices: undefined;
  settings: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<MainTabParamList> | undefined;
  Composer: undefined;
  ContentDetail: { entryId: string };
  SyncTasks: undefined;
  SettingsSection: { section: SettingsSectionKey; from?: 'devices' };
  DeviceDetail: { deviceId: string; lanAddress?: string };
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
