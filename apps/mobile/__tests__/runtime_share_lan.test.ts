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
  toHex,
  type HistoryEntry,
  type StoredBinding,
} from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    updateStatus: jest.fn(() => Promise.resolve()),
    takePendingShare: jest.fn(),
    readSharedFile: jest.fn(),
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
    shareRetryTimer: ReturnType<typeof setTimeout> | null;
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
  expect(internal.shareRetryTimer).toBeNull();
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
    shareRetryTimer: ReturnType<typeof setTimeout> | null;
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
  expect(internal.shareRetryTimer).toBeNull();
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

test('a pending share is restored after the JS runtime loses its native queue entry', async () => {
  const runtime = runtimeWithOfflinePeer(generateIdentity());
  const originHex = 'a'.repeat(32);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    restorePendingShareDeliveries(): Promise<void>;
  };
  internal.history = [{
    id: originHex,
    direction: 'out',
    kind: 'file',
    name: 'restore-me.mp4',
    mime: 'video/mp4',
    size: 3,
    originId: originHex,
    atMs: Date.now(),
    deliveryState: 'pending',
  }];
  internal.shareOrigins = {'lost-share-id': originHex};
  nectoNative!.readSharedFileChunk = jest.fn(
    async () => encodeBase64(new Uint8Array([1])),
  );

  try {
    await internal.restorePendingShareDeliveries();
  } finally {
    delete nectoNative!.readSharedFileChunk;
  }

  expect(native.requeuePendingShare).toHaveBeenCalledWith({
    id: 'lost-share-id',
    kind: 'file',
    name: 'restore-me.mp4',
    mime: 'video/mp4',
    size: 3,
  });
});

test('offline large files use the native prepared upload instead of sealing them in JS', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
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
  const seenTransfers: Array<{
    targets?: Array<{peerId: string; state: string}>;
  }> = [];
  const unsubscribe = runtime.subscribe(snapshot => {
    if (snapshot.shareTransfer) seenTransfers.push(snapshot.shareTransfer);
  });

  try {
    await runtime.drainPendingShares();
  } finally {
    unsubscribe();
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
  const peerId = toHex(peer.deviceId);
  expect(seenTransfers.some(transfer =>
    transfer.targets?.some(target => target.peerId === peerId && target.state === 'sending'),
  )).toBe(true);
  expect(seenTransfers.some(transfer =>
    transfer.targets?.some(target => target.peerId === peerId && target.state === 'delivered'),
  )).toBe(true);
});

test('a retry does not upload again to a peer already marked delivered', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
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
  expect(runtime.getSnapshot().shareTransfer).toBeNull();
});

test('cancelShareTarget cancels one recipient and keeps the shared history', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const item = {
    id: 'cancel-one-target',
    kind: 'file' as const,
    name: 'cancel-target.mp4',
    mime: 'video/mp4',
    size: 5,
  };
  const originHex = 'c'.repeat(32);
  const peerId = toHex(peer.deviceId);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    beginShareTransfer(sharedItem: typeof item): void;
    initializeSharedFileDelivery(originHex: string): void;
  };
  internal.history = [{
    id: originHex,
    direction: 'out',
    kind: 'file',
    name: item.name,
    size: item.size,
    originId: originHex,
    atMs: Date.now(),
    deliveryState: 'pending',
    deliveryPeers: {[peerId]: {state: 'pending'}},
  }];
  internal.shareOrigins = {[item.id]: originHex};
  internal.beginShareTransfer(item);
  internal.initializeSharedFileDelivery(originHex);

  runtime.cancelShareTarget(item.id, peerId);

  expect(runtime.getSnapshot().shareTransfer?.targets?.[0]).toMatchObject({
    peerId,
    state: 'cancelled',
  });
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0].deliveryPeers?.[peerId]).toMatchObject({
    state: 'cancelled',
    reason: 'cancelled',
  });
});

