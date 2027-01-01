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
    prepareSharedFile: jest.fn(),
    prepareSharedFileManifest: jest.fn(),
    nextPreparedFileFrame: jest.fn(),
    finishPreparedFile: jest.fn(),
    closePreparedFile: jest.fn(() => Promise.resolve()),
    preparedFileUploadProgress: jest.fn(() => Promise.resolve({ chunkCount: 0, uploadedBytes: 0 })),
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
  prepareSharedFile: jest.Mock;
  prepareSharedFileManifest: jest.Mock;
  nextPreparedFileFrame: jest.Mock;
  finishPreparedFile: jest.Mock;
  closePreparedFile: jest.Mock;
  preparedFileUploadProgress: jest.Mock;
  deleteSharedFile: jest.Mock;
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
    deviceId: encodeBase64(new Uint8Array(16).fill(0xab)),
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

beforeEach(() => {
  jest.clearAllMocks();
  native.deleteSharedFile.mockResolvedValue(undefined);
  native.readSharedFileChunk.mockImplementation(async (_id: string, _offset: number, length: number) =>
    encodeBase64(new Uint8Array(length)),
  );
});

test('a shared video uses native chunk sealing and only carries sealed frames over the bridge', async () => {
  const item = {
    id: 'native-video',
    kind: 'file' as const,
    name: 'native.mp4',
    mime: 'video/mp4',
    size: 3_000_000,
  };
  native.takePendingShare.mockResolvedValueOnce(item).mockResolvedValueOnce(null);
  native.prepareSharedFile.mockResolvedValue({ handle: 7, size: item.size });
  native.nextPreparedFileFrame
    .mockResolvedValueOnce(
      JSON.stringify({
        frame: encodeBase64(new Uint8Array([1, 2, 3])),
        plainLen: 1_500_000,
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        frame: encodeBase64(new Uint8Array([4, 5, 6])),
        plainLen: 1_500_000,
      }),
    )
    .mockResolvedValueOnce(null);
  native.finishPreparedFile.mockResolvedValue(
    JSON.stringify({
      manifest: encodeBase64(new Uint8Array([7, 8, 9])),
      chunkCount: 2,
      size: item.size,
    }),
  );
  let openedWith: { fileKeyBase64: string; contentIdBase64: string; transferIDBase64: string } | undefined;
  let preparedContentId: Uint8Array | undefined;
  const sendPreparedFile = jest.fn(
    async (
      open: (ctx: {
        transferId: Uint8Array;
        epoch: number;
        groupKey: Uint8Array;
        fileKey: Uint8Array;
        contentId: Uint8Array;
        nowMs: number;
      }) => Promise<unknown>,
      _name: string,
      options: {
        mime?: string;
        contentId?: Uint8Array;
        onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
        signal?: AbortSignal;
      },
    ) => {
      preparedContentId = options.contentId;
      const prepared = (await open({
        transferId: new Uint8Array(16).fill(0x33),
        epoch: 1,
        groupKey: new Uint8Array(32).fill(0x44),
        fileKey: new Uint8Array(32).fill(0x45),
        contentId: new Uint8Array(32).fill(0x46),
        nowMs: 123,
      })) as {
        size: number;
        nextFrame(): Promise<{ frame: Uint8Array; plainLen: number } | null>;
        finish(meta: { name: string; mime?: string; epoch: number; createdAtMs: number }): Promise<{
          manifest: Uint8Array;
          chunkCount: number;
          size: number;
        }>;
        close(): Promise<void>;
      };
      let uploaded = 0;
      let frames = 0;
      for (;;) {
        const chunk = await prepared.nextFrame();
        if (!chunk) break;
        uploaded += chunk.plainLen;
        frames += 1;
        options.onBytesProgress?.(uploaded, prepared.size);
      }
      const finished = await prepared.finish({
        name: 'native.mp4',
        mime: options.mime,
        epoch: 1,
        createdAtMs: 123,
      });
      expect(finished.chunkCount).toBe(frames);
      expect(finished.size).toBe(uploaded);
      await prepared.close();
      return {
        msgId: new Uint8Array(16).fill(0x55),
        transferId: new Uint8Array(16).fill(0x56),
        name: 'native.mp4',
        size: prepared.size,
        chunkCount: frames,
        manifestDigest: new Uint8Array(32),
        blobId: new Uint8Array(32),
        epoch: 1,
      };
    },
  );
  native.prepareSharedFile.mockImplementation(
    async (_id: string, fileKeyBase64: string, contentIdBase64: string, transferIDBase64: string) => {
      openedWith = { fileKeyBase64, contentIdBase64, transferIDBase64 };
      return { handle: 7, size: item.size };
    },
  );
  const runtime = runtimeWithOnlineSession({ sendPreparedFile });

  await runtime.drainPendingShares();

  expect(openedWith).toEqual({
    fileKeyBase64: encodeBase64(new Uint8Array(32).fill(0x45)),
    contentIdBase64: encodeBase64(new Uint8Array(32).fill(0x46)),
    transferIDBase64: encodeBase64(new Uint8Array(16).fill(0x33)),
  });
  expect(preparedContentId).toEqual(blobId(new Uint8Array(item.size)));
  expect(native.prepareSharedFile).toHaveBeenCalledWith(
    'native-video',
    expect.any(String),
    expect.any(String),
    expect.any(String),
  );
  expect(native.readSharedFile).not.toHaveBeenCalled();
  expect(native.nextPreparedFileFrame).toHaveBeenCalledTimes(3);
  expect(native.finishPreparedFile).toHaveBeenCalledWith(7, 'native.mp4', 'video/mp4', 1, 123);
  expect(native.closePreparedFile).toHaveBeenCalledWith(7);
  expect(native.deleteSharedFile).toHaveBeenCalledWith('native-video');
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: 'native.mp4',
    size: item.size,
  });
});

