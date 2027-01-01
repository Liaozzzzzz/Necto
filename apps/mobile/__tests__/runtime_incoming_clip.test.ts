import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ClipKind,
  ItemStateOp,
  encodeBase64,
  generateIdentity,
  type DeviceClipRecord,
  type DeviceFileProgress,
  type DeviceFileRecord,
  type ItemState,
} from '@necto/core-ts';

jest.mock('@/services/native', () => ({
  nectoNative: {
    writeClipboard: jest.fn(async () => true),
    writeClipboardRich: jest.fn(async () => true),
    saveReceivedFile: jest.fn(async (name: string) => `/tmp/${name}`),
    saveReceivedFileFromPath: jest.fn(async (name: string) => `/tmp/${name}`),
    historyReplaceAll: jest.fn(async () => 0),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import { nectoNative } from '@/services/native';
import { MobileRuntime } from '@/services/runtime';

const native = nectoNative as unknown as {
  writeClipboard: jest.Mock;
  writeClipboardRich: jest.Mock;
  saveReceivedFile: jest.Mock;
  saveReceivedFileFromPath: jest.Mock;
};

function incoming(overrides: Partial<DeviceClipRecord> = {}): DeviceClipRecord {
  return {
    eventId: new Uint8Array(16).fill(1),
    origin: new Uint8Array(16).fill(2),
    seq: 1,
    contentId: new Uint8Array(32).fill(3),
    createdAtMs: 1_700_000_000_000,
    receivedAtMs: 1_700_000_000_001,
    kind: ClipKind.Text,
    text: 'secret',
    sensitive: true,
    pinned: false,
    ...overrides,
  };
}

async function handle(runtime: MobileRuntime, record: DeviceClipRecord): Promise<void> {
  await (
    runtime as unknown as {
      handleIncomingClip(record: DeviceClipRecord): Promise<void>;
    }
  ).handleIncomingClip(record);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('a sensitive text clip is stored for manual use without touching the clipboard', async () => {
  const runtime = new MobileRuntime();
  await handle(runtime, incoming());

  expect(native.writeClipboard).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    text: 'secret',
    sensitive: true,
    sensitiveRule: 'peer',
  });
});

test('a sensitive rich clip keeps its payload for later copying without being applied', async () => {
  const html = new TextEncoder().encode('<b>secret</b>');
  const runtime = new MobileRuntime();
  await handle(
    runtime,
    incoming({
      kind: ClipKind.HTML,
      text: '',
      inline: html,
      preview: 'secret',
      mime: 'text/html',
    }),
  );

  expect(native.writeClipboard).not.toHaveBeenCalled();
  expect(native.writeClipboardRich).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    clipKind: 'html',
    text: 'secret',
    sensitive: true,
  });
  expect(runtime.getSnapshot().history[0].payloadBase64).toBeTruthy();
});

test('non-sensitive incoming text still writes the system clipboard', async () => {
  const runtime = new MobileRuntime();
  await handle(runtime, incoming({ text: 'normal text', sensitive: false, createdAtMs: Date.now() }));

  expect(native.writeClipboard).toHaveBeenCalledWith('normal text');
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    text: 'normal text',
  });
  expect(runtime.getSnapshot().history[0].sensitive).toBeFalsy();
});

test('a received rich clip stays in history when Android rejects the clipboard write', async () => {
  const runtime = new MobileRuntime();
  native.writeClipboardRich.mockRejectedValueOnce(new Error('clipboard denied'));
  const html = new TextEncoder().encode('<b>received over LAN</b>');

  await expect(
    handle(
      runtime,
      incoming({
        kind: ClipKind.HTML,
        text: '',
        inline: html,
        preview: 'received over LAN',
        mime: 'text/html',
        sensitive: false,
        createdAtMs: Date.now(),
      }),
    ),
  ).resolves.toBeUndefined();

  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    clipKind: 'html',
    text: 'received over LAN',
  });
  expect(runtime.getSnapshot().history[0].payloadBase64).toBeTruthy();
  expect(runtime.getSnapshot().error).toBe('写入系统剪贴板失败，请稍后重试。');
});

