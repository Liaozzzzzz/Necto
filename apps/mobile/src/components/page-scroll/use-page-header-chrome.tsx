import React, { type ReactNode } from 'react';
import {
  Animated,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { PageHeaderCollapsedContext, PageHeaderTitleLayoutContext } from './header-context';
import styles, { PAGE_HEADER_TOP_PADDING } from './styles';

const MIN_COLLAPSE_DISTANCE = 64;
const DEFAULT_TITLE_ALIGNMENT = 0.42;
const HEADER_FADE_STEPS = [1, 0.8, 0.6, 0.4, 0.2];

type HeaderVariant = 'expanded' | 'compact';

/**
 * Shared sticky-header machinery for the page scroll surfaces.
 *
 * The collapse progress is mapped directly from the native scroll offset by
 * `Animated.event`, so the header moves continuously with the gesture even
 * while the JS thread is busy dispatching scroll events. The layout always
 * keeps the expanded header's height; the scrolling content and the expanded
 * header layer are both shifted up by the collapsed range. This means no
 * layout update, footer swap or animation start is needed mid-scroll.
 *
 * PageScroll and PageFlatList both render the returned header element as the
 * sticky first child of their scroll surface, and apply `collapseShift` to
 * their body content.
 */
export function usePageHeaderChrome({
  header,
  collapseHeader = true,
}: {
  header?: ReactNode;
  collapseHeader?: boolean;
}) {
  const [headerCollapsed, setHeaderCollapsed] = React.useState(false);
  const [headerSizes, setHeaderSizes] = React.useState<Record<HeaderVariant, number>>({
    expanded: 0,
    compact: 0,
  });
  const [titleTops, setTitleTops] = React.useState<Record<HeaderVariant, number | null>>({
    expanded: null,
    compact: null,
  });
  const collapsedRef = React.useRef(false);
  const scrollOffset = React.useRef(new Animated.Value(0)).current;
  const stateEnterRef = React.useRef(0.5);
  const stateExitRef = React.useRef(0.35);
  const collapsible = Boolean(header) && collapseHeader;
  const headerMeasured = headerSizes.expanded > 0 && headerSizes.compact > 0;
  const collapseRange = headerMeasured ? Math.max(0, headerSizes.expanded - headerSizes.compact) : 0;
  // Collapse over roughly one expanded header's worth of scrolling (with a
  // floor for very compact headings), so a fling and a drag both collapse
  // gradually instead of toggling at a threshold.
  const collapseDistance = headerMeasured
    ? Math.max(MIN_COLLAPSE_DISTANCE, headerSizes.expanded)
    : MIN_COLLAPSE_DISTANCE;
  const collapseDistanceRef = React.useRef(collapseDistance);
  collapseDistanceRef.current = collapseDistance;
  const titleAlignment = React.useMemo(() => {
    if (collapseRange <= 0 || titleTops.expanded === null || titleTops.compact === null) {
      return DEFAULT_TITLE_ALIGNMENT;
    }
    const alignment = (titleTops.expanded - titleTops.compact) / collapseRange;
    return Math.min(0.85, Math.max(0.12, alignment));
  }, [collapseRange, titleTops]);
  stateEnterRef.current = Math.min(1, titleAlignment + 0.06);
  stateExitRef.current = Math.max(0, titleAlignment - 0.07);

  const handleScroll = React.useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!collapsible) {
        return;
      }
      const offsetY = event.nativeEvent.contentOffset.y;
      const progress = Math.min(1, Math.max(0, offsetY / collapseDistanceRef.current));
      const current = collapsedRef.current;
      const next = current ? progress > stateExitRef.current : progress > stateEnterRef.current;
      if (next === current) {
        return;
      }
      collapsedRef.current = next;
      setHeaderCollapsed(next);
    },
    [collapsible],
  );

  const onScroll = React.useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollOffset } } }], {
        useNativeDriver: true,
        listener: handleScroll,
      }),
    [handleScroll, scrollOffset],
  );

  const reportTitleTop = React.useCallback((variant: HeaderVariant, top: number) => {
    setTitleTops((previous) => {
      const previousTop = previous[variant];
      return previousTop !== null && Math.abs(previousTop - top) < 0.5 ? previous : { ...previous, [variant]: top };
    });
  }, []);
  const reportExpandedTitleTop = React.useCallback((top: number) => reportTitleTop('expanded', top), [reportTitleTop]);
  const reportCompactTitleTop = React.useCallback((top: number) => reportTitleTop('compact', top), [reportTitleTop]);

  const reportHeaderHeight = (variant: HeaderVariant, height: number) => {
    setHeaderSizes((previous) =>
      Math.abs(previous[variant] - height) < 0.5 ? previous : { ...previous, [variant]: height },
    );
  };

  const handleExpandedLayout = (event: LayoutChangeEvent) => {
    if (collapsible) {
      reportHeaderHeight('expanded', event.nativeEvent.layout.height);
    }
  };

  const handleCompactLayout = (event: LayoutChangeEvent) => {
    if (collapsible) {
      reportHeaderHeight('compact', event.nativeEvent.layout.height);
    }
  };

  const expandedHeader = header ? (
    <PageHeaderCollapsedContext.Provider value={false}>
      <PageHeaderTitleLayoutContext.Provider value={reportExpandedTitleTop}>
        {header}
      </PageHeaderTitleLayoutContext.Provider>
    </PageHeaderCollapsedContext.Provider>
  ) : null;
  const compactHeader = header ? (
    <PageHeaderCollapsedContext.Provider value={true}>
      <PageHeaderTitleLayoutContext.Provider value={reportCompactTitleTop}>
        {header}
      </PageHeaderTitleLayoutContext.Provider>
    </PageHeaderCollapsedContext.Provider>
  ) : null;

  const collapseProgress = scrollOffset.interpolate({
    inputRange: [0, collapseDistance],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  // The compact title uses the expanded title's typography. Measure both
  // title offsets and cross-fade around the progress where the expanded title
  // has scrolled onto the compact title's position, so the title is never
  // shown at two different places.
  const fadeStart = Math.max(0.02, titleAlignment - 0.1);
  const fadeEnd = Math.min(0.98, fadeStart + 0.16);
  const expandedOpacity = collapseProgress.interpolate({
    inputRange: [0, fadeStart, fadeEnd, 1],
    outputRange: [1, 1, 0, 0],
    extrapolate: 'clamp',
  });
  const compactOpacity = collapseProgress.interpolate({
    inputRange: [0, fadeStart, fadeEnd, 1],
    outputRange: [0, 0, 1, 1],
    extrapolate: 'clamp',
  });
  // The expanded header layer and the scrolling content move up together. The
  // sticky frame itself keeps the expanded height, so its background cannot
  // cover content that has already slid above the visual header boundary.
  const collapseShift = collapseProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -collapseRange],
    extrapolate: 'clamp',
  });
  const headerHeight = headerMeasured ? headerSizes.expanded : undefined;

  const expandedLayer = (
    <Animated.View
      testID="page-header-expanded"
      style={[
        headerMeasured ? styles.headerMeasure : null,
        styles.headerSurface,
        { transform: [{ translateY: collapseShift }] },
      ]}
      onLayout={handleExpandedLayout}
      pointerEvents={headerCollapsed ? 'none' : 'auto'}
      accessibilityElementsHidden={headerCollapsed}
      importantForAccessibility={headerCollapsed ? 'no-hide-descendants' : 'auto'}
    >
      <Animated.View testID="page-header-expanded-content" style={{ opacity: expandedOpacity }}>
        {expandedHeader}
      </Animated.View>
    </Animated.View>
  );

  const animatedHeader = collapsible ? (
    <View
      testID="page-header-frame"
      pointerEvents="box-none"
      style={headerHeight !== undefined ? { height: headerHeight } : null}
    >
      {headerMeasured ? (
        <View pointerEvents="box-none" style={[styles.headerClip, { height: headerSizes.expanded }]}>
          {expandedLayer}
        </View>
      ) : (
        expandedLayer
      )}
      <Animated.View
        testID="page-header-compact"
        style={[styles.headerMeasure, { opacity: compactOpacity }]}
        onLayout={handleCompactLayout}
        pointerEvents={headerCollapsed ? 'auto' : 'none'}
        accessibilityElementsHidden={!headerCollapsed}
        importantForAccessibility={!headerCollapsed ? 'no-hide-descendants' : 'auto'}
      >
        {compactHeader}
      </Animated.View>
      {headerMeasured ? (
        <Animated.View
          testID="page-header-fade"
          pointerEvents="none"
          style={[styles.headerFade, { top: headerSizes.compact, opacity: compactOpacity }]}
        >
          {HEADER_FADE_STEPS.map((step, index) => (
            <View key={index} pointerEvents="none" style={[styles.headerFadeStep, { opacity: step }]} />
          ))}
        </Animated.View>
      ) : null}
    </View>
  ) : (
    expandedHeader
  );

  const headerElement = header ? (
    <View
      pointerEvents={collapsible ? 'box-none' : 'auto'}
      style={[styles.stickyHeader, collapsible ? null : styles.stickyHeaderSolid]}
    >
      {collapsible && headerMeasured ? (
        <Animated.View
          testID="page-header-bleed"
          pointerEvents="none"
          style={[
            styles.headerBleed,
            {
              height: PAGE_HEADER_TOP_PADDING + headerSizes.expanded,
              transform: [{ translateY: collapseShift }],
            },
          ]}
        />
      ) : null}
      <View pointerEvents="none" style={styles.headerInset} />
      {animatedHeader}
    </View>
  ) : null;

  return {
    headerElement,
    onScroll,
    collapseShift,
    scrollOffset,
    headerHeight,
    stickyHeaderIndices: header ? [0] : undefined,
    collapsible,
  };
}
