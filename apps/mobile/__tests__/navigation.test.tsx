import React from 'react';
import { BackHandler, Dimensions, Keyboard, StyleSheet } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Layout from '@/Layout';
import { OverviewPage } from '@/pages/overview';
import { SendPage } from '@/pages/send';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import type { RuntimeSnapshot } from '@/services/runtime';
import { isVisible, visibleText } from '../test-utils/visibility';

// Jest resolves the iOS no-op BackHandler by default; use RN's test mock so
// the Android hardware-back path can be exercised.
jest.mock('react-native/Libraries/Utilities/BackHandler.ios', () =>
  require('react-native/Libraries/Utilities/__mocks__/BackHandler'),
);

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
        deviceId: Uint8Array.from({ length: 16 }, (_, index) => index + 1),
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
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
  };
}

function findTab(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.testID === `tab-${key}` &&
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  )[0];
}

function isTabBarHidden(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  let node: ReactTestRenderer.ReactTestInstance | null = findTab(renderer, key);
  if (!node) {
    return true;
  }
  while (node) {
    const style = StyleSheet.flatten(node.props.style);
    if (
      node.props['aria-hidden'] === true ||
      node.props.accessibilityElementsHidden === true ||
      style?.display === 'none' ||
      node.props.pointerEvents === 'none'
    ) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

async function pressTab(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  await act(async () => {
    findTab(renderer, key).props.onPress();
  });
}

function findContentCategory(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.testID === `content-category-${key}` &&
      node.props.accessibilityRole === 'tab' &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function pressContentCategory(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  await act(async () => {
    findContentCategory(renderer, key).props.onPress();
  });
}

function findComposer(renderer: ReactTestRenderer.ReactTestRenderer) {
  return renderer.root.findAll(
    (node) =>
      isVisible(node) &&
      typeof node.props.onChangeText === 'function' &&
      typeof node.props.placeholder === 'string' &&
      node.props.placeholder.includes('输入要发送'),
  )[0];
}

function findButton(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) =>
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

test('a connected phone gets four tabs with one unified content tab', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  const tabs = renderer.root.findAll(
    (node) => node.props['aria-selected'] !== undefined && typeof node.props.onPress === 'function',
  );
  expect([...new Set(tabs.map((tab) => tab.props['aria-label']))]).toEqual(['总览', '内容', '设备', '设置']);
  expect(findTab(renderer, 'clipboard')).toBeUndefined();
  expect(findTab(renderer, 'files')).toBeUndefined();
  expect(findTab(renderer, 'history')).toBeUndefined();
  expect(findTab(renderer, 'send')).toBeUndefined();
  expect(findTab(renderer, 'overview').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).toContain('本机运行状态、收录节奏与最近记录。');
  expect(findComposer(renderer)).toBeUndefined();

  await pressTab(renderer, 'content');
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).toContain('发送、同步和查看本机保存的剪贴板内容与文件记录。');
  expect(findContentCategory(renderer, 'all').props.accessibilityState.selected).toBe(true);
  expect(findContentCategory(renderer, 'file')).toBeTruthy();
  expect(visibleText(renderer)).toContain('测试文字');
  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(findButton(renderer, '发送当前剪贴板')).toBeTruthy();

  await pressContentCategory(renderer, 'text');
  expect(findContentCategory(renderer, 'text').props.accessibilityState.selected).toBe(true);
  expect(findContentCategory(renderer, 'all').props.accessibilityState.selected).toBe(false);
  expect(visibleText(renderer)).toContain('测试文字');
  expect(visibleText(renderer)).not.toContain('报告.pdf');

  await pressContentCategory(renderer, 'all');
  await act(async () => {
    findButton(renderer!, '发送内容').props.onPress();
  });
  expect(findComposer(renderer)).toBeTruthy();
  expect(visibleText(renderer)).toContain('从分享菜单发送文件');
  await act(async () => {
    findComposer(renderer!).props.onChangeText('还没发送的草稿');
  });
  await act(async () => {
    findButton(renderer!, '返回内容').props.onPress();
  });
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(visibleText(renderer)).toContain('测试文字');
  expect(visibleText(renderer)).toContain('内容类别');

  await pressTab(renderer, 'devices');
  expect(visibleText(renderer)).toContain('管理本机、局域网设备与服务器连接。');
  expect(visibleText(renderer)).toContain('MacBookPro');
  expect(visibleText(renderer)).toContain('服务器连接');
  expect(visibleText(renderer)).toContain('已连接');

  await pressTab(renderer, 'settings');
  expect(visibleText(renderer)).toContain('管理本机、同步、内容权限与运行偏好。');
  expect(visibleText(renderer)).toContain('手机通知会加密同步到其他设备');
  expect(visibleText(renderer)).toContain('已开启');
  expect(renderer.root.findAll((node) => node.props.testID === 'settings-open-server')).toHaveLength(0);

  await pressTab(renderer, 'content');
  await act(async () => {
    findButton(renderer!, '发送内容').props.onPress();
  });
  expect(findComposer(renderer).props.value).toBe('还没发送的草稿');
  await act(async () => {
    findButton(renderer!, '返回内容').props.onPress();
  });

  await pressTab(renderer, 'overview');
  expect(findComposer(renderer)).toBeUndefined();

  await act(async () => {
    renderer?.unmount();
  });
});

test('system back pops a settings sub-page instead of exiting the app', async () => {
  const exitApp = BackHandler.exitApp as unknown as jest.Mock;
  exitApp.mockClear();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'settings');
  const limitsRow = renderer.root.findAll(
    (node) => node.props.testID === 'settings-open-limits' && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    limitsRow.props.onPress();
  });
  expect(visibleText(renderer)).toContain('同时接收的文件数量');
  expect(visibleText(renderer)).not.toContain('关于 Necto');

  const hardwareBack = BackHandler as typeof BackHandler & {
    mockPressBack: () => void;
  };
  await act(async () => {
    hardwareBack.mockPressBack();
  });

  expect(visibleText(renderer)).toContain('关于 Necto');
  expect(visibleText(renderer)).not.toContain('同时接收的文件数量');
  expect(findTab(renderer, 'settings').props['aria-selected']).toBe(true);
  expect(exitApp).not.toHaveBeenCalled();

  await act(async () => {
    renderer?.unmount();
  });
});

