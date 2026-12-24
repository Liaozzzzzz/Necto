import React from 'react';
import {StatusBar} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {C} from '@/constants/theme';
import {useNectoRuntime} from '@/hooks';
import OnboardingPage from '@/pages/onboarding';
import styles from '@/styles/app.styles';
import Layout from './Layout';
import {PairRequestDialog} from '@/components';
import {mobileRuntime as runtime} from '@/services/app-runtime';

export default function App(): React.JSX.Element {
  const snapshot = useNectoRuntime();

  return (
    <SafeAreaProvider>
      <SafeAreaView
        style={styles.root}
        edges={
          snapshot.paired
            ? ['top', 'left', 'right']
            : ['top', 'left', 'right', 'bottom']
        }>
        <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
        {snapshot.paired ? (
          <Layout snapshot={snapshot} />
        ) : (
          <OnboardingPage snapshot={snapshot} />
        )}
        <PairRequestDialog
          request={snapshot.lanPairRequest ?? null}
          onAccept={() => runtime.answerLanPairRequest(true)}
          onReject={() => runtime.answerLanPairRequest(false)}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
