import React from 'react';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import {PageScroll} from '@/components';
import {C} from '@/constants/theme';
import type {RuntimeSnapshot} from '@/services/runtime';
import {AboutSection} from '@/pages/settings/AboutSettings';
import {BatterySection} from '@/pages/settings/BatterySettings';
import {DeviceSection} from '@/pages/settings/DeviceSettings';
import {LimitsSection} from '@/pages/settings/LimitSettings';
import {NotificationsSection} from '@/pages/settings/NotificationSettings';
import {
  SettingsMenu,
  type SettingsSectionKey,
} from '@/pages/settings/SettingsMenu';
import {SyncSection} from '@/pages/settings/SyncSettings';
import {useConnectedSnapshot} from '@/navigation/connected-snapshot-context';
import type {SettingsStackParamList} from '@/navigation/types';

const Stack = createNativeStackNavigator<SettingsStackParamList>();

function SettingsMenuScreen({
  navigation,
}: NativeStackScreenProps<SettingsStackParamList, 'SettingsMenu'>) {
  const snapshot = useConnectedSnapshot();

  return (
    <PageScroll>
      <SettingsMenu
        snapshot={snapshot}
        onOpen={section => navigation.navigate('SettingsSection', {section})}
      />
    </PageScroll>
  );
}

function renderSection(
  section: SettingsSectionKey,
  snapshot: RuntimeSnapshot,
  onBack: () => void,
) {
  switch (section) {
    case 'device':
      return <DeviceSection snapshot={snapshot} onBack={onBack} />;
    case 'sync':
      return <SyncSection snapshot={snapshot} onBack={onBack} />;
    case 'limits':
      return <LimitsSection snapshot={snapshot} onBack={onBack} />;
    case 'notifications':
      return <NotificationsSection snapshot={snapshot} onBack={onBack} />;
    case 'battery':
      return <BatterySection snapshot={snapshot} onBack={onBack} />;
    case 'about':
      return <AboutSection snapshot={snapshot} onBack={onBack} />;
    default:
      return null;
  }
}

function SettingsSectionScreen({
  route,
  navigation,
}: NativeStackScreenProps<SettingsStackParamList, 'SettingsSection'>) {
  const snapshot = useConnectedSnapshot();

  return (
    <PageScroll>
      {renderSection(route.params.section, snapshot, () => navigation.goBack())}
    </PageScroll>
  );
}

/** Each settings category is a stack screen, not a state swap in the menu. */
export function SettingsPage() {
  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: {backgroundColor: C.bg},
      }}>
      <Stack.Screen name="SettingsMenu" component={SettingsMenuScreen} />
      <Stack.Screen name="SettingsSection" component={SettingsSectionScreen} />
    </Stack.Navigator>
  );
}

export default SettingsPage;
