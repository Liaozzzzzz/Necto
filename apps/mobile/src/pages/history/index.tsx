import React from 'react';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import {PageScroll} from '@/components';
import {C} from '@/constants/theme';
import {ClipboardDetail} from '@/pages/history/components/clipboard-detail';
import {HistoryListPage} from '@/pages/history/HistoryList';
import {useConnectedSnapshot} from '@/navigation/connected-snapshot-context';
import {useHistorySection} from '@/navigation/history-section-context';
import type {HistoryStackParamList} from '@/navigation/types';

const Stack = createNativeStackNavigator<HistoryStackParamList>();

function HistoryListScreen({
  navigation,
}: NativeStackScreenProps<HistoryStackParamList, 'HistoryList'>) {
  const snapshot = useConnectedSnapshot();
  const {section, setSection} = useHistorySection();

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

function ClipboardDetailScreen({
  route,
  navigation,
}: NativeStackScreenProps<HistoryStackParamList, 'ClipboardDetail'>) {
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

/** History owns its detail route so Android's back button pops to the list. */
export function HistoryPage() {
  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: {backgroundColor: C.bg},
      }}>
      <Stack.Screen name="HistoryList" component={HistoryListScreen} />
      <Stack.Screen name="ClipboardDetail" component={ClipboardDetailScreen} />
    </Stack.Navigator>
  );
}

export default HistoryPage;
