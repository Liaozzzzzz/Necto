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
import {PageScroll} from '@/components';
import {ClipboardDetail} from '@/pages/history/components/clipboard-detail';
import {HistoryListPage} from '@/pages/history/HistoryList';
import {useConnectedSnapshot, useHistorySection} from '@/connected-context';
import type {MainTabParamList, RootStackParamList} from '@/types';

type HistoryNavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'history'>,
  NativeStackNavigationProp<RootStackParamList>
>;

export function HistoryPage() {
  const snapshot = useConnectedSnapshot();
  const {section, setSection} = useHistorySection();
  const navigation = useNavigation<HistoryNavigationProp>();

  return (
    <PageScroll>
      <HistoryListPage
        snapshot={snapshot}
        section={section}
        onSectionChange={setSection}
        onOpenEntry={entryId =>
          navigation.navigate('ClipboardDetail', {entryId})
        }
      />
    </PageScroll>
  );
}

export function ClipboardDetailScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'ClipboardDetail'>) {
  const snapshot = useConnectedSnapshot();

  return (
    <PageScroll>
      <ClipboardDetail
        snapshot={snapshot}
        entryId={route.params.entryId}
        onBack={() => navigation.goBack()}
        onDeleted={() => navigation.goBack()}
      />
    </PageScroll>
  );
}

export default HistoryPage;
