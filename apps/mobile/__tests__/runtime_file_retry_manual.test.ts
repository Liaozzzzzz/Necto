import { MemoryTransferLedger, encodeBase64 } from '@necto/core-ts';
import { MobileRuntime } from '@/services/runtime';

const ORIGIN_HEX = '01'.repeat(16);
const PEER_HEX = '02'.repeat(16);
const transferId = encodeBase64(new Uint8Array(16).fill(1));
const peerId = encodeBase64(new Uint8Array(16).fill(2));

async function seed() {
  const runtime = new MobileRuntime();
  const ledger = new MemoryTransferLedger();
  (runtime as unknown as { transferLedger: MemoryTransferLedger }).transferLedger = ledger;
  const now = Date.now();
  await ledger.saveTransfer({
    transferId,
    direction: 'out',
    state: 'active',
    name: 'retry.bin',
    size: 10,
    offer: '',
    createdAtMs: now,
    updatedAtMs: now,
    bytesDone: 0,
    acceptedAtMs: 0,
    originId: encodeBase64(new Uint8Array(16).fill(1)),
    originDevice: encodeBase64(new Uint8Array(16).fill(3)),
    groupId: encodeBase64(new Uint8Array(16).fill(4)),
  });
  await ledger.addTargets(transferId, [peerId], now);
  const target = (await ledger.listTargets(transferId))[0];
  await ledger.setTargetRoute({
    ...target,
    route: 'hub',
    routeEpoch: 1,
    nextTryMs: 0,
    updatedAtMs: now,
  });
  return { runtime, ledger, now };
}

test('hub offline waits on the fixed reconnect tick without spending retry budget', async () => {
  const { runtime, ledger, now } = await seed();
  const internal = runtime as unknown as {
    phase: string;
    session: unknown;
    scheduleLedgerFileRetry(originHex: string, error: unknown): Promise<boolean>;
  };
  internal.phase = 'offline';
  internal.session = null;
  await ledger.setTargetState(transferId, peerId, 'sending', '', now);
  expect(await internal.scheduleLedgerFileRetry(ORIGIN_HEX, new Error('offline'))).toBe(true);
  const [target] = await ledger.listTargets(transferId);
  expect(target.retryCount).toBe(0);
  expect(target.state).toBe('sending');
  expect(target.route).toBe('hub');
  expect(target.routeEpoch).toBe(2);
  expect(target.nextTryMs).toBeGreaterThanOrEqual(now + 1_500);
  expect(target.nextTryMs).toBeLessThanOrEqual(Date.now() + 2_500);
  expect(target.lastError).toBe('hub_offline');
});

test('manual retry resets a failed target into a fresh pending attempt due now', async () => {
  const { runtime, ledger, now } = await seed();
  await ledger.setTargetState(transferId, peerId, 'sending', '', now);
  await ledger.recordRetry(transferId, peerId, 0, now, 'offline', now);
  let [target] = await ledger.listTargets(transferId);
  expect(target.state).toBe('failed');
  expect(target.reason).toBe('retry_limit');
  const internal = runtime as unknown as {
    phase: string;
    session: unknown;
    refreshFileTransfers(): Promise<void>;
  };
  internal.phase = 'offline';
  internal.session = null;
  await internal.refreshFileTransfers();
  expect(await runtime.retryFileTarget(ORIGIN_HEX, PEER_HEX)).toBe(true);
  [target] = await ledger.listTargets(transferId);
  expect(target.state).toBe('pending');
  expect(target.retryCount).toBe(0);
  expect(target.reason).toBe('');
  expect(target.lastError).toBe('');
  expect(target.route).toBe('');
  expect(target.routeEpoch).toBe(2);
  expect(target.nextTryMs).toBeGreaterThanOrEqual(now);
  const row = await ledger.getTransfer(transferId);
  expect(row?.state).toBe('active');
  expect(row?.error).toBeUndefined();
  // A terminal (non-failed) recipient is not re-opened by a manual retry.
  await ledger.setTargetState(transferId, peerId, 'delivered', '', now);
  expect(await runtime.retryFileTarget(ORIGIN_HEX, PEER_HEX)).toBe(false);
});

test('direct reconnect resumes fresh LAN work without bypassing backoff', async () => {
  const { runtime, ledger, now } = await seed();
  const row = await ledger.getTransfer(transferId);
  await ledger.saveTransfer({
    ...row!,
    offer: encodeBase64(new Uint8Array([1])),
    manifest: encodeBase64(new Uint8Array([1])),
  });
  let [target] = await ledger.listTargets(transferId);
  await ledger.setTargetRoute({
    ...target,
    route: 'lan',
    routeEpoch: 2,
    nextTryMs: 0,
    updatedAtMs: now,
  });
  const internal = runtime as unknown as {
    resumeLedgerOutgoingTransfers(session: null, dueOnly?: boolean, freshLANOnly?: boolean): Promise<void>;
    loadStoredFileKey(transferId: string): Promise<Uint8Array | null>;
    fileState: { pendingFiles: Map<string, unknown> };
  };
  const loadKey = jest.spyOn(internal, 'loadStoredFileKey').mockResolvedValue(null);
  const transferHex = Buffer.from(transferId, 'base64').toString('hex');

  // A process killed before its attempt settles leaves next_try_ms at zero.
  await internal.resumeLedgerOutgoingTransfers(null, false, true);
  expect(loadKey).toHaveBeenCalledTimes(1);
  expect(loadKey).toHaveBeenCalledWith(transferHex);

  // Hub targets and normal retry backoff stay under their own schedulers.
  [target] = await ledger.listTargets(transferId);
  await ledger.setTargetRoute({
    ...target,
    route: 'hub',
    routeEpoch: 3,
    nextTryMs: 0,
    updatedAtMs: now,
  });
  await internal.resumeLedgerOutgoingTransfers(null, false, true);
  expect(loadKey).toHaveBeenCalledTimes(1);
  [target] = await ledger.listTargets(transferId);
  await ledger.setTargetRoute({
    ...target,
    route: 'lan',
    routeEpoch: 4,
    nextTryMs: now + 60_000,
    updatedAtMs: now,
  });
  await internal.resumeLedgerOutgoingTransfers(null, false, true);
  expect(loadKey).toHaveBeenCalledTimes(1);

  // The same row can still be fresh, but a live in-memory attempt owns it.
  [target] = await ledger.listTargets(transferId);
  await ledger.setTargetRoute({
    ...target,
    route: 'lan',
    routeEpoch: 5,
    nextTryMs: 0,
    updatedAtMs: now,
  });
  internal.fileState.pendingFiles.set(transferHex, {});
  await internal.resumeLedgerOutgoingTransfers(null, false, true);
  expect(loadKey).toHaveBeenCalledTimes(1);
  loadKey.mockRestore();
});
