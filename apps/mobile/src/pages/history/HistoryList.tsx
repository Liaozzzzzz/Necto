import React from 'react';
import {Pressable, Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {PageHeading} from '@/components';
import {FileHistoryPage} from '@/pages/history/FileHistory';
import {ClipboardHistoryPage} from '@/pages/history/ClipboardHistory';
import type {HistorySection} from '@/constants/tabs';
import styles from './styles';

const SECTIONS: Array<{
  key: HistorySection;
  label: string;
  glyph: string;
}> = [
  {key: 'clipboard', label: '剪贴板历史', glyph: '☰'},
  {key: 'files', label: '文件历史', glyph: '▤'},
];

export function HistoryListPage({
  snapshot,
  section,
  onSectionChange,
  onOpenEntry,
}: {
  snapshot: RuntimeSnapshot;
  section: HistorySection;
  onSectionChange: (section: HistorySection) => void;
  onOpenEntry: (entryId: string) => void;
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
            : '查看本机发送和收到的文件记录与保存位置。'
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
        <ClipboardHistoryPage
          snapshot={snapshot}
          embedded
          onOpenEntry={onOpenEntry}
        />
      ) : (
        <FileHistoryPage snapshot={snapshot} embedded />
      )}
    </>
  );
}

export default HistoryListPage;
