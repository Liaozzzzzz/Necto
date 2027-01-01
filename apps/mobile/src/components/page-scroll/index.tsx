import React, { type PropsWithChildren, type ReactNode } from 'react';
import { Animated, View } from 'react-native';
import { PageHeaderCollapsedContext, PageHeaderTitleLayoutContext } from './header-context';
import styles from './styles';
import { usePageHeaderChrome } from './use-page-header-chrome';

export { PageHeaderCollapsedContext, PageHeaderTitleLayoutContext };

/**
 * Shared scrolling surface for every page. The header lives inside the main
 * ScrollView as a sticky first child.
 *
 * The header collapse (and its native-driver animation) lives in
 * `usePageHeaderChrome`, shared with PageFlatList so both kinds of page
 * scroller collapse identically. The layout always keeps the expanded header's
 * height; the scrolling content and the expanded header layer are both shifted
 * up by the collapsed range.
 */
export function PageScroll({
  children,
  header,
  collapseHeader = true,
  footer,
}: PropsWithChildren<{
  header?: ReactNode;
  collapseHeader?: boolean;
  /** Fixed below the scrolling surface so primary actions stay reachable. */
  footer?: ReactNode;
}>) {
  const chrome = usePageHeaderChrome({ header, collapseHeader });

  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.content, header ? styles.contentWithHeader : null]}
        stickyHeaderIndices={chrome.stickyHeaderIndices}
        scrollEventThrottle={16}
        onScroll={chrome.onScroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {chrome.headerElement}
        <Animated.View testID="page-scroll-body" style={{ transform: [{ translateY: chrome.collapseShift }] }}>
          {children}
        </Animated.View>
      </Animated.ScrollView>
      {footer ? (
        <View testID="page-scroll-footer" style={styles.footer}>
          {footer}
        </View>
      ) : null}
    </View>
  );
}

export default PageScroll;
