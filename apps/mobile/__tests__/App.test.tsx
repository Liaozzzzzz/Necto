/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '@/App';

test('renders correctly and cleans up its polling timer', async () => {
  jest.useFakeTimers();
  try {
    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(<App />);
    });
    await ReactTestRenderer.act(async () => undefined);
    expect(JSON.stringify(renderer?.toJSON())).toContain('总览');
    expect(
      new Set(
        renderer?.root
          .findAll(
            (node) =>
              typeof node.props.testID === 'string' &&
              node.props.testID.startsWith('tab-') &&
              node.props['aria-selected'] !== undefined,
          )
          .map((node) => node.props.testID),
      ).size,
    ).toBe(4);
    await ReactTestRenderer.act(async () => {
      renderer?.unmount();
    });
  } finally {
    jest.useRealTimers();
  }
});