test('system back returns from content detail without closing the app', async () => {
  const exitApp = BackHandler.exitApp as unknown as jest.Mock;
  exitApp.mockClear();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'content');
  const detailButton = findButton(renderer, '查看详情');
  await act(async () => {
    detailButton.props.onPress();
  });
  expect(visibleText(renderer)).toContain('内容详情');

  const hardwareBack = BackHandler as typeof BackHandler & {
    mockPressBack: () => void;
  };
  await act(async () => {
    hardwareBack.mockPressBack();
  });

  expect(visibleText(renderer)).toContain('搜索内容记录');
  expect(visibleText(renderer)).not.toContain('CONTENT · 内容详情');
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);
  expect(exitApp).not.toHaveBeenCalled();

  await act(async () => {
    renderer?.unmount();
  });
});

test('secondary pages hide the bottom tab bar and restore it after going back', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'content');
  const detailButton = findButton(renderer, '查看详情');
  await act(async () => {
    detailButton.props.onPress();
  });
  expect(visibleText(renderer)).toContain('内容详情');
  expect(isTabBarHidden(renderer, 'content')).toBe(true);
  expect(isTabBarHidden(renderer, 'overview')).toBe(true);

  await act(async () => {
    findButton(renderer!, '返回内容').props.onPress();
  });
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  await pressTab(renderer, 'settings');
  const limitsRow = renderer.root.findAll(
    (node) => node.props.testID === 'settings-open-limits' && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    limitsRow.props.onPress();
  });
  expect(visibleText(renderer)).toContain('同时接收的文件数量');
  expect(isTabBarHidden(renderer, 'settings')).toBe(true);
  expect(isTabBarHidden(renderer, 'overview')).toBe(true);

  await act(async () => {
    findButton(renderer!, '返回设置').props.onPress();
  });
  expect(findTab(renderer, 'settings').props['aria-selected']).toBe(true);

  await act(async () => {
    renderer?.unmount();
  });
});

