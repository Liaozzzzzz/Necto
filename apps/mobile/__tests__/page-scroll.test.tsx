import React from 'react';
import {Animated, ScrollView, StyleSheet, Text} from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {PageHeading, PageScroll} from '@/components';

type Renderer = ReactTestRenderer.ReactTestRenderer;
type HeaderVariant = 'expanded' | 'compact';
type Page = {
  renderer: Renderer;
  scrollY: Animated.Value;
  collapseHeader: boolean;
};

afterEach(() => {
  jest.restoreAllMocks();
});

function pageElement(collapseHeader = true) {
  return (
    <PageScroll
      collapseHeader={collapseHeader}
      header={
        <PageHeading
          eyebrow="TEST · 页面"
          title="页面标题"
          description="页面说明"
        />
      }>
      <Text>页面内容</Text>
    </PageScroll>
  );
}

function render(collapseHeader = true): Page {
  const animatedEvent = jest.spyOn(Animated, 'event');
  let renderer: Renderer | undefined;
  ReactTestRenderer.act(() => {
    renderer = ReactTestRenderer.create(pageElement(collapseHeader));
  });
  if (!renderer) {
    throw new Error('renderer was not created');
  }
  const mapping = animatedEvent.mock.calls[0][0] as unknown as {
    nativeEvent: {contentOffset: {y: Animated.Value}};
  }[];
  return {
    renderer,
    scrollY: mapping[0].nativeEvent.contentOffset.y,
    collapseHeader,
  };
}

function scrollEvent(y: number, scrollRange = 1400) {
  return {
    nativeEvent: {
      contentOffset: {y},
      contentSize: {height: 600 + scrollRange},
      layoutMeasurement: {height: 600},
    },
  };
}

async function scrollTo(page: Page, y: number, scrollRange = 1400) {
  await ReactTestRenderer.act(async () => {
    page.renderer.root
      .findByType(ScrollView)
      .props.onScroll(scrollEvent(y, scrollRange));
    page.scrollY.setValue(y);
    // Native-driver values are not applied by the test renderer, so force a
    // render to evaluate the interpolations at the new scroll position.
    page.renderer.update(pageElement(page.collapseHeader));
  });
}

function hostWithTestID(renderer: Renderer, testID: string) {
  return renderer.root.find(
    node => (node.type as unknown) === 'View' && node.props.testID === testID,
  );
}

function headerLayer(renderer: Renderer, variant: HeaderVariant) {
  return hostWithTestID(renderer, `page-header-${variant}`);
}

function flattenedStyle(renderer: Renderer, testID: string) {
  return StyleSheet.flatten(
    hostWithTestID(renderer, testID).props.style,
  ) as Record<string, unknown>;
}

function numberStyle(renderer: Renderer, testID: string, key: string) {
  const value = flattenedStyle(renderer, testID)[key];
  if (typeof value !== 'number') {
    throw new Error(`${testID}.${key} was not a number: ${String(value)}`);
  }
  return value;
}

function translateY(renderer: Renderer, testID: string) {
  const transform = flattenedStyle(renderer, testID).transform as
    | {translateY?: number}[]
    | undefined;
  const offset = transform?.find(entry => typeof entry.translateY === 'number');
  return offset?.translateY ?? 0;
}

function headerLayout(
  renderer: Renderer,
  variant: HeaderVariant,
  height: number,
) {
  return ReactTestRenderer.act(async () => {
    headerLayer(renderer, variant).props.onLayout({
      nativeEvent: {layout: {height}},
    });
  });
}

async function measureHeaders(page: Page, expanded = 120, compact = 40) {
  await ReactTestRenderer.act(async () => {
    headerLayer(page.renderer, 'expanded').props.onLayout({
      nativeEvent: {layout: {height: expanded}},
    });
    headerLayer(page.renderer, 'compact').props.onLayout({
      nativeEvent: {layout: {height: compact}},
    });
  });
}

