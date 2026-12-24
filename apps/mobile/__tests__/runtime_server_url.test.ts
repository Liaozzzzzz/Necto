import {encodeBase64, generateIdentity} from '@necto/core-ts';

jest.mock('@/services/native', () => ({
  nectoNative: {updateStatus: jest.fn(async () => undefined)},
  quicBridge: null,
}));

import {MobileRuntime} from '@/services/runtime';
import type {StoredBinding} from '@/services/serialization';

afterEach(() => {
  jest.restoreAllMocks();
});

test('binding a local group to a server does not use React Native URL stubs', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const server = generateIdentity();
  const groupId = new Uint8Array(16).fill(0x33);
  const binding: StoredBinding = {
    url: 'ws://local-group.invalid:9/ws/v1',
    deviceId: encodeBase64(identity.deviceId),
    ed25519Public: encodeBase64(identity.ed25519Public),
    groupId: encodeBase64(groupId),
  };
  const internal = runtime as unknown as {
    identity: unknown;
    binding: StoredBinding;
    state: unknown;
    connect(): Promise<void>;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = {
    nextSeq: 1, keys: [{epoch: 1, key: new Uint8Array(32).fill(7)}],
    seenMessageIds: [], seenEventIds: [], peers: [],
  };
  internal.connect = jest.fn(async () => undefined);

  const originalURL = globalThis.URL;
  const originalURLSearchParams = globalThis.URLSearchParams;
  (globalThis as any).URL = class {
    constructor() { throw new Error('URL.protocol is not implemented'); }
  };
  (globalThis as any).URLSearchParams = class {
    constructor() { throw new Error('URLSearchParams is not implemented'); }
  };
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    expect(url).toBe('https://192.168.1.10:8443/api/group/bind');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        device_id: encodeBase64(server.deviceId),
        ed25519_public: encodeBase64(server.ed25519Public),
      }),
    } as Response;
  });
  try {
    await runtime.connectLocalGroupToServer('https://192.168.1.10:8443', 'one-time-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(internal.binding.url).toBe('wss://192.168.1.10:8443/ws/v1');
  } finally {
    (globalThis as any).URL = originalURL;
    (globalThis as any).URLSearchParams = originalURLSearchParams;
  }
});
