import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Layout from '@/Layout';
import { toHex, type HistoryEntry } from '@/services/serialization';
import type { RuntimeSnapshot } from '@/services/runtime';
import { shareLocalFile } from '@/services/share';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { resolveLocalFileUri } from '@/services/local-file-uri';
import { SWIPE_ACTION_WIDTH } from '@/components/swipe-action';
import { C } from '@/constants/theme';
import { transferReceiveStatusColor, transferStatusColor } from '@/utils/transfer-status';
import { isVisible, visibleText } from '../test-utils/visibility';
import historyStyles from '@/pages/history/styles';

jest.mock('@/services/share', () => ({
  shareLocalFile: jest.fn(async () => undefined),
}));
jest.mock('@/services/local-file-uri', () => ({
  resolveLocalFileUri: jest.fn(async () => null),
}));

const NOW = Date.now();
const IMAGE_BASE64 = 'iVBORw0KGgo=';
const DEVICE_A = Uint8Array.from({ length: 16 }, (_, index) => index + 1);
const DEVICE_B = Uint8Array.from({ length: 16 }, (_, index) => index + 0x21);
const DEVICE_A_HEX = toHex(DEVICE_A);
const DEVICE_B_HEX = toHex(DEVICE_B);

function snapshot(history: HistoryEntry[], overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: 'a'.repeat(32),
    model: 'Test phone',
    deviceName: 'Android · Test phone',
    devices: [
      {
        deviceId: DEVICE_A,
        name: 'MacBookPro',
        online: true,
        platform: 1,
        capabilities: 1,
      },
      {
        deviceId: DEVICE_B,
        name: 'Pixel 9',
        online: true,
        platform: 3,
        capabilities: 1,
      },
    ],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    ...overrides,
    history,
  };
}

function mixedHistory(): HistoryEntry[] {
  return [
    {
      id: 'text-1',
      direction: 'local',
      kind: 'text',
      text: '普通文本',
      atMs: NOW,
    },
    {
      id: 'link-1',
      direction: 'local',
      kind: 'text',
      text: 'https://example.com/note',
      atMs: NOW - 1000,
      pinned: true,
    },
    {
      id: 'color-1',
      direction: 'local',
      kind: 'text',
      text: '#d65a3a',
      atMs: NOW - 2000,
    },
    {
      id: 'image-1',
      direction: 'local',
      kind: 'text',
      clipKind: 'png',
      payloadBase64: IMAGE_BASE64,
      text: 'PNG 图片',
      atMs: NOW - 3000,
    },
    {
      id: 'file-1',
      direction: 'in',
      kind: 'file',
      name: '报告.pdf',
      size: 2048,
      path: '/Download/Necto/报告.pdf',
      atMs: NOW - 4000,
      from: '01020304',
    },
    {
      id: 'out-1',
      direction: 'out',
      kind: 'text',
      text: '等待发送的文本',
      deliveryState: 'declined',
      deliveryReason: 'receive_disabled:text',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered' },
        [DEVICE_B_HEX]: {
          state: 'rejected',
          reason: 'receive_disabled:text',
        },
      },
      atMs: NOW - 5000,
    },
  ];
}

function findTab(renderer: ReactTestRenderer.ReactTestRenderer, key: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.testID === `tab-${key}` &&
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  )[0];
}

function findButton(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function openContentTab(renderer: ReactTestRenderer.ReactTestRenderer) {
  await act(async () => {
    findTab(renderer, 'content').props.onPress();
  });
}

async function openRow(renderer: ReactTestRenderer.ReactTestRenderer, entryId: string) {
  const row = renderer.root.findAll((node) => node.props.testID === `content-row-${entryId}`)[0];
  expect(row).toBeTruthy();
  const detailButton = row.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '查看详情' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(detailButton).toBeTruthy();
  await act(async () => {
    detailButton.props.onPress();
  });
}

async function revealActions(renderer: ReactTestRenderer.ReactTestRenderer, entryId: string) {
  const row = renderer.root.findAll((node) => node.props.testID === `content-row-${entryId}`)[0];
  const layouts = row.findAll((node) => typeof node.props.onLayout === 'function');
  const rowLayout = layouts.find((node) => String(node.parent?.type) === 'PanGestureHandler');
  const rightLayout = layouts.find((node) => node.parent?.children.length === 2 && node.parent.children[1] === node);
  await act(async () => {
    rowLayout?.props.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 361, height: 88 } },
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
    (node) =>
      node.props.testID === `content-row-body-${entryId}` && typeof node.props.onAccessibilityAction === 'function',
  )[0];
  expect(body).toBeTruthy();
  await act(async () => {
    body.props.onAccessibilityAction({
      nativeEvent: { actionName: 'longpress' },
    });
  });
}

function findAction(renderer: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.testID === testID &&
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function renderHistory(history: HistoryEntry[] = mixedHistory(), overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot(history, overrides)} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  await openContentTab(renderer);
  return renderer;
}

beforeEach(() => {
  (resolveLocalFileUri as jest.Mock).mockResolvedValue(null);
});

