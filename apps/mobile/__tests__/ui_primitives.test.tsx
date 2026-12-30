import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {Checkbox, Dialog, List, ListItem, Switch} from '@/components';
import {C} from '@/constants/theme';

function byRole(
  renderer: ReactTestRenderer.ReactTestRenderer,
  role: string,
  label?: string,
) {
  return renderer.root.findAll(
    node =>
      node.props?.accessibilityRole === role &&
      (label === undefined || node.props?.accessibilityLabel === label),
  )[0];
}

test('List and ListItem provide shared row semantics and pressed feedback', async () => {
  expect(List.Item).toBe(ListItem);
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <List testID="settings-list">
        <ListItem
          title="同步权限"
          description="允许发送和接收的内容类型"
          divider
          onPress={onPress}
          accessibilityLabel="打开同步权限"
        />
      </List>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const listStyle = StyleSheet.flatten(
    renderer.root.findAll(
      node => node.props.testID === 'settings-list' && node.type === View,
    )[0].props.style,
  );
  expect(listStyle).toMatchObject({borderWidth: 1, borderRadius: 24});
  expect(JSON.stringify(renderer.toJSON())).toContain(
    '允许发送和接收的内容类型',
  );

  const row = byRole(renderer, 'button', '打开同步权限');
  expect(row.props.accessibilityState).toEqual({disabled: false});
  expect(StyleSheet.flatten(row.props.style({pressed: false}))).toMatchObject({
    borderBottomWidth: 1,
  });
  expect(StyleSheet.flatten(row.props.style({pressed: true}))).toMatchObject({
    backgroundColor: C.paperQuiet,
  });
  row.props.onPress();
  expect(onPress).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer?.unmount();
  });
});

test('Switch and Checkbox share checked, disabled and loading semantics', async () => {
  const onSwitch = jest.fn();
  const onCheckbox = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <>
        <Switch
          checked={false}
          onChange={onSwitch}
          accessibilityLabel="允许发送"
        />
        <Checkbox
          checked
          onChange={onCheckbox}
          accessibilityLabel="仅显示在线设备">
          仅显示在线设备
        </Checkbox>
      </>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const switchNode = byRole(renderer, 'switch', '允许发送');
  expect(switchNode.props.accessibilityState).toMatchObject({
    checked: false,
    disabled: false,
    busy: false,
  });
  switchNode.props.onPress();
  expect(onSwitch).toHaveBeenCalledWith(true);

  const checkboxNode = byRole(renderer, 'checkbox', '仅显示在线设备');
  expect(checkboxNode.props.accessibilityState).toMatchObject({
    checked: true,
    disabled: false,
  });
  checkboxNode.props.onPress();
  expect(onCheckbox).toHaveBeenCalledWith(false);

  await act(async () => {
    renderer?.update(
      <>
        <Switch
          checked
          onChange={onSwitch}
          disabled
          accessibilityLabel="允许发送"
        />
        <Checkbox
          checked={false}
          onChange={onCheckbox}
          disabled
          accessibilityLabel="仅显示在线设备">
          仅显示在线设备
        </Checkbox>
      </>,
    );
  });
  expect(
    byRole(renderer, 'switch', '允许发送').props.accessibilityState,
  ).toMatchObject({checked: true, disabled: true});
  expect(
    byRole(renderer, 'checkbox', '仅显示在线设备').props.accessibilityState,
  ).toMatchObject({checked: false, disabled: true});
  byRole(renderer, 'switch', '允许发送').props.onPress();
  byRole(renderer, 'checkbox', '仅显示在线设备').props.onPress();
  expect(onSwitch).toHaveBeenCalledTimes(1);
  expect(onCheckbox).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer?.update(
      <Switch
        checked
        loading
        onChange={onSwitch}
        accessibilityLabel="允许发送"
      />,
    );
  });
  expect(
    byRole(renderer, 'switch', '允许发送').props.accessibilityState,
  ).toMatchObject({checked: true, disabled: true, busy: true});

  await act(async () => {
    renderer?.unmount();
  });
});

test('Dialog exposes a shared modal structure and grouped actions', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Dialog
        visible
        testID="dialog"
        onRequestClose={jest.fn()}
        eyebrow="提示"
        title="确认操作"
        description="此操作会更新当前设备。"
        actions={<Text>取消</Text>}>
        <Text>附加内容</Text>
      </Dialog>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(
    renderer.root.findAll(
      node => node.type === View && node.props.testID === 'dialog',
    ).length,
  ).toBe(1);
  expect(
    renderer.root.findAll(
      node => node.type === Text && node.props?.accessibilityRole === 'header',
    ).length,
  ).toBe(1);
  expect(JSON.stringify(renderer.toJSON())).toContain('此操作会更新当前设备。');
  expect(JSON.stringify(renderer.toJSON())).toContain('附加内容');
  expect(JSON.stringify(renderer.toJSON())).toContain('取消');

  await act(async () => {
    renderer?.unmount();
  });
});
