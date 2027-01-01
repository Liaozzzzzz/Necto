import AsyncStorage from '@react-native-async-storage/async-storage';
import { ContentMaskAll, ContentType } from '@necto/core-ts';

jest.mock('@/services/native', () => ({
  nectoNative: {
    getDeviceModel: jest.fn(async () => 'Test phone'),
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

import { MobileRuntime } from '@/services/runtime';

const SETTINGS_KEY = 'necto.settings.v1';
const PEER_ID = '1'.repeat(32);

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('keeps per-device category overrides across an app restart', async () => {
  const recvMask = ContentMaskAll & ~(1 << ContentType.Text);
  await AsyncStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({
      deviceName: 'Test phone',
      paused: false,
      syncPermissions: { sendMask: recvMask, recvMask: ContentMaskAll },
      peerPermissions: {
        [PEER_ID]: {
          sendMask: ContentMaskAll,
          recvMask: ContentMaskAll,
          remoteSendMask: ContentMaskAll,
          remoteRecvMask: ContentMaskAll,
          sendEnabled: true,
          recvEnabled: true,
          customSendMask: ContentMaskAll,
          customRecvMask: ContentMaskAll,
          revision: 3,
          remoteRevision: 2,
        },
      },
    }),
  );

  const runtime = new MobileRuntime();
  await runtime.init();

  const restored = runtime.getSnapshot().peerPermissions?.[PEER_ID];
  expect(restored?.customSendMask).toBe(ContentMaskAll);
  expect(restored?.customRecvMask).toBe(ContentMaskAll);
  const checks = runtime as unknown as {
    peerAllowsSend(id: string, contentType: number): boolean;
  };
  // The global text bit is off, but this device's explicit override permits
  // text. The runtime used to drop custom masks on reload and wrongly report
  // that no device allowed sending.
  expect(checks.peerAllowsSend(PEER_ID, ContentType.Text)).toBe(true);
});
