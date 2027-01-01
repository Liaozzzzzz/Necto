import { NativeTransferBridge, decodeBase64, decodeFileOffer, encodeBase64 } from '@necto/core-ts';

const mockTransferRequest = jest.fn(async (method: string, _payload: string) => {
  if (method === 'spoolSweep' || method === 'spoolStats') {
    return {
      used_bytes: 1234,
      max_bytes: 512 * 1024 * 1024,
      reclaimable_bytes: 50,
      last_cleanup_ms: 1000,
      over_limit: false,
    };
  }
  return { ok: true };
});
const mockOpenTransferStore = jest.fn(async () => ({ ok: true }));

import { MobileRuntime } from '@/services/runtime';
beforeEach(() => {
  jest.clearAllMocks();
});

test('native ledger bridge exposes per-target retry accounting', async () => {
  const request = jest.fn(async (method: string, _payload: string) =>
    method === 'recordRetry' ? { retryCount: 2, exhausted: false } : { ok: true },
  );
  const bridge = new NativeTransferBridge({ transferRequest: request });
  await expect(bridge.recordRetry('transfer', 'peer', 5, 1234, 'lan_unreachable', 1000)).resolves.toEqual({
    retryCount: 2,
    exhausted: false,
  });
  expect(request).toHaveBeenCalledWith(
    'recordRetry',
    JSON.stringify({
      transferId: 'transfer',
      peerId: 'peer',
      retryBudget: 5,
      nextTryMs: 1234,
      reason: 'lan_unreachable',
      nowMs: 1000,
    }),
  );
});

test('runtime sweeps through the native ledger using the persisted spool policy', async () => {
  const runtime = new MobileRuntime();
  const bridge = new NativeTransferBridge({
    transferRequest: mockTransferRequest,
    openTransferStore: mockOpenTransferStore,
  });
  await bridge.openAppPrivate();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = bridge;
  await runtime.maintainTransferSpool();
  expect(mockTransferRequest).toHaveBeenCalledWith('spoolSweep', expect.any(String));
  const first = JSON.parse(mockTransferRequest.mock.calls[0][1]);
  expect(first.maxBytes).toBe(1024 * 1024 * 1024);
  expect(first.ttlHours).toBe(24);
  expect(runtime.getSnapshot().spoolUsedBytes).toBe(1234);
  expect(runtime.getSnapshot().spoolReclaimableBytes).toBe(50);

  await runtime.setSpoolPolicy(128 * 1024 * 1024, 12);
  const sweepCalls = mockTransferRequest.mock.calls.filter((call) => call[0] === 'spoolSweep');
  expect(sweepCalls).toHaveLength(2);
  const second = JSON.parse(sweepCalls.at(-1)![1]);
  expect(second.maxBytes).toBe(128 * 1024 * 1024);
  expect(second.ttlHours).toBe(12);
});

test('native bridge reports unavailable when only transferRequest is supplied', async () => {
  const bridge = new NativeTransferBridge({ transferRequest: mockTransferRequest });
  await expect(bridge.openAppPrivate()).rejects.toThrow('unavailable');
});