test('a native bridge with direct upload sends sealed chunks without per-chunk bridge calls', async () => {
  const item = {
    id: 'direct-video',
    kind: 'file' as const,
    name: 'direct.mp4',
    mime: 'video/mp4',
    size: 3_000_000,
  };
  native.takePendingShare.mockResolvedValueOnce(item).mockResolvedValueOnce(null);
  native.prepareSharedFile.mockResolvedValue({ handle: 9, size: item.size });
  native.finishPreparedFile.mockResolvedValue(
    JSON.stringify({
      manifest: encodeBase64(new Uint8Array([7, 8, 9])),
      chunkCount: 2,
      size: item.size,
    }),
  );
  native.preparedFileUploadProgress.mockResolvedValue({ chunkCount: 1, uploadedBytes: 1_000_000 });
  const uploadPreparedFile = jest.fn(async () => ({ chunkCount: 2, uploadedBytes: item.size }));
  const sendPreparedFile = jest.fn(async (open: any, _name: string, options: any) => {
    const ctx = {
      transferId: new Uint8Array(16).fill(0x33),
      epoch: 1,
      groupKey: new Uint8Array(32).fill(0x44),
      fileKey: new Uint8Array(32).fill(0x45),
      contentId: new Uint8Array(32).fill(0x46),
      nowMs: 123,
    };
    const prepared = (await open(ctx)) as any;
    const direct = await prepared.uploadDirect(
      { uploadPreparedFile },
      {
        ...ctx,
        signal: options.signal,
        onBytesProgress: options.onBytesProgress,
      },
    );
    expect(direct).toEqual({ chunkCount: 2, uploadedBytes: item.size });
    expect(typeof prepared.nextFrame).toBe('function');
    const finished = await prepared.finish({
      name: 'direct.mp4',
      mime: options.mime,
      epoch: 1,
      createdAtMs: 123,
    });
    expect(finished.size).toBe(item.size);
    await prepared.close();
    return {
      msgId: new Uint8Array(16).fill(0x55),
      transferId: ctx.transferId,
      name: 'direct.mp4',
      size: item.size,
      chunkCount: 2,
      manifestDigest: new Uint8Array(32),
      blobId: new Uint8Array(32),
      epoch: 1,
    };
  });
  const runtime = runtimeWithOnlineSession({ sendPreparedFile });

  await runtime.drainPendingShares();

  expect(uploadPreparedFile).toHaveBeenCalledTimes(1);
  expect(uploadPreparedFile).toHaveBeenCalledWith(9, { signal: expect.anything() });
  expect(native.nextPreparedFileFrame).not.toHaveBeenCalled();
  expect(native.finishPreparedFile).toHaveBeenCalledWith(9, 'direct.mp4', 'video/mp4', 1, 123);
  expect(native.closePreparedFile).toHaveBeenCalledWith(9);
  expect(native.deleteSharedFile).toHaveBeenCalledWith('direct-video');
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'out',
    kind: 'file',
    name: 'direct.mp4',
    size: item.size,
  });
});

