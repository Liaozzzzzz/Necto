import {
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
} from '@necto/core-ts';
import type {StoredBinding} from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    updateStatus: jest.fn(() => Promise.resolve()),
    takePendingShare: jest.fn(),
    readSharedFile: jest.fn(),
    deleteSharedFile: jest.fn(() => Promise.resolve()),
    requeuePendingShare: jest.fn(() => Promise.resolve()),
  },
  quicBridge: null,
}));

import {nectoNative} from '@/services/native';
import {MobileRuntime} from '@/services/runtime';

const native = nectoNative as unknown as {
  takePendingShare: jest.Mock;
  readSharedFile: jest.Mock;
  deleteSharedFile: jest.Mock;
  requeuePendingShare: jest.Mock;
};

function runtimeWithOfflinePeer(peer: DeviceIdentity): MobileRuntime {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    phase: string;
    session: DeviceSession | null;
  };
  internal.identity = generateIdentity();
  internal.binding = {
    url: '',
    deviceId: encodeBase64(peer.deviceId),
    ed25519Public: encodeBase64(peer.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  internal.state = {
    nextSeq: 1,
    keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: true,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  internal.phase = 'offline';
  internal.session = null;
  return runtime;
}

beforeEach(() => {
  jest.clearAllMocks();
  native.deleteSharedFile.mockResolvedValue(undefined);
  native.requeuePendingShare.mockResolvedValue(undefined);
});

test('offline share sends text and files through the LAN path', async () => {
  const runtime = runtimeWithOfflinePeer(generateIdentity());
  native.takePendingShare
    .mockResolvedValueOnce({id: 'text-1', kind: 'text', text: 'hello', size: 5})
    .mockResolvedValueOnce({
      id: 'file-1',
      kind: 'file',
      name: 'report.txt',
      mime: 'text/plain',
      size: 3,
    })
    .mockResolvedValueOnce(null);
  const bytes = new Uint8Array([1, 2, 3]);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const sendText = jest.spyOn(runtime, 'sendText').mockResolvedValue('lan');
  const internal = runtime as unknown as {
    sendFileToLANPeers(
      data: Uint8Array,
      name: string,
      mime?: string,
    ): Promise<'lan'>;
  };
  const sendFile = jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockResolvedValue('lan');

  await runtime.drainPendingShares();

  expect(sendText).toHaveBeenCalledWith('hello');
  expect(sendFile).toHaveBeenCalledWith(
    bytes,
    'report.txt',
    'text/plain',
    expect.any(Function),
    expect.anything(),
    expect.objectContaining({
      groupId: expect.any(Uint8Array), originId: expect.any(Uint8Array),
      contentId: expect.any(Uint8Array),
    }),
  );
  expect(native.deleteSharedFile).toHaveBeenCalledTimes(2);
  expect(native.requeuePendingShare).not.toHaveBeenCalled();
});

test('an offline share is requeued instead of being lost when LAN is unavailable', async () => {
  const runtime = runtimeWithOfflinePeer(generateIdentity());
  const item = {id: 'text-1', kind: 'text' as const, text: 'hello', size: 5};
  native.takePendingShare.mockResolvedValueOnce(item);
  jest.spyOn(runtime, 'sendText').mockRejectedValue(new Error('no LAN peer'));

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).toHaveBeenCalledWith(item);
  expect(native.deleteSharedFile).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().pairingOutcome?.message).toContain('服务器离线');
});
