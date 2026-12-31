import {
  CancelReason,
  ContentMaskAll,
  ContentType,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
} from '@necto/core-ts';
import {
  fromHex,
  toHex,
  type HistoryEntry,
  type StoredBinding,
} from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    updateStatus: jest.fn(() => Promise.resolve()),
    takePendingShare: jest.fn(),
    readSharedFile: jest.fn(),
    readSharedFileChunk: jest.fn(),
    deleteSharedFile: jest.fn(() => Promise.resolve()),
    requeuePendingShare: jest.fn(() => Promise.resolve()),
  },
  quicBridge: {uploadPreparedFile: jest.fn()},
}));

import {nectoNative} from '@/services/native';
import {MobileRuntime} from '@/services/runtime';

const native = nectoNative as unknown as {
  takePendingShare: jest.Mock;
  readSharedFile: jest.Mock;
  readSharedFileChunk: jest.Mock;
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
  // This legacy mock starts without the optional chunk reader; individual
  // tests below opt into it when native prepared sending needs content_id.
  (native as unknown as {readSharedFileChunk?: unknown}).readSharedFileChunk = undefined;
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

test('a terminal LAN file rejection stops retrying and records peer rejection', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'too-large-file',
    kind: 'file' as const,
    name: 'huge.mp4',
    mime: 'video/mp4',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {sendFileToLANPeers: jest.Mock};
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(new Error('device: file offer was rejected: too large'));

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe(
    '文件太大，接收设备无法保存。',
  );
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: item.name,
    deliveryState: 'rejected',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'rejected',
        reason: 'file_too_large',
      },
    },
  });
});

test('a FileAccept rejection without "was" is terminal as well', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'rejected-file',
    kind: 'file' as const,
    name: 'rejected.mp4',
    mime: 'video/mp4',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {sendFileToLANPeers: jest.Mock};
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(new Error('device: file offer rejected: too large'));

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    deliveryState: 'rejected',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'rejected',
        reason: 'file_too_large',
      },
    },
  });
});

test('a receiver manual decline is stored as its own terminal state', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'declined-file',
    kind: 'file' as const,
    name: 'declined.mp4',
    mime: 'video/mp4',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {sendFileToLANPeers: jest.Mock};
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(
      new Error('device: file offer was rejected: recipient_declined'),
    );

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    deliveryState: 'declined',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'declined',
        reason: 'recipient_declined',
      },
    },
  });
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe(
    '接收方已拒收该文件。',
  );
});

test('a structured receiver decline from desktop is terminal and shown as declined', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'declined-by-desktop-file',
    kind: 'file' as const,
    name: 'declined-by-desktop.mp4',
    mime: 'video/mp4',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {
    sendFileToLANPeers: jest.Mock;
  };
  const declineError = Object.assign(
    new Error('device: file transfer cancelled (4)'),
    {terminal: true, cancelReason: CancelReason.Rejected},
  );
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(declineError);

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    deliveryState: 'declined',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'declined',
        reason: 'recipient_declined',
      },
    },
  });
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe(
    '接收方已拒收该文件。',
  );
});

test('a receiver cancellation stops retrying and marks the target cancelled', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'cancelled-by-receiver-file',
    kind: 'file' as const,
    name: 'cancelled.mp4',
    mime: 'video/mp4',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {
    sendFileToLANPeers: jest.Mock;
  };
  const cancelError = Object.assign(
    new Error('device: file transfer cancelled (5)'),
    {terminal: true, cancelReason: CancelReason.Cancelled},
  );
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(cancelError);

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    deliveryState: 'cancelled',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'cancelled',
        reason: 'recipient_cancelled',
      },
    },
  });
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe(
    '接收方已取消该文件传输。',
  );
});

test('offline large files use the native prepared upload instead of sealing them in JS', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  native.readSharedFileChunk = jest.fn(
    async (_id: string, _offset: number, length: number) =>
      encodeBase64(new Uint8Array(length)),
  );
  const item = {
    id: 'native-direct-file',
    kind: 'file' as const,
    name: 'large.mp4',
    mime: 'video/mp4',
    size: 5,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  const nativeAny = nectoNative as unknown as Record<string, unknown>;
  for (const method of [
    'prepareSharedFile',
    'nextPreparedFileFrame',
    'finishPreparedFile',
    'closePreparedFile',
    'prepareSharedFileManifest',
  ]) {
    nativeAny[method] = jest.fn();
  }
  const internal = runtime as unknown as {
    connectPeer(
      deviceId: string,
    ): Promise<{session: DeviceSession; origin: 'lan'}>;
    sendSharedFileNatively: jest.Mock;
  };
  internal.connectPeer = jest.fn(async () => ({
    session: {} as DeviceSession,
    origin: 'lan' as const,
  }));
  const nativeSend = jest
    .spyOn(internal, 'sendSharedFileNatively')
    .mockResolvedValue({
      msgId: new Uint8Array(16).fill(1),
      transferId: new Uint8Array(16).fill(2),
      name: item.name,
      size: item.size,
      chunkCount: 1,
      manifestDigest: new Uint8Array(32),
      blobId: new Uint8Array(32).fill(7),
      epoch: 1,
    });
  try {
    await runtime.drainPendingShares();
  } finally {
    for (const method of [
      'prepareSharedFile',
      'nextPreparedFileFrame',
      'finishPreparedFile',
      'closePreparedFile',
      'prepareSharedFileManifest',
    ]) {
      delete nativeAny[method];
    }
  }

  expect(native.readSharedFile).not.toHaveBeenCalled();
  expect(nativeSend).toHaveBeenCalledWith(
    expect.anything(),
    item,
    item.name,
    expect.any(Function),
    expect.anything(),
    undefined,
    expect.objectContaining({
      groupId: expect.any(Uint8Array),
      originId: expect.any(Uint8Array),
    }),
  );
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    deliveryState: 'delivered',
    contentId: '07'.repeat(32),
  });
});

