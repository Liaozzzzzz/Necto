import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Layout from '@/Layout';
import type { RuntimeSnapshot } from '@/services/runtime';
import type { HistoryEntry } from '@/services/serialization';
import type { ProjectedFileTransfer } from '@necto/core-ts';
import { visibleText } from '../test-utils/visibility';
import taskStyles from '@/pages/tasks/styles';

jest.mock('@/services/share', () => ({
  shareLocalFile: jest.fn(async () => undefined),
}));
jest.mock('@/services/local-file-uri', () => ({
  resolveLocalFileUri: jest.fn(async () => null),
}));

const NOW = 1_800_000_000_000;
const PEER = '22'.repeat(16);
const PEER_BYTES = Uint8Array.from({ length: 16 }, () => 0x22);
type PeerRecord = NonNullable<HistoryEntry['deliveryPeers']>[string];

test('task management metadata wraps inside narrow cards', () => {
  expect(taskStyles.taskFoot.flexWrap).toBe('wrap');
  expect(taskStyles.taskDetail.flexShrink).toBe(1);
});

function outgoingFile(
  id: string,
  name: string,
  record: PeerRecord,
  deliveryState: HistoryEntry['deliveryState'],
): HistoryEntry {
  return {
    id,
    originId: id,
    direction: 'out',
    kind: 'file',
    name,
    size: 1024,
    atMs: NOW,
    deliveryState,
    deliveryPeers: { [PEER]: record },
  };
}

function projectedFile(
  id: string,
  name: string,
  state: NonNullable<HistoryEntry['deliveryState']>,
  retryCount = 0,
  reason?: string,
): ProjectedFileTransfer {
  return {
    transferId: id,
    transferIds: [id],
    direction: 'out',
    state: 'active',
    originId: id,
    name,
    size: 1024,
    bytesDone: 0,
    createdAtMs: NOW,
    updatedAtMs: NOW,
    deliveryState: state,
    deliveryPeers: {
      [PEER]: {
        state,
        ...(reason ? { reason } : {}),
        retryCount,
        updatedAtMs: NOW,
        copies: { [id]: { state, retryCount, updatedAtMs: NOW } },
      },
    },
    targets: [
      {
        peerId: PEER,
        peerName: 'Office PC',
        state,
        ...(reason ? { reason } : {}),
        retryCount,
        retryLimit: 5,
        updatedAtMs: NOW,
        bytesDone: 0,
        nextTryMs: 0,
        route: 'lan',
        transferIds: [id],
      },
    ],
  };
}

function snapshot(): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: '11'.repeat(16),
    model: 'Test phone',
    deviceName: 'Test phone',
    devices: [
      {
        deviceId: PEER_BYTES,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 1,
      },
    ],
    history: [
      outgoingFile(
        'active-file',
        '正在上传.bin',
        {
          state: 'sending',
          retryCount: 0,
        },
        'sending',
      ),
      outgoingFile(
        'retrying-file',
        '等待重试.bin',
        {
          state: 'pending',
          retryCount: 2,
        },
        'pending',
      ),
      outgoingFile(
        'completed-file',
        '已经完成.bin',
        {
          state: 'delivered',
          retryCount: 5,
        },
        'delivered',
      ),
      outgoingFile(
        'failed-file',
        '失败文件.bin',
        {
          state: 'failed',
          reason: 'retry_limit',
          retryCount: 5,
        },
        'failed',
      ),
    ],
    fileTransfers: [
      projectedFile('active-file', '正在上传.bin', 'sending'),
      projectedFile('retrying-file', '等待重试.bin', 'pending', 2),
      projectedFile('completed-file', '已经完成.bin', 'delivered', 5),
      projectedFile('failed-file', '失败文件.bin', 'failed', 5, 'retry_limit'),
    ],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    fileRetryCount: 5,
  };
}

function pressable(renderer: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return renderer.root.findAll((node) => node.props.testID === testID && typeof node.props.onPress === 'function')[0];
}

test('content tab opens task manager with active and retrying filters selected by default', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  const tree = renderer;

  const contentTab = tree.root.findAll(
    (node) =>
      node.props.testID === 'tab-content' &&
      node.props['aria-selected'] !== undefined &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(contentTab).toBeTruthy();
  await act(async () => {
    contentTab.props.onPress();
  });

  const page = visibleText(tree);
  expect(page).toContain('任务管理');
  expect(page).toContain('进行中 1 · 待重试 1');

  const entry = pressable(tree, 'content-open-task-manager');
  expect(entry).toBeTruthy();
  await act(async () => {
    entry.props.onPress();
  });
  expect(tree.root.findAll((node) => node.props.testID === 'sync-tasks-screen')).not.toHaveLength(0);

  let text = visibleText(tree);
  expect(text).toContain('正在上传.bin');
  expect(text).toContain('发送给 Office PC');
  expect(text).toContain('1.0 KB');
  expect(text).toContain('已重试 2/5 次');
  expect(text).toContain('等待重试.bin');
  expect(text).toContain('已重试 2/5 次');
  expect(text).not.toContain('已经完成.bin');
  expect(text).not.toContain('失败文件.bin');
  expect(pressable(tree, 'sync-task-filter-active').props.accessibilityState).toMatchObject({ selected: true });
  expect(pressable(tree, 'sync-task-filter-retrying').props.accessibilityState).toMatchObject({ selected: true });
  expect(pressable(tree, 'sync-task-filter-completed').props.accessibilityState).toMatchObject({ selected: false });

  await act(async () => {
    pressable(tree, 'sync-task-filter-completed').props.onPress();
  });
  text = visibleText(tree);
  expect(text).toContain('已经完成.bin');
  expect(text).not.toContain('失败文件.bin');
  expect(text).not.toContain('已重试 5/5 次');

  await act(async () => {
    pressable(tree, 'sync-task-filter-active').props.onPress();
  });
  text = visibleText(tree);
  expect(text).toContain('等待重试.bin');
  expect(text).toContain('已经完成.bin');

  await act(async () => {
    pressable(tree, 'sync-task-filter-failed').props.onPress();
  });
  text = visibleText(tree);
  expect(text).toContain('失败文件.bin');
  expect(text).toContain('已达到最大重试次数。');

  await act(async () => {
    tree.unmount();
  });
});