test('a file plan commits the transfer, targets, routes and chunk refs before offer', async () => {
  const calls: Array<{ method: string; payload: any }> = [];
  const bridge = new NativeTransferBridge({
    transferRequest: async (method: string, raw: string) => {
      const payload = JSON.parse(raw);
      calls.push({ method, payload });
      if (method === 'listTargets') {
        return {
          targets: [
            {
              transferId: 'ABEiM0RVZneImaq7zN3u/w==',
              peerId: 'AQIDBAUGBwgJCgsMDQ4PEA==',
              state: 'pending',
              retryCount: 0,
              retryBudget: 5,
              updatedAtMs: 1000,
              route: '',
              routeEpoch: 0,
              nextTryMs: 0,
            },
          ],
        };
      }
      if (method === 'getTransfer') {
        return {
          transferId: 'ABEiM0RVZneImaq7zN3u/w==',
          direction: 'out',
          state: 'offer',
          name: 'planned.bin',
          size: 4,
          offer: '',
          createdAtMs: 1000,
          updatedAtMs: 1000,
          bytesDone: 0,
          acceptedAtMs: 0,
        };
      }
      return { ok: true, changed: true };
    },
  });
  const runtime = new MobileRuntime();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = bridge;
  (runtime as unknown as { identity: { deviceId: Uint8Array } }).identity = {
    deviceId: new Uint8Array(16).fill(3),
  };
  const transferId = new Uint8Array(16).fill(0x11);
  await (runtime as unknown as { persistFilePlan(plan: any): Promise<void> }).persistFilePlan({
    offer: {
      transferId,
      name: 'planned.bin',
      size: 4,
      manifestDigest: new Uint8Array(32).fill(2),
      chunkCount: 1,
      compress: 0,
      mode: 0,
      keepSeed: false,
      ttlMs: 0,
      originId: new Uint8Array(16).fill(4),
      contentId: new Uint8Array(32).fill(5),
    },
    chunks: [
      {
        offset: 0,
        len: 4,
        chunkId: new Uint8Array(32).fill(6),
        plainLen: 4,
        cid: new Uint8Array(32).fill(7),
      },
    ],
    transferId,
    groupId: new Uint8Array(16).fill(8),
    targets: [new Uint8Array(16).fill(9)],
    route: 'lan',
    uploadPolicy: 'lazy',
  });
  expect(calls.map((call) => call.method)).toEqual([
    'saveTransfer',
    'addTargets',
    'listTargets',
    'setTargetRoute',
    'setTargetState',
    'addChunkRefs',
    'listTransfers',
  ]);
  const saved = calls[0].payload.transfer;
  expect(saved.state).toBe('offer');
  expect(saved.direction).toBe('out');
  expect(saved.uploadPolicy).toBe('lazy');
  const storedOffer = decodeFileOffer(decodeBase64(saved.offer));
  expect(storedOffer.fileKey).toBeUndefined();
  expect(storedOffer.fileKey).not.toBeDefined();
  expect(calls.find((call) => call.method === 'setTargetRoute')?.payload.route).toBe('lan');
  expect(calls.find((call) => call.method === 'addChunkRefs')?.payload.refs[0].sizeBytes).toBe(20);
  await (runtime as unknown as { finalizeFilePlan(outcome: any): Promise<void> }).finalizeFilePlan({
    transferId,
    ok: true,
  });
  const stateCall = calls.find((call) => call.method === 'setTargetState' && call.payload.state === 'delivered');
  expect(stateCall?.payload.state).toBe('delivered');
  const finalRow = calls.filter((call) => call.method === 'saveTransfer').at(-1)?.payload.transfer;
  expect(finalRow.state).toBe('done');
  expect(finalRow.bytesDone).toBe(4);
  calls.length = 0;
  await (runtime as unknown as { finalizeFilePlan(outcome: any): Promise<void> }).finalizeFilePlan({
    transferId,
    ok: false,
    reason: 'device: file offer was rejected: recipient_declined',
  });
  expect(calls.find((call) => call.method === 'setTargetState')?.payload.state).toBe('rejected');
  expect(calls.find((call) => call.method === 'saveTransfer')?.payload.transfer.state).toBe('rejected');
  calls.length = 0;
  await (runtime as unknown as { finalizeFilePlan(outcome: any): Promise<void> }).finalizeFilePlan({
    transferId,
    ok: false,
    reason: 'device: file offer was rejected: storage_full',
  });
  expect(calls.find((call) => call.method === 'setTargetState')?.payload.state).toBe('failed');
  expect(calls.find((call) => call.method === 'saveTransfer')?.payload.transfer.state).toBe('failed');
});

