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
    readSharedFileChunk: jest.fn(),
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
  readSharedFileChunk: jest.Mock;
  deleteSharedFile: jest.Mock;
  requeuePendingShare: jest.Mock;
};

function runtimeWithOnlineSession(session: Partial<DeviceSession>): MobileRuntime {
  const runtime = new MobileRuntime();
  const identity: DeviceIdentity = generateIdentity();
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const binding: StoredBinding = {
    url: 'ws://example/ws/v1',
    deviceId: encodeBase64(peerDeviceId()),
    ed25519Public: encodeBase64(generateIdentity().ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    phase: string;
    session: DeviceSession | null;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = state;
  internal.phase = 'online';
  internal.session = {devices: () => [], ...session} as DeviceSession;
  return runtime;
}

function peerDeviceId(): Uint8Array {
  return new Uint8Array(16).fill(0xab);
}

beforeEach(() => {
  jest.clearAllMocks();
  native.deleteSharedFile.mockResolvedValue(undefined);
  native.requeuePendingShare.mockResolvedValue(undefined);
});

test('a queued video is read in bounded chunks and streamed through the hub session', async () => {
  const data = Uint8Array.from({length: 300_000}, (_, i) => (i * 17) & 0xff);
  const item = {
    id: 'video-1',
    kind: 'file' as const,
    name: 'clip.mp4',
    mime: 'video/mp4',
    size: data.length,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  native.readSharedFileChunk.mockImplementation(
    async (_id: string, offset: number, length: number) =>
      encodeBase64(data.slice(offset, offset + length)),
  );
  let streamedSize = 0;
  let streamedMime: string | undefined;
  const sendFileStream = jest.fn(
    async (
      source: AsyncIterable<Uint8Array>,
      size: number,
      _name: string,
      options: {
        mime?: string;
        onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
      },
    ) => {
      streamedMime = options.mime;
      let chunks = 0;
      for await (const chunk of source) {
        streamedSize += chunk.length;
        chunks += 1;
        options.onBytesProgress?.(streamedSize, size);
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      return {
        msgId: new Uint8Array(16).fill(0x42),
        transferId: new Uint8Array(16).fill(0x43),
        name: 'clip.mp4',
        size,
        chunkCount: chunks,
        manifestDigest: new Uint8Array(32),
        blobId: new Uint8Array(32),
        epoch: 1,
      };
    },
  );
  const runtime = runtimeWithOnlineSession({sendFileStream});

  const drain = runtime.drainPendingShares();
  await waitFor(
    () => (runtime.getSnapshot().shareTransfer?.transferredBytes ?? 0) > 0,
  );
  expect(runtime.getSnapshot().shareTransfer).toMatchObject({
    id: 'video-1',
    name: 'clip.mp4',
    size: data.length,
  });
  await waitFor(
    () => runtime.getSnapshot().shareTransfer?.awaitingConfirmation === true,
  );
  expect(runtime.getSnapshot().shareTransfer).toMatchObject({
    transferredBytes: data.length,
    awaitingConfirmation: true,
  });
  await drain;

  expect(native.readSharedFile).not.toHaveBeenCalled();
  expect(native.readSharedFileChunk).toHaveBeenCalledTimes(2);
  expect(streamedSize).toBe(data.length);
  expect(streamedMime).toBe('video/mp4');
  expect(native.deleteSharedFile).toHaveBeenCalledWith('video-1');
  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().shareTransfer).toBeNull();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: 'clip.mp4',
    size: data.length,
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('a failed video share shows a transient toast instead of a permanent error banner', async () => {
  const data = new Uint8Array([1, 2, 3, 4]);
  native.takePendingShare
    .mockResolvedValueOnce({
      id: 'video-2',
      kind: 'file',
      name: 'broken.mp4',
      mime: 'video/mp4',
      size: data.length,
    })
    .mockResolvedValueOnce(null);
  native.readSharedFileChunk.mockImplementation(
    async (_id: string, offset: number, length: number) =>
      encodeBase64(data.slice(offset, offset + length)),
  );
  const runtime = runtimeWithOnlineSession({
    sendFileStream: jest.fn(async () => {
      throw new Error('device: file offer was rejected');
    }),
  });

  await runtime.drainPendingShares();

  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().pairingOutcome).toMatchObject({
    tone: 'danger',
    message: '接收设备没有接收这个文件。请检查对方的内容权限或文件大小限制。',
  });
  expect(native.deleteSharedFile).toHaveBeenCalledWith('video-2');
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: 'broken.mp4',
    deliveryState: 'failed',
  });
});

test('an active video share can be cancelled from the progress card', async () => {
  const item = {
    id: 'video-3',
    kind: 'file' as const,
    name: 'cancel-me.mp4',
    mime: 'video/mp4',
    size: 3_000_000,
  };
  native.takePendingShare
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  const sendFileStream = jest.fn(
    (
      _source: AsyncIterable<Uint8Array>,
      _size: number,
      _name: string,
      options: {signal?: AbortSignal},
    ) =>
      new Promise<never>((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new Error('device: file transfer cancelled')),
          {once: true},
        );
      }),
  );
  const runtime = runtimeWithOnlineSession({sendFileStream});

  const drain = runtime.drainPendingShares();
  await waitFor(() => runtime.getSnapshot().shareTransfer?.id === 'video-3');
  runtime.cancelShareTransfer();
  expect(runtime.getSnapshot().shareTransfer?.cancelling).toBe(true);
  await drain;

  expect(sendFileStream.mock.calls[0][3].signal?.aborted).toBe(true);
  expect(runtime.getSnapshot().shareTransfer).toBeNull();
  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe('已取消分享。');
  expect(runtime.getSnapshot().history).toHaveLength(0);
  expect(native.deleteSharedFile).toHaveBeenCalledWith('video-3');
});