test('the page header shares the ScrollView and stays pinned at its top', () => {
  const page = render();
  const scroll = page.renderer.root.findByType(ScrollView);
  expect(page.renderer.root.findAllByType(PageHeading)).toHaveLength(2);
  expect(scroll.findAllByType(PageHeading)).toHaveLength(2);
  expect(scroll.props.stickyHeaderIndices).toEqual([0]);
});

test('an optional footer stays outside the scrolling surface', () => {
  let renderer: Renderer | undefined;
  ReactTestRenderer.act(() => {
    renderer = ReactTestRenderer.create(
      <PageScroll footer={<Text>固定操作</Text>}>
        <Text>页面内容</Text>
      </PageScroll>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const scroll = renderer.root.findByType(ScrollView);
  expect(
    scroll.findAll(node => node.props.testID === 'page-scroll-footer'),
  ).toHaveLength(0);
  expect(hostWithTestID(renderer, 'page-scroll-footer')).toBeTruthy();
});

test('scroll position itself drives collapse and expansion continuously', async () => {
  const timing = jest.spyOn(Animated, 'timing');
  const page = render();
  await measureHeaders(page);
  const {renderer} = page;

  // The layout keeps the expanded height; the body and expanded layer move
  // together instead of switching the header frame mid-scroll.
  expect(flattenedStyle(renderer, 'page-header-frame').height).toBe(120);
  expect(translateY(renderer, 'page-scroll-body')).toBe(0);
  expect(numberStyle(renderer, 'page-header-expanded-content', 'opacity')).toBe(
    1,
  );
  expect(numberStyle(renderer, 'page-header-compact', 'opacity')).toBe(0);

  await scrollTo(page, 24); // progress 0.2
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-16);
  expect(numberStyle(renderer, 'page-header-expanded-content', 'opacity')).toBe(
    1,
  );
  expect(headerLayer(renderer, 'expanded').props.pointerEvents).toBe('auto');

  await scrollTo(page, 48); // progress 0.4, inside the title cross-fade
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-32);
  expect(
    numberStyle(renderer, 'page-header-expanded-content', 'opacity'),
  ).toBeCloseTo(0.5);
  expect(numberStyle(renderer, 'page-header-compact', 'opacity')).toBeCloseTo(
    0.5,
  );

  await scrollTo(page, 60); // progress 0.5
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-40);
  expect(numberStyle(renderer, 'page-header-expanded-content', 'opacity')).toBe(
    0,
  );
  expect(numberStyle(renderer, 'page-header-compact', 'opacity')).toBe(1);
  expect(headerLayer(renderer, 'expanded').props.pointerEvents).toBe('none');
  expect(headerLayer(renderer, 'compact').props.pointerEvents).toBe('auto');

  await scrollTo(page, 80); // progress 0.667
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-53.33);
  expect(numberStyle(renderer, 'page-header-compact', 'opacity')).toBe(1);

  await scrollTo(page, 120); // progress 1
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-80);
  expect(flattenedStyle(renderer, 'page-header-frame').height).toBe(120);

  await scrollTo(page, 24); // progress 0.2, back under the exit threshold
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-16);
  expect(numberStyle(renderer, 'page-header-compact', 'opacity')).toBe(0);
  expect(headerLayer(renderer, 'expanded').props.pointerEvents).toBe('auto');
  expect(headerLayer(renderer, 'compact').props.pointerEvents).toBe('none');

  // No discrete height animation or timer is involved: every value above is
  // the position's interpolation, and nothing calls Animated.timing.
  expect(timing).not.toHaveBeenCalled();
});

test('collapsing uses the native scroll mapping and removes the footer step', async () => {
  const page = render();
  await measureHeaders(page);
  const {renderer} = page;
  expect(
    renderer.root.findAll(node => node.props.testID === 'page-scroll-footer'),
  ).toHaveLength(0);

  await scrollTo(page, 80);
  expect(translateY(renderer, 'page-scroll-body')).toBeCloseTo(-53.33);
  expect(flattenedStyle(renderer, 'page-header-frame').height).toBe(120);
});

