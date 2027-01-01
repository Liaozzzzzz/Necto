import { generateIdentity } from '@necto/core-ts';
import { toHex } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    discoverLanDevices: jest.fn(async () => []),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import { nectoNative } from '@/services/native';
import { MobileRuntime } from '@/services/runtime';

const discover = nectoNative!.discoverLanDevices as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
});

test('LAN scanning excludes self, invalid records and duplicate device IDs', async () => {
  const runtime = new MobileRuntime();
  (runtime as unknown as { settings: { lanNetworks: string[] } }).settings.lanNetworks = ['wlan0'];
  const identity = generateIdentity();
  (runtime as unknown as { identity: typeof identity }).identity = identity;
  const selfId = toHex(identity.deviceId);
  const firstId = 'b'.repeat(32);
  const secondId = 'a'.repeat(32);
  discover.mockResolvedValue([
    {
      deviceId: selfId,
      host: '192.168.1.2',
      port: 1234,
      address: '192.168.1.2:1234',
    },
    {
      deviceId: 'not-a-device',
      host: '192.168.1.3',
      port: 1234,
      address: '192.168.1.3:1234',
    },
    {
      deviceId: firstId,
      host: '192.168.1.40',
      port: 4433,
      address: '192.168.1.40:4433',
      name: '  书房电脑  ',
    },
    {
      deviceId: firstId.toUpperCase(),
      host: '192.168.1.41',
      port: 4433,
      address: '192.168.1.41:4433',
    },
    {
      deviceId: secondId,
      host: '192.168.1.50',
      port: 51000,
      address: '192.168.1.50:51000',
      name: '手机',
    },
  ]);

  const found = await runtime.scanLanDevices(500);

  expect(discover).toHaveBeenCalledWith(500);
  expect(found).toEqual([
    {
      deviceId: secondId,
      host: '192.168.1.50',
      port: 51000,
      address: '192.168.1.50:51000',
      name: '手机',
    },
    {
      deviceId: firstId,
      host: '192.168.1.40',
      port: 4433,
      address: '192.168.1.40:4433',
      name: '书房电脑',
    },
  ]);
  // The same address is reused by the send path so a device shown on the
  // devices page does not require a second, timing-sensitive mDNS lookup.
  const cached = (
    runtime as unknown as {
      cachedLanAddress(deviceIdHex: string): string | undefined;
    }
  ).cachedLanAddress(firstId);
  expect(cached).toBe('192.168.1.40:4433');
});

test('LAN defaults to all networks when no selection is stored', async () => {
  const runtime = new MobileRuntime();
  discover.mockClear();
  discover.mockResolvedValue([]);
  expect(await runtime.scanLanDevices(500)).toEqual([]);
  expect(discover).toHaveBeenCalledWith(500);
  expect(runtime.getSnapshot().lanNetworks).toBeNull();
});

test('concurrent LAN scans share one native browse and the same result', async () => {
  const runtime = new MobileRuntime();
  discover.mockClear();
  let resolveScan!: (value: Array<Record<string, unknown>>) => void;
  const pending = new Promise<Array<Record<string, unknown>>>((resolve) => {
    resolveScan = resolve;
  });
  discover.mockReturnValueOnce(pending);
  const device = {
    deviceId: 'c'.repeat(32),
    host: '192.168.1.50',
    port: 51000,
    address: '192.168.1.50:51000',
    name: '手机',
  };

  const first = runtime.scanLanDevices(1800);
  const second = runtime.scanLanDevices(1500);
  expect(discover).toHaveBeenCalledTimes(1);

  resolveScan([device]);
  const [firstResult, secondResult] = await Promise.all([first, second]);
  expect(firstResult).toEqual([device]);
  expect(secondResult).toEqual(firstResult);
  expect(discover).toHaveBeenCalledTimes(1);

  // Once the shared run settles, a later explicit rescan starts a new one.
  discover.mockResolvedValueOnce([]);
  expect(await runtime.scanLanDevices(500)).toEqual([]);
  expect(discover).toHaveBeenCalledTimes(2);
});

test('a failed LAN scan releases the shared slot for the next scan', async () => {
  const runtime = new MobileRuntime();
  discover.mockClear();
  discover.mockRejectedValueOnce(new Error('scan failed'));
  await expect(runtime.scanLanDevices(500)).rejects.toThrow('scan failed');

  discover.mockResolvedValueOnce([]);
  await expect(runtime.scanLanDevices(500)).resolves.toEqual([]);
  expect(discover).toHaveBeenCalledTimes(2);
});