test('the bottom tab bar hides while the keyboard is open instead of rising above it', async () => {
  type Listener = (event?: unknown) => void;
  const listeners: Record<string, Listener[]> = {};
  const keyboardSpy = jest.spyOn(Keyboard, 'addListener').mockImplementation((eventName, listener) => {
    (listeners[eventName] ??= []).push(listener as Listener);
    return { remove: jest.fn() } as unknown as ReturnType<typeof Keyboard.addListener>;
  });

  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await act(async () => {
      renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
    });
    if (!renderer) throw new Error('renderer was not created');

    await pressTab(renderer, 'content');
    expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

    const showListeners = listeners.keyboardWillShow ?? listeners.keyboardDidShow ?? [];
    await act(async () => {
      showListeners.forEach((listener) => listener());
    });
    expect(isTabBarHidden(renderer, 'content')).toBe(true);
    expect(visibleText(renderer)).toContain('内容类别');

    const hideListeners = listeners.keyboardWillHide ?? listeners.keyboardDidHide ?? [];
    await act(async () => {
      hideListeners.forEach((listener) => listener());
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(isTabBarHidden(renderer, 'content')).toBe(false);
    expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);
  } finally {
    await act(async () => {
      renderer?.unmount();
    });
    keyboardSpy.mockRestore();
  }
});

test('system back on any primary tab exits instead of jumping to overview', async () => {
  const exitApp = BackHandler.exitApp as unknown as jest.Mock;
  exitApp.mockClear();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'content');
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  const hardwareBack = BackHandler as typeof BackHandler & {
    mockPressBack: () => void;
  };
  await act(async () => {
    hardwareBack.mockPressBack();
  });

  expect(exitApp).toHaveBeenCalledTimes(1);
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  await act(async () => {
    renderer?.unmount();
  });
});

test('bottom tab icons share one canvas and have no tinted active background', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  for (const key of ['overview', 'content', 'devices', 'settings']) {
    const icons = renderer.root.findAll((node) => node.props.testID === `tab-icon-${key}`);
    expect(icons.length).toBeGreaterThan(0);
    const icon = icons.find((node) => node.props.style) ?? icons[0];
    expect(StyleSheet.flatten(icon.props.style)).toMatchObject({
      width: 24,
      height: 24,
    });
    expect(StyleSheet.flatten(findTab(renderer, key).props.style).backgroundColor).toBe('transparent');
  }

  await pressTab(renderer, 'content');
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  await act(async () => {
    renderer?.unmount();
  });
});

test('a recent file opens its content detail from overview', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  const fileRow = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll((child) => child.props.children === '报告.pdf' && typeof child.props.onPress !== 'function').length >
        0,
  )[0];
  expect(fileRow).toBeTruthy();
  await act(async () => {
    fileRow.props.onPress();
  });

  expect(isTabBarHidden(renderer, 'content')).toBe(true);
  expect(visibleText(renderer)).toContain('内容详情');
  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(visibleText(renderer)).toContain('/Download/Necto/报告.pdf');

  await act(async () => {
    findButton(renderer!, '返回内容').props.onPress();
  });
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(visibleText(renderer)).toContain('测试文字');

  await act(async () => {
    renderer?.unmount();
  });
});

test('a recent clipboard row opens its detail while keeping the list filter', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'content');
  await pressContentCategory(renderer, 'text');
  expect(findContentCategory(renderer, 'text').props.accessibilityState.selected).toBe(true);

  await pressTab(renderer, 'overview');
  const recentClipboardRow = renderer.root.findAll(
    (node) =>
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll((child) => child.props.children === '测试文字' && isVisible(child)).length > 0,
  )[0];
  expect(recentClipboardRow).toBeTruthy();
  await act(async () => {
    recentClipboardRow.props.onPress();
  });

  expect(visibleText(renderer)).toContain('内容详情');
  await act(async () => {
    findButton(renderer!, '返回内容').props.onPress();
  });
  expect(findContentCategory(renderer, 'text').props.accessibilityState.selected).toBe(true);
  expect(visibleText(renderer)).toContain('测试文字');

  await pressContentCategory(renderer, 'all');
  expect(visibleText(renderer)).toContain('测试文字');

  await act(async () => {
    renderer?.unmount();
  });
});

