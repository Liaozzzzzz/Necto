import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@/services/native', () => ({
  nectoNative: {
    updateStatus: jest.fn(async () => undefined),
    setShareAvailable: jest.fn(async () => undefined),
    takeSharePairingPrompt: jest.fn(async () => false),
    historyLoad: jest.fn(async () => []),
    historyReplaceAll: jest.fn(async () => 1),
    getDeviceModel: jest.fn(async () => 'Test phone'),
  },
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';
import { nectoNative } from '@/services/native';

const mockNative = nectoNative as unknown as {
  setShareAvailable: jest.Mock;
  takeSharePairingPrompt: jest.Mock;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('publishes whether a paired group exists so Android can reject unpaired file shares', () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    groups: unknown[];
    localReady: boolean;
    emit(): void;
  };
  internal.localReady = true;
  mockNative.setShareAvailable.mockClear();

  internal.groups = [
    {
      id: '01'.repeat(16),
      kind: 'local',
      binding: { groupId: '01'.repeat(16), url: 'ws://local-group.invalid:9/ws/v1' },
      state: { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [] },
    },
  ];
  internal.emit();
  expect(mockNative.setShareAvailable).toHaveBeenLastCalledWith(true);

  internal.groups = [];
  internal.emit();
  expect(mockNative.setShareAvailable).toHaveBeenLastCalledWith(false);
});

test('shows the pairing prompt inside the app after an unpaired file share', async () => {
  mockNative.takeSharePairingPrompt.mockResolvedValue(true);
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    consumeSharePairingPrompt(): Promise<void>;
  };
  await internal.consumeSharePairingPrompt();
  expect(mockNative.takeSharePairingPrompt).toHaveBeenCalled();
  expect(runtime.getSnapshot().pairingOutcome).toMatchObject({
    tone: 'danger',
    message: expect.stringContaining('配对'),
  });
});