test('an incoming FileOffer is committed before FileAccept and stays free of fileKey', async () => {
  const calls: Array<{ method: string; payload: any }> = [];
  const bridge = new NativeTransferBridge({
    transferRequest: async (method: string, raw: string) => {
      const payload = JSON.parse(raw);
      calls.push({ method, payload });
      if (method === 'getTransfer') return null;
      return { ok: true, changed: true };
    },
  });
  const runtime = new MobileRuntime();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = bridge;
  const transferId = new Uint8Array(16).fill(0x21);
  const manifest = {
    version: 1,
    name: 'incoming.bin',
    size: 0,
    chunker: 0,
    epoch: 1,
    chunks: [],
    createdAtMs: 1000,
    compress: 0,
  };
  await (runtime as unknown as { persistIncomingFilePlan(event: any): Promise<void> }).persistIncomingFilePlan({
    offer: {
      transferId,
      name: 'incoming.bin',
      size: 0,
      manifestDigest: new Uint8Array(32).fill(1),
      chunkCount: 0,
      compress: 0,
      mode: 0,
      keepSeed: false,
      ttlMs: 0,
      originId: new Uint8Array(16).fill(2),
      contentId: new Uint8Array(32).fill(3),
    },
    manifest,
    transferId,
    groupId: new Uint8Array(16).fill(4),
    sender: new Uint8Array(16).fill(5),
  });
  const saved = calls.find((call) => call.method === 'saveTransfer')?.payload.transfer;
  expect(saved.direction).toBe('in');
  expect(saved.state).toBe('offer');
  expect(saved.sender).toBe('BQUFBQUFBQUFBQUFBQUFBQ==');
  const storedOffer = decodeFileOffer(decodeBase64(saved.offer));
  expect(storedOffer.fileKey).toBeUndefined();
});

test('per-peer FileDone settles a multi-target transfer only after every target is terminal', async () => {
  const transferId = new Uint8Array(16).fill(0x31);
  const transferIdB64 = encodeBase64(transferId);
  const peerA = new Uint8Array(16).fill(0x41);
  const peerB = new Uint8Array(16).fill(0x42);
  const targets = [peerA, peerB].map((peerId) => ({
    transferId: transferIdB64,
    peerId: encodeBase64(peerId),
    state: 'sending',
    retryCount: 0,
    retryBudget: 5,
    updatedAtMs: 1,
    route: 'hub',
    routeEpoch: 1,
    nextTryMs: 0,
  }));
  const savedTransfers: any[] = [];
  const bridge = new NativeTransferBridge({
    transferRequest: async (method: string, raw: string) => {
      const payload = JSON.parse(raw);
      if (method === 'setTargetState') {
        const target = targets.find((item) => item.peerId === payload.peerId);
        if (target) target.state = payload.state;
        return { changed: true };
      }
      if (method === 'listTargets') return { targets: targets.map((item) => ({ ...item })) };
      if (method === 'getTransfer') {
        return {
          transferId: transferIdB64,
          direction: 'out',
          state: 'active',
          name: 'multi.bin',
          size: 100,
          offer: '',
          createdAtMs: 1,
          updatedAtMs: 1,
          bytesDone: 0,
          acceptedAtMs: 1,
        };
      }
      if (method === 'saveTransfer') {
        savedTransfers.push(payload.transfer);
        return { ok: true };
      }
      return { ok: true };
    },
  });
  const runtime = new MobileRuntime();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = bridge;
  await (runtime as unknown as { recordFileTargetDelivered(event: any): Promise<void> }).recordFileTargetDelivered({
    transferId,
    peerId: peerA,
    ok: true,
  });
  expect(targets[0].state).toBe('delivered');
  expect(savedTransfers).toHaveLength(0);
  await (runtime as unknown as { recordFileTargetDelivered(event: any): Promise<void> }).recordFileTargetDelivered({
    transferId,
    peerId: peerB,
    ok: true,
  });
  expect(savedTransfers.at(-1).state).toBe('done');
  expect(savedTransfers.at(-1).bytesDone).toBe(100);
});