test('an active file share shows progress above every tab', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={{
          ...snapshot(),
          fileTransfers: [
            {
              transferId: 'video-share',
              transferIds: ['video-share'],
              direction: 'out',
              state: 'active',
              originId: 'video-share',
              name: '90 分钟视频.mp4',
              size: 1000,
              bytesDone: 420,
              createdAtMs: 1,
              updatedAtMs: 1,
              targets: [],
              deliveryState: 'sending',
              deliveryPeers: {},
            },
          ],
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const progress = renderer.root.findAll((node) => node.props.accessibilityRole === 'progressbar')[0];
  expect(progress).toBeTruthy();
  expect(progress.props.accessibilityValue).toEqual({
    min: 0,
    max: 100,
    now: 42,
  });
  expect(visibleText(renderer)).toContain('分享发送中');
  expect(visibleText(renderer)).toContain('90 分钟视频.mp4');
  expect(visibleText(renderer)).toContain('42%');
  const cancel = jest.spyOn(runtime, 'cancelFileTransfer').mockImplementation(() => undefined);
  const cancelButton = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '取消分享' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    cancelButton.props.onPress();
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  cancel.mockRestore();

  await pressTab(renderer, 'content');
  expect(renderer.root.findAll((node) => node.props.accessibilityRole === 'progressbar')).not.toHaveLength(0);

  await act(async () => {
    renderer?.unmount();
  });
});

test('a multi-device file share keeps only active recipient cards in the top strip', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={{
          ...snapshot(),
          fileTransfers: [
            {
              transferId: 'multi-share',
              transferIds: ['multi-share'],
              direction: 'out',
              state: 'active',
              originId: 'multi-share',
              name: '92MB 视频.mp4',
              size: 1000,
              bytesDone: 420,
              createdAtMs: 1,
              updatedAtMs: 1,
              deliveryState: 'sending',
              deliveryPeers: {},
              targets: [
                {
                  peerId: 'a1'.repeat(16),
                  peerName: 'OnePlus GM1910',
                  state: 'sending',
                  retryCount: 0,
                  retryLimit: 5,
                  updatedAtMs: 1,
                  bytesDone: 420,
                  nextTryMs: 0,
                  route: 'lan',
                  transferIds: ['multi-share'],
                },
                {
                  peerId: 'b2'.repeat(16),
                  peerName: 'MacBookPro',
                  state: 'pending',
                  retryCount: 0,
                  retryLimit: 5,
                  updatedAtMs: 1,
                  bytesDone: 0,
                  nextTryMs: 0,
                  route: 'lan',
                  transferIds: ['multi-share'],
                },
                {
                  peerId: 'c3'.repeat(16),
                  peerName: 'Pixel 9',
                  state: 'rejected',
                  reason: 'storage_full',
                  retryCount: 0,
                  retryLimit: 5,
                  updatedAtMs: 1,
                  bytesDone: 0,
                  nextTryMs: 0,
                  route: 'lan',
                  transferIds: ['multi-share'],
                },
                {
                  peerId: 'd4'.repeat(16),
                  peerName: 'iPad Air',
                  state: 'delivered',
                  retryCount: 0,
                  retryLimit: 5,
                  updatedAtMs: 1,
                  bytesDone: 1000,
                  nextTryMs: 0,
                  route: 'lan',
                  transferIds: ['multi-share'],
                },
              ],
            },
          ],
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const text = visibleText(renderer);
  expect(text).toContain('OnePlus GM1910');
  expect(text).toContain('MacBookPro');
  expect(text).toContain('发送中 42%');
  expect(text).toContain('待发送');
  expect(text).not.toContain('已拒绝');
  expect(text).not.toContain('已送达');
  const strip = renderer.root.findAll((node) => node.props.testID === 'transfer-progress-strip')[0];
  expect(strip).toBeTruthy();
  expect(strip.props.horizontal).toBe(true);
  expect(StyleSheet.flatten(strip.props.style).flexGrow).toBe(0);
  expect(StyleSheet.flatten(strip.props.contentContainerStyle).alignItems).toBe('flex-start');
  const card = renderer.root.findAll((node) => node.props.testID === 'share-target-' + 'b2'.repeat(16))[0];
  expect(StyleSheet.flatten(card.props.style).width).toBe(Dimensions.get('window').width - 28);
  for (const peerId of ['a1'.repeat(16), 'b2'.repeat(16)]) {
    expect(
      renderer.root.findAll((node) => node.props.testID === `share-target-track-${peerId}`).length,
    ).toBeGreaterThan(0);
  }
  for (const peerId of ['c3'.repeat(16), 'd4'.repeat(16)]) {
    expect(renderer.root.findAll((node) => node.props.testID === `share-target-${peerId}`)).toHaveLength(0);
  }
  expect(
    renderer.root.findAll((node) => node.props.testID === 'share-target-' + 'b2'.repeat(16)).length,
  ).toBeGreaterThan(0);
  const cancel = jest.spyOn(runtime, 'cancelFileTarget').mockImplementation(() => undefined);
  const cancelTarget = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '取消向 OnePlus GM1910 的发送' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    cancelTarget.props.onPress();
  });
  expect(cancel).toHaveBeenCalledWith('multi-share', 'a1'.repeat(16));
  cancel.mockRestore();

  await act(async () => {
    renderer?.unmount();
  });
});

