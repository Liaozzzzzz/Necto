import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@/services/native', () => ({
  nectoNative: {
    getDeviceModel: jest.fn(async () => 'vivo V2509A'),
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

import {nectoNative} from '@/services/native';
import {MobileRuntime} from '@/services/runtime';

const native = nectoNative as unknown as {
  getDeviceModel: jest.Mock;
};

const SETTINGS_KEY = 'necto.settings.v1';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  native.getDeviceModel.mockResolvedValue('vivo V2509A');
});

test('generates a new device name from the model instead of the OS name', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().deviceName).toBe('vivo V2509A');
});

test('migrates legacy Android-prefixed generated names and persists the result', async () => {
  await AsyncStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({deviceName: 'Android · vivo V2509A', paused: false}),
  );
  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().deviceName).toBe('vivo V2509A');
  const stored = JSON.parse((await AsyncStorage.getItem(SETTINGS_KEY)) ?? '{}');
  expect(stored.deviceName).toBe('vivo V2509A');
});

test('does not overwrite a custom device name', async () => {
  await AsyncStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({deviceName: '我的手机', paused: false}),
  );
  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().deviceName).toBe('我的手机');
});

test('uses a neutral fallback when the native model is unavailable', async () => {
  native.getDeviceModel.mockResolvedValue('Android');
  const runtime = new MobileRuntime();
  await runtime.init();

  expect(runtime.getSnapshot().deviceName).toBe('Necto 手机');
});