test('the same origin through two groups keeps one visible item and unions groups', async () => {
  const runtime = new MobileRuntime();
  const originId = new Uint8Array(16).fill(4);
  const contentId = new Uint8Array(32).fill(9);
  await handle(
    runtime,
    incoming({
      eventId: new Uint8Array(16).fill(1),
      originId,
      groupId: new Uint8Array(16).fill(5),
      contentId,
      text: 'one logical item',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );
  await handle(
    runtime,
    incoming({
      eventId: new Uint8Array(16).fill(8),
      originId,
      groupId: new Uint8Array(16).fill(6),
      contentId,
      text: 'one logical item',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );

  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(native.writeClipboard).toHaveBeenCalledTimes(1);
  expect(runtime.getSnapshot().history[0].groupIds).toEqual(['05'.repeat(16), '06'.repeat(16)]);
});

test('ItemState is pending until its group arrives, then uses LWW and records action ids', async () => {
  const runtime = new MobileRuntime();
  const origin = new Uint8Array(16).fill(2);
  const originId = new Uint8Array(16).fill(4);
  const contentId = new Uint8Array(32).fill(9);
  await handle(
    runtime,
    incoming({
      eventId: new Uint8Array(16).fill(1),
      origin,
      originId,
      groupId: new Uint8Array(16).fill(5),
      contentId,
      text: 'stateful item',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );
  const remote = async (state: ItemState, groupId: Uint8Array): Promise<void> => {
    await (
      runtime as unknown as {
        handleRemoteItemState(state: ItemState, context: { groupId: Uint8Array; sender: Uint8Array }): Promise<void>;
      }
    ).handleRemoteItemState(state, { groupId, sender: origin });
  };
  const g6 = new Uint8Array(16).fill(6);
  const pin: ItemState = {
    originId,
    originDevice: origin,
    op: 0,
    lamport: 2,
    actor: origin,
    actionId: new Uint8Array(16).fill(0xaa),
  };
  await remote(pin, g6);
  expect(runtime.getSnapshot().history[0].pinned).toBeFalsy();
  await handle(
    runtime,
    incoming({
      eventId: new Uint8Array(16).fill(8),
      origin,
      originId,
      groupId: g6,
      contentId,
      text: 'stateful item',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );
  expect(runtime.getSnapshot().history[0].pinned).toBe(true);
  expect(runtime.getSnapshot().history[0].groupIds).toEqual(['05'.repeat(16), '06'.repeat(16)]);

  await remote({ ...pin, op: 1, lamport: 1, actionId: new Uint8Array(16).fill(0xbb) }, g6);
  expect(runtime.getSnapshot().history[0].pinned).toBe(true);
  await remote({ ...pin, lamport: 2 }, g6);
  expect(runtime.getSnapshot().history).toHaveLength(1);

  const resend = jest.spyOn(
    runtime as unknown as { resendCurrentItemStateToGroup: (...args: unknown[]) => Promise<void> },
    'resendCurrentItemStateToGroup',
  );
  const g7 = new Uint8Array(16).fill(7);
  await handle(
    runtime,
    incoming({
      eventId: new Uint8Array(16).fill(9),
      origin,
      originId,
      groupId: g7,
      contentId,
      text: 'stateful item',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );
  expect(resend).toHaveBeenCalledWith(expect.objectContaining({ pinned: true }), '07'.repeat(16));
});

test('a repeated sensitive event does not add a duplicate history row', async () => {
  const runtime = new MobileRuntime();
  const record = incoming();
  await handle(runtime, record);
  await handle(runtime, record);

  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(native.writeClipboard).not.toHaveBeenCalled();
});

test('ItemState targets a received item group by its canonical hex id and can resend it', async () => {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const groupIdBytes = new Uint8Array(16).fill(0x51);
  const groupId = encodeBase64(groupIdBytes);
  const group = {
    id: groupId,
    kind: 'shared' as const,
    binding: {
      url: 'wss://nas.example/ws/v1',
      deviceId: encodeBase64(identity.deviceId),
      ed25519Public: encodeBase64(identity.ed25519Public),
      groupId,
    },
    state: {
      nextSeq: 1,
      keys: [],
      seenMessageIds: [],
      seenEventIds: [],
      peers: [],
    },
  };
  const internal = runtime as unknown as {
    identity: unknown;
    groups: unknown[];
    primaryGroupId: string | null;
    session: { sendItemState: jest.Mock; devices(): unknown[] };
    sendItemStateToGroup: jest.Mock;
    resendCurrentItemStateToGroup(
      state: {
        originDevice: string;
        originId: string;
        pinLamport: number;
        pinAction: string;
        pinned: boolean;
        pinActor: string;
        groups: string[];
      },
      groupId: string,
    ): Promise<void>;
  };
  internal.identity = identity;
  internal.groups = [group];
  internal.primaryGroupId = groupId;
  internal.session = { sendItemState: jest.fn(async () => undefined), devices: () => [] };
  internal.sendItemStateToGroup = jest.fn(async () => true);
  await handle(
    runtime,
    incoming({
      origin: identity.deviceId,
      groupId: groupIdBytes,
      originId: new Uint8Array(16).fill(0x52),
      contentId: new Uint8Array(32).fill(0x53),
      text: 'address this item by group',
      sensitive: false,
      createdAtMs: Date.now(),
    }),
  );
  const flushed = jest.fn(async () => true);
  internal.sendItemStateToGroup = flushed;
  const synced = await (
    runtime as unknown as {
      broadcastItemState(entry: unknown, op: number): Promise<boolean>;
    }
  ).broadcastItemState(runtime.getSnapshot().history[0], ItemStateOp.Pin);
  expect(synced).toBe(true);
  expect(flushed).toHaveBeenCalledWith(
    expect.objectContaining({ id: groupId }),
    expect.objectContaining({ op: ItemStateOp.Pin, originId: new Uint8Array(16).fill(0x52) }),
  );
  const state = Object.values(
    (
      runtime as unknown as {
        itemStates: Record<
          string,
          {
            groups: string[];
            originDevice: string;
            originId: string;
            pinned: boolean;
            pinLamport: number;
            pinActor: string;
            pinAction: string;
          }
        >;
      }
    ).itemStates,
  )[0];
  expect(state.groups).toEqual(['51'.repeat(16)]);

  internal.sendItemStateToGroup = jest.fn(async () => true);
  await internal.resendCurrentItemStateToGroup(state as never, '51'.repeat(16));
  expect(internal.sendItemStateToGroup).toHaveBeenCalledTimes(1);
});

test('the same file item through two groups is saved once and unions groups', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    handleIncomingFile(record: DeviceFileRecord): Promise<void>;
  };
  const sender = new Uint8Array(16).fill(2);
  const originId = new Uint8Array(16).fill(4);
  const contentId = new Uint8Array(32).fill(9);
  const data = new TextEncoder().encode('file bytes');
  const record = (transfer: number, group: number): DeviceFileRecord => ({
    transferId: new Uint8Array(16).fill(transfer),
    sender,
    name: 'a.bin',
    mime: 'application/octet-stream',
    size: data.length,
    blobId: contentId,
    data,
    originId,
    contentId,
    groupId: new Uint8Array(16).fill(group),
  });
  await internal.handleIncomingFile(record(1, 5));
  await internal.handleIncomingFile(record(2, 6));

  expect(native.saveReceivedFile).toHaveBeenCalledTimes(1);
  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(runtime.getSnapshot().history[0].groupIds).toEqual(['05'.repeat(16), '06'.repeat(16)]);
  expect(runtime.getSnapshot().history[0].mime).toBe('application/octet-stream');
});

test('incoming file progress exposes live receiver state and clears when done', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    handleIncomingFileProgress(progress: DeviceFileProgress): void;
  };
  const progress = (phase: DeviceFileProgress['phase']): DeviceFileProgress => ({
    transferId: new Uint8Array(16).fill(1),
    sender: new Uint8Array(16).fill(2),
    name: 'big.mp4',
    mime: 'video/mp4',
    size: 1000,
    receivedBytes: phase === 'receiving' ? 420 : 1000,
    receivedChunks: phase === 'receiving' ? 1 : 4,
    chunkCount: 4,
    phase,
  });

  internal.handleIncomingFileProgress(progress('receiving'));
  expect(runtime.getSnapshot().incomingTransfers).toEqual([
    expect.objectContaining({
      id: '01'.repeat(16),
      senderId: '02'.repeat(16),
      senderName: '02020202',
      name: 'big.mp4',
      size: 1000,
      receivedBytes: 420,
      receivedChunks: 1,
      chunkCount: 4,
      phase: 'receiving',
    }),
  ]);

  internal.handleIncomingFileProgress(progress('saving'));
  expect(runtime.getSnapshot().incomingTransfers?.[0]).toMatchObject({
    receivedBytes: 1000,
    phase: 'saving',
  });

  internal.handleIncomingFileProgress(progress('done'));
  expect(runtime.getSnapshot().incomingTransfers).toEqual([]);
});

test('a native-staged incoming file is saved by path without base64', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    handleIncomingFile(record: DeviceFileRecord): Promise<void>;
  };
  native.saveReceivedFileFromPath.mockResolvedValueOnce('Downloads/Necto/native-staged.mp4');
  const sender = new Uint8Array(16).fill(2);
  const record: DeviceFileRecord = {
    transferId: new Uint8Array(16).fill(7),
    sender,
    name: 'native-staged.mp4',
    mime: 'video/mp4',
    size: 4,
    blobId: new Uint8Array(32).fill(4),
    data: new Uint8Array(0),
    originId: new Uint8Array(16).fill(5),
    contentId: new Uint8Array(32).fill(6),
    stagedPath: '/tmp/necto-receive.part',
  };

  await internal.handleIncomingFile(record);

  expect(native.saveReceivedFileFromPath).toHaveBeenCalledWith(
    'native-staged.mp4',
    'video/mp4',
    '/tmp/necto-receive.part',
  );
  expect(native.saveReceivedFile).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'file',
    name: 'native-staged.mp4',
    path: 'Downloads/Necto/native-staged.mp4',
  });
});

test('a manual decline updates the ledger-backed incoming row instead of duplicating it', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    persistIncomingFilePlan(event: unknown): Promise<void>;
    handleIncomingFileProgress(progress: DeviceFileProgress): void;
  };
  const transferId = new Uint8Array(16).fill(3);
  const sender = new Uint8Array(16).fill(7);
  const originId = new Uint8Array(16).fill(4);
  const chunkRef = {
    offset: 0,
    len: 1000,
    chunkId: new Uint8Array(32).fill(9),
    plainLen: 1000,
    cid: new Uint8Array(32).fill(10),
  };
  await internal.persistIncomingFilePlan({
    offer: {
      transferId,
      name: 'declined.mp4',
      size: 1000,
      manifestDigest: new Uint8Array(32).fill(1),
      chunkCount: 1,
      chunks: [chunkRef],
      compress: 0,
      mode: 0,
      keepSeed: false,
      ttlMs: 0,
      originId,
      contentId: new Uint8Array(32).fill(5),
    },
    manifest: {
      version: 1,
      name: 'declined.mp4',
      size: 1000,
      chunker: 0,
      epoch: 1,
      chunks: [chunkRef],
      createdAtMs: 1000,
      compress: 0,
    },
    transferId,
    groupId: new Uint8Array(16).fill(8),
    sender,
  });
  const base: DeviceFileProgress = {
    transferId,
    sender,
    groupId: new Uint8Array(16).fill(8),
    name: 'declined.mp4',
    mime: 'video/mp4',
    size: 1000,
    receivedBytes: 420,
    receivedChunks: 1,
    chunkCount: 1,
    phase: 'receiving',
    originId,
    contentId: new Uint8Array(32).fill(5),
  };
  internal.handleIncomingFileProgress(base);
  internal.handleIncomingFileProgress({ ...base, phase: 'failed', reason: 'declined' });
  // Let the durable terminal write + projection refresh finish.
  await new Promise((resolve) => setTimeout(resolve, 10));

  const snapshot = runtime.getSnapshot();
  const rows = snapshot.history.filter((entry) => entry.kind === 'file');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: '04'.repeat(16),
    direction: 'in',
    receiveState: 'declined',
    receiveReason: 'declined',
  });
  expect(snapshot.fileTransfers?.[0]).toMatchObject({
    direction: 'in',
    receiveState: 'declined',
    receiveReason: 'declined',
  });
});

