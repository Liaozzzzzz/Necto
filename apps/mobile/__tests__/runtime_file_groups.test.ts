import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64, generateIdentity } from '@necto/core-ts';

const mockNative = { updateStatus: jest.fn(async () => undefined) };
jest.mock('@/services/native', () => ({ nectoNative: mockNative, quicBridge: null }));

import { MobileRuntime } from '@/services/runtime';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('a group-scoped file copy reuses origin/content ids and a distinct group id', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as any;
  const identity = generateIdentity();
  const peerIdentity = generateIdentity();
  const groupId = new Uint8Array(16).fill(9);
  internal.identity = identity;
  const peer = {
    deviceId: peerIdentity.deviceId,
    name: 'PC',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: peerIdentity.ed25519Public,
    xPub: peerIdentity.x25519Public,
  };
  internal.groups = [
    {
      id: encodeBase64(groupId),
      kind: 'local',
      binding: {
        url: 'ws://local-group.invalid:9/ws/v1',
        deviceId: encodeBase64(identity.deviceId),
        ed25519Public: encodeBase64(identity.ed25519Public),
        groupId: encodeBase64(groupId),
      },
      state: { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [peer] },
    },
  ];
  internal.primaryGroupId = internal.groups[0].id;
  const sendFile: jest.Mock = jest.fn(async () => ({
    msgId: new Uint8Array(16).fill(3),
    transferId: new Uint8Array(16).fill(4),
    name: 'a.bin',
    size: 3,
    chunkCount: 1,
    manifestDigest: new Uint8Array(32).fill(5),
    blobId: new Uint8Array(32).fill(6),
    epoch: 1,
  }));
  internal.connectPeer = jest.fn(async () => ({ session: { sendFile }, origin: 'lan' }));
  const originId = new Uint8Array(16).fill(7);
  const contentId = new Uint8Array(32).fill(8);

  await internal.sendFileToLANPeers(
    new Uint8Array([1, 2, 3]),
    'a.bin',
    'application/octet-stream',
    undefined,
    undefined,
    {
      peers: [peer],
      groupId,
      originId,
      contentId,
      recordHistory: false,
    },
  );

  expect(sendFile).toHaveBeenCalledWith(
    new Uint8Array([1, 2, 3]),
    'a.bin',
    expect.objectContaining({
      groupId,
      originId,
      contentId,
    }),
  );
});

test('oversize text fans out to shared and local groups with one origin id', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as any;
  const identity = generateIdentity();
  const sharedPeer = generateIdentity();
  const localPeer = generateIdentity();
  const sharedId = encodeBase64(new Uint8Array(16).fill(1));
  const localId = encodeBase64(new Uint8Array(16).fill(2));
  const peer = (value: ReturnType<typeof generateIdentity>) => ({
    deviceId: value.deviceId,
    name: 'Peer',
    online: true,
    platform: 1,
    capabilities: 1,
    idPub: value.ed25519Public,
    xPub: value.x25519Public,
  });
  const group = (id: string, kind: 'shared' | 'local', value: any) => ({
    id,
    kind,
    binding: {
      url: kind === 'shared' ? 'wss://nas/ws/v1' : 'ws://local-group.invalid:9/ws/v1',
      deviceId: encodeBase64(identity.deviceId),
      ed25519Public: encodeBase64(identity.ed25519Public),
      groupId: id,
    },
    state: { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [value] },
  });
  internal.identity = identity;
  internal.groups = [group(sharedId, 'shared', peer(sharedPeer)), group(localId, 'local', peer(localPeer))];
  internal.primaryGroupId = sharedId;
  internal.phase = 'online';
  const sendFile: jest.Mock = jest.fn(async () => ({
    msgId: new Uint8Array(16).fill(3),
    transferId: new Uint8Array(16).fill(4),
    name: 'large.txt',
    size: 5,
    chunkCount: 1,
    manifestDigest: new Uint8Array(32).fill(5),
    blobId: new Uint8Array(32).fill(6),
    epoch: 1,
  }));
  internal.session = { sendFile };
  const lanFile: jest.Mock = jest.fn(async () => ({ origin: 'lan', failed: [], rejected: [] }));
  internal.sendFileToLANPeers = lanFile;

  await internal.sendGeneratedFileToAllGroups(new Uint8Array([1, 2, 3]), 'large.txt', 'text/plain');

  expect(sendFile).toHaveBeenCalledWith(
    new Uint8Array([1, 2, 3]),
    'large.txt',
    expect.objectContaining({
      groupId: new Uint8Array(16).fill(1),
      originId: expect.any(Uint8Array),
      contentId: expect.any(Uint8Array),
    }),
  );
  expect(lanFile).toHaveBeenCalledWith(
    new Uint8Array([1, 2, 3]),
    'large.txt',
    'text/plain',
    undefined,
    undefined,
    expect.objectContaining({
      groupId: new Uint8Array(16).fill(2),
      originId: expect.any(Uint8Array),
      contentId: expect.any(Uint8Array),
    }),
  );
  expect(sendFile.mock.calls[0][2].originId).toEqual(lanFile.mock.calls[0][5].originId);
});
