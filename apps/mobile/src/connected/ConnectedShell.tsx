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
import {C} from '../theme';
import {StatusBadge} from '../ui';
import {
  CONNECTED_TABS,
  type ConnectedTab,
  type HistorySection,
} from './tabs';
import {OverviewTab} from './OverviewTab';
import {HistoryHubTab} from './HistoryHubTab';
import {DevicesTab} from './DevicesTab';
import {SettingsTab} from './SettingsTab';

/**
 * The post-pairing chrome. Wails uses a left sidebar; on a phone the same
 * four areas become a bottom tab bar, one screen at a time.
 */
export function ConnectedShell({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [tab, setTab] = useState<ConnectedTab>('overview');
  const [historySection, setHistorySection] =
    useState<HistorySection>('clipboard');
  const [overviewDraft, setOverviewDraft] = useState('');
  const scrollRef = useRef<ScrollView>(null);
  const current =
    CONNECTED_TABS.find(item => item.key === tab) ?? CONNECTED_TABS[0];

  useEffect(() => {
    scrollRef.current?.scrollTo({y: 0, animated: false});
  }, [tab, historySection]);

  const navigate = (next: ConnectedTab, section?: HistorySection) => {
    if (next === 'history' && section) setHistorySection(section);
    if (next === tab) return;
    Keyboard.dismiss();
    setTab(next);
  };

  return (
    <View style={styles.root}>
      <View style={styles.topbar}>
        <View style={styles.wordmark}>
          <Text style={styles.brand} numberOfLines={1}>
            NECTON
          </Text>
          <Text style={styles.slash}>/</Text>
          <Text style={styles.crumb} numberOfLines={1}>
            {current.label}
          </Text>
        </View>
        <StatusBadge snapshot={snapshot} />
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}>
        {tab === 'overview' ? (
          <OverviewTab
            snapshot={snapshot}
            onNavigate={navigate}
            draft={overviewDraft}
            onDraftChange={setOverviewDraft}
          />
        ) : tab === 'history' ? (
          <HistoryHubTab
            snapshot={snapshot}
            section={historySection}
            onSectionChange={setHistorySection}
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
                style={[
                  styles.tabGlyphWrap,
                  active && styles.tabGlyphWrapActive,
                ]}>
                <Text
                  style={[styles.tabGlyph, active && styles.tabGlyphActive]}>
                  {item.glyph}
                </Text>
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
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
    width: 37,
    height: 27,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabGlyphWrapActive: {backgroundColor: C.accentSoft},
  tabGlyph: {fontSize: 18, lineHeight: 22, color: C.faint},
  tabGlyphActive: {color: C.accent},
  tabLabel: {
    fontSize: 10,
    lineHeight: 15,
    fontWeight: '600',
    color: C.muted,
    marginTop: 1,
  },
  tabLabelActive: {color: C.accent, fontWeight: '800'},
});
