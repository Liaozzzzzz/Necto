import React from 'react';
import { ScrollView, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { PageList } from '@/components';

test('uses a clipped virtualized list with the collapsing header kept in an overlay', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <PageList
        header={<Text>页面标题</Text>}
        beforeList={<Text>工具区</Text>}
        afterList={<Text>页尾</Text>}
        data={Array.from({ length: 500 }, (_, index) => index)}
        keyExtractor={(index) => `row-${index}`}
        renderItem={(index) => <Text testID={`row-${index}`}>{`行 ${index}`}</Text>}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const pageScroll = renderer.root
    .findAllByType(ScrollView)
    .find((node) => Array.isArray(node.props.stickyHeaderIndices));
  expect(pageScroll).toBeTruthy();
  // Android disables removeClippedSubviews when a native sticky header is
  // present. The same collapse/sticky behavior is kept in an overlay so the
  // FlatList can safely clip rows while scrolling.
  expect(pageScroll?.props.stickyHeaderIndices).toEqual([]);
  expect(pageScroll?.props.removeClippedSubviews).toBe(true);

  const rowIds = new Set(
    renderer.root
      .findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('row-'))
      .map((node) => node.props.testID as string),
  );
  expect(rowIds.size).toBeGreaterThan(0);
  expect(rowIds.size).toBeLessThan(100);
  expect(rowIds.has('row-0')).toBe(true);
  expect(rowIds.has('row-499')).toBe(false);

  await act(async () => {
    renderer?.unmount();
  });
});
