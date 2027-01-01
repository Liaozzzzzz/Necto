import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Picker } from '@/components';

function byRole(renderer: ReactTestRenderer.ReactTestRenderer, role: string, label: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === role &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

test('the picker stages a choice and only applies it on confirm', async () => {
  const onChange = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Picker
        label="测试选择"
        value="a"
        options={[
          { value: 'a', label: '一' },
          { value: 'b', label: '二' },
        ]}
        onChange={onChange}
      >
        <Text>一</Text>
      </Picker>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  await act(async () => {
    byRole(renderer!, 'button', '测试选择').props.onPress();
  });
  expect(byRole(renderer, 'radio', '一')).toBeTruthy();
  expect(byRole(renderer, 'radio', '二')).toBeTruthy();
  await act(async () => {
    byRole(renderer!, 'radio', '二').props.onPress();
  });
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => {
    byRole(renderer!, 'button', '确定').props.onPress();
  });
  expect(onChange).toHaveBeenCalledWith('b');

  await act(async () => {
    byRole(renderer!, 'button', '测试选择').props.onPress();
  });
  await act(async () => {
    byRole(renderer!, 'radio', '一').props.onPress();
  });
  await act(async () => {
    byRole(renderer!, 'button', '取消').props.onPress();
  });
  expect(onChange).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer?.unmount();
  });
});