test('a retry does not upload again to a peer already marked delivered', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  native.readSharedFileChunk = jest.fn(
    async (_id: string, _offset: number, length: number) =>
      encodeBase64(new Uint8Array(length)),
  );
  const item = {
    id: 'already-delivered-file',
    kind: 'file' as const,
    name: 'delivered.mp4',
    mime: 'video/mp4',
    size: 5,
  };
  const originHex = 'b'.repeat(32);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    sendFileToLANPeers: jest.Mock;
  };
  internal.history = [{
    id: originHex,
    direction: 'out',
    kind: 'file',
    name: item.name,
    size: item.size,
    originId: originHex,
    atMs: Date.now(),
    deliveryState: 'delivered',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {state: 'delivered'},
    },
  }];
  internal.shareOrigins = {[item.id]: originHex};
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  const send = jest.spyOn(internal, 'sendFileToLANPeers');

  await runtime.drainPendingShares();

  expect(send).not.toHaveBeenCalled();
  expect(native.readSharedFile).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
});

test('cancelFileTarget cancels one recipient in the durable target ledger', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const originHex = 'c'.repeat(32);
  const transferId = encodeBase64(fromHex(originHex));
  const peerId = toHex(peer.deviceId);
  const peerB64 = encodeBase64(peer.deviceId);
  const otherPeer = generateIdentity();
  const internal = runtime as unknown as {
    transferLedger: import('@necto/core-ts').MemoryTransferLedger;
    refreshFileTransfers(): Promise<void>;
  };
  const ledger = internal.transferLedger;
  const now = Date.now();
  await ledger.saveTransfer({
    transferId, direction: 'out', state: 'active', name: 'cancel-target.mp4', size: 5,
    offer: '', createdAtMs: now, updatedAtMs: now, bytesDone: 0, acceptedAtMs: 0,
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
    originDevice: encodeBase64(runtimeIdentity(runtime).deviceId),
    originId: encodeBase64(fromHex(originHex)),
  });
  await ledger.addTargets(transferId, [peerB64, encodeBase64(otherPeer.deviceId)], now);
  for (const target of await ledger.listTargets(transferId)) {
    await ledger.setTargetRoute({...target, route: 'lan', routeEpoch: 1, nextTryMs: 0, updatedAtMs: now});
    await ledger.setTargetState(transferId, target.peerId, 'sending', '', now);
  }
  await internal.refreshFileTransfers();

  runtime.cancelFileTarget(originHex, peerId);
  await waitFor(() => runtime.getSnapshot().fileTransfers?.[0]?.targets
    .find(target => target.peerId === peerId)?.state === 'cancelled');

  const targets = runtime.getSnapshot().fileTransfers?.[0]?.targets ?? [];
  expect(targets.find(target => target.peerId === peerId)?.state).toBe('cancelled');
  expect(targets.find(target => target.peerId === toHex(otherPeer.deviceId))?.state).toBe('sending');
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0].deliveryPeers?.[peerId]).toMatchObject({
    state: 'cancelled',
    reason: 'cancelled',
  });
});

test('offline file permission blocks are reported instead of claiming LAN is unavailable', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const item = {
    id: 'blocked-file',
    kind: 'file' as const,
    name: 'blocked.bin',
    mime: 'application/octet-stream',
    size: 3,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  const internal = runtime as unknown as {
    settings: {syncPermissions: {sendMask: number; recvMask: number}};
  };
  internal.settings.syncPermissions = {
    sendMask: ContentMaskAll & ~(1 << ContentType.File),
    recvMask: ContentMaskAll,
  };

  await runtime.drainPendingShares();

  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.readSharedFile).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().pairingOutcome?.message).toContain(
    '本机没有允许向已配对设备发送文件',
  );
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: item.name,
    deliveryState: 'rejected',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {
        state: 'rejected',
        reason: 'send_disabled',
      },
    },
  });
});



test('a declined incoming file is remembered by transfer, not by content', async () => {
  const runtime = runtimeWithOfflinePeer(generateIdentity());
  const transferId = 'a'.repeat(32);
  const declineIncomingFile = jest.fn(async () => true);
  const internal = runtime as unknown as {
    session: unknown;
    declinedFileTransferIds: Set<string>;
    policyReceiverOption(): {
      fileTransferDeclined(transferId: Uint8Array): boolean;
    };
  };
  internal.session = {declineIncomingFile};

  await expect(runtime.declineIncomingTransfer(transferId)).resolves.toBe(true);

  expect(declineIncomingFile).toHaveBeenCalledWith(fromHex(transferId));
  expect(internal.declinedFileTransferIds).toEqual(new Set([transferId]));
  expect(internal.policyReceiverOption().fileTransferDeclined(fromHex(transferId))).toBe(true);
  expect(internal.policyReceiverOption().fileTransferDeclined(fromHex('b'.repeat(32)))).toBe(false);
});

function runtimeIdentity(runtime: MobileRuntime): DeviceIdentity {
  return (runtime as unknown as {identity: DeviceIdentity}).identity;
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
