import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Swipeable } from 'react-native-gesture-handler';
import { SwipeAction, SWIPE_ACTION_WIDTH, type SwipeActionItem } from '@/components/swipe-action';

function actions(onPress: () => void): SwipeActionItem[] {
  return [
    {
      key: 'first',
      label: '第一个',
      icon: (color) => <View testID="swipe-icon-first" style={{ backgroundColor: color }} />,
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

function renderRow(open: boolean, onPress: () => void, onOpenChange = () => undefined, onSwipeStart?: () => void) {
  return (
    <SwipeAction
      actions={actions(onPress)}
      open={open}
      onOpenChange={onOpenChange}
      onSwipeStart={onSwipeStart}
      actionsTestID="swipe-actions-tray"
    >
      <Text>内容</Text>
    </SwipeAction>
  );
}

test('the swipe action sizes its tray from the action count', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(renderRow(false, jest.fn()));
  });
  if (!renderer) throw new Error('renderer was not created');

  const tray = renderer.root.findAll((node) => node.props.testID === 'swipe-actions-tray')[0];
  expect(StyleSheet.flatten(tray.props.style)).toMatchObject({
    width: SWIPE_ACTION_WIDTH * 3,
    flexDirection: 'row',
  });
  expect(tray.props.accessibilityElementsHidden).toBe(true);
  // Lazy tray: an unswiped row keeps the fixed-width container but does not
  // build the action buttons or their icons.
  expect(renderer.root.findAll((node) => node.props.testID === 'swipe-action-first')).toHaveLength(0);

  await act(async () => {
    renderer?.update(renderRow(true, jest.fn()));
  });
  const openTray = renderer.root.findAll((node) => node.props.testID === 'swipe-actions-tray')[0];
  expect(openTray.props.accessibilityElementsHidden).toBe(false);
  expect(renderer.root.findAll((node) => node.props.testID === 'swipe-action-first')).not.toHaveLength(0);

  await act(async () => {
    renderer?.unmount();
  });
});

test('the swipe action runs the pressed action', async () => {
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(renderRow(false, onPress));
  });
  if (!renderer) throw new Error('renderer was not created');

  await act(async () => {
    renderer?.update(renderRow(true, onPress));
  });
  const action = renderer.root.findAll(
    (node) => node.props.testID === 'swipe-action-second' && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    action.props.onPress();
  });
  expect(onPress).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer?.unmount();
  });
});

test('starting a drag collapses other rows without forcing this row open', async () => {
  const onOpenChange = jest.fn();
  const onSwipeStart = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(renderRow(false, jest.fn(), onOpenChange, onSwipeStart));
  });
  if (!renderer) throw new Error('renderer was not created');

  const swipeable = renderer.root.findByType(Swipeable);
  await act(async () => {
    swipeable.props.onSwipeableOpenStartDrag('right');
  });

  // The page is told to collapse any other open row, but this row must not be
  // forced open — it has to keep following the finger.
  expect(onSwipeStart).toHaveBeenCalledTimes(1);
  expect(onOpenChange).not.toHaveBeenCalledWith(true);

  await act(async () => {
    renderer?.unmount();
  });
});
