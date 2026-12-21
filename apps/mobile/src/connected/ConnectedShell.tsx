import React, {useEffect, useRef, useState} from 'react';
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {AppToastProvider, useAppToast} from '../components/AppToast';
import {ClipboardSyncDialog} from '../ClipboardSyncDialog';
import {C} from '../theme';
import {StatusBadge} from '../ui';
import {CONNECTED_TABS, type ConnectedTab, type HistorySection} from './tabs';
import {OverviewTab} from './OverviewTab';
import {SendTab} from './SendTab';
import {HistoryHubTab} from './HistoryHubTab';
import {DevicesTab} from './DevicesTab';
import {SettingsTab} from './SettingsTab';
import {TabIcon} from './TabIcon';
import {ShareProgressBanner} from './ShareProgressBanner';
import {useClipboardPrompt} from './useClipboardPrompt';

/**
 * The post-pairing chrome. Wails uses a left sidebar; on a phone the same
 * four areas become a bottom tab bar, one screen at a time.
 */
export function ConnectedShell({snapshot}: {snapshot: RuntimeSnapshot}) {
  return (
    <AppToastProvider>
      <ConnectedShellContent snapshot={snapshot} />
    </AppToastProvider>
  );
}

function ConnectedShellContent({snapshot}: {snapshot: RuntimeSnapshot}) {
  const {showToast} = useAppToast();
  const [tab, setTab] = useState<ConnectedTab>('overview');
  const [historySection, setHistorySection] =
    useState<HistorySection>('clipboard');
  const [historyEntryId, setHistoryEntryId] = useState<string | null>(null);
  const [sendDraft, setSendDraft] = useState('');
  const seenOutcome = useRef<number | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const clipboardPrompt = useClipboardPrompt(snapshot, () =>
    showToast('已同步当前剪贴板内容。'),
  );
  const current =
    CONNECTED_TABS.find(item => item.key === tab) ?? CONNECTED_TABS[0];
  const shareTransfer = snapshot.shareTransfer ?? null;

  useEffect(() => {
    scrollRef.current?.scrollTo({y: 0, animated: false});
  }, [tab, historySection, historyEntryId]);

  useEffect(() => {
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === seenOutcome.current) return;
    seenOutcome.current = outcome.id;
    showToast(outcome.message, outcome.tone);
  }, [snapshot.pairingOutcome, showToast]);

  const navigate = (
    next: ConnectedTab,
    section?: HistorySection,
    entryId?: string,
  ) => {
    if (next === 'history' && section) setHistorySection(section);
    if (next === 'history') setHistoryEntryId(entryId ?? null);
    else setHistoryEntryId(null);
    if (next === tab) return;
    Keyboard.dismiss();
    setTab(next);
  };

  return (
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

      <ScrollView
        ref={scrollRef}
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}>
        {tab === 'overview' ? (
          <OverviewTab snapshot={snapshot} onNavigate={navigate} />
        ) : tab === 'send' ? (
          <SendTab
            snapshot={snapshot}
            draft={sendDraft}
            onDraftChange={setSendDraft}
          />
        ) : tab === 'history' ? (
          <HistoryHubTab
            snapshot={snapshot}
            section={historySection}
            onSectionChange={setHistorySection}
            selectedEntryId={historyEntryId}
            onSelectEntry={setHistoryEntryId}
          />
        ) : tab === 'devices' ? (
          <DevicesTab snapshot={snapshot} />
        ) : (
          <SettingsTab snapshot={snapshot} />
        )}
      </ScrollView>

      <View
        style={styles.tabBar}
        accessibilityRole="tablist"
        accessibilityLabel="主导航">
        {CONNECTED_TABS.map(item => {
          const active = item.key === tab;
          return (
            <Pressable
              key={item.key}
              testID={`tab-${item.key}`}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{selected: active}}
              onPress={() => navigate(item.key)}
              style={({pressed}) => [styles.tab, pressed && styles.tabPressed]}>
              <View
                testID={`tab-icon-surface-${item.key}`}
                style={styles.tabGlyphWrap}>
                <TabIcon
                  name={item.key}
                  active={active}
                  color={active ? C.accent : C.muted}
                />
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ClipboardSyncDialog
        candidate={clipboardPrompt.candidate}
        syncing={clipboardPrompt.syncing}
        error={clipboardPrompt.error}
        onSync={() => void clipboardPrompt.sync()}
        onDismiss={clipboardPrompt.dismiss}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: C.bg,
  },
  wordmark: {flex: 1, flexDirection: 'row', alignItems: 'baseline'},
  brand: {fontSize: 18, fontWeight: '800', letterSpacing: 1.8, color: C.ink},
  slash: {fontSize: 15, color: C.faint, marginHorizontal: 7},
  crumb: {flexShrink: 1, fontSize: 12, fontWeight: '600', color: C.muted},
  scrollView: {flex: 1},
  content: {paddingHorizontal: 18, paddingTop: 15, paddingBottom: 28},
  tabBar: {
    flexDirection: 'row',
    backgroundColor: C.card,
    borderTopWidth: 1,
    borderTopColor: C.line,
    paddingHorizontal: 7,
    paddingTop: 7,
    paddingBottom: 7,
    elevation: 12,
    shadowColor: C.ink,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: -3},
  },
  tab: {flex: 1, alignItems: 'center', paddingVertical: 2},
  tabPressed: {opacity: 0.65},
  tabGlyphWrap: {
    width: 32,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 10,
    lineHeight: 15,
    fontWeight: '600',
    color: C.muted,
    marginTop: 1,
  },
  tabLabelActive: {color: C.accent, fontWeight: '800'},
});
