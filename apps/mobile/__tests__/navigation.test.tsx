import React from 'react';
import {StyleSheet} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {ConnectedShell} from '../src/connected/ConnectedShell';
import {OverviewTab} from '../src/connected/OverviewTab';
import type {RuntimeSnapshot} from '../src/runtime';

function snapshot(): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: 'a'.repeat(32),
    model: 'vivo V2509A',
    deviceName: 'Android · vivo V2509A',
    devices: [
      {
        deviceId: Uint8Array.from({length: 16}, (_, index) => index + 1),
        name: 'MacBookPro',
        online: true,
        platform: 1,
        capabilities: 1,
      },
    ],
    history: [
      {
        id: 'text-1',
        direction: 'in',
        kind: 'text',
        text: '测试文字',
        atMs: Date.now(),
        from: '998dd6d4',
      },
      {
        id: 'file-1',
        direction: 'in',
        kind: 'file',
        name: '报告.pdf',
        size: 2048,
        path: '/Download/Necto/报告.pdf',
        atMs: Date.now() - 1000,
        from: '998dd6d4',
      },
    ],
    batteryIgnored: false,
    notificationListenerEnabled: true,
  };
}

function findTab(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  return renderer.root.findAll(
    node =>
      node.props.testID === `tab-${key}` &&
      node.props.accessibilityRole === 'tab' &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function pressTab(
  renderer: ReactTestRenderer.ReactTestRenderer,
  key: string,
) {
  await act(async () => {
    findTab(renderer, key).props.onPress();
  });
}

function findHistorySection(
  renderer: ReactTestRenderer.ReactTestRenderer,
  key: string,
) {
  return renderer.root.findAll(
    node =>
      node.props.testID === `history-section-${key}` &&
      node.props.accessibilityRole === 'tab' &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function pressHistorySection(
  renderer: ReactTestRenderer.ReactTestRenderer,
  key: string,
) {
  await act(async () => {
    findHistorySection(renderer, key).props.onPress();
  });
}

function findComposer(renderer: ReactTestRenderer.ReactTestRenderer) {
  return renderer.root.findAll(
    node =>
      typeof node.props.onChangeText === 'function' &&
      typeof node.props.placeholder === 'string' &&
      node.props.placeholder.includes('输入要同步'),
  )[0];
}

test('a connected phone gets four bottom tabs with a shared history area', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ConnectedShell snapshot={snapshot()} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const tabs = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'tab' &&
      typeof node.props.onPress === 'function',
  );
  expect([...new Set(tabs.map(tab => tab.props.accessibilityLabel))]).toEqual([
    '总览',
    '历史',
    '设备',
    '设置',
  ]);
  expect(findTab(renderer, 'files')).toBeUndefined();
  expect(findTab(renderer, 'overview').props.accessibilityState.selected).toBe(
    true,
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('把今天，系在一起。');
  const composer = findComposer(renderer);
  await act(async () => {
    composer.props.onChangeText('还没发送的草稿');
  });

  await pressTab(renderer, 'history');
  expect(findTab(renderer, 'history').props.accessibilityState.selected).toBe(
    true,
  );
  expect(JSON.stringify(renderer.toJSON())).toContain(
    '剪贴板与文件，都在这里。',
  );
  expect(
    findHistorySection(renderer, 'clipboard').props.accessibilityState
      .selected,
  ).toBe(true);
  expect(JSON.stringify(renderer.toJSON())).toContain('测试文字');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('报告.pdf');

  await pressHistorySection(renderer, 'files');
  expect(
    findHistorySection(renderer, 'files').props.accessibilityState.selected,
  ).toBe(true);
  expect(
    findHistorySection(renderer, 'clipboard').props.accessibilityState
      .selected,
  ).toBe(false);
  expect(JSON.stringify(renderer.toJSON())).toContain('报告.pdf');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('测试文字');

  await pressTab(renderer, 'devices');
  expect(JSON.stringify(renderer.toJSON())).toContain('这根绳上，不止你一个。');
  expect(JSON.stringify(renderer.toJSON())).toContain('MacBookPro');

  await pressTab(renderer, 'settings');
  expect(JSON.stringify(renderer.toJSON())).toContain(
    '让 Necto 按你的方式运行。',
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('通知已允许镜像');

  await pressTab(renderer, 'overview');
  expect(findComposer(renderer).props.value).toBe('还没发送的草稿');

  await act(async () => {
    renderer?.unmount();
  });
});

test('a recent file opens directly in the merged history file section', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ConnectedShell snapshot={snapshot()} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const fileRow = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll(
        child =>
          child.props.children === '📎 报告.pdf' &&
          typeof child.props.onPress !== 'function',
      ).length > 0,
  )[0];
  expect(fileRow).toBeTruthy();
  await act(async () => {
    fileRow.props.onPress();
  });

  expect(findTab(renderer, 'history').props.accessibilityState.selected).toBe(
    true,
  );
  expect(
    findHistorySection(renderer, 'files').props.accessibilityState.selected,
  ).toBe(true);
  expect(JSON.stringify(renderer.toJSON())).toContain('报告.pdf');

  await act(async () => {
    renderer?.unmount();
  });
});

test('a connection error keeps breathing room above the stat cards', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OverviewTab
        snapshot={{...snapshot(), error: '同步连接中断'}}
        onNavigate={() => undefined}
        draft=""
        onDraftChange={() => undefined}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const alert = renderer.root.findAll(
    node => node.props.accessibilityRole === 'alert',
  )[0];
  expect(StyleSheet.flatten(alert.props.style).marginBottom).toBe(14);
  await act(async () => {
    renderer?.unmount();
  });
});
