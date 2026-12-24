import React from 'react';
import {BackHandler, Keyboard, StyleSheet} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {Path as SvgPath} from 'react-native-svg';
import Layout from '@/Layout';
import {OverviewPage} from '@/pages/overview';
import {SendPage} from '@/pages/send';
import {TabIcon} from '@/components/tab-icon';
import {C} from '@/constants/theme';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import type {RuntimeSnapshot} from '@/services/runtime';
import {isVisible, visibleText} from '../test-utils/visibility';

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
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
  };
}

function findTab(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  return renderer.root.findAll(
    node =>
      node.props.testID === `tab-${key}` &&
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  )[0];
}

function isTabBarHidden(
  renderer: ReactTestRenderer.ReactTestRenderer,
  key: string,
) {
  let node: ReactTestRenderer.ReactTestInstance | null = findTab(
    renderer,
    key,
  );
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
      isVisible(node) &&
      typeof node.props.onChangeText === 'function' &&
      typeof node.props.placeholder === 'string' &&
      node.props.placeholder.includes('输入要发送'),
  )[0];
}

function findButton(
  renderer: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  return renderer.root.findAll(
    node =>
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

test('a connected phone gets five bottom tabs with a proactive send area', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  const tabs = renderer.root.findAll(
    node =>
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  );
  expect([...new Set(tabs.map(tab => tab.props['aria-label']))]).toEqual([
    '总览',
    '主动发送',
    '历史',
    '设备',
    '设置',
  ]);
  expect(findTab(renderer, 'files')).toBeUndefined();
  expect(findTab(renderer, 'overview').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).toContain('查看连接状态、今日概况和最近记录。');
  expect(findComposer(renderer)).toBeUndefined();

  await pressTab(renderer, 'send');
  expect(findTab(renderer, 'send').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).not.toContain('查看连接状态、今日概况');
  expect(visibleText(renderer)).toContain('发送当前剪贴板');
  expect(visibleText(renderer)).toContain('从分享菜单发送文件');
  expect(visibleText(renderer)).toContain('HTML');
  const composer = findComposer(renderer);
  expect(composer).toBeTruthy();
  await act(async () => {
    composer.props.onChangeText('还没发送的草稿');
  });

  await pressTab(renderer, 'history');
  expect(findTab(renderer, 'history').props['aria-selected']).toBe(true);
  expect(visibleText(renderer)).toContain(
    '查看、搜索和管理本机保存的剪贴板历史。置顶条目不会被自动清理。',
  );
  expect(
    findHistorySection(renderer, 'clipboard').props.accessibilityState.selected,
  ).toBe(true);
  expect(visibleText(renderer)).toContain('测试文字');
  expect(visibleText(renderer)).not.toContain('报告.pdf');

  await pressHistorySection(renderer, 'files');
  expect(
    findHistorySection(renderer, 'files').props.accessibilityState.selected,
  ).toBe(true);
  expect(
    findHistorySection(renderer, 'clipboard').props.accessibilityState.selected,
  ).toBe(false);
  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(visibleText(renderer)).not.toContain('测试文字');

  await pressTab(renderer, 'devices');
  expect(visibleText(renderer)).toContain(
    '查看当前手机、同一设备网络的其他设备及在线状态。',
  );
  expect(visibleText(renderer)).toContain('MacBookPro');

  await pressTab(renderer, 'settings');
  expect(visibleText(renderer)).toContain(
    '管理本机信息、同步、通知同步和后台运行权限。',
  );
  expect(visibleText(renderer)).toContain('通知同步已开启');

  await pressTab(renderer, 'send');
  expect(findComposer(renderer).props.value).toBe('还没发送的草稿');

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
    node =>
      node.props.testID === 'settings-open-limits' &&
      typeof node.props.onPress === 'function',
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

test('system back returns from clipboard detail without closing the app', async () => {
  const exitApp = BackHandler.exitApp as unknown as jest.Mock;
  exitApp.mockClear();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'history');
  const detailButton = findButton(renderer, '查看剪贴板记录详情');
  await act(async () => {
    detailButton.props.onPress();
  });
  expect(visibleText(renderer)).toContain('剪贴板详情');

  const hardwareBack = BackHandler as typeof BackHandler & {
    mockPressBack: () => void;
  };
  await act(async () => {
    hardwareBack.mockPressBack();
  });

  expect(visibleText(renderer)).toContain('搜索剪贴板历史');
  expect(visibleText(renderer)).not.toContain('剪贴板详情');
  expect(findTab(renderer, 'history').props['aria-selected']).toBe(true);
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

  await pressTab(renderer, 'history');
  const detailButton = findButton(renderer, '查看剪贴板记录详情');
  await act(async () => {
    detailButton.props.onPress();
  });
  expect(visibleText(renderer)).toContain('剪贴板详情');
  expect(isTabBarHidden(renderer, 'history')).toBe(true);
  expect(isTabBarHidden(renderer, 'overview')).toBe(true);

  await act(async () => {
    findButton(renderer!, '返回剪贴板历史').props.onPress();
  });
  expect(findTab(renderer, 'history').props['aria-selected']).toBe(true);

  await pressTab(renderer, 'settings');
  const limitsRow = renderer.root.findAll(
    node =>
      node.props.testID === 'settings-open-limits' &&
      typeof node.props.onPress === 'function',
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
  const keyboardSpy = jest
    .spyOn(Keyboard, 'addListener')
    .mockImplementation((eventName, listener) => {
      (listeners[eventName] ??= []).push(listener as Listener);
      return {remove: jest.fn()} as unknown as ReturnType<
        typeof Keyboard.addListener
      >;
    });

  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await act(async () => {
      renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
    });
    if (!renderer) throw new Error('renderer was not created');

    await pressTab(renderer, 'send');
    expect(findTab(renderer, 'send').props['aria-selected']).toBe(true);

    const showListeners =
      listeners.keyboardWillShow ?? listeners.keyboardDidShow ?? [];
    await act(async () => {
      showListeners.forEach(listener => listener());
    });
    expect(isTabBarHidden(renderer, 'send')).toBe(true);
    expect(visibleText(renderer)).toContain('发送当前剪贴板');

    const hideListeners =
      listeners.keyboardWillHide ?? listeners.keyboardDidHide ?? [];
    await act(async () => {
      hideListeners.forEach(listener => listener());
      await new Promise(resolve => setTimeout(resolve, 300));
    });
    expect(isTabBarHidden(renderer, 'send')).toBe(false);
    expect(findTab(renderer, 'send').props['aria-selected']).toBe(true);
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

  await pressTab(renderer, 'send');
  expect(findTab(renderer, 'send').props['aria-selected']).toBe(true);

  const hardwareBack = BackHandler as typeof BackHandler & {
    mockPressBack: () => void;
  };
  await act(async () => {
    hardwareBack.mockPressBack();
  });

  expect(exitApp).toHaveBeenCalledTimes(1);
  expect(findTab(renderer, 'send').props['aria-selected']).toBe(true);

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

  for (const key of ['overview', 'send', 'history', 'devices', 'settings']) {
    const icons = renderer.root.findAll(
      node => node.props.testID === `tab-icon-${key}`,
    );
    expect(icons.length).toBeGreaterThan(0);
    expect(StyleSheet.flatten(icons[0].props.style)).toMatchObject({
      width: 24,
      height: 24,
    });
    expect(
      StyleSheet.flatten(findTab(renderer, key).props.style).backgroundColor,
    ).toBe('transparent');
  }

  await pressTab(renderer, 'history');
  expect(findTab(renderer, 'history').props['aria-selected']).toBe(true);

  await act(async () => {
    renderer?.unmount();
  });
});

test('the send tab uses the desktop paper-plane outline in the app icon style', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <TabIcon name="send" active={false} color={C.muted} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  let paths = renderer.root.findAllByType(SvgPath);
  expect(paths.map(path => path.props.d)).toEqual([
    'M3.5 11.5 20.5 3.5l-6 17-3.2-7.3-7.8-1.7Z',
    'm11.3 13.2 4.2-4.3',
  ]);
  expect(paths[0].props).toMatchObject({
    fill: 'none',
    stroke: C.muted,
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  });

  await act(async () => {
    renderer?.update(<TabIcon name="send" active color={C.accent} />);
  });
  paths = renderer.root.findAllByType(SvgPath);
  expect(paths[0].props.fill).toBe(C.accent);
  expect(paths[1].props.stroke).toBe(C.card);

  await act(async () => {
    renderer?.unmount();
  });
});

test('a recent file opens directly in the merged history file section', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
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

  expect(findTab(renderer, 'history').props['aria-selected']).toBe(true);
  expect(
    findHistorySection(renderer, 'files').props.accessibilityState.selected,
  ).toBe(true);
  expect(visibleText(renderer)).toContain('报告.pdf');

  await act(async () => {
    renderer?.unmount();
  });
});

test('a recent clipboard row opens on the clipboard section even from files', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  await pressTab(renderer, 'history');
  await pressHistorySection(renderer, 'files');
  expect(
    findHistorySection(renderer, 'files').props.accessibilityState.selected,
  ).toBe(true);

  await pressTab(renderer, 'overview');
  const recentClipboardRow = renderer.root.findAll(
    node =>
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll(
        child => child.props.children === '测试文字' && isVisible(child),
      ).length > 0,
  )[0];
  expect(recentClipboardRow).toBeTruthy();
  await act(async () => {
    recentClipboardRow.props.onPress();
  });

  expect(visibleText(renderer)).toContain('剪贴板详情');
  await act(async () => {
    findButton(renderer!, '返回剪贴板历史').props.onPress();
  });
  expect(
    findHistorySection(renderer, 'clipboard').props.accessibilityState.selected,
  ).toBe(true);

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
          shareTransfer: {
            id: 'video-share',
            name: '90 分钟视频.mp4',
            size: 1000,
            transferredBytes: 420,
          },
        }}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const progress = renderer.root.findAll(
    node => node.props.accessibilityRole === 'progressbar',
  )[0];
  expect(progress).toBeTruthy();
  expect(progress.props.accessibilityValue).toEqual({
    min: 0,
    max: 100,
    now: 42,
  });
  expect(visibleText(renderer)).toContain('分享发送中');
  expect(visibleText(renderer)).toContain('90 分钟视频.mp4');
  expect(visibleText(renderer)).toContain('42%');
  const cancel = jest
    .spyOn(runtime, 'cancelShareTransfer')
    .mockImplementation(() => undefined);
  const cancelButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '取消分享' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    cancelButton.props.onPress();
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  cancel.mockRestore();

  await pressTab(renderer, 'history');
  expect(
    renderer.root.findAll(
      node => node.props.accessibilityRole === 'progressbar',
    ),
  ).not.toHaveLength(0);

  await act(async () => {
    renderer?.unmount();
  });
});

