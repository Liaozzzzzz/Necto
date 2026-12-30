import React from 'react';
import {StyleSheet, View} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {ICON_NAMES, Icon, deviceIconName} from '@/components';
import {C} from '@/constants/theme';

test('every named icon renders through one SVG icon component', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <View>
        {ICON_NAMES.map(name => (
          <Icon
            key={name}
            testID={`icon-${name}`}
            name={name}
            size={20}
            color={C.ink}
          />
        ))}
      </View>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
  for (const name of ICON_NAMES) {
    const nodes = renderer.root.findAll(
      node => node.props.testID === `icon-${name}`,
    );
    expect(nodes.length).toBeGreaterThan(0);
    const rendered = nodes.find(node => node.props.style) ?? nodes[0];
    expect(StyleSheet.flatten(rendered.props.style)).toMatchObject({
      width: 20,
      height: 20,
    });
  }

  await act(async () => {
    renderer?.unmount();
  });
});

test('Icon exposes a filled active state and maps device platforms centrally', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Icon name="pin" active testID="active-pin" color={C.danger} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(
    renderer.root.findAll(node => node.props.fill === C.danger).length,
  ).toBeGreaterThan(0);

  expect(deviceIconName(3)).toBe('device-phone');
  expect(deviceIconName(4)).toBe('device-desktop');
  expect(deviceIconName(5)).toBe('device-web');
  expect(deviceIconName(0)).toBe('device-desktop');
  expect(deviceIconName(-1)).toBe('device-unknown');

  await act(async () => {
    renderer?.unmount();
  });
});
