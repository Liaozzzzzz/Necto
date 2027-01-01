import {
  blobId,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
} from '@necto/core-ts';
import type { StoredBinding } from '@/services/serialization';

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

import { nectoNative } from '@/services/native';
import { MobileRuntime } from '@/services/runtime';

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
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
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
  internal.session = { devices: () => [], ...session } as DeviceSession;
  return runtime;
}

function peerDeviceId(): Uint8Array {
  return new Uint8Array(16).fill(0xab);
}

beforeEach(() => {
  jest.clearAllMocks();
  native.deleteSharedFile.mockResolvedValue(undefined);
  native.requeuePendingShare.mockResolvedValue(undefined);
  native.readSharedFileChunk.mockImplementation(async (_id: string, _offset: number, length: number) =>
    encodeBase64(new Uint8Array(length)),
  );
});

test('a queued video is read in bounded chunks and streamed through the hub session', async () => {
  const data = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 17) & 0xff);
  const item = {
    id: 'video-1',
    kind: 'file' as const,
    name: 'clip.mp4',
    mime: 'video/mp4',
    size: data.length,
  };
  native.takePendingShare.mockResolvedValueOnce(item).mockResolvedValueOnce(null);
  native.readSharedFileChunk.mockImplementation(async (_id: string, offset: number, length: number) =>
    encodeBase64(data.slice(offset, offset + length)),
  );
  let streamedSize = 0;
  let streamedMime: string | undefined;
  let streamedContentId: Uint8Array | undefined;
  const sendFileStream = jest.fn(
    async (
      source: AsyncIterable<Uint8Array>,
      size: number,
      _name: string,
      options: {
        mime?: string;
        contentId?: Uint8Array;
        originId?: Uint8Array;
        onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
        onFilePlanned?: (plan: any) => void | Promise<void>;
        onFileFinished?: (outcome: any) => void | Promise<void>;
      },
    ) => {
      streamedMime = options.mime;
      streamedContentId = options.contentId;
      const transferId = new Uint8Array(16).fill(0x43);
      const fileKey = new Uint8Array(32).fill(9);
      const originId = options.originId ?? new Uint8Array(16).fill(5);
      let chunks = 0;
      await options.onFilePlanned?.({
        offer: {
          transferId,
          name: 'clip.mp4',
          size,
          mime: options.mime ?? 'video/mp4',
          manifestDigest: new Uint8Array(32),
          chunkCount: 1,
          compress: 0,
          mode: 0,
          keepSeed: false,
          ttlMs: 0,
          originId,
          contentId: options.contentId,
          fileKey,
        },
        chunks: [
          {
            offset: 0,
            len: size,
            chunkId: new Uint8Array(32).fill(8),
            plainLen: size,
            cid: new Uint8Array(32).fill(7),
          },
        ],
        transferId,
        groupId: new Uint8Array(16).fill(1),
        targets: [peerDeviceId()],
        route: 'hub',
        uploadPolicy: 'eager',
      });
      for await (const chunk of source) {
        streamedSize += chunk.length;
        chunks += 1;
        options.onBytesProgress?.(streamedSize, size);
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      await options.onFileFinished?.({ transferId, ok: true });
      return {
        msgId: new Uint8Array(16).fill(0x42),
        transferId,
        name: 'clip.mp4',
        size,
        chunkCount: chunks,
        manifestDigest: new Uint8Array(32),
        blobId: new Uint8Array(32),
        epoch: 1,
      };
    },
  );
  const runtime = runtimeWithOnlineSession({ sendFileStream });

  const drain = runtime.drainPendingShares();
  await waitFor(() => (runtime.getSnapshot().fileTransfers?.[0]?.bytesDone ?? 0) > 0);
  expect(runtime.getSnapshot().fileTransfers?.[0]).toMatchObject({
    name: 'clip.mp4',
    size: data.length,
  });
  await waitFor(() => runtime.getSnapshot().fileTransfers?.[0]?.bytesDone === data.length);
  await drain;

  expect(native.readSharedFile).not.toHaveBeenCalled();
  // One bounded pass computes the stable content_id, then the send reads the
  // same file again as a true stream.
  expect(native.readSharedFileChunk).toHaveBeenCalledTimes(4);
  expect(streamedSize).toBe(data.length);
  expect(streamedMime).toBe('video/mp4');
  expect(streamedContentId).toEqual(blobId(data));
  expect(native.deleteSharedFile).toHaveBeenCalledWith('video-1');
  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().fileTransfers?.[0]).toMatchObject({ deliveryState: 'delivered' });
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
    await new Promise((resolve) => setTimeout(resolve, 5));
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
  native.readSharedFileChunk.mockImplementation(async (_id: string, offset: number, length: number) =>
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
  native.takePendingShare.mockResolvedValueOnce(item).mockResolvedValueOnce(null);
  const sendFileStream = jest.fn(
    async (
      _source: AsyncIterable<Uint8Array>,
      _size: number,
      _name: string,
      options: {
        signal?: AbortSignal;
        originId?: Uint8Array;
        contentId?: Uint8Array;
        onFilePlanned?: (plan: any) => void | Promise<void>;
      },
    ) => {
      const transferId = new Uint8Array(16).fill(0x44);
      await options.onFilePlanned?.({
        offer: {
          transferId,
          name: 'cancel-me.mp4',
          size: item.size,
          mime: item.mime,
          manifestDigest: new Uint8Array(32),
          chunkCount: 1,
          compress: 0,
          mode: 0,
          keepSeed: false,
          ttlMs: 0,
          originId: options.originId ?? new Uint8Array(16).fill(6),
          contentId: options.contentId,
          fileKey: new Uint8Array(32).fill(9),
        },
        chunks: [
          {
            offset: 0,
            len: item.size,
            chunkId: new Uint8Array(32).fill(8),
            plainLen: item.size,
            cid: new Uint8Array(32).fill(7),
          },
        ],
        transferId,
        groupId: new Uint8Array(16).fill(1),
        targets: [peerDeviceId()],
        route: 'hub',
        uploadPolicy: 'eager',
      });
      return await new Promise<never>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('device: file transfer cancelled')), {
          once: true,
        });
      });
    },
  );
  const runtime = runtimeWithOnlineSession({ sendFileStream });

  const drain = runtime.drainPendingShares();
  await waitFor(() => (runtime.getSnapshot().fileTransfers?.length ?? 0) > 0);
  runtime.cancelShareTransfer();
  await drain;

  expect(sendFileStream.mock.calls[0][3].signal?.aborted).toBe(true);
  await waitFor(() => runtime.getSnapshot().fileTransfers?.[0]?.targets[0]?.state === 'cancelled');
  expect(runtime.getSnapshot().error).toBeNull();
  expect(runtime.getSnapshot().pairingOutcome?.message).toBe('已取消分享。');
  expect(native.deleteSharedFile).toHaveBeenCalledWith('video-3');
});