test('cancelShareTarget aborts only the in-flight recipient upload', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const item = {
    id: 'cancel-in-flight-target',
    kind: 'file' as const,
    name: 'cancel-flight.mp4',
    mime: 'video/mp4',
    size: 5,
  };
  const originHex = 'e'.repeat(32);
  const peerId = toHex(peer.deviceId);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    beginShareTransfer(item: {
      id: string;
      kind: 'file';
      name: string;
      mime: string;
      size: number;
    }): void;
    initializeSharedFileDelivery(originHex: string): void;
    connectPeer(
      peerId: string,
    ): Promise<{session: {sendFile: jest.Mock}; origin: 'lan'}>;
  };
  internal.history = [{
    id: originHex,
    direction: 'out',
    kind: 'file',
    name: item.name,
    size: item.size,
    originId: originHex,
    atMs: Date.now(),
    deliveryState: 'pending',
    deliveryPeers: {[peerId]: {state: 'pending'}},
  }];
  internal.shareOrigins = {[item.id]: originHex};
  internal.beginShareTransfer(item);
  internal.initializeSharedFileDelivery(originHex);
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValueOnce(
    encodeBase64(new Uint8Array(item.size)),
  );
  const sendFile = jest.fn(
    (
      _data: Uint8Array,
      _name: string,
      options: {signal?: AbortSignal},
    ) =>
      new Promise<never>((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new Error('device: file transfer cancelled')),
          {once: true},
        );
        runtime.cancelShareTarget(item.id, peerId);
      }),
  );
  internal.connectPeer = jest.fn(async () => ({
    session: {sendFile},
    origin: 'lan' as const,
  }));

  await runtime.drainPendingShares();

  expect(sendFile).toHaveBeenCalledTimes(1);
  expect(native.requeuePendingShare).not.toHaveBeenCalled();
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().shareTransfer).toBeNull();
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

test('a retryable offline file failure stays visible and is updated after success', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'retry-file',
    kind: 'file' as const,
    name: 'retry.bin',
    mime: 'application/octet-stream',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const sendFile = jest
    .spyOn(runtime as unknown as {sendFileToLANPeers: jest.Mock}, 'sendFileToLANPeers')
    .mockRejectedValueOnce(new Error('addressing: all candidates failed'))
    .mockResolvedValueOnce({origin: 'lan', failed: [], rejected: []});

  await runtime.drainPendingShares();
  expect(native.requeuePendingShare).toHaveBeenCalledWith(item);
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: item.name,
    deliveryState: 'pending',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {state: 'pending'},
    },
  });

  (runtime as unknown as {shareRetryAt: number}).shareRetryAt = 0;
  native.takePendingShare.mockReset();
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  await runtime.drainPendingShares();

  expect(sendFile).toHaveBeenCalledTimes(2);
  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: item.name,
    deliveryState: 'delivered',
    deliveryPeers: {
      [toHex(peer.deviceId)]: {state: 'delivered'},
    },
  });
});

test('the stored retry count is capped at the configured retry budget', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'retry-cap-file',
    kind: 'file' as const,
    name: 'cap.bin',
    mime: 'application/octet-stream',
    size: bytes.length,
  };
  const internal = runtime as unknown as {
    sendFileToLANPeers: jest.Mock;
    settings: {fileRetryCount: number};
    clearShareRetry(): void;
  };
  internal.settings.fileRetryCount = 2;
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(new Error('device: peer offline'));

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    internal.clearShareRetry();
    native.takePendingShare.mockReset();
    native.takePendingShare
      .mockResolvedValueOnce(item)
      .mockResolvedValueOnce(null);
    await runtime.drainPendingShares();
    const record = runtime.getSnapshot().history[0].deliveryPeers?.[
      toHex(peer.deviceId)
    ];
    if (attempt < 3) {
      expect(record).toMatchObject({state: 'pending', retryCount: attempt});
    } else {
      expect(record).toMatchObject({
        state: 'failed',
        reason: 'retry_limit',
        retryCount: 2,
      });
    }
  }
});

