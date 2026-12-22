import React, {useState} from 'react';
import {StyleSheet, TextInput} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {NumberInput, TextField} from '@/components';
import {C} from '@/constants/theme';

test('TextField swaps to the desktop-style focus border on focus and blur', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <TextField accessibilityLabel="设备名称" value="书房电脑" />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const input = () => renderer!.root.findByType(TextInput);

  expect(StyleSheet.flatten(input().props.style).borderColor).toBe(C.lineStrong);
  await act(async () => {
    input().props.onFocus({});
  });
  expect(StyleSheet.flatten(input().props.style).borderColor).toBe(C.vermilion);
  await act(async () => {
    input().props.onBlur({});
  });
  expect(StyleSheet.flatten(input().props.style).borderColor).toBe(C.lineStrong);

  await act(async () => {
    renderer?.unmount();
  });
});

test('NumberInput steppers clamp to min and max like the desktop control', async () => {
  const onChange = jest.fn();
  function Harness() {
    const [value, setValue] = useState(2);
    return (
      <NumberInput
        label="同时接收的文件数量"
        value={value}
        min={0}
        max={3}
        onChange={next => {
          onChange(next);
          setValue(next);
        }}
      />
    );
  }
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Harness />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = (label: string) =>
    renderer!.root.findAll(
      node =>
        node.props.accessibilityRole === 'button' &&
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === 'function',
    )[0];

  await act(async () => {
    button('增加同时接收的文件数量').props.onPress();
  });
  expect(onChange).toHaveBeenLastCalledWith(3);
  await act(async () => {
    button('减少同时接收的文件数量').props.onPress();
  });
  expect(onChange).toHaveBeenLastCalledWith(2);
  expect(
    button('增加同时接收的文件数量').props.accessibilityState,
  ).toMatchObject({disabled: false});

  await act(async () => {
    renderer?.unmount();
  });
});