test('receiver keeps history rows for a manual decline and sender cancellation', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    handleIncomingFileProgress(progress: DeviceFileProgress): void;
  };
  const sender = new Uint8Array(16).fill(7);
  const base: DeviceFileProgress = {
    transferId: new Uint8Array(16).fill(3),
    sender,
    groupId: new Uint8Array(16).fill(8),
    name: 'declined.mp4',
    mime: 'video/mp4',
    size: 1000,
    receivedBytes: 420,
    receivedChunks: 1,
    chunkCount: 4,
    phase: 'receiving',
    originId: new Uint8Array(16).fill(4),
    contentId: new Uint8Array(32).fill(5),
  };

  internal.handleIncomingFileProgress(base);
  internal.handleIncomingFileProgress({
    ...base,
    phase: 'failed',
    reason: 'declined',
  });

  expect(runtime.getSnapshot().incomingTransfers).toEqual([]);
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    id: '03'.repeat(16),
    direction: 'in',
    kind: 'file',
    name: 'declined.mp4',
    originId: '04'.repeat(16),
    contentId: '05'.repeat(32),
    originDevice: '07'.repeat(16),
    receiveState: 'declined',
  });

  internal.handleIncomingFileProgress({
    ...base,
    transferId: new Uint8Array(16).fill(6),
    originId: new Uint8Array(16).fill(9),
    name: 'cancelled.mp4',
    phase: 'cancelled',
    reason: 'sender_cancelled',
  });
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    id: '06'.repeat(16),
    direction: 'in',
    name: 'cancelled.mp4',
    receiveState: 'cancelled',
    receiveReason: 'sender_cancelled',
  });
});
