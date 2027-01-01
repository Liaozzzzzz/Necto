import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Card } from '@/components';
import { layout } from '@/constants/design';

function findCard(renderer: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID)[0];
}

async function render(node: React.ReactElement) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(node);
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

test('keeps the simple padded body layout for legacy Card usages', async () => {
  const renderer = await render(
    <Card testID="legacy-card">
      <Text>内容</Text>
    </Card>,
  );
  const card = findCard(renderer, 'legacy-card');
  expect(StyleSheet.flatten(card.props.style).padding).toBe(layout.cardPadding);
  expect(StyleSheet.flatten(card.props.style).borderRadius).toBe(24);
  await act(async () => renderer.unmount());
});

test('renders an Ant-style head with title, description, extra and a divider', async () => {
  const renderer = await render(
    <Card testID="header-card" title="设备列表" description="2 台设备" extra={<Text>重新扫描</Text>}>
      <Text>列表内容</Text>
    </Card>,
  );
  const card = findCard(renderer, 'header-card');
  const text = StyleSheet.flatten(card.props.style);
  expect(text.padding).toBe(0);
  expect(JSON.stringify(renderer.toJSON())).toContain('设备列表');
  expect(JSON.stringify(renderer.toJSON())).toContain('重新扫描');
  const header = renderer.root.findAll(
    (node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.borderBottomWidth === 1,
  )[0];
  expect(header).toBeTruthy();
  await act(async () => renderer.unmount());
});

test('supports an eyebrow above the card title', async () => {
  const renderer = await render(
    <Card testID="eyebrow-card" eyebrow="THIS DEVICE" title="设备列表">
      <Text>列表内容</Text>
    </Card>,
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('THIS DEVICE');
  const eyebrow = renderer.root.findAll(
    (node) => typeof node.type === 'string' && node.props.children === 'THIS DEVICE',
  )[0];
  expect(StyleSheet.flatten(eyebrow.props.style)).toMatchObject({
    fontSize: 12,
    lineHeight: 18,
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  });
  await act(async () => renderer.unmount());
});

test('supports footer and equal-width bottom actions', async () => {
  const renderer = await render(
    <Card testID="actions-card" footer="上次更新 2 分钟前" actions={[<Text>编辑</Text>, <Text>删除</Text>]}>
      <Text>文件内容</Text>
    </Card>,
  );
  const output = JSON.stringify(renderer.toJSON());
  expect(output).toContain('上次更新 2 分钟前');
  expect(output).toContain('编辑');
  expect(output).toContain('删除');
  const dividers = renderer.root.findAll(
    (node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.borderLeftWidth === 1,
  );
  expect(dividers.length).toBeGreaterThanOrEqual(1);
  await act(async () => renderer.unmount());
});

test('supports the borderless variant', async () => {
  const renderer = await render(
    <Card testID="borderless-card" variant="borderless">
      <Text>内容</Text>
    </Card>,
  );
  const card = findCard(renderer, 'borderless-card');
  expect(StyleSheet.flatten(card.props.style).borderWidth).toBe(0);
  await act(async () => renderer.unmount());
});
