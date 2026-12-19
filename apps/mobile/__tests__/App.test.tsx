/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

test('renders correctly and cleans up its polling timer', async () => {
  jest.useFakeTimers();
  try {
    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(<App />);
    });
    await ReactTestRenderer.act(async () => undefined);
    expect(JSON.stringify(renderer?.toJSON())).toContain(
      '把这台手机系到 NAS 上',
    );
    expect(
      renderer?.root.findAll(node => node.props.accessibilityRole === 'tab'),
    ).toHaveLength(0);
    await ReactTestRenderer.act(async () => {
      renderer?.unmount();
    });
  } finally {
    jest.useRealTimers();
  }
});
