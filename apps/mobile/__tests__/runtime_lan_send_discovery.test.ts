import { DeviceSession, QuicClient, encodeBase64, generateIdentity } from '@necto/core-ts';
import { toHex, type StoredBinding } from '@/services/serialization';

const mockDiscoverLanDevices = jest.fn();
const mockDiscoverHubQuic = jest.fn();

jest.mock('@/services/native', () => ({
  nectoNative: {
    discoverLanDevices: (...args: unknown[]) => mockDiscoverLanDevices(...args),
    discoverHubQuic: (...args: unknown[]) => mockDiscoverHubQuic(...args),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: {},
}));

import { MobileRuntime } from '@/services/runtime';

beforeEach(() => {
  jest.clearAllMocks();
});

test('a send with no prior devices-page scan performs the full Wi-Fi scan before connecting', async () => {
  const runtime = new MobileRuntime();
  (runtime as unknown as { settings: { lanNetworks: string[] } }).settings.lanNetworks = ['wlan0'];
  const identity = generateIdentity();
  const peer = generateIdentity();
  const peerHex = toHex(peer.deviceId);
  const hub = generateIdentity();
  const binding: StoredBinding = {
    url: 'ws://example/ws/v1',
    deviceId: encodeBase64(hub.deviceId),
    ed25519Public: encodeBase64(hub.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const internal = runtime as unknown as {
    identity: typeof identity;
    binding: StoredBinding;
    state: {
      nextSeq: number;
      keys: { epoch: number; key: Uint8Array }[];
      seenMessageIds: string[];
      seenEventIds: string[];
      peers: {
        deviceId: Uint8Array;
        name: string;
        online: boolean;
        platform: number;
        capabilities: number;
        idPub: Uint8Array;
        xPub: Uint8Array;
      }[];
    };
    attachDirectTransport(transport: unknown): Promise<DeviceSession>;
    connectPeer(deviceIdHex: string): Promise<{ session: DeviceSession; origin: string }>;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: false,
        platform: 0,
        capabilities: 1,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  mockDiscoverLanDevices.mockResolvedValue([
    {
      deviceId: peerHex,
      host: '192.168.1.20',
      port: 4433,
      address: '192.168.1.20:4433',
    },
  ]);
  const connect = jest.spyOn(QuicClient, 'connect').mockResolvedValue({} as QuicClient);
  internal.attachDirectTransport = jest.fn(async () => ({}) as DeviceSession);

  const selected = await internal.connectPeer(peerHex);

  expect(selected.origin).toBe('lan');
  expect(mockDiscoverLanDevices).toHaveBeenCalledWith(1500);
  expect(connect).toHaveBeenCalledWith(expect.anything(), 'quic://192.168.1.20:4433', expect.anything());
  expect(mockDiscoverHubQuic).not.toHaveBeenCalled();
  connect.mockRestore();
});
