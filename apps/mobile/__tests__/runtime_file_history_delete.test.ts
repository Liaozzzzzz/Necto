import AsyncStorage from '@react-native-async-storage/async-storage';
import { MemoryTransferLedger, encodeBase64, generateIdentity } from '@necto/core-ts';
import { toHex } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    getDeviceModel: jest.fn(async () => 'Test phone'),
    sealSecret: jest.fn(async (plain: string) => `sealed:${plain}`),
    unsealSecret: jest.fn(async (blob: string) => blob.replace(/^sealed:/, '')),
    historyLoad: jest.fn(async () => []),
    historyReplaceAll: jest.fn(async () => 1),
    saveReceivedFile: jest.fn(async (name: string) => `/tmp/${name}`),
    saveReceivedFileFromPath: jest.fn(async (name: string) => `/tmp/${name}`),
    updateStatus: jest.fn(async () => undefined),
    isIgnoringBatteryOptimizations: jest.fn(async () => false),
    isNotificationListenerEnabled: jest.fn(async () => true),
  },
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';
import { nectoNative } from '@/services/native';

type InternalRuntime = {
  identity: ReturnType<typeof generateIdentity>;
  transferLedger: MemoryTransferLedger;
  history: Array<Record<string, any>>;
  itemStates: Record<string, Record<string, any>>;
  refreshFileTransfers(): Promise<void>;
  syncHistoryFromFileTransfers(): void;
  appendHistory(entry: Record<string, any>): void;
  handleIncomingFile(record: Record<string, any>): Promise<void>;
};

function setup(): {
  runtime: MobileRuntime;
  internal: InternalRuntime;
  ledger: MemoryTransferLedger;
} {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as InternalRuntime;
  internal.identity = generateIdentity();
  internal.transferLedger = new MemoryTransferLedger();
  return { runtime, internal, ledger: internal.transferLedger };
}

async function seedFile(
  ledger: MemoryTransferLedger,
  options: {
    transferFill: number;
    originFill: number;
    originDevice: Uint8Array;
    direction: 'in' | 'out';
    name?: string;
  },
): Promise<void> {
  const now = Date.now();
  const groupId = encodeBase64(new Uint8Array(16).fill(0x44));
  await ledger.saveTransfer({
    transferId: encodeBase64(new Uint8Array(16).fill(options.transferFill)),
    direction: options.direction,
    state: 'done',
    name: options.name ?? 'report.pdf',
    size: 128,
    offer: '',
    createdAtMs: now,
    updatedAtMs: now,
    bytesDone: 128,
    acceptedAtMs: now,
    groupId,
    originId: encodeBase64(new Uint8Array(16).fill(options.originFill)),
    originDevice: encodeBase64(options.originDevice),
    ...(options.direction === 'in' ? { sender: encodeBase64(options.originDevice) } : {}),
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('deleting a received file record stays hidden after the ledger projection refreshes', async () => {
  const { runtime, internal, ledger } = setup();
  await seedFile(ledger, {
    transferFill: 0x31,
    originFill: 0x11,
    originDevice: new Uint8Array(16).fill(0x51),
    direction: 'in',
    name: 'received.pdf',
  });
  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history.map((entry) => entry.name)).toEqual(['received.pdf']);

  const entry = runtime.getSnapshot().history[0];
  await runtime.removeHistoryEntry(entry.id);
  expect(runtime.getSnapshot().history).toHaveLength(0);
  // Deleting a history record only hides the item; the durable transfer row
  // (and the saved file it points at) must remain.
  expect(runtime.getSnapshot().fileTransfers).toHaveLength(1);

  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history).toHaveLength(0);
});

test('deleting a sent file record stays hidden after the ledger projection refreshes', async () => {
  const { runtime, internal, ledger } = setup();
  await seedFile(ledger, {
    transferFill: 0x32,
    originFill: 0x12,
    originDevice: internal.identity.deviceId,
    direction: 'out',
    name: 'sent.pdf',
  });
  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history.map((entry) => entry.name)).toEqual(['sent.pdf']);

  const entry = runtime.getSnapshot().history[0];
  await runtime.removeHistoryEntry(entry.id);
  expect(runtime.getSnapshot().history).toHaveLength(0);

  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history).toHaveLength(0);
  expect(runtime.getSnapshot().fileTransfers).toHaveLength(1);
});

