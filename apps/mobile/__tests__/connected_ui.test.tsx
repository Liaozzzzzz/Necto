import React from 'react';
import {StyleSheet} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import Layout from '@/Layout';
import {DeviceDetail} from '@/pages/devices/DeviceDetail';
import {C} from '@/constants/theme';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import type {RuntimeSnapshot} from '@/services/runtime';
import {SWIPE_ACTION_WIDTH} from '@/components/swipe-action-row';
import {isVisible, visibleText} from '../test-utils/visibility';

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
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  )[0];
}

function isTabBarHidden(
  renderer: ReactTestRenderer.ReactTestRenderer,
  key: string,
) {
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
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

function textOf(renderer: ReactTestRenderer.ReactTestRenderer): string {
  return visibleText(renderer);
}

async function revealRowActions(
  renderer: ReactTestRenderer.ReactTestRenderer,
  entryId: string,
) {
  const row = renderer.root.findAll(
    node => node.props.testID === `content-row-${entryId}`,
  )[0];
  const layouts = row.findAll(
    node => typeof node.props.onLayout === 'function',
  );
  const rowLayout = layouts.find(
    node => String(node.parent?.type) === 'PanGestureHandler',
  );
  const rightLayout = layouts.find(
    node =>
      node.parent?.children.length === 2 &&
      node.parent.children[1] === node,
  );
  await act(async () => {
    rowLayout?.props.onLayout({
      nativeEvent: {layout: {x: 0, y: 0, width: 361, height: 88}},
    });
    rightLayout?.props.onLayout({
      nativeEvent: {
        layout: {
          x: 361 - SWIPE_ACTION_WIDTH * 3,
          y: 0,
          width: 0,
          height: 0,
        },
      },
    });
  });
  const body = renderer.root.findAll(
    node =>
      node.props.testID === `content-row-body-${entryId}` &&
      typeof node.props.onAccessibilityAction === 'function',
  )[0];
  expect(body).toBeTruthy();
  await act(async () => {
    body.props.onAccessibilityAction({
      nativeEvent: {actionName: 'longpress'},
    });
  });
}

async function renderShell(overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot(overrides)} />,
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

  expect(isTabBarHidden(renderer, 'content')).toBe(true);
  expect(textOf(renderer)).toContain('内容详情');
  expect(textOf(renderer)).toContain('来自电脑的剪贴板内容');
  expect(textOf(renderer)).toContain('MacBookPro');
  expect(textOf(renderer)).not.toContain(
    '发送、同步和查看本机保存的剪贴板内容与文件记录。',
  );

  await act(async () => {
    findButton(renderer, '返回内容').props.onPress();
  });
  expect(textOf(renderer)).toContain('搜索内容记录');
  expect(isTabBarHidden(renderer, 'content')).toBe(false);

  await act(async () => {
    renderer.unmount();
  });
});

test('content rows show type and direction tags and open a detail page with toast feedback', async () => {
  const copyHistoryEntry = jest
    .spyOn(runtime, 'copyHistoryEntry')
    .mockResolvedValue(undefined);
  const history = snapshot().history;
  const toggleHistoryPin = jest
    .spyOn(runtime, 'toggleHistoryPin')
    .mockImplementation(async id => {
      const target = history.find(entry => entry.id === id);
      if (target) target.pinned = !target.pinned;
    });
  const renderer = await renderShell({history});

  await pressTab(renderer, 'content');
  expect(textOf(renderer)).toContain('MacBookPro');
  expect(textOf(renderer)).toContain('收到');
  expect(
    renderer.root.findAll(
      node =>
        typeof node.props.accessibilityHint === 'string' &&
        node.props.accessibilityHint.includes('文本'),
    ).length,
  ).toBeGreaterThan(0);
  expect(textOf(renderer)).not.toContain('01020304');

  const detailButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '查看详情' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(detailButton).toBeTruthy();
  await act(async () => {
    detailButton.props.onPress();
  });

  expect(textOf(renderer)).toContain('内容详情');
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
  expect(textOf(renderer)).not.toContain('已取消置顶。');

  await act(async () => {
    findButton(renderer, '取消置顶这条记录').props.onPress();
  });
  expect(textOf(renderer)).toContain('已取消置顶。');
  expect(textOf(renderer)).not.toContain('已置顶。');

  await act(async () => {
    renderer.unmount();
  });
});

