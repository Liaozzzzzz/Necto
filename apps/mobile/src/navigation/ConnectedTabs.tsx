import React, {useState} from 'react';
import {useNavigation} from '@react-navigation/native';
import {
  createBottomTabNavigator,
  type BottomTabNavigationProp,
} from '@react-navigation/bottom-tabs';
import {ConnectedTabBar} from '@/components/connected-tab-bar';
import {PageScroll} from '@/components/page-scroll';
import {C} from '@/constants/theme';
import type {ConnectedTab, HistorySection} from '@/constants/tabs';
import {DevicesPage} from '@/pages/devices';
import {HistoryPage} from '@/pages/history';
import {OverviewPage} from '@/pages/overview';
import {SendPage} from '@/pages/send';
import {SettingsPage} from '@/pages/settings';
import {useConnectedSnapshot} from './connected-snapshot-context';
import {
  HistorySectionProvider,
  useHistorySection,
} from './history-section-context';
import type {MainTabParamList} from './types';

const Tab = createBottomTabNavigator<MainTabParamList>();

function OverviewTabScreen() {
  const snapshot = useConnectedSnapshot();
  const navigation =
    useNavigation<BottomTabNavigationProp<MainTabParamList, 'overview'>>();
  const {setSection: setHistorySection} = useHistorySection();

  const onNavigate = (
    tab: ConnectedTab,
    section?: HistorySection,
    entryId?: string,
  ) => {
    if (tab === 'history') {
      const historySection = section ?? 'clipboard';
      setHistorySection(historySection);
      navigation.navigate('history', {
        screen: 'HistoryList',
        pop: true,
      });
      if (entryId) {
        navigation.navigate('history', {
          screen: 'ClipboardDetail',
          params: {entryId},
          // Keep HistoryList below the detail when this tab is opened directly.
          initial: false,
        });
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

function HistoryTabScreen() {
  return <HistoryPage />;
}

function DevicesTabScreen() {
  const snapshot = useConnectedSnapshot();

  return (
    <PageScroll>
      <DevicesPage snapshot={snapshot} />
    </PageScroll>
  );
}

function SettingsTabScreen() {
  return <SettingsPage />;
}

export function ConnectedTabs() {
  const [historySection, setHistorySection] =
    useState<HistorySection>('clipboard');

  return (
    <HistorySectionProvider
      section={historySection}
      setSection={setHistorySection}>
      <Tab.Navigator
        initialRouteName="overview"
        backBehavior="none"
        screenOptions={{
          headerShown: false,
          sceneStyle: {backgroundColor: C.bg},
        }}
        tabBar={ConnectedTabBar}>
        <Tab.Screen name="overview" component={OverviewTabScreen} />
        <Tab.Screen name="send" component={SendTabScreen} />
        <Tab.Screen name="history" component={HistoryTabScreen} />
        <Tab.Screen name="devices" component={DevicesTabScreen} />
        <Tab.Screen name="settings" component={SettingsTabScreen} />
      </Tab.Navigator>
    </HistorySectionProvider>
  );
}

export default ConnectedTabs;