test('native manifest preparation avoids pulling frame bodies through JS', async () => {
  const item = {
    id: 'manifest-video',
    kind: 'file' as const,
    name: 'manifest.mp4',
    mime: 'video/mp4',
    size: 3_000_000,
  };
  const manifest = new Uint8Array([7, 8, 9]);
  const manifestJSON = JSON.stringify({
    manifest: encodeBase64(manifest),
    chunkCount: 2,
    size: item.size,
  });
  native.prepareSharedFile.mockResolvedValue({ handle: 7, size: item.size });
  native.prepareSharedFileManifest.mockResolvedValue(manifestJSON);
  native.finishPreparedFile.mockResolvedValue(manifestJSON);
  const uploadPreparedFile = jest.fn(async () => ({
    chunkCount: 2,
    uploadedBytes: item.size,
  }));
  const context = {
    transferId: new Uint8Array(16).fill(0x33),
    epoch: 1,
    groupKey: new Uint8Array(32).fill(0x44),
    fileKey: new Uint8Array(32).fill(0x45),
    contentId: new Uint8Array(32).fill(0x46),
    nowMs: 123,
  };
  const sendPreparedFile = jest.fn(async (open: any, _name: string, options: any) => {
    const prepared = await open(context);
    expect(
      await prepared.prepareManifest({
        name: item.name,
        mime: item.mime,
        epoch: 1,
        createdAtMs: 123,
      }),
    ).toEqual({
      manifest,
      chunkCount: 2,
      size: item.size,
    });
    expect(
      await prepared.uploadDirect(
        { uploadPreparedFile },
        {
          ...context,
          onBytesProgress: options.onBytesProgress,
          signal: options.signal,
        },
      ),
    ).toEqual({ chunkCount: 2, uploadedBytes: item.size });
    await prepared.finish({
      name: item.name,
      mime: item.mime,
      epoch: 1,
      createdAtMs: 123,
    });
    await prepared.close();
    return {
      msgId: new Uint8Array(16).fill(0x55),
      transferId: context.transferId,
      name: item.name,
      size: item.size,
      chunkCount: 2,
      manifestDigest: new Uint8Array(32),
      blobId: new Uint8Array(32),
      epoch: 1,
    };
  });
  const runtime = new MobileRuntime();
  const result = await (
    runtime as unknown as {
      sendSharedFileNatively(
        session: DeviceSession,
        sharedItem: typeof item,
        name: string,
        onProgress: (uploaded: number, total: number) => void,
        signal: AbortSignal,
      ): Promise<{ size: number }>;
    }
  ).sendSharedFileNatively(
    { sendPreparedFile } as unknown as DeviceSession,
    item,
    item.name,
    () => undefined,
    new AbortController().signal,
  );

  expect(result.size).toBe(item.size);
  expect(native.prepareSharedFileManifest).toHaveBeenCalledWith(
    item.id,
    encodeBase64(context.fileKey),
    encodeBase64(context.contentId),
    encodeBase64(context.transferId),
    item.name,
    item.mime,
    1,
    123,
  );
  expect(native.nextPreparedFileFrame).not.toHaveBeenCalled();
  expect(uploadPreparedFile).toHaveBeenCalledWith(7, { signal: expect.anything() });
  expect(native.finishPreparedFile).toHaveBeenCalledWith(7, item.name, item.mime, 1, 123);
  expect(native.closePreparedFile).toHaveBeenCalledWith(7);
});

test('shared-file content_id uses native BLAKE3 instead of moving the file through JS', async () => {
  const data = new Uint8Array(1_000_000);
  for (let i = 0; i < data.length; i += 1) data[i] = (i * 17) & 0xff;
  const item = {
    id: 'native-hash',
    kind: 'file' as const,
    name: 'large.mp4',
    mime: 'video/mp4',
    size: data.length,
  };
  const nativeModule = nectoNative as unknown as {
    hashSharedFile?: jest.Mock;
  };
  nativeModule.hashSharedFile = jest.fn(async () => ({
    contentId: encodeBase64(blobId(data)),
    size: data.length,
  }));
  try {
    const runtime = new MobileRuntime();
    const contentId = await (
      runtime as unknown as {
        sharedFileContentId(item: {
          id: string;
          kind: 'file';
          name: string;
          mime: string;
          size: number;
        }): Promise<Uint8Array>;
      }
    ).sharedFileContentId(item);
    expect(contentId).toEqual(blobId(data));
    expect(nativeModule.hashSharedFile).toHaveBeenCalledWith(item.id);
    expect(native.readSharedFileChunk).not.toHaveBeenCalled();
  } finally {
    delete nativeModule.hashSharedFile;
  }
});