test('spool maintenance expires sliding-TTL targets and settles the transfer as failed expired', async () => {
  const calls: Array<{ method: string; payload: any }> = [];
  const row = {
    transferId: 'ABEiM0RVZneImaq7zN3u/w==',
    direction: 'out',
    state: 'active',
    name: 'ttl.bin',
    size: 100,
    offer: '',
    createdAtMs: 1,
    updatedAtMs: 1,
    bytesDone: 0,
    acceptedAtMs: 1,
  };
  const bridge = new NativeTransferBridge({
    transferRequest: async (method: string, raw: string) => {
      const payload = JSON.parse(raw);
      calls.push({ method, payload });
      if (method === 'spoolSweep' || method === 'spoolStats') {
        return { used_bytes: 0, max_bytes: 512 << 20, reclaimable_bytes: 0, last_cleanup_ms: 0, over_limit: false };
      }
      if (method === 'expireTargets') return { expired: 1 };
      if (method === 'listTransfers') return { transfers: [row] };
      if (method === 'listTargets') {
        return {
          targets: [
            {
              transferId: row.transferId,
              peerId: 'AQIDBAUGBwgJCgsMDQ4PEA==',
              state: 'failed',
              retryCount: 0,
              retryBudget: 5,
              reason: 'expired',
              updatedAtMs: 2,
              route: 'hub',
              routeEpoch: 1,
              nextTryMs: 0,
              lastError: 'expired',
            },
          ],
        };
      }
      return { ok: true, changed: true };
    },
  });
  const runtime = new MobileRuntime();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = bridge;
  await runtime.maintainTransferSpool();
  const expiry = calls.find((call) => call.method === 'expireTargets');
  expect(expiry).toBeTruthy();
  expect(expiry!.payload.nowMs - expiry!.payload.cutoffMs).toBe(24 * 3_600_000);
  const saved = calls.find((call) => call.method === 'saveTransfer')?.payload.transfer;
  expect(saved.state).toBe('failed');
  expect(saved.error).toBe('expired');
});

test('initial file share failure records a ledger target retry for the scheduler', async () => {
  const originId = encodeBase64(new Uint8Array(16).fill(1));
  const peerId = encodeBase64(new Uint8Array(16).fill(2));
  const transferId = encodeBase64(new Uint8Array(16).fill(3));
  const calls: Array<{ method: string; payload: any }> = [];
  const request = jest.fn(async (method: string, raw: string) => {
    const payload = JSON.parse(raw);
    calls.push({ method, payload });
    if (method === 'listTransfers') {
      return {
        transfers: [
          {
            transferId,
            direction: 'out',
            state: 'active',
            name: 'retry.bin',
            size: 100,
            offer: '',
            createdAtMs: 1,
            updatedAtMs: 1,
            bytesDone: 0,
            acceptedAtMs: 0,
            uploadPolicy: 'eager',
            groupId: originId,
            originId,
          },
        ],
      };
    }
    if (method === 'listTargets') {
      return {
        targets: [
          {
            transferId,
            peerId,
            state: 'sending',
            retryCount: 0,
            retryBudget: 5,
            updatedAtMs: 1,
            route: 'lan',
            routeEpoch: 1,
            nextTryMs: 0,
            bytesDone: 0,
          },
        ],
      };
    }
    if (method === 'recordRetry') return { retryCount: 1, exhausted: false };
    return { ok: true };
  });
  const runtime = new MobileRuntime();
  (runtime as unknown as { transferLedger: NativeTransferBridge }).transferLedger = new NativeTransferBridge({
    transferRequest: request,
  });
  const internal = runtime as unknown as {
    scheduleLedgerFileRetry(originHex: string, error: unknown): Promise<boolean>;
  };
  const now = Date.now();
  await expect(internal.scheduleLedgerFileRetry('01'.repeat(16), new Error('offline'))).resolves.toBe(true);
  const retry = calls.find((call) => call.method === 'recordRetry');
  expect(retry).toBeTruthy();
  expect(retry!.payload).toMatchObject({
    transferId,
    peerId,
    retryBudget: 5,
    reason: 'offline',
  });
  expect(retry!.payload.nextTryMs).toBeGreaterThanOrEqual(now + 1_900);
  expect(retry!.payload.nextTryMs).toBeLessThan(now + 2_500);
});
