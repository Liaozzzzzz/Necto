import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Button } from '@/components';
import { C } from '@/constants/theme';

function buttonNode(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  )[0];
}

test('loading disables Button and exposes busy state', () => {
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = ReactTestRenderer.create(
      <Button
        label="保存"
        loading
        loadingText="正在保存…"
        loadingIcon={<Text testID="loading-icon">…</Text>}
        onPress={onPress}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '正在保存…');
  expect(button.props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });
  button.props.onPress();
  expect(onPress).not.toHaveBeenCalled();
  expect(renderer.root.findAll((node) => node.props.testID === 'loading-icon')).not.toHaveLength(0);
});

test('a Button can debounce repeated presses', () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = ReactTestRenderer.create(<Button label="保存" debounceMs={300} onPress={onPress} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '保存');

  button.props.onPress();
  now.mockReturnValue(1100);
  button.props.onPress();
  expect(onPress).toHaveBeenCalledTimes(1);
  now.mockReturnValue(1300);
  button.props.onPress();
  expect(onPress).toHaveBeenCalledTimes(2);
  now.mockRestore();
});

test('an async Button press owns its loading state until it settles', async () => {
  let finish: (() => void) | undefined;
  const onPress = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Button label="保存" accessibilityLabel="保存" loading="auto" onPress={onPress} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '保存');

  await act(async () => {
    button.props.onPress();
    await Promise.resolve();
  });
  expect(buttonNode(renderer, '保存').props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });
  buttonNode(renderer, '保存').props.onPress();
  expect(onPress).toHaveBeenCalledTimes(1);

  await act(async () => {
    finish?.();
    await Promise.resolve();
  });
  expect(buttonNode(renderer, '保存').props.accessibilityState).toMatchObject({
    disabled: false,
    busy: false,
  });
});

test('Button exposes pressed and hover styling hooks', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Button label="保存" accessibilityLabel="保存" onPress={jest.fn()} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const styleFor = (pressed = false) => StyleSheet.flatten(buttonNode(renderer!, '保存').props.style({ pressed }));
  const before = styleFor();
  expect(before.backgroundColor).toBe(C.card);

  await act(async () => {
    buttonNode(renderer!, '保存').props.onHoverIn();
  });
  const hovered = styleFor();
  expect(hovered.backgroundColor).toBe(C.accentSoft);

  await act(async () => {
    buttonNode(renderer!, '保存').props.onHoverOut();
  });
  expect(styleFor(true).opacity).toBe(0.75);
});

test('Button centers the icon and label as one row', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Button label="重新扫描" icon={<Text>I</Text>} onPress={jest.fn()} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '重新扫描');
  const content = button.findAllByType(View).find((node) => {
    const style = StyleSheet.flatten(node.props.style);
    return style?.flexDirection === 'row' && style?.gap === 4;
  });
  expect(content).toBeTruthy();
  expect(StyleSheet.flatten(content!.props.style)).toMatchObject({
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
  });
  const label = button.findAllByType(Text).find((node) => node.props.children === '重新扫描');
  expect(label).toBeTruthy();
  expect(StyleSheet.flatten(label!.props.style)).toMatchObject({
    textAlign: 'center',
    textAlignVertical: 'center',
  });
});

test('Button supports Ant-style color, fill, size, shape and block options', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Button label="删除" color="danger" fill="outline" size="large" shape="rounded" block onPress={jest.fn()} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '删除');
  const style = StyleSheet.flatten(button.props.style({ pressed: false }));
  expect(style).toMatchObject({
    backgroundColor: 'transparent',
    borderColor: C.danger,
    borderWidth: 1,
    borderRadius: 999,
    minHeight: 50,
    alignSelf: 'stretch',
    width: '100%',
  });
  const textStyle = StyleSheet.flatten(button.findAllByType(Text)[0].props.style);
  expect(textStyle).toMatchObject({
    color: C.danger,
    fontSize: 14,
    lineHeight: 22,
  });

  await act(async () => {
    renderer?.update(
      <Button label="删除" color="primary" fill="solid" size="small" shape="rectangular" onPress={jest.fn()} />,
    );
  });
  const solid = StyleSheet.flatten(buttonNode(renderer, '删除').props.style({ pressed: false }));
  expect(solid).toMatchObject({
    backgroundColor: C.accent,
    borderColor: C.accent,
    borderRadius: 0,
    minHeight: 32,
  });
  expect(StyleSheet.flatten(buttonNode(renderer, '删除').findAllByType(Text)[0].props.style)).toMatchObject({
    color: C.white,
  });

  await act(async () => {
    renderer?.update(<Button label="删除" color="primary" fill="none" size="mini" onPress={jest.fn()} />);
  });
  const textOnly = StyleSheet.flatten(buttonNode(renderer, '删除').props.style({ pressed: false }));
  expect(textOnly).toMatchObject({
    backgroundColor: 'transparent',
    borderWidth: 0,
    minHeight: 28,
  });
});

test('Button supports iconOnly with an accessible name and square hit area', async () => {
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Button iconOnly label="返回" icon={<Text>‹</Text>} onPress={onPress} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '返回');
  expect(button.props.accessibilityState).toMatchObject({
    disabled: false,
    busy: false,
  });
  expect(StyleSheet.flatten(button.props.style({ pressed: false }))).toMatchObject({
    width: 36,
    height: 36,
    minHeight: 36,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 999,
  });
  expect(button.findAllByType(Text).map((node) => node.props.children)).toEqual(['‹']);
  button.props.onPress();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('iconOnly Button keeps its loading and disabled semantics', () => {
  const onPress = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = ReactTestRenderer.create(
      <Button iconOnly label="返回" icon={<Text>‹</Text>} loading onPress={onPress} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const button = buttonNode(renderer, '返回');
  expect(button.props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });
  button.props.onPress();
  expect(onPress).not.toHaveBeenCalled();
});
