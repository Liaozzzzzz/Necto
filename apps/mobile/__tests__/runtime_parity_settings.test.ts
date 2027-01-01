import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@/services/native', () => ({
  nectoNative: {
    getDeviceModel: jest.fn(async () => 'Pixel 9'),
    sealSecret: jest.fn(async (plain: string) => `sealed:${plain}`),
    unsealSecret: jest.fn(async (blob: string) => blob.replace(/^sealed:/, '')),
    historyLoad: jest.fn(async () => []),
    historyReplaceAll: jest.fn(async () => 1),
    updateStatus: jest.fn(async () => undefined),
    isIgnoringBatteryOptimizations: jest.fn(async () => false),
    isNotificationListenerEnabled: jest.fn(async () => true),
  },
  quicBridge: null,
}));

import { MobileRuntime, pruneHistoryEntries } from '@/services/runtime';
import type { HistoryEntry } from '@/services/serialization';

const SETTINGS_KEY = 'necto.settings.v1';

function entry(id: string, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id,
    direction: 'local',
    kind: 'text',
    text: id,
    atMs: Date.now(),
    ...overrides,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('clipboard retention keeps files and pins and applies days/items to unpinned text', () => {
  const now = 1_800_000_000_000;
  const old = now - 40 * 24 * 60 * 60 * 1000;
  const history = [
    entry('newest', { atMs: now }),
    entry('second', { atMs: now - 1000 }),
    entry('third', { atMs: now - 2000 }),
    entry('old', { atMs: old }),
    entry('pinned', { atMs: old, pinned: true }),
    entry('file', { kind: 'file', atMs: old }),
  ];
  expect(pruneHistoryEntries(history, 30, 2, now).map((item) => item.id)).toEqual([
    'newest',
    'second',
    'pinned',
    'file',
  ]);
  expect(pruneHistoryEntries(history, 0, 0, now)).toHaveLength(history.length);
});

test('device name is editable and retention policy persists and prunes', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();
  await runtime.setDeviceName('  书房手机  ');
  expect(runtime.getSnapshot().deviceName).toBe('书房手机');
  expect(JSON.parse((await AsyncStorage.getItem(SETTINGS_KEY)) ?? '{}').deviceName).toBe('书房手机');
  await expect(runtime.setDeviceName('   ')).rejects.toThrow('设备名称');

  const internal = runtime as unknown as { history: HistoryEntry[] };
  const now = Date.now();
  internal.history = [
    entry('keep', { atMs: now }),
    entry('old', { atMs: now - 10 * 24 * 60 * 60 * 1000 }),
    entry('pinned', { atMs: now - 10 * 24 * 60 * 60 * 1000, pinned: true }),
  ];
  await runtime.setRetentionPolicy(1, 1);
  expect(runtime.getSnapshot().retentionDays).toBe(1);
  expect(runtime.getSnapshot().retentionItems).toBe(1);
  expect(runtime.getSnapshot().history.map((item) => item.id)).toEqual(['keep', 'pinned']);
});

test('timed pause records an expiry and manual resume clears it', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();
  await runtime.pause(5);
  expect(runtime.getSnapshot().phase).toBe('paused');
  const until = runtime.getSnapshot().pausedUntilMs ?? 0;
  expect(until).toBeGreaterThan(Date.now() + 4 * 60_000);
  await runtime.resume();
  expect(runtime.getSnapshot().phase).not.toBe('paused');
  expect(runtime.getSnapshot().pausedUntilMs).toBe(0);
});

test('spool policy persists with the shared byte/hour ranges', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();
  expect(runtime.getSnapshot().spoolMaxBytes).toBe(1024 * 1024 * 1024);
  expect(runtime.getSnapshot().spoolTtlHours).toBe(24);
  await runtime.setSpoolPolicy(128 * 1024 * 1024, 12);
  expect(runtime.getSnapshot().spoolMaxBytes).toBe(128 * 1024 * 1024);
  expect(runtime.getSnapshot().spoolTtlHours).toBe(12);
  const stored = JSON.parse((await AsyncStorage.getItem(SETTINGS_KEY)) ?? '{}');
  expect(stored.spoolMaxBytes).toBe(128 * 1024 * 1024);
  expect(stored.spoolTtlHours).toBe(12);
  await runtime.setSpoolPolicy(1, 9999);
  expect(runtime.getSnapshot().spoolMaxBytes).toBe(64 * 1024 * 1024);
  expect(runtime.getSnapshot().spoolTtlHours).toBe(720);
});

test('file-transfer defaults match the desktop settings model', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();
  const snapshot = runtime.getSnapshot();
  expect(snapshot.maxConcurrentIncomingFiles).toBe(3);
  expect(snapshot.maxConcurrentOutgoingFiles).toBe(3);
  expect(snapshot.fileRetryCount).toBe(5);
  expect(snapshot.uploadPolicy).toBe('eager');
  expect(snapshot.autoAcceptFiles).toBe(true);
  expect(snapshot.maxFileBytes).toBe(128 * 1024 * 1024);
  expect(snapshot.spoolMaxBytes).toBe(1024 * 1024 * 1024);
  expect(snapshot.spoolTtlHours).toBe(24);
});
