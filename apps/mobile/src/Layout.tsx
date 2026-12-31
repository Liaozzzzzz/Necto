import {useAppPreferences} from '@/preferences';
import React, {useEffect, useRef, useState} from 'react';
import {View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {
  NavigationContainer,
  useNavigation,
  type CompositeNavigationProp,
  type RouteProp,
} from '@react-navigation/native';
import {
  createBottomTabNavigator,
  type BottomTabNavigationOptions,
  type BottomTabNavigationProp,
} from '@react-navigation/bottom-tabs';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  AppToastProvider,
  useAppToast,
  ClipboardSyncDialog,
  Icon,
  SasDialog,
  TransferProgressStrip,
} from '@/components';
import {C, createThemedStyleSheet} from '@/constants/theme';
import {CONNECTED_TABS, type ConnectedTab} from '@/constants/tabs';
import {
  ConnectedProvider,
  useConnectedSnapshot,
  useSendDraft,
} from '@/connected-context';
import {useClipboardPrompt} from '@/hooks';
import {DevicesPage} from '@/pages/devices';
import {DeviceDetailScreen} from '@/pages/devices/DeviceDetail';
import {ContentDetailScreen, ContentPage} from '@/pages/history';
import {OverviewPage} from '@/pages/overview';
import {SendPage} from '@/pages/send';
import {SettingsPage, SettingsSectionScreen} from '@/pages/settings';
import {SyncTasksScreen} from '@/pages/tasks';
import type {MainTabParamList, RootStackParamList} from '@/types';
import styles from './Layout.styles';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

const RootStack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const tabBarStyles = createThemedStyleSheet(() => ({
  bar: {
    backgroundColor: C.card,
    borderTopColor: C.line,
    borderTopWidth: 1,
    elevation: 12,
    shadowColor: C.ink,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: -3},
  },
  label: {fontWeight: '600', fontSize: 11},
  pill: {
    width: 46,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillActive: {backgroundColor: C.accentSoft},
}));

function tabIcon(
  name: ConnectedTab,
  testID: string,
): NonNullable<BottomTabNavigationOptions['tabBarIcon']> {
  return ({focused, color}) => (
    <View
      testID={`tab-pill-${name}`}
      style={[tabBarStyles.pill, focused && tabBarStyles.pillActive]}>
      <Icon name={name} active={focused} color={color} size={24} testID={testID} />
    </View>
  );
}

const tabIcons: Record<
  ConnectedTab,
  NonNullable<BottomTabNavigationOptions['tabBarIcon']>
> = {
  overview: tabIcon('overview', 'tab-icon-overview'),
  content: tabIcon('content', 'tab-icon-content'),
  devices: tabIcon('devices', 'tab-icon-devices'),
  settings: tabIcon('settings', 'tab-icon-settings'),
};

function screenOptionsForTab(
  route: RouteProp<MainTabParamList, ConnectedTab>,
  insetsBottom: number,
): BottomTabNavigationOptions {
  const tab =
    CONNECTED_TABS.find(item => item.key === route.name) ?? CONNECTED_TABS[0];

  return {
    headerShown: false,
    sceneStyle: {backgroundColor: C.bg},
    tabBarHideOnKeyboard: true,
    tabBarActiveTintColor: C.accent,
    tabBarInactiveTintColor: C.muted,
    tabBarButtonTestID: `tab-${tab.key}`,
    tabBarAccessibilityLabel: t(tab.label),
    tabBarIcon: tabIcons[tab.key],
    tabBarLabel: t(tab.label),
    tabBarLabelStyle: tabBarStyles.label,
    tabBarStyle: [tabBarStyles.bar, {height: 58 + insetsBottom}],
  };
}

type OverviewNavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'overview'>,
  NativeStackNavigationProp<RootStackParamList>
>;

type DevicesNavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'devices'>,
  NativeStackNavigationProp<RootStackParamList>
>;

function OverviewTabScreen() {
  const snapshot = useConnectedSnapshot();
  const navigation = useNavigation<OverviewNavigationProp>();

  const onNavigate = (tab: ConnectedTab, entryId?: string) => {
    navigation.navigate(tab);
    if (entryId) {
      navigation.navigate('ContentDetail', {entryId});
    }
  };

  return <OverviewPage snapshot={snapshot} onNavigate={onNavigate} />;
}

