import type {NavigatorScreenParams} from '@react-navigation/native';
import type {SettingsSectionKey} from '@/pages/settings/SettingsMenu';

export type HistoryStackParamList = {
  HistoryList: undefined;
  ClipboardDetail: {entryId: string};
};

export type SettingsStackParamList = {
  SettingsMenu: undefined;
  SettingsSection: {section: SettingsSectionKey};
};

export type MainTabParamList = {
  overview: undefined;
  send: undefined;
  history: NavigatorScreenParams<HistoryStackParamList> | undefined;
  devices: undefined;
  settings: NavigatorScreenParams<SettingsStackParamList> | undefined;
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends MainTabParamList {}
  }
}