test('a connection error keeps breathing room above the stat cards', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OverviewPage
        snapshot={{...snapshot(), error: '同步连接中断'}}
        onNavigate={() => undefined}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const alert = renderer.root.findAll(
    node => node.props.accessibilityRole === 'alert',
  )[0];
  expect(StyleSheet.flatten(alert.props.style).marginBottom).toBe(14);
  const mark = alert.findAll(node => node.props.children === '!')[0];
  const message = alert.findAll(
    node => node.props.children === '同步连接中断',
  )[0];
  expect(StyleSheet.flatten(mark.props.style).lineHeight).toBe(
    StyleSheet.flatten(message.props.style).lineHeight,
  );
  await act(async () => {
    renderer?.unmount();
  });
});

test('an offline send tab keeps LAN sending and clipboard fill available', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SendPage
        snapshot={{...snapshot(), phase: 'offline', transport: null}}
        draft=""
        onDraftChange={() => undefined}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const input = renderer.root.findAll(
    node => typeof node.props.onChangeText === 'function',
  )[0];
  expect(input.props.editable).toBe(true);
  expect(input.props.placeholder).toContain('局域网发送');

  const labels = renderer.root
    .findAll(
      node =>
        node.props.accessibilityRole === 'button' &&
        typeof node.props.onPress === 'function',
    )
    .map(node => node.props.accessibilityLabel);
  expect(labels).toContain('局域网发送');
  expect(labels).toContain('填入剪贴板文本');
  expect(labels).toContain('发送当前剪贴板');

  await act(async () => {
    renderer?.unmount();
  });
});
