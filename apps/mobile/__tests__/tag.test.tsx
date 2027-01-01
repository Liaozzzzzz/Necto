import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { DirectionTag, Tag } from '@/components';
import { C } from '@/constants/theme';

function hostTag(renderer: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return renderer.root.findAll((node) => (node.type as unknown) === 'View' && node.props.testID === testID)[0];
}

test('Tag uses one shared box and semantic colors', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Tag tone="accent" testID="accent-tag">
        链接
      </Tag>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const filled = StyleSheet.flatten(hostTag(renderer, 'accent-tag').props.style);
  expect(filled).toMatchObject({
    borderRadius: 999,
    minHeight: 24,
    borderWidth: 1,
    backgroundColor: C.accentSoft,
    borderColor: C.accentSoft,
  });
  expect(StyleSheet.flatten(hostTag(renderer, 'accent-tag').findByType(Text).props.style)).toMatchObject({
    fontSize: 12,
    lineHeight: 18,
    color: C.accent,
  });

  await act(async () => {
    renderer?.update(
      <Tag tone="danger" variant="outlined" size="small" testID="accent-tag">
        敏感
      </Tag>,
    );
  });
  const outlined = StyleSheet.flatten(hostTag(renderer, 'accent-tag').props.style);
  expect(outlined).toMatchObject({
    backgroundColor: 'transparent',
    borderColor: C.danger,
    minHeight: 18,
  });

  await act(async () => {
    renderer?.unmount();
  });
});

test('DirectionTag delegates its appearance to the global Tag', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<DirectionTag outgoing={false} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const received = renderer.root.findAllByType(Tag)[0];
  expect(renderer.root.findAllByType(Tag)).toHaveLength(1);
  expect(received.props.tone).toBe('info');
  expect(received.props.icon.props.name).toBe('received');

  await act(async () => {
    renderer?.update(<DirectionTag outgoing />);
  });
  const sent = renderer.root.findAllByType(Tag)[0];
  expect(sent.props.tone).toBe('accent');
  expect(sent.props.icon.props.name).toBe('sent');

  await act(async () => {
    renderer?.update(<DirectionTag outgoing={false} local />);
  });
  const local = renderer.root.findAllByType(Tag)[0];
  expect(local.props.tone).toBe('neutral');
  expect(local.props.icon).toBeUndefined();
  await act(async () => {
    renderer?.unmount();
  });
});
