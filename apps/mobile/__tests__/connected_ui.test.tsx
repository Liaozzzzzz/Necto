import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {ConnectedShell} from '../src/connected/ConnectedShell';
import {mobileRuntime as runtime} from '../src/appRuntime';
import type {RuntimeSnapshot} from '../src/runtime';

const PEER_ID = Uint8Array.from({length: 16}, (_, index) => index + 1);

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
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
        deviceId: PEER_ID,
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
        text: '来自电脑的剪贴板内容',
        atMs: Date.now(),
        from: '01020304',
      },
      {
        id: 'file-1',
        direction: 'in',
        kind: 'file',
        name: '报告.pdf',
        size: 2048,
        path: '/Download/Necto/报告.pdf',
        atMs: Date.now() - 1000,
        from: '01020304',
      },
    ],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    maxConcurrentIncomingFiles: 3,
    autoApplyMaxAgeMinutes: 10,
    ...overrides,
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

function findButton(
  renderer: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  return renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

function textOf(renderer: ReactTestRenderer.ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON());
}

async function renderShell(overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ConnectedShell snapshot={snapshot(overrides)} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('recent clipboard rows show device names and open the detail page directly', async () => {
  const renderer = await renderShell();

  expect(textOf(renderer)).toContain('来自 MacBookPro');
  expect(textOf(renderer)).not.toContain('01020304');

  const recentRow = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll(
        child =>
          child.props.children === '来自电脑的剪贴板内容' &&
          typeof child.props.onPress !== 'function',
      ).length > 0,
  )[0];
  expect(recentRow).toBeTruthy();
  await act(async () => {
    recentRow.props.onPress();
  });

  expect(findTab(renderer, 'history').props.accessibilityState.selected).toBe(
    true,
  );
  expect(textOf(renderer)).toContain('剪贴板详情');
  expect(textOf(renderer)).toContain('来自电脑的剪贴板内容');
  expect(textOf(renderer)).toContain('MacBookPro');
  expect(textOf(renderer)).not.toContain(
    '查看、搜索和管理本机保存的剪贴板历史。',
  );

  await act(async () => {
    findButton(renderer, '返回剪贴板历史').props.onPress();
  });
  expect(textOf(renderer)).toContain('搜索剪贴板历史');

  await act(async () => {
    renderer.unmount();
  });
});

test('history rows show device names and open a clipboard detail page with toast feedback', async () => {
  const copyHistoryEntry = jest
    .spyOn(runtime, 'copyHistoryEntry')
    .mockResolvedValue(undefined);
  const toggleHistoryPin = jest
    .spyOn(runtime, 'toggleHistoryPin')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'history');
  expect(textOf(renderer)).toContain('来自 MacBookPro');
  expect(textOf(renderer)).not.toContain('01020304');

  const detailButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '查看剪贴板记录详情' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(detailButton).toBeTruthy();
  await act(async () => {
    detailButton.props.onPress();
  });

  expect(textOf(renderer)).toContain('剪贴板详情');
  expect(textOf(renderer)).toContain('来自电脑的剪贴板内容');
  expect(textOf(renderer)).toContain('MacBookPro');
  expect(textOf(renderer)).toContain('纯文本');
  expect(textOf(renderer)).toContain('收录时间');

  await act(async () => {
    findButton(renderer, '复制这条记录到剪贴板').props.onPress();
  });
  expect(copyHistoryEntry).toHaveBeenCalledWith(
    expect.objectContaining({id: 'text-1'}),
  );
  expect(textOf(renderer)).toContain('已复制到系统剪贴板。');

  await act(async () => {
    findButton(renderer, '置顶这条记录').props.onPress();
  });
  expect(toggleHistoryPin).toHaveBeenCalledWith('text-1');
  expect(textOf(renderer)).toContain('已置顶。');

  await act(async () => {
    renderer.unmount();
  });
});

test('deleting from the clipboard detail page returns to the history list', async () => {
  const removeHistoryEntry = jest
    .spyOn(runtime, 'removeHistoryEntry')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'history');
  const detailButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '查看剪贴板记录详情' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    detailButton.props.onPress();
  });
  await act(async () => {
    findButton(renderer, '删除这条记录').props.onPress();
  });

  expect(removeHistoryEntry).toHaveBeenCalledWith('text-1');
  expect(textOf(renderer)).toContain('已删除这条剪贴板记录。');
  expect(textOf(renderer)).toContain('搜索剪贴板历史');
  expect(textOf(renderer)).not.toContain('剪贴板详情');

  await act(async () => {
    renderer.unmount();
  });
});

test('settings is a compact menu whose categories open focused sub-pages', async () => {
  const setLimit = jest
    .spyOn(runtime, 'setMaxConcurrentIncomingFiles')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'settings');
  expect(textOf(renderer)).toContain('通知同步已开启');
  expect(textOf(renderer)).not.toContain('设备 ID');
  expect(
    renderer.root.findAll(
      node => typeof node.props.onChangeText === 'function',
    ),
  ).toHaveLength(0);

  const limitsRow = renderer.root.findAll(
    node =>
      node.props.testID === 'settings-open-limits' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(limitsRow).toBeTruthy();
  await act(async () => {
    limitsRow.props.onPress();
  });
  expect(textOf(renderer)).toContain('同时接收的文件数量');
  expect(textOf(renderer)).toContain('补同步自动应用最近分钟数');

  const limitInput = renderer.root.findAll(
    node =>
      node.props.accessibilityLabel === '同时接收的文件数量' &&
      typeof node.props.onChangeText === 'function',
  )[0];
  await act(async () => {
    limitInput.props.onChangeText('5');
  });
  await act(async () => {
    findButton(renderer, '保存同时接收的文件数量').props.onPress();
  });
  expect(setLimit).toHaveBeenCalledWith(5);
  expect(textOf(renderer)).toContain('已保存同时接收的文件数量。');

  await act(async () => {
    findButton(renderer, '返回设置').props.onPress();
  });
  expect(textOf(renderer)).toContain('关于 Necto');

  const deviceRow = renderer.root.findAll(
    node =>
      node.props.testID === 'settings-open-device' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    deviceRow.props.onPress();
  });
  expect(textOf(renderer)).toContain('设备 ID');
  expect(textOf(renderer)).not.toContain('关于 Necto');

  await act(async () => {
    renderer.unmount();
  });
});
