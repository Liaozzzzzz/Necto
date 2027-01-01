import AsyncStorage from '@react-native-async-storage/async-storage';
import { RemoteHandshakeError } from '@necto/core-ts';
import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
});

test('a revoked handshake returns the runtime to the unpaired state with a notice', async () => {
  const runtime = new MobileRuntime();
  const internals = runtime as unknown as {
    identity: unknown;
    binding: unknown;
    state: unknown;
    history: unknown[];
    openTransport: () => Promise<never>;
    connect: () => Promise<void>;
  };
  internals.identity = { deviceId: new Uint8Array(16) };
  internals.binding = { url: 'ws://nas:8080/ws/v1' };
  internals.state = { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [] };
  const localEntry = {
    id: 'local-1',
    direction: 'local',
    kind: 'text',
    clipKind: 'text',
    text: '本机历史',
    atMs: Date.now(),
  };
  internals.history = [localEntry];
  internals.openTransport = async () => {
    throw new RemoteHandshakeError(0x0006, 'device is revoked');
  };

  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await internals.connect();
  warn.mockRestore();

  const snapshot = runtime.getSnapshot();
  expect(snapshot.phase).toBe('unpaired');
  expect(snapshot.paired).toBe(false);
  expect(snapshot.revoked).toBe(true);
  expect(snapshot.error).toContain('移除');
  expect(await AsyncStorage.getItem('necto.binding.v1')).toBeNull();
  expect(await AsyncStorage.getItem('necto.revoked.v1')).toBe('1');
  expect(snapshot.history).toMatchObject([localEntry]);
});
