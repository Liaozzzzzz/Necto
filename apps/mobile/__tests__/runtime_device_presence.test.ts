import { generateIdentity } from '@necto/core-ts';
import { MobileRuntime } from '@/services/runtime';
import { toHex } from '@/services/serialization';
import { nectoNative } from '@/services/native';

jest.mock('@/services/native', () => ({
  nectoNative: {
    discoverLanDevices: jest.fn(async () => []),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

function setup() {
  const runtime = new MobileRuntime();
  const peer = generateIdentity();
  const internal = runtime as unknown as {
    state: {
      nextSeq: number;
      keys: never[];
      seenMessageIds: never[];
      seenEventIds: never[];
      peers: {
        deviceId: Uint8Array;
        name: string;
        online: boolean;
        platform: number;
        capabilities: number;
      }[];
    };
    directOnlineIds: Set<string>;
    session: { devices(): unknown[] } | null;
    emit(): void;
  };
  internal.state = {
    nextSeq: 1,
    keys: [],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Mate',
        online: true,
        platform: 3,
        capabilities: 1,
      },
    ],
  };
  internal.session = null;
  internal.emit();
  return { runtime, internal, peerId: toHex(peer.deviceId), peer: peer.deviceId };
}

test('a persisted online flag does not keep a device online without a live path', () => {
  const { runtime, internal, peerId } = setup();
  expect(runtime.getSnapshot().devices[0].online).toBe(false);

  internal.directOnlineIds.add(peerId);
  internal.emit();
  expect(runtime.getSnapshot().devices[0].online).toBe(true);

  internal.directOnlineIds.delete(peerId);
  internal.emit();
  expect(runtime.getSnapshot().devices[0].online).toBe(false);
});

test('the live hub device list controls presence while a session is attached', () => {
  const { runtime, internal, peer } = setup();
  internal.session = {
    devices: () => [
      {
        deviceId: peer,
        name: 'Mate',
        online: true,
        platform: 3,
        capabilities: 1,
      },
    ],
  };
  internal.emit();
  expect(runtime.getSnapshot().devices[0].online).toBe(true);

  internal.session = {
    devices: () => [
      {
        deviceId: peer,
        name: 'Mate',
        online: false,
        platform: 3,
        capabilities: 1,
      },
    ],
  };
  internal.emit();
  expect(runtime.getSnapshot().devices[0].online).toBe(false);
});

test('a LAN scan is only a dial hint, not an authenticated online path', async () => {
  const { runtime, peerId } = setup();
  const discover = nectoNative!.discoverLanDevices as jest.Mock;
  discover.mockResolvedValueOnce([
    {
      deviceId: peerId,
      host: '192.168.1.20',
      port: 4433,
      address: '192.168.1.20:4433',
    },
  ]);
  await runtime.scanLanDevices(500);
  expect(runtime.getSnapshot().devices[0].online).toBe(false);

  discover.mockResolvedValueOnce([]);
  await runtime.scanLanDevices(500);
  expect(runtime.getSnapshot().devices[0].online).toBe(false);
});

test('LAN visibility does not override an offline hub entry', async () => {
  const { runtime, internal, peer, peerId } = setup();
  internal.session = {
    devices: () => [
      {
        deviceId: peer,
        name: 'Mate',
        online: false,
        platform: 3,
        capabilities: 1,
      },
    ],
  };
  internal.emit();
  expect(runtime.getSnapshot().devices[0].online).toBe(false);

  const discover = nectoNative!.discoverLanDevices as jest.Mock;
  discover.mockResolvedValueOnce([
    {
      deviceId: peerId,
      host: '192.168.1.20',
      port: 4433,
      address: '192.168.1.20:4433',
    },
  ]);
  await runtime.scanLanDevices(500);
  expect(runtime.getSnapshot().devices[0].online).toBe(false);
});