afterEach(() => {
  (shareLocalFile as jest.Mock).mockClear();
  (resolveLocalFileUri as jest.Mock).mockReset();
  jest.restoreAllMocks();
});

test('one content tab mixes clipboard types and files with three-column rows', async () => {
  const renderer = await renderHistory();

  for (const id of ['text-1', 'link-1', 'color-1', 'image-1', 'file-1', 'out-1']) {
    expect(renderer.root.findAll((node) => node.props.testID === `content-row-${id}`)).not.toHaveLength(0);
    expect(renderer.root.findAll((node) => node.props.testID === `content-detail-arrow-${id}`)).not.toHaveLength(0);
  }
  expect(visibleText(renderer)).toContain('普通文本');
  expect(visibleText(renderer)).toContain('报告.pdf');
  expect(visibleText(renderer)).not.toContain('已送达');
  expect(visibleText(renderer)).not.toContain('已拒绝');
  const titleTexts = renderer.root.findAll(
    (node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('content-title-text-'),
  );
  expect(titleTexts.length).toBeGreaterThan(0);
  expect(titleTexts.every((node) => node.props.numberOfLines === 1 && node.props.ellipsizeMode === 'tail')).toBe(true);

  for (const category of ['text', 'link', 'color', 'image', 'file']) {
    expect(renderer.root.findAll((node) => node.props.testID === `content-category-${category}`)).not.toHaveLength(0);
  }

  await act(async () => {
    renderer.root
      .findAll((node) => node.props.testID === 'content-category-color' && typeof node.props.onPress === 'function')[0]
      .props.onPress();
  });
  expect(visibleText(renderer)).toContain('#d65a3a');
  expect(visibleText(renderer)).not.toContain('普通文本');
  expect(visibleText(renderer)).not.toContain('报告.pdf');

  await act(async () => {
    renderer.unmount();
  });
});

test('a long content list is virtualized by the built-in list instead of mounting every row', async () => {
  const history: HistoryEntry[] = Array.from({ length: 1000 }, (_, index) => ({
    id: `bulk-${index}`,
    direction: 'local',
    kind: 'text',
    text: `批量记录 ${index}`,
    atMs: NOW - index * 1000,
  }));
  const renderer = await renderHistory(history);
  const mountedRows = new Set(
    renderer.root
      .findAll(
        (node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('content-row-body-bulk-'),
      )
      .map((node) => node.props.testID as string),
  ).size;

  expect(mountedRows).toBeGreaterThan(0);
  expect(mountedRows).toBeLessThan(100);
  expect(renderer.root.findAll((node) => node.props.testID === 'content-title-text-bulk-0')).not.toHaveLength(0);
  expect(renderer.root.findAll((node) => node.props.testID === 'content-title-text-bulk-999')).toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('outgoing file rows show compact aggregate counts while received files keep one state', async () => {
  const renderer = await renderHistory([
    {
      id: 'file-partial',
      direction: 'out',
      kind: 'file',
      name: '部分送达.bin',
      size: 100,
      atMs: NOW,
      deliveryState: 'partial_delivered',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered' },
        [DEVICE_B_HEX]: { state: 'failed', reason: 'retry_limit' },
      },
    },
    {
      id: 'file-active',
      direction: 'out',
      kind: 'file',
      name: '发送中.bin',
      size: 100,
      atMs: NOW - 1000,
      deliveryState: 'sending',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered' },
        [DEVICE_B_HEX]: { state: 'sending' },
      },
    },
    {
      id: 'file-incoming',
      direction: 'in',
      kind: 'file',
      name: '接收.bin',
      size: 100,
      atMs: NOW - 2000,
      receiveState: 'received',
    },
  ]);

  expect(visibleText(renderer)).toContain('部分送达 1/2');
  expect(visibleText(renderer)).toContain('发送中 1/2');
  const incomingStatus = renderer.root.findAll((node) => node.props.testID === 'content-row-status-file-incoming');
  expect(incomingStatus.length).toBeGreaterThan(0);
  expect(incomingStatus[0].props.children).toBe('已接收');

  await act(async () => {
    renderer.unmount();
  });
});

test('clipboard rows show the same aggregate status and received state', async () => {
  const renderer = await renderHistory([
    {
      id: 'clip-out',
      direction: 'out',
      kind: 'text',
      text: '群发剪贴板内容',
      atMs: NOW,
      deliveryState: 'partial_delivered',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered' },
        [DEVICE_B_HEX]: { state: 'failed', reason: 'retry_limit' },
      },
    },
    {
      id: 'clip-in',
      direction: 'in',
      kind: 'text',
      text: '收到的剪贴板内容',
      from: DEVICE_B_HEX.slice(0, 8),
      atMs: NOW - 1000,
      receiveState: 'received',
    },
  ]);

  expect(visibleText(renderer)).toContain('部分送达 1/2');
  const incomingStatus = renderer.root.findAll((node) => node.props.testID === 'content-row-status-clip-in');
  expect(incomingStatus.length).toBeGreaterThan(0);
  expect(incomingStatus[0].props.children).toBe('已接收');

  await act(async () => {
    renderer.unmount();
  });
});

test('mobile status text colors follow the same outcome semantics as desktop', () => {
  expect(transferStatusColor('delivered')).toBe(C.moss);
  expect(transferStatusColor('sending')).toBe(C.gold);
  expect(transferStatusColor('failed')).toBe(C.danger);
  expect(transferStatusColor('cancelled')).toBe(C.muted);
  expect(transferReceiveStatusColor('received')).toBe(C.moss);
  expect(transferReceiveStatusColor('failed')).toBe(C.danger);
  expect(transferReceiveStatusColor('cancelled')).toBe(C.muted);
});

test('pinned rows keep chronological order and pinned-only filter isolates them', async () => {
  const renderer = await renderHistory();
  const rowIds = renderer.root
    .findAll(
      (node) =>
        typeof node.props.testID === 'string' &&
        node.props.testID.startsWith('content-row-') &&
        !node.props.testID.startsWith('content-row-body-'),
    )
    .map((node) => node.props.testID);

  expect(rowIds[0]).toBe('content-row-text-1');
  expect(rowIds.indexOf('content-row-link-1')).toBeGreaterThan(rowIds.indexOf('content-row-text-1'));
  expect(
    renderer.root.findAll((node) => node.props.testID === 'content-pinned-link-1' && node.props.name === 'pin'),
  ).toHaveLength(1);
  expect(renderer.root.findAll((node) => node.props.testID === 'content-pinned-text-1')).toHaveLength(0);

  const pinnedRow = renderer.root.findAll((node) => node.props.testID === 'content-row-link-1')[0];
  const titleRow = pinnedRow.findAll((node) => node.props.testID === 'content-title-row-link-1')[0];
  expect(
    titleRow.findAll((node) => node.props.testID === 'content-pinned-link-1' && node.props.name === 'pin'),
  ).toHaveLength(1);
  expect(pinnedRow.findAll((node) => node.props.children === '已置顶')).toHaveLength(0);

  const pinnedOnly = renderer.root.findAll(
    (node) => node.props.testID === 'content-pinned-only' && typeof node.props.onPress === 'function',
  )[0];
  expect(pinnedOnly).toBeTruthy();
  await act(async () => {
    pinnedOnly.props.onPress();
  });
  const filteredRowIds = renderer.root
    .findAll(
      (node) =>
        typeof node.props.testID === 'string' &&
        node.props.testID.startsWith('content-row-') &&
        !node.props.testID.startsWith('content-row-body-'),
    )
    .map((node) => node.props.testID);
  expect([...new Set(filteredRowIds)]).toEqual(['content-row-link-1']);
  expect(visibleText(renderer)).not.toContain('普通文本');

  await act(async () => {
    renderer.unmount();
  });
});

test('outgoing content shows per-device delivery records in the detail page', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'out-1');

  const page = visibleText(renderer);
  expect(page).toContain('传送记录');
  expect(page).toContain('MacBookPro');
  expect(page).toContain('Pixel 9');
  expect(page).toContain('已送达');
  expect(page).toContain('已拒绝');
  expect(page).not.toContain('接收方关闭了这类内容的接收。');
  expect(renderer.root.findAll((node) => node.props.testID === 'content-delivery-records')).not.toHaveLength(0);
  expect(
    renderer.root.findAll((node) => node.props.testID === `content-delivery-peer-${DEVICE_A_HEX}`),
  ).not.toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('file delivery details list per-device terminal permission failures', async () => {
  const renderer = await renderHistory([
    {
      id: 'out-file-1',
      direction: 'out',
      kind: 'file',
      name: 'video.mp4',
      size: 2048,
      atMs: NOW,
      deliveryState: 'pending',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered' },
        [DEVICE_B_HEX]: { state: 'rejected', reason: 'receive_disabled' },
      },
    },
  ]);
  await openRow(renderer, 'out-file-1');

  const delivered = renderer.root.findAll((node) => node.props.testID === `content-delivery-peer-${DEVICE_A_HEX}`)[0];
  expect(delivered).toBeTruthy();
  expect(delivered.findAll((node) => node.props.children === '已送达')).not.toHaveLength(0);

  const rejected = renderer.root.findAll((node) => node.props.testID === `content-delivery-peer-${DEVICE_B_HEX}`)[0];
  expect(rejected).toBeTruthy();
  expect(rejected.findAll((node) => node.props.children === '已拒绝')).not.toHaveLength(0);
  expect(rejected.findAll((node) => node.props.children === '接收方关闭了这类内容的接收。')).toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('content category filters stay in one horizontal scrolling row', async () => {
  const renderer = await renderHistory();
  const strip = renderer.root.findAll(
    (node) => node.props.testID === 'content-category-scroll' && node.props.horizontal === true,
  )[0];
  expect(strip).toBeTruthy();
  expect(strip.props.showsHorizontalScrollIndicator).toBe(false);
  expect('flexWrap' in StyleSheet.flatten(historyStyles.filterRow)).toBe(false);

  const filters = [
    ...new Set(
      strip
        .findAll(
          (node) =>
            node.props.accessibilityRole === 'tab' &&
            typeof node.props.testID === 'string' &&
            node.props.testID.startsWith('content-category-'),
        )
        .map((node) => node.props.testID),
    ),
  ];
  expect(filters).toContain('content-category-all');
  expect(filters.length).toBeGreaterThan(2);

  await act(async () => {
    renderer.unmount();
  });
});

test('clearing content history is separated from the search field', async () => {
  const renderer = await renderHistory();
  const toolbar = renderer.root.findAll((node) => node.props.testID === 'content-search-toolbar')[0];
  expect(
    toolbar.findAll(
      (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === '清空内容记录',
    ),
  ).toHaveLength(0);
  expect(
    renderer.root.findAll(
      (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === '清空内容记录',
    ).length,
  ).toBeGreaterThan(0);
  expect(visibleText(renderer)).toContain('清空内容记录');

  await act(async () => {
    renderer.unmount();
  });
});

test('detail content precedes metadata and delivery records while actions stay fixed', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'out-1');

  const body = renderer.root
    .findAll((node) => node.props.testID === 'page-scroll-body')
    .find((candidate) => candidate.findAll((node) => node.props.testID === 'content-detail-info').length > 0);
  const footer = renderer.root
    .findAll((node) => node.props.testID === 'page-scroll-footer')
    .find((candidate) => candidate.findAll((node) => node.props.testID === 'content-detail-actions').length > 0);
  expect(body).toBeTruthy();
  expect(footer).toBeTruthy();

  const sectionOrder = [
    ...new Set(
      (body as NonNullable<typeof body>)
        .findAll((node) =>
          ['content-detail-info', 'content-delivery-records', 'content-detail-content'].includes(node.props.testID),
        )
        .map((node) => node.props.testID),
    ),
  ];
  expect(sectionOrder).toEqual(['content-detail-content', 'content-detail-info', 'content-delivery-records']);

  const actionsIn = (root: ReactTestRenderer.ReactTestInstance) =>
    root.findAll((node) => node.props.testID === 'content-detail-actions');
  expect(actionsIn(body as ReactTestRenderer.ReactTestInstance)).toHaveLength(0);
  expect(actionsIn(footer as ReactTestRenderer.ReactTestInstance).length).toBeGreaterThan(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('older outgoing content falls back to the aggregate delivery record', async () => {
  const renderer = await renderHistory([
    {
      id: 'legacy-out',
      direction: 'out',
      kind: 'text',
      text: '没有逐设备记录的旧内容',
      deliveryState: 'delivered',
      atMs: NOW,
    },
  ]);
  await openRow(renderer, 'legacy-out');

  const page = visibleText(renderer);
  expect(page).toContain('传送记录');
  expect(page).toContain('全部设备');
  expect(page).toContain('已送达');

  await act(async () => {
    renderer.unmount();
  });
});

test('file delivery details show recipient-declined status and retry count without a reason', async () => {
  const renderer = await renderHistory([
    {
      id: 'out-file-declined',
      direction: 'out',
      kind: 'file',
      name: 'declined.mp4',
      size: 4096,
      atMs: NOW,
      deliveryState: 'rejected',
      deliveryReason: 'recipient_declined',
      deliveryPeers: {
        [DEVICE_B_HEX]: {
          state: 'declined',
          reason: 'recipient_declined',
          retryCount: 3,
        },
      },
    },
  ]);
  await openRow(renderer, 'out-file-declined');

  const page = visibleText(renderer);
  expect(page).toContain('已重试 3 次');
  expect(page).toContain('已拒收');
  expect(page).not.toContain('接收方已拒收该文件。');

  await act(async () => {
    renderer.unmount();
  });
});

test('retry count is hidden for delivered recipients and zero retries', async () => {
  const renderer = await renderHistory([
    {
      id: 'out-file-delivered-retried',
      direction: 'out',
      kind: 'file',
      name: 'delivered.mp4',
      size: 4096,
      atMs: NOW,
      deliveryState: 'pending',
      deliveryPeers: {
        [DEVICE_A_HEX]: { state: 'delivered', retryCount: 5 },
        [DEVICE_B_HEX]: { state: 'pending', retryCount: 0 },
      },
    },
  ]);
  await openRow(renderer, 'out-file-delivered-retried');

  expect(visibleText(renderer)).not.toContain('已重试');

  await act(async () => {
    renderer.unmount();
  });
});

test('a legacy retry count is clamped to the configured retry budget', async () => {
  const renderer = await renderHistory([
    {
      id: 'out-file-legacy-retry-count',
      direction: 'out',
      kind: 'file',
      name: 'legacy-retry.bin',
      size: 4096,
      atMs: NOW,
      deliveryState: 'failed',
      deliveryReason: 'retry_limit',
      deliveryPeers: {
        [DEVICE_A_HEX]: {
          state: 'failed',
          reason: 'retry_limit',
          retryCount: 6,
        },
      },
    },
  ]);
  await openRow(renderer, 'out-file-legacy-retry-count');

  expect(visibleText(renderer)).toContain('已重试 5 次');
  expect(visibleText(renderer)).not.toContain('已重试 6 次');

  await act(async () => {
    renderer.unmount();
  });
});

test('a sender-side cancellation shows its status without a reason', async () => {
  const renderer = await renderHistory([
    {
      id: 'out-file-recipient-cancelled',
      direction: 'out',
      kind: 'file',
      name: 'cancelled.mp4',
      size: 4096,
      atMs: NOW,
      deliveryState: 'cancelled',
      deliveryReason: 'recipient_cancelled',
      deliveryPeers: {
        [DEVICE_B_HEX]: {
          state: 'cancelled',
          reason: 'recipient_cancelled',
        },
      },
    },
  ]);
  await openRow(renderer, 'out-file-recipient-cancelled');

  const page = visibleText(renderer);
  expect(page).toContain('已取消');
  expect(page).not.toContain('接收方已取消接收该文件。');

  await act(async () => {
    renderer.unmount();
  });
});

test('incoming history details show declined and cancelled receive states', async () => {
  const renderer = await renderHistory([
    {
      id: 'in-file-declined',
      direction: 'in',
      kind: 'file',
      name: 'declined.mp4',
      size: 4096,
      atMs: NOW,
      originDevice: DEVICE_B_HEX,
      receiveState: 'declined',
    },
  ]);
  await openRow(renderer, 'in-file-declined');

  const page = visibleText(renderer);
  expect(page).toContain('接收状态');
  expect(page).toContain('已拒收');

  await act(async () => {
    renderer.unmount();
  });
});

test('incoming detail keeps receive state and the localized manual-decline reason', async () => {
  const renderer = await renderHistory([
    {
      id: 'in-file-self-declined',
      direction: 'in',
      kind: 'file',
      name: 'declined.mp4',
      size: 4096,
      atMs: NOW,
      originDevice: DEVICE_A_HEX,
      receiveState: 'declined',
      receiveReason: 'declined',
    },
  ]);
  await openRow(renderer, 'in-file-self-declined');

  const page = visibleText(renderer);
  expect(page).toContain('接收状态');
  expect(page).toContain('已拒收');
  expect(page).toContain('原因');
  expect(page).toContain('你已拒收该文件。');

  await act(async () => {
    renderer.unmount();
  });
});

test('incoming detail falls back to the durable file projection for status and reason', async () => {
  const renderer = await renderHistory(
    [
      {
        id: 'incoming-origin-row',
        direction: 'in',
        kind: 'file',
        name: 'declined-from-ledger.mp4',
        size: 4096,
        atMs: NOW,
        originId: '11'.repeat(16),
        originDevice: DEVICE_A_HEX,
      },
    ],
    {
      fileTransfers: [
        {
          transferId: '22'.repeat(16),
          transferIds: ['22'.repeat(16)],
          direction: 'in',
          state: 'rejected',
          originId: '11'.repeat(16),
          originDevice: DEVICE_A_HEX,
          name: 'declined-from-ledger.mp4',
          size: 4096,
          bytesDone: 0,
          createdAtMs: NOW,
          updatedAtMs: NOW,
          targets: [],
          deliveryPeers: {},
          receiveState: 'declined',
          receiveReason: 'declined',
        },
      ],
    },
  );
  await openRow(renderer, 'incoming-origin-row');

  const page = visibleText(renderer);
  expect(page).toContain('接收状态');
  expect(page).toContain('已拒收');
  expect(page).toContain('原因');
  expect(page).toContain('你已拒收该文件。');

  await act(async () => {
    renderer.unmount();
  });
});

test('long content is shown in full at the end of the scrollable detail page', async () => {
  const longText = '这是一段很长的剪贴板内容。'.repeat(400);
  const renderer = await renderHistory([
    {
      id: 'long-text',
      direction: 'local',
      kind: 'text',
      text: longText,
      atMs: NOW,
    },
  ]);
  await openRow(renderer, 'long-text');

  expect(visibleText(renderer)).toContain(longText);

  await act(async () => {
    renderer.unmount();
  });
});

test('shared image files use the image visual and category instead of a file row', async () => {
  (resolveLocalFileUri as jest.Mock).mockResolvedValue('content://media/external/downloads/42');
  const renderer = await renderHistory([
    {
      id: 'image-file',
      direction: 'in',
      kind: 'file',
      name: 'IMG_20261226.jpg',
      mime: 'image/jpeg',
      size: 4096,
      path: 'Downloads/Necto/IMG_20261226.jpg',
      atMs: NOW,
      from: '01020304',
    },
  ]);

  expect(renderer.root.findAll((node) => node.props.testID === 'content-visual-image')).not.toHaveLength(0);
  expect(renderer.root.findAll((node) => node.props.testID === 'content-visual-file')).toHaveLength(0);
  const thumbnail = renderer.root.findAll((node) => node.props.testID === 'content-visual-image-preview')[0];
  expect(thumbnail).toBeTruthy();
  expect(thumbnail.props.source).toEqual({
    uri: 'content://media/external/downloads/42',
  });
  expect(resolveLocalFileUri).toHaveBeenCalledWith('Downloads/Necto/IMG_20261226.jpg');
  const row = renderer.root.findAll((node) => node.props.testID === 'content-row-image-file')[0];
  // The category is now an icon tone; it stays available to screen readers
  // through the row accessibility hint instead of a second text chip.
  expect(
    row.findAll(
      (node) => typeof node.props.accessibilityHint === 'string' && node.props.accessibilityHint.includes('图片'),
    ).length,
  ).toBeGreaterThan(0);
  expect(visibleText(renderer)).toContain('IMG_20261226.jpg');

  await openRow(renderer, 'image-file');
  const preview = renderer.root.findAll((node) => node.props.testID === 'content-detail-image')[0];
  expect(preview).toBeTruthy();
  expect(preview.props.source).toEqual({
    uri: 'content://media/external/downloads/42',
  });
  expect(visibleText(renderer)).toContain('保存位置');
  expect(visibleText(renderer)).toContain('Downloads/Necto/IMG_20261226.jpg');

  await act(async () => {
    renderer.unmount();
  });
});

test('swipe actions stay hidden until revealed and use share instead of copy for files', async () => {
  const renderer = await renderHistory();
  // Lazy tray: before any swipe the action buttons are not built at all.
  expect(findAction(renderer, 'content-share-file-1')).toBeUndefined();
  expect(findAction(renderer, 'content-copy-text-1')).toBeUndefined();
  expect(findAction(renderer, 'content-copy-file-1')).toBeUndefined();

  await revealActions(renderer, 'file-1');
  expect(findAction(renderer, 'content-share-file-1')).toBeTruthy();
  expect(isVisible(findAction(renderer, 'content-share-file-1'))).toBe(true);
  expect(
    renderer.root.findAll(
      (node) => node.props.testID === 'content-row-body-file-1' && node.props.accessibilityState?.expanded === true,
    ),
  ).not.toHaveLength(0);

  await act(async () => {
    findAction(renderer, 'content-share-file-1').props.onPress();
    await Promise.resolve();
  });
  expect(shareLocalFile).toHaveBeenCalledWith('/Download/Necto/报告.pdf');
  expect(isVisible(findAction(renderer, 'content-share-file-1'))).toBe(false);

  await act(async () => {
    renderer.unmount();
  });
});

test('image and colour rows use the actual content as their visual', async () => {
  const renderer = await renderHistory();

  const thumbnail = renderer.root.findAll((node) => node.props.testID === 'content-visual-image-preview')[0];
  expect(thumbnail).toBeTruthy();
  expect(thumbnail.props.source).toEqual({
    uri: `data:image/png;base64,${IMAGE_BASE64}`,
  });
  expect(renderer.root.findAll((node) => node.props.testID === 'content-visual-image')).not.toHaveLength(0);

  const swatch = renderer.root.findAll((node) => node.props.testID === 'content-visual-color-swatch')[0];
  expect(swatch).toBeTruthy();
  expect(StyleSheet.flatten(swatch.props.style).backgroundColor).toBe('#d65a3a');

  await act(async () => {
    renderer.unmount();
  });
});

test('colour rows open a detail page showing the colour itself', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'color-1');

  expect(visibleText(renderer)).toContain('内容详情');
  expect(visibleText(renderer)).toContain('颜色');
  expect(visibleText(renderer)).toContain('#d65a3a');
  const detailSwatch = renderer.root.findAll((node) => node.props.testID === 'content-detail-color-swatch')[0];
  expect(detailSwatch).toBeTruthy();
  expect(StyleSheet.flatten(detailSwatch.props.style).backgroundColor).toBe('#d65a3a');

  await act(async () => {
    renderer.unmount();
  });
});

test('image rows open a detail page with the full image preview', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'image-1');

  expect(visibleText(renderer)).toContain('内容详情');
  expect(visibleText(renderer)).toContain('PNG 图片');
  const preview = renderer.root.findAll((node) => node.props.testID === 'content-detail-image')[0];
  expect(preview).toBeTruthy();
  expect(preview.props.source).toEqual({
    uri: `data:image/png;base64,${IMAGE_BASE64}`,
  });

  await act(async () => {
    renderer.unmount();
  });
});

test('detail back button keeps the compact chevron size', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'text-1');

  const backButton = findButton(renderer, '返回内容');
  const chevron = backButton.findAll((node) => node.props.name === 'chevron-left')[0];
  expect(chevron).toBeTruthy();
  expect(chevron.props.size).toBe(15);

  await act(async () => {
    renderer.unmount();
  });
});