test('late history appends cannot resurrect a tombstoned file record', async () => {
  const { runtime, internal, ledger } = setup();
  await seedFile(ledger, {
    transferFill: 0x33,
    originFill: 0x13,
    originDevice: new Uint8Array(16).fill(0x53),
    direction: 'in',
    name: 'late.pdf',
  });
  await internal.refreshFileTransfers();
  const entry = runtime.getSnapshot().history[0];
  await runtime.removeHistoryEntry(entry.id);
  expect(runtime.getSnapshot().history).toHaveLength(0);

  internal.appendHistory({ ...entry, receiveState: 'received' });
  expect(runtime.getSnapshot().history).toHaveLength(0);
});

test('a stale history row is filtered when its persisted item state is a tombstone', async () => {
  const { runtime, internal, ledger } = setup();
  await seedFile(ledger, {
    transferFill: 0x34,
    originFill: 0x14,
    originDevice: new Uint8Array(16).fill(0x54),
    direction: 'in',
    name: 'stale.pdf',
  });
  await internal.refreshFileTransfers();
  const entry = runtime.getSnapshot().history[0];
  await runtime.removeHistoryEntry(entry.id);
  // Reproduce the old buggy persisted state: the deleted row is still in
  // history, but the durable item-state tombstone says it was removed.
  internal.history = [entry];
  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history).toHaveLength(0);
});

test('clearing unpinned content hides file records from later projection refreshes', async () => {
  const { runtime, internal, ledger } = setup();
  await seedFile(ledger, {
    transferFill: 0x35,
    originFill: 0x15,
    originDevice: new Uint8Array(16).fill(0x55),
    direction: 'in',
    name: 'cleared.pdf',
  });
  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history).toHaveLength(1);

  await expect(runtime.clearUnpinnedHistory()).resolves.toBe(1);
  expect(runtime.getSnapshot().history).toHaveLength(0);
  // Clearing is local-only, so it must not create a synced delete tombstone.
  const state = Object.values(internal.itemStates)[0];
  expect(state.deleted).toBe(false);
  expect(state.locallyHidden).toBe(true);

  await internal.refreshFileTransfers();
  expect(runtime.getSnapshot().history).toHaveLength(0);
  expect(runtime.getSnapshot().fileTransfers).toHaveLength(1);
});

test('a fresh delivery makes a locally cleared file visible again', async () => {
  const { runtime, internal, ledger } = setup();
  const sender = new Uint8Array(16).fill(0x56);
  await seedFile(ledger, {
    transferFill: 0x36,
    originFill: 0x16,
    originDevice: sender,
    direction: 'in',
    name: 'again.pdf',
  });
  await internal.refreshFileTransfers();
  await runtime.clearUnpinnedHistory();
  expect(runtime.getSnapshot().history).toHaveLength(0);

  await internal.handleIncomingFile({
    transferId: new Uint8Array(16).fill(0x36),
    sender,
    originId: new Uint8Array(16).fill(0x16),
    contentId: new Uint8Array(32).fill(0x76),
    groupId: new Uint8Array(16).fill(0x44),
    name: 'again.pdf',
    mime: 'application/pdf',
    size: 128,
    blobId: new Uint8Array(32).fill(0x76),
    data: new Uint8Array(0),
    stagedPath: '/tmp/again.pdf',
  });
  expect(runtime.getSnapshot().history.map((entry) => entry.name)).toEqual(['again.pdf']);
  expect(Object.values(internal.itemStates)[0].locallyHidden).toBe(false);
});

test('init restores item-state tombstones before filtering persisted file history', async () => {
  const originId = new Uint8Array(16).fill(0x17);
  const sender = new Uint8Array(16).fill(0x57);
  await AsyncStorage.setItem(
    'necto.history.v1',
    JSON.stringify([
      {
        id: toHex(originId),
        originId: toHex(originId),
        originDevice: toHex(sender),
        direction: 'in',
        kind: 'file',
        name: 'deleted.pdf',
        size: 1,
        atMs: Date.now(),
      },
    ]),
  );
  await AsyncStorage.setItem(
    'necto.itemstate.v1',
    JSON.stringify({
      [`${toHex(sender)}:${toHex(originId)}`]: {
        originDevice: toHex(sender),
        originId: toHex(originId),
        deleted: true,
        groups: [],
      },
    }),
  );
  (nectoNative as unknown as { historyLoad: jest.Mock }).historyLoad.mockResolvedValue([]);

  const runtime = new MobileRuntime();
  await runtime.init();
  expect(runtime.getSnapshot().history).toHaveLength(0);
});
