import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {
  NavigationContainer,
  getFocusedRouteNameFromRoute,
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
} from '@react-navigation/native-stack';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  AppToastProvider,
  useAppToast,
  ClipboardSyncDialog,
  SasDialog,
  PageScroll,
  ShareProgressBanner,
  StatusBadge,
  TabIcon,
} from '@/components';
import {C} from '@/constants/theme';
import {
  CONNECTED_TABS,
  type ConnectedTab,
  type HistorySection,
} from '@/constants/tabs';
import {
  ConnectedProvider,
  useConnectedSnapshot,
  useHistorySection,
} from '@/connected-context';
import {useClipboardPrompt} from '@/hooks';
import {DevicesPage} from '@/pages/devices';
import {DeviceDetailScreen} from '@/pages/devices/DeviceDetail';
import {ClipboardDetailScreen, HistoryPage} from '@/pages/history';
import {OverviewPage} from '@/pages/overview';
import {SendPage} from '@/pages/send';
import {SettingsPage, SettingsSectionScreen} from '@/pages/settings';
import type {MainTabParamList, RootStackParamList} from '@/types';
import styles from './Layout.styles';

const RootStack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const tabBarStyles = StyleSheet.create({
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
  label: {fontWeight: '600'},
});

const tabIcons: Record<
  ConnectedTab,
  NonNullable<BottomTabNavigationOptions['tabBarIcon']>
> = {
  overview: ({focused, color}) => (
    <TabIcon name="overview" active={focused} color={color} />
  ),
  send: ({focused, color}) => (
    <TabIcon name="send" active={focused} color={color} />
  ),
  history: ({focused, color}) => (
    <TabIcon name="history" active={focused} color={color} />
  ),
  devices: ({focused, color}) => (
    <TabIcon name="devices" active={focused} color={color} />
  ),
  settings: ({focused, color}) => (
    <TabIcon name="settings" active={focused} color={color} />
  ),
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
    tabBarAccessibilityLabel: tab.label,
    tabBarIcon: tabIcons[tab.key],
    tabBarLabel: tab.label,
    tabBarLabelStyle: tabBarStyles.label,
    tabBarStyle: [tabBarStyles.bar, {height: 50 + insetsBottom}],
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
  const {setSection: setHistorySection} = useHistorySection();

  const onNavigate = (
    tab: ConnectedTab,
    section?: HistorySection,
    entryId?: string,
  ) => {
    if (tab === 'history') {
      setHistorySection(section ?? 'clipboard');
      navigation.navigate('history');
      if (entryId) {
        navigation.navigate('ClipboardDetail', {entryId});
      }
      return;
    }
    navigation.navigate(tab);
  };

  return (
    <PageScroll>
      <OverviewPage snapshot={snapshot} onNavigate={onNavigate} />
    </PageScroll>
  );
}

function SendTabScreen() {
  const snapshot = useConnectedSnapshot();
  const [draft, setDraft] = useState('');

  return (
    <PageScroll>
      <SendPage snapshot={snapshot} draft={draft} onDraftChange={setDraft} />
    </PageScroll>
  );
}

function DevicesTabScreen() {
  const snapshot = useConnectedSnapshot();
  const navigation = useNavigation<DevicesNavigationProp>();

  return (
    <PageScroll>
      <DevicesPage
        snapshot={snapshot}
        onOpenDevice={(deviceId, lanAddress) =>
          navigation.navigate('DeviceDetail', {deviceId, lanAddress})
        }
      />
    </PageScroll>
  );
}

function ConnectedTabs() {
  const insets = useSafeAreaInsets();

  return (
    <Tab.Navigator
      initialRouteName="overview"
      backBehavior="none"
      screenOptions={({route}) => screenOptionsForTab(route, insets.bottom)}>
      <Tab.Screen name="overview" component={OverviewTabScreen} />
      <Tab.Screen name="send" component={SendTabScreen} />
      <Tab.Screen name="history" component={HistoryPage} />
      <Tab.Screen name="devices" component={DevicesTabScreen} />
      <Tab.Screen name="settings" component={SettingsPage} />
    </Tab.Navigator>
  );
}

/**
 * Detail pages live beside the tab navigator in the root stack: only the five
 * primary areas have a bottom tab bar.
 */
function ConnectedNavigator() {
  return (
    <RootStack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: {backgroundColor: C.bg},
      }}>
      <RootStack.Screen name="Tabs" component={ConnectedTabs} />
      <RootStack.Screen
        name="ClipboardDetail"
        component={ClipboardDetailScreen}
      />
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
 * five areas become a bottom tab navigator, one screen at a time.
 */
export function Layout({snapshot}: {snapshot: RuntimeSnapshot}) {
  return (
    <AppToastProvider>
      <LayoutContent snapshot={snapshot} />
    </AppToastProvider>
  );
}

function LayoutContent({snapshot}: {snapshot: RuntimeSnapshot}) {
  const {showToast} = useAppToast();
  const [tab, setTab] = useState<ConnectedTab>('overview');
  const [acknowledgedDiscoverySas, setAcknowledgedDiscoverySas] = useState<string | null>(null);
  const seenOutcome = useRef<number | null>(null);
  const clipboardPrompt = useClipboardPrompt(
    snapshot,
    () => showToast('已同步当前剪贴板内容。'),
    {skipInitial: snapshot.pairingOutcome?.tone === 'success'},
  );
  const current =
    CONNECTED_TABS.find(item => item.key === tab) ?? CONNECTED_TABS[0];
  const shareTransfer = snapshot.shareTransfer ?? null;

  useEffect(() => {
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === seenOutcome.current) {
      return;
    }
    seenOutcome.current = outcome.id;
    showToast(outcome.message, outcome.tone);
  }, [snapshot.pairingOutcome, showToast]);

  return (
    <NavigationContainer
      onStateChange={state => {
        const tabsRoute = state?.routes.find(route => route.name === 'Tabs');
        const nextTab = tabsRoute
          ? getFocusedRouteNameFromRoute(tabsRoute)
          : undefined;
        if (nextTab && CONNECTED_TABS.some(item => item.key === nextTab)) {
          setTab(nextTab as ConnectedTab);
        }
      }}>
      <ConnectedProvider snapshot={snapshot}>
        <View style={styles.root}>
          <View style={styles.topbar}>
            <View style={styles.wordmark}>
              <Text style={styles.brand} numberOfLines={1}>
                Necto
              </Text>
              <Text style={styles.slash}>/</Text>
              <Text style={styles.crumb} numberOfLines={1}>
                {current.label}
              </Text>
            </View>
            <StatusBadge snapshot={snapshot} />
          </View>

          {shareTransfer ? (
            <ShareProgressBanner
              transfer={shareTransfer}
              onCancel={() => runtime.cancelShareTransfer()}
            />
          ) : null}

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
            sas={snapshot.pairingFromDiscovery &&
              snapshot.pairingSas &&
              snapshot.pairingSas !== acknowledgedDiscoverySas
              ? snapshot.pairingSas : null}
            candidateId={snapshot.pairingCandidateId}
            candidateName={snapshot.pairingCandidateName}
            onConfirm={() => {
              if (snapshot.pairingSas) setAcknowledgedDiscoverySas(snapshot.pairingSas);
            }}
          />
        </View>
      </ConnectedProvider>
    </NavigationContainer>
  );
}

export default Layout;
