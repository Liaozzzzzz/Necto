import React from 'react';
import '@/i18n';
import {useTranslation} from 'react-i18next';
import {StatusBar} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {C} from '@/constants/theme';
import {useNectoRuntime} from '@/hooks';
import styles from '@/styles/app.styles';
import Layout from './Layout';
import {PairRequestDialog} from '@/components';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {AppPreferencesProvider, useAppPreferences} from '@/preferences';

export default function App(): React.JSX.Element {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <AppPreferencesProvider>
          <AppShell />
        </AppPreferencesProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function AppShell(): React.JSX.Element {
  useTranslation();
  const snapshot = useNectoRuntime();
  // Subscribe to theme/locale changes so the root surface and every shared
  // primitive re-render with the active palette.
  useAppPreferences();

  return (
    <SafeAreaView
      style={styles.root}
      edges={
        snapshot.paired
          ? ['top', 'left', 'right']
          : ['top', 'left', 'right', 'bottom']
      }>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
      <Layout snapshot={snapshot} />
      <PairRequestDialog
        request={snapshot.lanPairRequest ?? null}
        onAccept={() => runtime.answerLanPairRequest(true)}
        onReject={() => runtime.answerLanPairRequest(false)}
      />
    </SafeAreaView>
  );
}