test('a server upload has its own card while server-routed device cards stay hidden', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={{
          ...snapshot(),
          fileTransfers: [
            {
              transferId: 'server-upload-share',
              transferIds: ['server-upload-share'],
              direction: 'out',
              state: 'active',
              originId: 'server-upload-share',
              name: 'large.mp4',
              size: 1000,
              bytesDone: 400,
              createdAtMs: 1,
              updatedAtMs: 1,
              deliveryState: 'sending',
              deliveryPeers: {},
              targets: [
                {
                  peerId: 'a1'.repeat(16),
                  peerName: 'Office PC',
                  state: 'sending',
                  retryCount: 0,
                  retryLimit: 5,
                  updatedAtMs: 1,
                  bytesDone: 400,
                  nextTryMs: 0,
                  route: 'hub',
                  transferIds: ['server-upload-share'],
                },
              ],
            },
          ],
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(renderer.root.findAll((node) => node.props.testID === 'server-upload-card')).not.toHaveLength(0);
  expect(renderer.root.findAll((node) => node.props.testID === `share-target-${'a1'.repeat(16)}`)).not.toHaveLength(0);
  expect(visibleText(renderer)).toContain('上传到服务器');
  expect(visibleText(renderer)).toContain('本机 → 服务器');

  await act(async () => {
    renderer?.unmount();
  });
});

test('the receiver shows a live incoming-file progress banner above every tab', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={{
          ...snapshot(),
          incomingTransfers: [
            {
              id: 'abc123',
              senderId: 'a1'.repeat(16),
              senderName: 'OnePlus GM1910',
              name: '92MB 视频.mp4',
              size: 1000,
              receivedBytes: 420,
              receivedChunks: 1,
              chunkCount: 4,
              phase: 'receiving',
              source: 'lan',
            },
          ],
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const text = visibleText(renderer);
  expect(text).toContain('接收中');
  expect(text).toContain('92MB 视频.mp4');
  expect(text).toContain('来自 OnePlus GM1910');
  expect(text).toContain('42%');
  expect(text).toContain('局域网');
  expect(renderer.root.findAll((node) => node.props.testID === 'incoming-file-abc123').length).toBeGreaterThan(0);
  expect(renderer.root.findAll((node) => node.props.testID === 'incoming-file-track-abc123').length).toBeGreaterThan(0);
  const decline = jest.spyOn(runtime, 'declineIncomingTransfer').mockResolvedValue(true);
  const declineButton = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '拒收 92MB 视频.mp4' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    declineButton.props.onPress();
  });
  expect(decline).toHaveBeenCalledWith('abc123');
  decline.mockRestore();

  await act(async () => {
    renderer?.unmount();
  });
});