test('deleting an outgoing file record discards its pending retry task', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'delete-retrying-file',
    kind: 'file' as const,
    name: 'retrying.bin',
    mime: 'application/octet-stream',
    size: bytes.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {
    sendFileToLANPeers: jest.Mock;
    shareOrigins: Record<string, string>;
    shareRetryTimer: ReturnType<typeof setTimeout> | null;
    shareRetryAt: number;
  };
  jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(new Error('addressing: all candidates failed'));

  await runtime.drainPendingShares();

  const entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('pending');
  expect(internal.shareOrigins[item.id]).toBe(entry.originId);
  expect(internal.shareRetryTimer).not.toBeNull();

  await runtime.removeHistoryEntry(entry.id);

  expect(native.deleteSharedFile).toHaveBeenCalledWith(item.id);
  expect(internal.shareOrigins[item.id]).toBeUndefined();
  expect(internal.shareRetryTimer).toBeNull();
  expect(internal.shareRetryAt).toBe(0);
  expect(runtime.getSnapshot().history).toHaveLength(0);
});

test('a deleted retry task stays discarded even when the native queue still returns it', async () => {
  const peer = generateIdentity();
  const runtime = runtimeWithOfflinePeer(peer);
  const bytes = new Uint8Array([1, 2, 3]);
  const item = {
    id: 'delete-native-retry-file',
    kind: 'file' as const,
    name: 'native-retry.bin',
    mime: 'application/octet-stream',
    size: bytes.length,
  };
  native.takePendingShare.mockReset();
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFile.mockResolvedValue(encodeBase64(bytes));
  const internal = runtime as unknown as {
    sendFileToLANPeers: jest.Mock;
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    shareRetryTimer: ReturnType<typeof setTimeout> | null;
    shareRetryAt: number;
  };
  const sendFile = jest
    .spyOn(internal, 'sendFileToLANPeers')
    .mockRejectedValue(new Error('addressing: all candidates failed'));

  await runtime.drainPendingShares();
  const entry = runtime.getSnapshot().history[0];
  const deliveredOrigin = 'f'.repeat(32);
  internal.history = [
    ...internal.history,
    {
      id: deliveredOrigin,
      originId: deliveredOrigin,
      direction: 'out',
      kind: 'file',
      name: 'already-delivered.bin',
      size: bytes.length,
      atMs: Date.now(),
      deliveryState: 'delivered',
      deliveryPeers: {[toHex(peer.deviceId)]: {state: 'delivered'}},
    },
  ];
  internal.shareOrigins['old-successful-share'] = deliveredOrigin;
  expect(internal.shareRetryTimer).not.toBeNull();

  await runtime.removeHistoryEntry(entry.id);

  expect(internal.shareRetryTimer).toBeNull();
  expect(internal.shareOrigins['old-successful-share']).toBe(deliveredOrigin);
  expect(internal.shareOrigins[item.id]).toBeUndefined();
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0].deliveryPeers?.[
    toHex(peer.deviceId)
  ]?.state).toBe('delivered');

  // An old native binary may still return the discarded queue entry once.
  // Taking it must consume the tombstone without recreating the deleted row.
  native.takePendingShare.mockReset();
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  await runtime.drainPendingShares();

  expect(sendFile).toHaveBeenCalledTimes(1);
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0].id).toBe(deliveredOrigin);
  expect(runtime.getSnapshot().history[0].deliveryPeers?.[
    toHex(peer.deviceId)
  ]?.state).toBe('delivered');
});

test('deleting a file task leaves another queued share retry timer alone', () => {
  const runtime = runtimeWithOfflinePeer(generateIdentity());
  const origin = 'a'.repeat(32);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    shareOrigins: Record<string, string>;
    shareRetryTimer: ReturnType<typeof setTimeout> | null;
    shareRetryOwnerId: string | null;
    scheduleShareRetry(delayMs: number, ownerId?: string): void;
    discardPendingShareTasks(origins: Set<string>): string[];
    clearShareRetry(): void;
  };
  internal.history = [{
    id: origin,
    originId: origin,
    direction: 'out',
    kind: 'file',
    name: 'deleted.bin',
    size: 3,
    atMs: Date.now(),
    deliveryState: 'pending',
  }];
  internal.shareOrigins = {'deleted-file-share': origin};
  internal.scheduleShareRetry(30_000, 'text-share-retry');

  internal.discardPendingShareTasks(new Set([origin]));

  expect(internal.shareRetryTimer).not.toBeNull();
  expect(internal.shareRetryOwnerId).toBe('text-share-retry');
  expect(internal.shareOrigins['deleted-file-share']).toBeUndefined();
  internal.clearShareRetry();
});