test('file rows open a detail page with path, size and file actions', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'file-1');

  const page = visibleText(renderer);
  expect(page).toContain('内容详情');
  expect(page).toContain('报告.pdf');
  expect(page).toContain('保存位置');
  expect(page).toContain('/Download/Necto/报告.pdf');
  expect(page).toContain('大小');
  expect(page).toContain('2.0 KB');
  expect(findButton(renderer, '复制这个文件的保存路径')).toBeTruthy();

  await act(async () => {
    findButton(renderer, '返回内容').props.onPress();
  });
  expect(findTab(renderer, 'content').props['aria-selected']).toBe(true);

  await act(async () => {
    renderer.unmount();
  });
});

test('file detail shares the saved file while keeping copy-path available', async () => {
  const renderer = await renderHistory();
  await openRow(renderer, 'file-1');
  const actionsRoot = renderer.root.findAll((node) => node.props.testID === 'content-detail-actions')[0];
  const share = actionsRoot.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '分享 报告.pdf' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(share).toBeTruthy();
  await act(async () => {
    share.props.onPress();
    await Promise.resolve();
  });
  expect(shareLocalFile).toHaveBeenCalledWith('/Download/Necto/报告.pdf');
  expect(findButton(renderer, '复制这个文件的保存路径')).toBeTruthy();

  await act(async () => {
    renderer.unmount();
  });
});

