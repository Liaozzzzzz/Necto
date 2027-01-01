import { useAppPreferences } from '@/preferences';
import React from 'react';
import { useNavigation, type CompositeNavigationProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { ContentDetail } from '@/pages/history/components/content-detail';
import { HistoryListPage } from '@/pages/history/HistoryList';
import { useConnectedSnapshot } from '@/connected-context';
import type { MainTabParamList, RootStackParamList } from '@/types';

type ContentNavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'content'>,
  NativeStackNavigationProp<RootStackParamList>
>;

/** 内容 tab：剪贴板内容与文件记录的统一入口。 */
export function ContentPage() {
  useAppPreferences();
  const snapshot = useConnectedSnapshot();
  const navigation = useNavigation<ContentNavigationProp>();

  return (
    <HistoryListPage
      snapshot={snapshot}
      onCompose={() => navigation.navigate('Composer')}
      onOpenEntry={(entryId) => navigation.navigate('ContentDetail', { entryId })}
      onOpenTasks={() => navigation.navigate('SyncTasks')}
    />
  );
}

export function ContentDetailScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'ContentDetail'>) {
  useAppPreferences();
  const snapshot = useConnectedSnapshot();

  return (
    <ContentDetail
      snapshot={snapshot}
      entryId={route.params.entryId}
      onBack={() => navigation.goBack()}
      onDeleted={() => navigation.goBack()}
    />
  );
}

export default ContentPage;
