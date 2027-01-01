import React, { useState, type ReactNode } from 'react';
import { Animated, View, type StyleProp, type ViewStyle } from 'react-native';
import { usePageHeaderChrome } from '@/components/page-scroll/use-page-header-chrome';
import pageStyles, { PAGE_HEADER_TOP_PADDING } from '@/components/page-scroll/styles';

type PageListCellKind = 'header' | 'before' | 'item';

interface PageListCell {
  key: string;
  kind: PageListCellKind;
  /** Index into the caller's data array, present for `item` cells only. */
  index?: number;
}

const HEADER_KEY = '\u0000header';
const BEFORE_KEY = '\u0000before';

export interface PageListProps<T> {
  header?: ReactNode;
  collapseHeader?: boolean;
  /** Static content above the virtualized rows. */
  beforeList?: ReactNode;
  /** Static content below the virtualized rows. */
  afterList?: ReactNode;
  data: readonly T[];
  renderItem: (item: T, index: number) => ReactNode;
  keyExtractor: (item: T, index: number) => string;
  /**
   * Fixed height of every entry row. When supplied, PageList can publish a
   * getItemLayout, which lets a small window still scroll the full list
   * because RN knows the total content height up front.
   */
  itemHeight?: number;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/**
 * FlatList-backed replacement for PageScroll on long pages. The sticky page
 * header and the static page chrome above/below the rows are plain cells in
 * the FlatList data, so the rows themselves are managed by React Native's
 * built-in VirtualizedList. Data cells only carry keys and indexes, so the
 * row renderer stays lazy and the list props stay cheap and serializable.
 * Header collapse still uses the same native-driver animation as PageScroll.
 */
export function PageList<T>({
  header,
  collapseHeader = true,
  beforeList,
  afterList,
  data,
  renderItem,
  keyExtractor,
  itemHeight,
  testID,
  style,
  contentContainerStyle,
}: PageListProps<T>) {
  const chrome = usePageHeaderChrome({ header, collapseHeader });
  const [beforeHeight, setBeforeHeight] = useState<number | undefined>(undefined);
  const cells: PageListCell[] = [];
  if (header) {
    cells.push({ key: HEADER_KEY, kind: 'header' });
  }
  if (beforeList !== null && beforeList !== undefined) {
    cells.push({ key: BEFORE_KEY, kind: 'before' });
  }
  data.forEach((item, index) => {
    cells.push({ key: keyExtractor(item, index), kind: 'item', index });
  });
  // Short lists render in full straight away so they never flash blank. Long
  // lists start with a minimal retained region; the larger batch below fills
  // the visible rows immediately after layout.
  // Fill the first viewport immediately. Three cells meant the header, filters
  // and only one content row were visible while the rest arrived in batches.
  const initialNumToRender = Math.min(cells.length, 14);

  // A FlatList without getItemLayout only knows the height of measured rows,
  // so a fling can hit the current tail spacer and stop (which shows as a long
  // blank area while the next window renders). Publishing the full layout up
  // front keeps the content height stable.
  const hasHeaderLayout = !header || chrome.headerHeight !== undefined;
  const hasBeforeLayout = beforeList === null || beforeList === undefined || beforeHeight !== undefined;
  const layout =
    itemHeight !== undefined && hasHeaderLayout && hasBeforeLayout
      ? (() => {
          const lengths: number[] = [];
          if (header) lengths.push(PAGE_HEADER_TOP_PADDING + (chrome.headerHeight ?? 0));
          if (beforeList !== null && beforeList !== undefined) lengths.push(beforeHeight ?? 0);
          for (let index = 0; index < data.length; index += 1) lengths.push(itemHeight);
          const offsets: number[] = [];
          let offset = 0;
          for (const length of lengths) {
            offsets.push(offset);
            offset += length;
          }
          return { lengths, offsets };
        })()
      : undefined;
  // Pass a component type rather than a React element. VirtualizedList spreads
  // its props onto the native ScrollView; an element there leaks its internal
  // React context object into test/native props and also causes needless footer
  // reconciliation.
  const renderFooter = afterList !== null && afterList !== undefined ? () => <View>{afterList}</View> : undefined;

  return (
    <View style={pageStyles.screen}>
      {header ? (
        <View pointerEvents="box-none" style={pageStyles.headerOverlay}>
          {chrome.headerElement}
        </View>
      ) : null}
      <Animated.FlatList<PageListCell>
        testID={testID}
        style={[pageStyles.scrollView, style]}
        contentContainerStyle={[
          pageStyles.content,
          header ? pageStyles.contentWithHeader : null,
          contentContainerStyle,
        ]}
        data={cells}
        keyExtractor={(cell) => cell.key}
        getItemLayout={
          layout
            ? (_cellData, index) => ({
                length: layout.lengths[index] ?? 0,
                offset: layout.offsets[index] ?? 0,
                index,
              })
            : undefined
        }
        renderItem={({ item }) => {
          if (item.kind === 'header') {
            return <View style={{ height: PAGE_HEADER_TOP_PADDING + (chrome.headerHeight ?? 0) }} />;
          }
          let content: ReactNode;
          if (item.kind === 'before') content = beforeList;
          else content = renderItem(data[item.index ?? 0], item.index ?? 0);

          // The FlatList already moves its cells on the native scroll surface.
          // Do not apply the collapse transform to each cell individually:
          // Android's clipped-subview pass can otherwise mount/unmount the
          // leading and trailing rows twice at the viewport edge.
          return (
            <View
              onLayout={
                item.kind === 'before'
                  ? (event) => {
                      const next = event.nativeEvent.layout.height;
                      setBeforeHeight((current) =>
                        current !== undefined && Math.abs(current - next) < 0.5 ? current : next,
                      );
                    }
                  : undefined
              }
            >
              {content}
            </View>
          );
        }}
        ListFooterComponent={renderFooter}
        removeClippedSubviews
        onScroll={chrome.onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        initialNumToRender={initialNumToRender}
        maxToRenderPerBatch={20}
        updateCellsBatchingPeriod={0}
        // Keep several viewports mounted so a fast fling never outruns the
        // rendered cells. The Android clipping pass (enabled by the header
        // overlay above) keeps those offscreen rows cheap; getItemLayout keeps
        // the scrollable content height stable for long lists as well.
        windowSize={7}
      />
    </View>
  );
}

export default PageList;