test('a local clipboard record can be sent again from its detail page', async () => {
  const resend = jest.spyOn(runtime, 'confirmSendHistoryEntry').mockResolvedValue(undefined);
  const renderer = await renderHistory([
    {
      id: 'local-resend-1',
      direction: 'local',
      kind: 'text',
      text: '再发一次',
      atMs: NOW,
      originDevice: 'a'.repeat(32),
    },
  ]);
  await openRow(renderer, 'local-resend-1');
  const button = findButton(renderer, '再次发送这条记录');
  expect(button).toBeTruthy();
  await act(async () => {
    await button.props.onPress();
  });
  expect(resend).toHaveBeenCalledWith('local-resend-1');

  await act(async () => {
    renderer.unmount();
  });
});

test('outgoing file detail shows live per-recipient progress and cancels only that recipient', async () => {
  const originId = 'ab'.repeat(16);
  const cancelTarget = jest.spyOn(runtime, 'cancelFileTarget').mockImplementation(() => undefined);
  const cancelAll = jest.spyOn(runtime, 'cancelFileTransfer').mockImplementation(() => undefined);
  const renderer = await renderHistory(
    [
      {
        id: 'out-live-file',
        direction: 'out',
        kind: 'file',
        name: '大视频.mp4',
        size: 1000,
        originId,
        atMs: NOW,
        deliveryState: 'sending',
        deliveryPeers: {
          [DEVICE_A_HEX]: { state: 'sending' },
          [DEVICE_B_HEX]: { state: 'pending' },
        },
      },
    ],
    {
      fileTransfers: [
        {
          transferId: 'share-attempt-1',
          transferIds: ['share-attempt-1'],
          direction: 'out',
          state: 'active',
          originId,
          name: '大视频.mp4',
          size: 1000,
          bytesDone: 500,
          createdAtMs: NOW,
          updatedAtMs: NOW,
          deliveryState: 'sending',
          deliveryPeers: {
            [DEVICE_A_HEX]: {
              state: 'sending',
              updatedAtMs: NOW,
              copies: { 'share-attempt-1': { state: 'sending', updatedAtMs: NOW } },
            },
            [DEVICE_B_HEX]: {
              state: 'pending',
              updatedAtMs: NOW,
              copies: { 'share-attempt-1': { state: 'pending', updatedAtMs: NOW } },
            },
          },
          targets: [
            {
              peerId: DEVICE_A_HEX,
              peerName: 'MacBookPro',
              state: 'sending',
              retryCount: 0,
              retryLimit: 5,
              updatedAtMs: NOW,
              bytesDone: 500,
              nextTryMs: 0,
              route: 'lan',
              transferIds: ['share-attempt-1'],
            },
            {
              peerId: DEVICE_B_HEX,
              peerName: 'Pixel 9',
              state: 'pending',
              retryCount: 0,
              retryLimit: 5,
              updatedAtMs: NOW,
              bytesDone: 0,
              nextTryMs: 0,
              route: 'lan',
              transferIds: ['share-attempt-1'],
            },
          ],
        },
      ],
    },
  );
  await openRow(renderer, 'out-live-file');
  expect(visibleText(renderer)).toContain('已送达 0/2');
  const peerA = renderer.root.findAll((node) => node.props.testID === `content-delivery-peer-${DEVICE_A_HEX}`)[0];
  const targetProgress = peerA.findAll(
    (node) => node.props.accessibilityRole === 'progressbar' && node.props.accessibilityValue?.now === 50,
  )[0];
  expect(targetProgress).toBeTruthy();

  const targetCancel = renderer.root.findAll(
    (node) => node.props.testID === `content-cancel-target-${DEVICE_A_HEX}` && typeof node.props.onPress === 'function',
  )[0];
  expect(targetCancel).toBeTruthy();
  await act(async () => {
    targetCancel.props.onPress();
  });
  expect(cancelTarget).toHaveBeenCalledWith(originId, DEVICE_A_HEX);

  const cancelShare = renderer.root.findAll(
    (node) => node.props.testID === 'content-cancel-share' && typeof node.props.onPress === 'function',
  )[0];
  expect(cancelShare).toBeTruthy();
  await act(async () => {
    cancelShare.props.onPress();
  });
  expect(cancelAll).toHaveBeenCalledTimes(1);

  await act(async () => {
    renderer.unmount();
  });
});