test('server connection errors stay off the local overview', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OverviewPage snapshot={{ ...snapshot(), error: '同步连接中断' }} onNavigate={() => undefined} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(visibleText(renderer)).toContain('本机同步已开启');
  expect(visibleText(renderer)).not.toContain('同步连接中断');
  expect(renderer.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(0);
  await act(async () => {
    renderer?.unmount();
  });
});

test('the local overview shows runtime data and local readiness', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<OverviewPage snapshot={snapshot()} onNavigate={() => undefined} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  const text = visibleText(renderer);
  expect(text).toContain('LOCAL RUNTIME · 本机运行');
  expect(text).toContain('今日收录');
  expect(text).toContain('上次收录');
  expect(text).toContain('本机记录');
  expect(text).toContain('敏感标记');
  expect(text).toContain('近 7 天');
  expect(text).toContain('通知同步');
  expect(text).toContain('后台保活');
  expect(text).toContain('剪贴板读取');
  expect(text).toContain('手动触发');
  expect(text).not.toContain('服务器');
  expect(text).not.toContain('在线设备');
  await act(async () => {
    renderer?.unmount();
  });
});

test('the overview shows the local sync switch instead of server connectivity', async () => {
  for (const phase of ['online', 'connecting', 'offline'] as const) {
    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <OverviewPage snapshot={{ ...snapshot(), phase }} onNavigate={() => undefined} />,
      );
    });
    if (!renderer) throw new Error('renderer was not created');

    const text = visibleText(renderer);
    expect(text).toContain('本机同步已开启');
    expect(text).not.toContain('立即重连');
    expect(text).not.toContain('服务器');
    expect(text).not.toContain('在线设备');
    await act(async () => {
      renderer?.unmount();
    });
  }
});

test('an offline composer keeps sending and clipboard fill available', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SendPage
        snapshot={{ ...snapshot(), phase: 'offline', transport: null }}
        draft=""
        onDraftChange={() => undefined}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const input = renderer.root.findAll((node) => typeof node.props.onChangeText === 'function')[0];
  expect(input.props.editable).toBe(true);
  expect(input.props.placeholder).toContain('输入要发送的文字');

  const labels = renderer.root
    .findAll((node) => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function')
    .map((node) => node.props.accessibilityLabel);
  expect(labels).toContain('发送');
  expect(labels).toContain('填入剪贴板文本');

  await act(async () => {
    renderer?.unmount();
  });
});

test('keeps tabs, local history and both access actions without any pair', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={{
          ...snapshot(),
          phase: 'unpaired',
          paired: false,
          transport: null,
          devices: [],
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(visibleText(renderer)).toContain('本机同步已开启');

  await pressTab(renderer, 'content');
  expect(visibleText(renderer)).toContain('测试文字');
  expect(visibleText(renderer)).toContain('报告.pdf');

  await pressTab(renderer, 'devices');
  expect(visibleText(renderer)).toContain('本机已就绪，无需联网');
  expect(visibleText(renderer)).toContain('局域网配对');
  expect(visibleText(renderer)).toContain('服务器连接');
  expect(visibleText(renderer)).toContain('未接入');

  await act(async () => {
    findButton(renderer!, '服务器设置').props.onPress();
  });
  expect(visibleText(renderer)).toContain('服务器远程接入');
  expect(visibleText(renderer)).not.toContain('服务器设备管理');
  await act(async () => {
    findButton(renderer!, '返回设备').props.onPress();
  });
  expect(findTab(renderer, 'devices').props['aria-selected']).toBe(true);

  await pressTab(renderer, 'settings');
  expect(renderer.root.findAll((node) => node.props.testID === 'settings-open-server')).toHaveLength(0);
  expect(visibleText(renderer)).not.toContain('远程接入、设备邀请与自动重连');

  await act(async () => {
    renderer?.unmount();
  });
});