test('deleting from the clipboard detail page returns to the history list', async () => {
  const removeHistoryEntry = jest
    .spyOn(runtime, 'removeHistoryEntry')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'content');
  const detailButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '查看详情' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    detailButton.props.onPress();
  });
  await act(async () => {
    findButton(renderer, '删除这条记录').props.onPress();
  });
  expect(removeHistoryEntry).not.toHaveBeenCalled();
  expect(textOf(renderer)).toContain('删除这条记录？');

  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });
  expect(removeHistoryEntry).not.toHaveBeenCalled();
  expect(textOf(renderer)).not.toContain('删除这条记录？');

  await act(async () => {
    findButton(renderer, '删除这条记录').props.onPress();
  });
  await act(async () => {
    findButton(renderer, '确认删除').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  expect(removeHistoryEntry).toHaveBeenCalledWith('text-1');
  expect(textOf(renderer)).toContain('已删除这条剪贴板记录。');
  expect(textOf(renderer)).toContain('搜索内容记录');
  expect(textOf(renderer)).not.toContain('CONTENT · 内容详情');

  await act(async () => {
    renderer.unmount();
  });
});

test('deleting a clipboard history row asks for confirmation first', async () => {
  const removeHistoryEntry = jest
    .spyOn(runtime, 'removeHistoryEntry')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'content');
  await revealRowActions(renderer, 'text-1');
  await act(async () => {
    findButton(renderer, '删除这条记录').props.onPress();
  });
  expect(removeHistoryEntry).not.toHaveBeenCalled();
  expect(textOf(renderer)).toContain('删除这条记录？');

  await act(async () => {
    findButton(renderer, '确认删除').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(removeHistoryEntry).toHaveBeenCalledWith('text-1');
  expect(textOf(renderer)).toContain('已删除这条剪贴板记录。');
  expect(textOf(renderer)).not.toContain('删除这条记录？');

  await act(async () => {
    renderer.unmount();
  });
});

test('file content rows can be pinned and deleted', async () => {
  const history = snapshot().history;
  const toggleHistoryPin = jest
    .spyOn(runtime, 'toggleHistoryPin')
    .mockImplementation(async id => {
      const target = history.find(entry => entry.id === id);
      if (target) target.pinned = !target.pinned;
    });
  const removeHistoryEntry = jest
    .spyOn(runtime, 'removeHistoryEntry')
    .mockResolvedValue(undefined);
  const renderer = await renderShell({history});
  await pressTab(renderer, 'content');
  expect(textOf(renderer)).toContain('报告.pdf');

  await revealRowActions(renderer, 'file-1');
  await act(async () => {
    findButton(renderer, '置顶 报告.pdf').props.onPress();
  });
  expect(toggleHistoryPin).toHaveBeenCalledWith('file-1');
  expect(textOf(renderer)).toContain('已置顶文件记录。');

  await revealRowActions(renderer, 'file-1');
  await act(async () => {
    findButton(renderer, '删除记录 报告.pdf').props.onPress();
  });
  expect(removeHistoryEntry).not.toHaveBeenCalled();
  await act(async () => {
    findButton(renderer, '确认删除').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(removeHistoryEntry).toHaveBeenCalledWith('file-1');
  expect(textOf(renderer)).toContain(
    '已删除文件记录；本机保存的文件不会被删除。',
  );

  await act(async () => {
    renderer.unmount();
  });
});

test('revealed swipe actions use icon-over-label layout with the copy action accented', async () => {
  const renderer = await renderShell();
  await pressTab(renderer, 'content');
  await revealRowActions(renderer, 'text-1');

  const labels = ['复制这条记录到剪贴板', '置顶这条记录', '删除这条记录'];
  const actions = labels.map(label => {
    const button = renderer.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityRole === 'button' &&
        node.props.accessibilityLabel === label,
    )[0];
    return StyleSheet.flatten(button.props.style);
  });

  expect(
    actions.every(
      style =>
        style.flexDirection === 'column' &&
        style.alignItems === 'center' &&
        style.justifyContent === 'center',
    ),
  ).toBe(true);
  expect(actions[0].backgroundColor).toBe(C.accent);

  await act(async () => {
    renderer.unmount();
  });
});

test('clearing clipboard history opens a confirmation dialog', async () => {
  const clearUnpinnedHistory = jest
    .spyOn(runtime, 'clearUnpinnedHistory')
    .mockResolvedValue(1);
  const renderer = await renderShell();

  await pressTab(renderer, 'content');
  await act(async () => {
    findButton(renderer, '清空内容记录').props.onPress();
  });
  expect(clearUnpinnedHistory).not.toHaveBeenCalled();
  expect(textOf(renderer)).toContain('清空内容记录？');

  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });
  expect(clearUnpinnedHistory).not.toHaveBeenCalled();
  expect(textOf(renderer)).not.toContain('清空内容记录？');

  await act(async () => {
    findButton(renderer, '清空内容记录').props.onPress();
  });
  await act(async () => {
    findButton(renderer, '确认清空').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(clearUnpinnedHistory).toHaveBeenCalledTimes(1);
  expect(textOf(renderer)).toContain('已清空 1 条未置顶内容记录。');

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
  expect(textOf(renderer)).toContain('手机通知会加密同步到其他设备');
  expect(textOf(renderer)).toContain('已开启');
  expect(textOf(renderer)).toContain('本机与连接');
  expect(textOf(renderer)).toContain('内容与权限');
  expect(textOf(renderer)).toContain('可能休眠');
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
  // Limits are read-only until their row is tapped: no inputs are shown yet.
  expect(
    renderer.root.findAll(
      node => typeof node.props.onChangeText === 'function',
    ),
  ).toHaveLength(0);

  const limitRow = renderer.root.findAll(
    node =>
      node.props.testID === 'settings-edit-file-limit' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(limitRow).toBeTruthy();
  await act(async () => {
    limitRow.props.onPress();
  });

  let limitInput = renderer.root.findAll(
    node =>
      node.props.accessibilityLabel === '同时接收的文件数量' &&
      typeof node.props.onChangeText === 'function',
  )[0];
  expect(limitInput).toBeTruthy();
  expect(limitInput.props.value).toBe('3');
  expect(
    findButton(renderer, '保存同时接收的文件数量').props.accessibilityState,
  ).toMatchObject({disabled: true});
  await act(async () => {
    limitInput.props.onChangeText('5');
  });
  await act(async () => {
    findButton(renderer, '保存同时接收的文件数量').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(setLimit).toHaveBeenCalledWith(5);
  expect(textOf(renderer)).toContain('已保存同时接收的文件数量。');
  limitInput = renderer.root.findAll(
    node =>
      node.props.accessibilityLabel === '同时接收的文件数量' &&
      typeof node.props.onChangeText === 'function',
  )[0];
  expect(limitInput).toBeUndefined();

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

test('server settings own the reconnect dropdown and pause action', async () => {
  const pauseReconnect = jest
    .spyOn(runtime, 'pauseReconnect')
    .mockResolvedValue(undefined);
  const renderer = await renderShell();

  await pressTab(renderer, 'devices');
  await act(async () => {
    findButton(renderer, '服务器设置').props.onPress();
  });
  expect(textOf(renderer)).toContain('服务器设备管理');
  expect(findButton(renderer, '返回设备')).toBeTruthy();

  expect(textOf(renderer)).toContain('暂停自动重连');
  const dropdown = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '暂停自动重连时长' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(dropdown).toBeTruthy();
  expect(dropdown.props.accessibilityValue).toMatchObject({text: '1 小时'});
  await act(async () => {
    dropdown.props.onPress();
  });

  const option = renderer.root.findAll(
    node =>
      node.props.testID === 'select-option-30' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(option).toBeTruthy();
  await act(async () => {
    option.props.onPress();
  });

  await act(async () => {
    findButton(renderer, '暂停自动重连').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(pauseReconnect).toHaveBeenCalledWith(30);

  await act(async () => {
    renderer.unmount();
  });
});

test('sync settings keep local sync and LAN controls without server reconnect', async () => {
  const renderer = await renderShell();
  await pressTab(renderer, 'settings');

  const syncRow = renderer.root.findAll(
    node =>
      node.props.testID === 'settings-open-sync' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(syncRow).toBeTruthy();
  await act(async () => {
    syncRow.props.onPress();
  });

  expect(textOf(renderer)).toContain('同步与局域网');
  expect(textOf(renderer)).toContain('同步开关');
  expect(textOf(renderer)).toContain('局域网模式');
  expect(textOf(renderer)).not.toContain('立即重连');
  expect(textOf(renderer)).not.toContain('暂停自动重连');

  await act(async () => {
    renderer.unmount();
  });
});

test('device and about settings keep their section content in a card below the fixed heading', async () => {
  const renderer = await renderShell();
  await pressTab(renderer, 'settings');

  const openSection = async (testID: string) => {
    const row = renderer.root.findAll(
      node =>
        node.props.testID === testID &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(row).toBeTruthy();
    await act(async () => {
      row.props.onPress();
    });
  };

  await openSection('settings-open-device');
  let cards = renderer.root.findAll(
    node =>
      typeof node.type === 'string' &&
      isVisible(node) &&
      node.props.testID === 'settings-section-card',
  );
  expect(cards).toHaveLength(1);
  expect(textOf(renderer)).toContain('查看设备名称、型号和设备 ID。');
  expect(
    cards[0].findAll(
      node =>
        typeof node.type === 'string' && node.props.children === '设备名称',
    ),
  ).toHaveLength(1);

  await act(async () => {
    findButton(renderer, '返回设置').props.onPress();
  });
  await openSection('settings-open-about');
  cards = renderer.root.findAll(
    node =>
      typeof node.type === 'string' &&
      isVisible(node) &&
      node.props.testID === 'settings-section-card',
  );
  expect(cards).toHaveLength(1);
  expect(
    cards[0].findAll(
      node =>
        typeof node.type === 'string' && node.props.children === 'Necto 手机版',
    ),
  ).toHaveLength(1);
  expect(textOf(renderer)).toContain(
    '本地优先，端到端加密。同步剪贴板、文件和通知。',
  );

  await act(async () => {
    renderer.unmount();
  });
});

test('device rows open a detail page with status, info and sync statistics', async () => {
  const renderer = await renderShell();
  await pressTab(renderer, 'devices');

  const openDetail = findButton(renderer, '查看设备详情 MacBookPro');
  expect(openDetail).toBeTruthy();
  await act(async () => {
    openDetail.props.onPress();
  });

  const detail = textOf(renderer);
  expect(detail).toContain('设备详情');
  // The tab shell's shared topbar must not be carried into a detail screen.
  expect(detail).not.toContain('Necto');
  expect(detail).toContain('MacBookPro');
  expect(detail).toContain('在线');
  expect(detail).toContain('macOS');
  expect(detail).toContain('收到剪贴板');
  expect(detail).toContain('1 条');
  expect(detail).toContain('收到文件');
  expect(detail).toContain('1 个');
  expect(detail).toContain('2.0 KB');
  expect(detail).toContain('设置 → 同步权限');

  await act(async () => {
    findButton(renderer, '返回设备列表').props.onPress();
  });
  expect(textOf(renderer)).toContain('设备列表');
  expect(textOf(renderer)).not.toContain('服务器设备管理');
  expect(findButton(renderer, '查看设备详情 MacBookPro')).toBeTruthy();

  await act(async () => {
    renderer.unmount();
  });
});

test('removing a device uses the custom in-app confirmation dialog', async () => {
  const revoke = jest.spyOn(runtime, 'removeServerAccess').mockResolvedValue(2);
  const renderer = await renderShell();
  await pressTab(renderer, 'devices');
  await act(async () => {
    findButton(renderer, '查看设备详情 MacBookPro').props.onPress();
  });
  await act(async () => {
    findButton(renderer, '移除服务器访问').props.onPress();
  });

  expect(textOf(renderer)).toContain('移除 MacBookPro 的服务器访问？');
  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });
  expect(textOf(renderer)).not.toContain('移除 MacBookPro 的服务器访问？');
  expect(revoke).not.toHaveBeenCalled();

  await act(async () => {
    findButton(renderer, '移除服务器访问').props.onPress();
  });
  await act(async () => {
    findButton(renderer, '确认移除').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(revoke).toHaveBeenCalledWith('0102030405060708090a0b0c0d0e0f10');
  expect(textOf(renderer)).not.toContain('服务器设备管理');

  await act(async () => {
    renderer.unmount();
  });
});

test('device detail exposes server and local removal as separate actions', async () => {
  const removeServer = jest
    .spyOn(runtime, 'removeServerAccess')
    .mockResolvedValue(2);
  const unpairLocal = jest
    .spyOn(runtime, 'unpairLocalDevice')
    .mockResolvedValue(1);
  const device = snapshot().devices[0];
  const peerId = '0102030405060708090a0b0c0d0e0f10';
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <DeviceDetail
        snapshot={snapshot({
          deviceConnections: {[peerId]: {shared: true, local: true}},
        })}
        deviceId={peerId}
        onBack={jest.fn()}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(findButton(renderer, '移除服务器访问')).toBeTruthy();
  expect(findButton(renderer, '解除局域网配对')).toBeTruthy();

  await act(async () => {
    findButton(renderer!, '解除局域网配对').props.onPress();
  });
  expect(textOf(renderer)).toContain('解除与 MacBookPro 的局域网配对？');
  await act(async () => {
    findButton(renderer!, '确认移除').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(unpairLocal).toHaveBeenCalledWith(peerId);
  expect(removeServer).not.toHaveBeenCalled();
  await act(async () => {
    renderer!.unmount();
  });
});

test('device detail uses LAN discovery as reachability and applies per-device sync controls', async () => {
  const setPeerSyncControl = jest
    .spyOn(runtime, 'setPeerSyncControl')
    .mockResolvedValue(undefined);
  const device = snapshot().devices[0];
  const peerId = '0102030405060708090a0b0c0d0e0f10';
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <DeviceDetail
        snapshot={snapshot({
          devices: [{...device, online: false}],
        })}
        deviceId={peerId}
        lanAddress="192.168.1.20:4433"
        onBack={jest.fn()}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  const page = textOf(renderer);
  expect(page).not.toContain('支持功能');
  expect(page).not.toContain('当前没有可用的服务器或局域网直连路径');
  expect(page).toContain('局域网可连接');
  expect(page).not.toContain('192.168.1.20:4433');
  expect(page).toContain('已在当前 Wi-Fi 发现这台设备，可通过局域网直连。');

  const sendSwitch = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'switch' &&
      node.props.accessibilityLabel === '允许发送到该设备' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(sendSwitch.props.accessibilityState.checked).toBe(true);
  await act(async () => {
    sendSwitch.props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(setPeerSyncControl).toHaveBeenCalledWith(peerId, {sendEnabled: false});

  const recvSwitch = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'switch' &&
      node.props.accessibilityLabel === '允许接收来自该设备的同步数据' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    recvSwitch.props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(setPeerSyncControl).toHaveBeenLastCalledWith(peerId, {
    recvEnabled: false,
  });

  await act(async () => {
    renderer?.unmount();
  });
});