test('outgoing file detail still lists connected recipients before the peer map aggregates', async () => {
  // A freshly planned direct send commits its target rows to the durable
  // ledger before the aggregated deliveryPeers projection is rebuilt. The
  // connected phone must still appear from the target rows, not collapse
  // into an “all devices” aggregate row.
  const originId = 'cd'.repeat(16);
  const renderer = await renderHistory(
    [
      {
        id: 'out-fresh-file',
        direction: 'out',
        kind: 'file',
        name: '新发送.mp4',
        size: 1000,
        originId,
        atMs: NOW,
        deliveryState: 'sending',
      },
    ],
    {
      fileTransfers: [
        {
          transferId: 'share-attempt-2',
          transferIds: ['share-attempt-2'],
          direction: 'out',
          state: 'active',
          originId,
          name: '新发送.mp4',
          size: 1000,
          bytesDone: 0,
          createdAtMs: NOW,
          updatedAtMs: NOW,
          deliveryState: 'sending',
          deliveryPeers: {},
          targets: [
            {
              peerId: DEVICE_B_HEX,
              peerName: 'Pixel 9',
              state: 'pending',
              retryCount: 0,
              retryLimit: 5,
              updatedAtMs: NOW,
              bytesDone: 0,
              nextTryMs: 0,
              route: 'lan',
              transferIds: ['share-attempt-2'],
            },
          ],
        },
      ],
    },
  );
  await openRow(renderer, 'out-fresh-file');

  const page = visibleText(renderer);
  expect(page).toContain('传送记录');
  expect(page).toContain('Pixel 9');
  expect(page).toContain('待发送');
  expect(page).not.toContain('全部设备');
  expect(
    renderer.root.findAll((node) => node.props.testID === `content-delivery-peer-${DEVICE_B_HEX}`),
  ).not.toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('incoming file detail shows live progress and can decline the transfer', async () => {
  const decline = jest.spyOn(runtime, 'declineIncomingTransfer').mockResolvedValue(true);
  const renderer = await renderHistory(
    [
      {
        id: 'in-live-file',
        direction: 'in',
        kind: 'file',
        name: '手机视频.mp4',
        size: 1000,
        atMs: NOW,
        originDevice: DEVICE_A_HEX,
      },
    ],
    {
      incomingTransfers: [
        {
          id: 'in-live-file',
          senderId: DEVICE_A_HEX,
          senderName: 'MacBookPro',
          name: '手机视频.mp4',
          size: 1000,
          receivedBytes: 400,
          receivedChunks: 1,
          chunkCount: 3,
          phase: 'receiving',
          source: 'lan',
        },
      ],
    },
  );
  await openRow(renderer, 'in-live-file');
  const page = visibleText(renderer);
  expect(page).toContain('正在接收 手机视频.mp4');
  expect(page).toContain('1/3 个分块');
  expect(page).toContain('来自 MacBookPro');
  const progress = renderer.root.findAll(
    (node) => node.props.accessibilityRole === 'progressbar' && node.props.accessibilityValue?.now === 40,
  )[0];
  expect(progress).toBeTruthy();

  const declineButton = findButton(renderer, '拒收 手机视频.mp4');
  expect(declineButton).toBeTruthy();
  await act(async () => {
    await declineButton.props.onPress();
  });
  expect(decline).toHaveBeenCalledWith('in-live-file');

  await act(async () => {
    renderer.unmount();
  });
});

test('incoming file detail localizes a persisted receive reason', async () => {
  const renderer = await renderHistory([
    {
      id: 'in-checksum-failed',
      direction: 'in',
      kind: 'file',
      name: '损坏.bin',
      size: 4096,
      atMs: NOW,
      originDevice: DEVICE_A_HEX,
      receiveState: 'failed',
      receiveReason: 'checksum_mismatch',
    },
  ]);
  await openRow(renderer, 'in-checksum-failed');
  expect(visibleText(renderer)).toContain('文件完整性校验失败。');
  expect(visibleText(renderer)).not.toContain('checksum_mismatch');

  await act(async () => {
    renderer.unmount();
  });
});

test('a sensitive current-clipboard sync reports that it stayed local', async () => {
  const syncClipboard = jest.spyOn(runtime, 'sendClipboardRich').mockResolvedValue('saved-local');
  const renderer = await renderHistory();
  const syncButton = findButton(renderer, '发送当前剪贴板');
  expect(syncButton).toBeTruthy();

  await act(async () => {
    await syncButton.props.onPress();
    await Promise.resolve();
  });

  expect(syncClipboard).toHaveBeenCalledTimes(1);
  const serialized = JSON.stringify(renderer.toJSON());
  expect(serialized).toContain('这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。');
  expect(serialized).not.toContain('已同步当前剪贴板内容。');

  await act(async () => {
    renderer.unmount();
  });
});
