import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '../runtime';
import {C} from '../theme';
import {PageHeading} from '../ui';
import {FilesTab} from './FilesTab';
import {HistoryTab} from './HistoryTab';
import type {HistorySection} from './tabs';

const SECTIONS: Array<{
  key: HistorySection;
  label: string;
  glyph: string;
}> = [
  {key: 'clipboard', label: '剪贴板历史', glyph: '☰'},
  {key: 'files', label: '文件历史', glyph: '▤'},
];

export function HistoryHubTab({
  snapshot,
  section,
  onSectionChange,
}: {
  snapshot: RuntimeSnapshot;
  section: HistorySection;
  onSectionChange: (section: HistorySection) => void;
}) {
  const clipboardView = section === 'clipboard';
  return (
    <>
      <PageHeading
        eyebrow="HISTORY · 历史"
        title="历史"
        description={
          clipboardView
            ? '查看、搜索和管理本机保存的剪贴板历史。置顶条目不会被自动清理。'
            : '查看本机收到的文件记录和保存位置；从其他应用分享给 Necto 的文件也会出现在这里。'
        }
      />

      <View
        style={styles.switcher}
        accessibilityRole="tablist"
        accessibilityLabel="历史类型">
        {SECTIONS.map(item => {
          const active = item.key === section;
          return (
            <Pressable
              key={item.key}
              testID={`history-section-${item.key}`}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{selected: active}}
              onPress={() => onSectionChange(item.key)}
              style={({pressed}) => [
                styles.tab,
                active && styles.tabActive,
                pressed && styles.tabPressed,
              ]}>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {item.glyph} {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {clipboardView ? (
        <HistoryTab snapshot={snapshot} embedded />
      ) : (
        <FilesTab snapshot={snapshot} embedded />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  switcher: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    backgroundColor: C.paperQuiet,
    padding: 4,
    marginBottom: 14,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 11,
    paddingVertical: 8,
  },
  tabActive: {
    backgroundColor: C.card,
    elevation: 1,
    shadowColor: C.ink,
    shadowOpacity: 0.08,
    shadowRadius: 5,
    shadowOffset: {width: 0, height: 2},
  },
  tabPressed: {opacity: 0.7},
  tabLabel: {fontSize: 11.5, fontWeight: '600', color: C.muted},
  tabLabelActive: {color: C.accent, fontWeight: '800'},
});