test('a page can opt out of collapsing its header', async () => {
  const page = render(false);
  await scrollTo(page, 200);
  expect(page.renderer.root.findAllByType(PageHeading)).toHaveLength(1);
  expect(
    page.renderer.root.findAll(
      node => node.props.testID === 'page-header-expanded',
    ),
  ).toHaveLength(0);
  expect(
    page.renderer.root.findAll(node => node.props.children === '页面说明')
      .length,
  ).toBeGreaterThan(0);
});

test('remeasuring the header updates the scroll mapping without restarting', async () => {
  const page = render();
  await measureHeaders(page);
  await scrollTo(page, 80);
  const before = translateY(page.renderer, 'page-scroll-body');

  await headerLayout(page.renderer, 'expanded', 118);
  await headerLayout(page.renderer, 'compact', 42);
  await scrollTo(page, 80);

  // Range is now 76 and the collapse distance is 118, so progress is 80/118.
  expect(translateY(page.renderer, 'page-scroll-body')).toBeCloseTo(
    -76 * (80 / 118),
  );
  expect(translateY(page.renderer, 'page-scroll-body')).not.toBe(before);
});

test('both header variants stay mounted and hidden layers are inert', async () => {
  const page = render();
  await measureHeaders(page);
  expect(page.renderer.root.findAllByType(PageHeading)).toHaveLength(2);

  await scrollTo(page, 80);
  expect(
    headerLayer(page.renderer, 'expanded').props.accessibilityElementsHidden,
  ).toBe(true);
  expect(
    headerLayer(page.renderer, 'compact').props.accessibilityElementsHidden,
  ).toBe(false);
  expect(headerLayer(page.renderer, 'expanded').props.pointerEvents).toBe(
    'none',
  );

  await scrollTo(page, 0);
  expect(headerLayer(page.renderer, 'expanded').props.pointerEvents).toBe(
    'auto',
  );
});

test('the compact title keeps the expanded title typography', () => {
  const page = render();
  const titles = page.renderer.root.findAll(
    node =>
      (node.type as unknown) === 'Text' && node.props.children === '页面标题',
  );
  expect(titles).toHaveLength(2);
  for (const title of titles) {
    const style = StyleSheet.flatten(title.props.style) as {
      fontSize: number;
      lineHeight: number;
      letterSpacing: number;
    };
    expect(style.fontSize).toBe(30);
    expect(style.lineHeight).toBe(38);
    expect(style.letterSpacing).toBe(-0.5);
  }
});

function titleNode(renderer: Renderer, variant: HeaderVariant) {
  return headerLayer(renderer, variant).find(
    node =>
      (node.type as unknown) === 'Text' &&
      node.props.children === '页面标题' &&
      typeof node.props.onLayout === 'function',
  );
}

test('title cross-fade is aligned to the measured title positions', async () => {
  const page = render();
  await measureHeaders(page);
  await scrollTo(page, 36); // progress 0.3, before the default cross-fade
  expect(numberStyle(page.renderer, 'page-header-compact', 'opacity')).toBe(0);

  // The expanded title sits 30px down; the compact one sits 2px down. With an
  // 80px collapse range, their positions coincide at 0.35 progress.
  await ReactTestRenderer.act(async () => {
    titleNode(page.renderer, 'expanded').props.onLayout({
      nativeEvent: {layout: {y: 30}},
    });
    titleNode(page.renderer, 'compact').props.onLayout({
      nativeEvent: {layout: {y: 2}},
    });
  });
  await scrollTo(page, 36);

  expect(
    numberStyle(page.renderer, 'page-header-compact', 'opacity'),
  ).toBeCloseTo((0.3 - 0.25) / 0.16);
});
