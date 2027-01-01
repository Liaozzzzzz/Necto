import React from 'react';
import { StyleSheet, View } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Checkbox } from '@/components';
import { C } from '@/constants/theme';

function checkbox(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === label,
  )[0];
}

test('matches the desktop Ant checkbox geometry', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Checkbox checked={false} onChange={jest.fn()} accessibilityLabel="隐藏离线设备">
        隐藏离线设备
      </Checkbox>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const box = checkbox(renderer, '隐藏离线设备')
    .findAllByType(View)
    .find((node) => StyleSheet.flatten(node.props.style)?.width === 16);
  expect(box).toBeTruthy();
  expect(StyleSheet.flatten(box!.props.style)).toMatchObject({
    width: 16,
    height: 16,
    borderRadius: 4,
    borderColor: C.lineStrong,
    backgroundColor: C.paperRaised,
  });
  await act(async () => {
    renderer?.unmount();
  });
});

test('supports the Ant indeterminate state with checkbox semantics', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Checkbox checked={false} indeterminate onChange={jest.fn()} accessibilityLabel="部分选择">
        部分选择
      </Checkbox>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(checkbox(renderer, '部分选择').props.accessibilityState).toMatchObject({ checked: 'mixed' });
  expect(renderer.root.findAll((node) => node.props.name === 'minus').length).toBeGreaterThan(0);
  await act(async () => {
    renderer?.unmount();
  });
});
