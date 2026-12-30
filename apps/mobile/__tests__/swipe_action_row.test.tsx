import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {
  SwipeActionRow,
  SWIPE_ACTION_WIDTH,
  type SwipeAction,
} from '@/components/swipe-action-row';

function actions(onPress: () => void): SwipeAction[] {
  return [
    {
      key: 'first',
      label: '第一个',
      icon: color => (
        <View testID="swipe-icon-first" style={{backgroundColor: color}} />
      ),
      onPress,
      tone: 'primary',
      testID: 'swipe-action-first',
    },
    {
      key: 'second',
      label: '第二个',
      icon: () => <Text>2</Text>,
      onPress,
      testID: 'swipe-action-second',
    },
    {
      key: 'third',
      label: '第三个',
      icon: () => <Text>3</Text>,
      onPress,
      tone: 'danger',
      testID: 'swipe-action-third',
    },
  ];
}

function renderRow(open: boolean, onPress: () => void) {
  return (
    <SwipeActionRow
      actions={actions(onPress)}
      open={open}
      onOpenChange={() => undefined}
      actionsTestID="swipe-actions-tray">
      <Text>内容</Text>
    </SwipeActionRow>
  );
}

test('the global swipe action row sizes its tray from the action count', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(renderRow(false, jest.fn()));
  });
  if (!renderer) throw new Error('renderer was not created');

  const tray = renderer.root.findAll(
    node => node.props.testID === 'swipe-actions-tray',
  )[0];
  expect(StyleSheet.flatten(tray.props.style)).toMatchObject({
    width: SWIPE_ACTION_WIDTH * 3,
    flexDirection: 'row',
  });
  expect(tray.props.accessibilityElementsHidden).toBe(true);
  expect(
    renderer.root.findAll(
      node => node.props.testID === 'swipe-action-first',
    ),
  ).not.toHaveLength(0);

  await act(async () => {
    renderer?.update(renderRow(true, jest.fn()));
  });
  const openTray = renderer.root.findAll(
    node => node.props.testID === 'swipe-actions-tray',
  )[0];
  expect(openTray.props.accessibilityElementsHidden).toBe(false);

  await act(async () => {
    renderer?.unmount();
  });
});

test('the global swipe action row runs the pressed action', async () => {
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(renderRow(false, onPress));
  });
  if (!renderer) throw new Error('renderer was not created');

  const action = renderer.root.findAll(
    node =>
      node.props.testID === 'swipe-action-second' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    action.props.onPress();
  });
  expect(onPress).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer?.unmount();
  });
});
