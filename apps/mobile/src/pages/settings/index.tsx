import {useAppPreferences} from '@/preferences';
import React from 'react';
import {
  useNavigation,
  type CompositeNavigationProp,
} from '@react-navigation/native';
import type {BottomTabNavigationProp} from '@react-navigation/bottom-tabs';
import type {
  NativeStackNavigationProp,
  NativeStackScreenProps,
} from '@react-navigation/native-stack';
import type {RuntimeSnapshot} from '@/services/runtime';
import {AboutSection} from '@/pages/settings/AboutSettings';
import {AppearanceSection} from '@/pages/settings/AppearanceSettings';
import {BatterySection} from '@/pages/settings/BatterySettings';
import {DeviceSection} from '@/pages/settings/DeviceSettings';
import {LimitsSection} from '@/pages/settings/LimitSettings';
import {NotificationsSection} from '@/pages/settings/NotificationSettings';
import {PermissionSection} from '@/pages/settings/PermissionSettings';
import {ServerSection} from '@/pages/settings/ServerSettings';
import {
  SettingsMenu,
  type SettingsSectionKey,
} from '@/pages/settings/SettingsMenu';
import {SyncSection} from '@/pages/settings/SyncSettings';
import {useConnectedSnapshot} from '@/connected-context';
import type {MainTabParamList, RootStackParamList} from '@/types';

import '@/i18n';
import { useTranslation } from 'react-i18next';

type SettingsNavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'settings'>,
  NativeStackNavigationProp<RootStackParamList>
>;

export function SettingsPage() {
  useAppPreferences();
  const snapshot = useConnectedSnapshot();
  const navigation = useNavigation<SettingsNavigationProp>();

  return (
    <SettingsMenu
      snapshot={snapshot}
      onOpen={section => navigation.navigate('SettingsSection', {section})}
    />
  );
}

function renderSection(
  section: SettingsSectionKey,
  snapshot: RuntimeSnapshot,
  onBack: () => void,
  backLabel?: string,
) {
  switch (section) {
    case 'device':
      return <DeviceSection snapshot={snapshot} onBack={onBack} />;
    case 'sync':
      return <SyncSection snapshot={snapshot} onBack={onBack} />;
    case 'server':
      return (
        <ServerSection
          snapshot={snapshot}
          onBack={onBack}
          backLabel={backLabel}
        />
      );
    case 'permissions':
      return <PermissionSection snapshot={snapshot} onBack={onBack} />;
    case 'limits':
      return <LimitsSection snapshot={snapshot} onBack={onBack} />;
    case 'notifications':
      return <NotificationsSection snapshot={snapshot} onBack={onBack} />;
    case 'battery':
      return <BatterySection snapshot={snapshot} onBack={onBack} />;
    case 'appearance':
      return <AppearanceSection onBack={onBack} />;
    case 'about':
      return <AboutSection snapshot={snapshot} onBack={onBack} />;
    default:
      return null;
  }
}

export function SettingsSectionScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'SettingsSection'>) {
  const { t } = useTranslation();
  useAppPreferences();
  const snapshot = useConnectedSnapshot();

  return renderSection(
    route.params.section,
    snapshot,
    () => navigation.goBack(),
    route.params.from === 'devices' ? t('pages-settings:index.back-to-devices') : undefined,
  );
}

export default SettingsPage;
