import type {NavigatorScreenParams} from '@react-navigation/native';
import type {SettingsSectionKey} from '@/pages/settings/SettingsMenu';

export type MainTabParamList = {
  overview: undefined;
  send: undefined;
  history: undefined;
  devices: undefined;
  settings: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<MainTabParamList> | undefined;
  ClipboardDetail: {entryId: string};
  SettingsSection: {section: SettingsSectionKey};
  DeviceDetail: {deviceId: string; lanAddress?: string};
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
