import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@/services/native', () => ({
  nectoNative: {
    getDeviceModel: jest.fn(async () => 'Test phone'),
    sealSecret: jest.fn(async (plain: string) => `sealed:${plain}`),
    unsealSecret: jest.fn(async (blob: string) => blob.replace(/^sealed:/, '')),
    historyLoad: jest.fn(),
    historyReplaceAll: jest.fn(async () => 1),
    updateStatus: jest.fn(async () => undefined),
    isIgnoringBatteryOptimizations: jest.fn(async () => false),
    isNotificationListenerEnabled: jest.fn(async () => true),
  },
  quicBridge: null,
}));

import {nectoNative} from '@/services/native';
import {MobileRuntime} from '@/services/runtime';

const native = nectoNative as unknown as {
  historyLoad: jest.Mock;
  historyReplaceAll: jest.Mock;
};

const entry = {
  id: 'native-1',
  direction: 'in',
  kind: 'text',
  text: '还在的剪贴板记录',
  atMs: 1_700_000_000_000,
};

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('restores history rows returned as serialized strings by the native store', async () => {
  native.historyLoad.mockResolvedValue([JSON.stringify(entry)]);

  const runtime = new MobileRuntime();
  await runtime.init();

  const snapshot = runtime.getSnapshot();
  expect(snapshot.history).toHaveLength(1);
  expect(snapshot.history[0]).toMatchObject({
    id: 'native-1',
    text: '还在的剪贴板记录',
  });
  expect(native.historyReplaceAll).not.toHaveBeenCalled();
});

test('a malformed native row does not wipe the AsyncStorage backup', async () => {
  await AsyncStorage.setItem('necto.history.v1', JSON.stringify([entry]));
  native.historyLoad.mockResolvedValue(['{not json']);

  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().history).toMatchObject([entry]);
  expect(native.historyReplaceAll).toHaveBeenCalledWith(
    JSON.stringify([entry]),
  );
});

test('keeps the valid native rows around a malformed row', async () => {
  const second = {...entry, id: 'native-2', text: '第二条记录'};
  native.historyLoad.mockResolvedValue([
    JSON.stringify(entry),
    '{not json',
    JSON.stringify(second),
  ]);

  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().history.map(row => row.id)).toEqual([
    'native-1',
    'native-2',
  ]);
});

test('captures clipboard text into local history before any access exists', async () => {
  native.historyLoad.mockResolvedValue([]);
  const runtime = new MobileRuntime();
  await runtime.init();

  const before = runtime.getSnapshot();
  expect(before.paired).toBe(false);
  expect(before.localReady).toBe(true);
  await expect(runtime.captureLocalClipboardSnapshot({
    hasText: true, sensitive: false, text: '仅本机复制的一段话',
  })).resolves.toBe(true);

  const after = runtime.getSnapshot();
  expect(after.history[0]).toMatchObject({
    direction: 'local',
    kind: 'text',
    clipKind: 'text',
    text: '仅本机复制的一段话',
  });
  expect(after.history[0].groupIds).toBeUndefined();
});

test('adding the first local access does not clear local history', async () => {
  native.historyLoad.mockResolvedValue([JSON.stringify(entry)]);
  const runtime = new MobileRuntime();
  await runtime.init();

  await runtime.createLocalGroup();

  expect(runtime.getSnapshot().history.map(row => row.id)).toEqual(['native-1']);
});
