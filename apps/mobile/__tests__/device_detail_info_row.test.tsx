import React from 'react';
import {StyleSheet, View} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {InfoRow} from '@/pages/settings/components/info-row';

function renderedStyle(last: boolean): {borderBottomWidth?: number} {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = ReactTestRenderer.create(
      <InfoRow label="设备 ID" value={'a'.repeat(32)} mono last={last} />,
    );
  });
  const style = StyleSheet.flatten(renderer!.root.findAll(node => node.type === View)[0].props.style);
  act(() => renderer?.unmount());
  return style;
}

test('the last row of the device status card omits its bottom divider', () => {
  expect(renderedStyle(false).borderBottomWidth).toBe(1);
  expect(renderedStyle(true).borderBottomWidth).toBe(0);
});
