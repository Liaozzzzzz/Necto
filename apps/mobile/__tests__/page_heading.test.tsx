import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {Button, PageHeading} from '@/components';

function renderHeading(showBack: boolean, onBack: () => void) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = ReactTestRenderer.create(
      <PageHeading
        eyebrow="TEST · 页面"
        title="页面标题"
        description="页面说明"
        showBack={showBack}
        onBack={onBack}
        backLabel="返回内容"
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

test('PageHeading owns the compact back control', async () => {
  const onBack = jest.fn();
  const renderer = renderHeading(true, onBack);

  const button = renderer.root.findAllByType(Button)[0];
  expect(button).toBeTruthy();
  expect(button.props).toMatchObject({
    iconOnly: true,
    color: 'primary',
    fill: 'outline',
    shape: 'rounded',
    size: 'mini',
    label: '返回内容',
  });

  const icon = button.findAll(node => node.props.name === 'chevron-left')[0];
  expect(icon).toBeTruthy();
  expect(icon.props).toMatchObject({size: 15, strokeWidth: 2.2});

  const pressable = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '返回内容',
  )[0];
  expect(pressable).toBeTruthy();
  pressable.props.onPress();
  expect(onBack).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer.unmount();
  });
});

test('PageHeading hides the built-in back control unless requested', async () => {
  const renderer = renderHeading(false, jest.fn());

  expect(renderer.root.findAllByType(Button)).toHaveLength(0);
  expect(
    renderer.root.findAll(
      node => node.props.accessibilityLabel === '返回内容',
    ),
  ).toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});
