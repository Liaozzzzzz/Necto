import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {NavigationContainer} from '@react-navigation/native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  AppToastProvider,
  useAppToast,
  ClipboardSyncDialog,
  StatusBadge,
  ShareProgressBanner,
} from '@/components';
import {CONNECTED_TABS, type ConnectedTab} from '@/constants/tabs';
import {useClipboardPrompt} from '@/hooks';
import {ConnectedTabs} from '@/navigation/ConnectedTabs';
import {ConnectedSnapshotProvider} from '@/navigation/connected-snapshot-context';
import styles from './Layout.styles';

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
  const seenOutcome = useRef<number | null>(null);
  const clipboardPrompt = useClipboardPrompt(snapshot, () =>
    showToast('已同步当前剪贴板内容。'),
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
        const nextTab = state?.routes[state.index]?.name;
        if (CONNECTED_TABS.some(item => item.key === nextTab)) {
          setTab(nextTab as ConnectedTab);
        }
      }}>
      <ConnectedSnapshotProvider snapshot={snapshot}>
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

          <ConnectedTabs />

          <ClipboardSyncDialog
            candidate={clipboardPrompt.candidate}
            syncing={clipboardPrompt.syncing}
            error={clipboardPrompt.error}
            onSync={() => void clipboardPrompt.sync()}
            onDismiss={clipboardPrompt.dismiss}
          />
        </View>
      </ConnectedSnapshotProvider>
    </NavigationContainer>
  );
}

export default Layout;