function ComposerScreen({
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'Composer'>) {
  const snapshot = useConnectedSnapshot();
  const {draft, setDraft} = useSendDraft();

  return (
    <SendPage
      snapshot={snapshot}
      draft={draft}
      onDraftChange={setDraft}
      onBack={() => navigation.goBack()}
    />
  );
}

function DevicesTabScreen() {
  const snapshot = useConnectedSnapshot();
  const navigation = useNavigation<DevicesNavigationProp>();

  return (
    <DevicesPage
      snapshot={snapshot}
      onOpenDevice={(deviceId, lanAddress) =>
        navigation.navigate('DeviceDetail', {deviceId, lanAddress})
      }
      onOpenServer={() =>
        navigation.navigate('SettingsSection', {
          section: 'server',
          from: 'devices',
        })
      }
    />
  );
}

function ConnectedTabs() {
  // React Navigation caches its screen options independently of the page
  // content, so subscribe here to rebuild tab colours/labels and scene
  // backgrounds when the theme or language changes.
  useAppPreferences();
  useTranslation();
  const insets = useSafeAreaInsets();

  return (
    <Tab.Navigator
      initialRouteName="overview"
      backBehavior="none"
      screenOptions={({route}) => screenOptionsForTab(route, insets.bottom)}>
      <Tab.Screen name="overview" component={OverviewTabScreen} />
      <Tab.Screen name="content" component={ContentPage} />
      <Tab.Screen name="devices" component={DevicesTabScreen} />
      <Tab.Screen name="settings" component={SettingsPage} />
    </Tab.Navigator>
  );
}

/**
 * Detail pages live beside the tab navigator in the root stack: only the four
 * primary areas have a bottom tab bar.
 */
function ConnectedNavigator() {
  // `contentStyle` is captured when the stack navigator computes its options;
  // subscribe so an in-app theme switch updates the full screen background.
  useAppPreferences();
  return (
    <RootStack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: {backgroundColor: C.bg},
      }}>
      <RootStack.Screen name="Tabs" component={ConnectedTabs} />
      <RootStack.Screen name="Composer" component={ComposerScreen} />
      <RootStack.Screen
        name="ContentDetail"
        component={ContentDetailScreen}
      />
      <RootStack.Screen name="SyncTasks" component={SyncTasksScreen} />
      <RootStack.Screen name="DeviceDetail" component={DeviceDetailScreen} />
      <RootStack.Screen
        name="SettingsSection"
        component={SettingsSectionScreen}
      />
    </RootStack.Navigator>
  );
}

/**
 * The post-pairing chrome. Wails uses a left sidebar; on a phone the same
 * primary areas become a bottom tab navigator, one screen at a time.
 */
export function Layout({snapshot}: {snapshot: RuntimeSnapshot}) {
  return (
    <AppToastProvider>
      <LayoutContent snapshot={snapshot} />
    </AppToastProvider>
  );
}

function LayoutContent({snapshot}: {snapshot: RuntimeSnapshot}) {
  const { t } = useTranslation();
  useAppPreferences();
  const {showToast} = useAppToast();
  const [acknowledgedDiscoverySas, setAcknowledgedDiscoverySas] = useState<
    string | null
  >(null);
  const seenOutcome = useRef<number | null>(null);
  const clipboardPrompt = useClipboardPrompt(
    snapshot,
    () => showToast(t('common:current-clipboard-content-synced')),
    {skipInitial: snapshot.pairingOutcome?.tone === 'success'},
  );
  const fileTransfers = snapshot.fileTransfers ?? [];
  const incomingTransfers = snapshot.incomingTransfers ?? [];

  useEffect(() => {
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === seenOutcome.current) {
      return;
    }
    seenOutcome.current = outcome.id;
    showToast(outcome.message, outcome.tone);
  }, [snapshot.pairingOutcome, showToast]);

  return (
    <NavigationContainer>
      <ConnectedProvider snapshot={snapshot}>
        <View style={styles.root}>
          <TransferProgressStrip
            transfers={fileTransfers}
            incomingTransfers={incomingTransfers}
            onCancelTarget={(transferId, peerId) =>
              runtime.cancelFileTarget(transferId, peerId)
            }
            onCancelShare={(transferId) => runtime.cancelFileTransfer(transferId)}
            onDeclineIncoming={(transferId) =>
              void runtime.declineIncomingTransfer(transferId)
            }
          />

          <ConnectedNavigator />

          <ClipboardSyncDialog
            candidate={clipboardPrompt.candidate}
            syncing={clipboardPrompt.syncing}
            error={clipboardPrompt.error}
            onSync={() => void clipboardPrompt.sync()}
            onDismiss={clipboardPrompt.dismiss}
          />
          <SasDialog
            mode="invite"
            sas={
              snapshot.pairingFromDiscovery &&
              snapshot.pairingSas &&
              snapshot.pairingSas !== acknowledgedDiscoverySas
                ? snapshot.pairingSas
                : null
            }
            candidateId={snapshot.pairingCandidateId}
            candidateName={snapshot.pairingCandidateName}
            onConfirm={() => {
              if (snapshot.pairingSas)
                setAcknowledgedDiscoverySas(snapshot.pairingSas);
            }}
          />
        </View>
      </ConnectedProvider>
    </NavigationContainer>
  );
}

export default Layout;
