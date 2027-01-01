import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '../src/base64';
import {
  aggregateProjectedFileDeliveryTargets,
  aggregateProjectedDeliveryCopies,
  projectFileTransfers,
  projectFileTargetOutcome,
} from '../src/file_transfer_projection';
import type { TargetLedgerRow, TransferLedgerRow } from '../src/transfer_ledger';
import { MemoryTransferLedger } from '../src/transfer_ledger_memory';

const id = (fill: number, length = 16) => encodeBase64(new Uint8Array(length).fill(fill));

function transfer(overrides: Partial<TransferLedgerRow> = {}): TransferLedgerRow {
  return {
    transferId: id(1),
    direction: 'out',
    state: 'active',
    name: 'a.bin',
    size: 100,
    offer: '',
    createdAtMs: 1,
    updatedAtMs: 1,
    bytesDone: 0,
    acceptedAtMs: 0,
    groupId: id(8),
    originDevice: id(2),
    originId: id(3),
    ...overrides,
  };
}

function target(overrides: Partial<TargetLedgerRow> = {}): TargetLedgerRow {
  return {
    transferId: id(1),
    peerId: id(9),
    state: 'sending',
    retryCount: 0,
    retryBudget: 5,
    updatedAtMs: 1,
    route: 'lan',
    routeEpoch: 1,
    nextTryMs: 0,
    bytesDone: 0,
    ...overrides,
  };
}

describe('file transfer projection (shared with desktop)', () => {
  it('groups group copies by origin and aggregates recipient targets', () => {
    const rows = [
      transfer({ transferId: id(1), groupId: id(8), updatedAtMs: 10 }),
      transfer({ transferId: id(4), groupId: id(5), updatedAtMs: 20, bytesDone: 40 }),
    ];
    const targets = new Map([
      [id(1), [target({ transferId: id(1), state: 'failed', reason: 'retry_limit', updatedAtMs: 10 })]],
      [id(4), [target({ transferId: id(4), state: 'sending', bytesDone: 40, updatedAtMs: 20 })]],
    ]);
    const [item] = projectFileTransfers(rows, targets, { [decodeHex(id(9))]: 'Office PC' });
    expect(item.transferIds).toHaveLength(2);
    expect(item.targets).toHaveLength(1);
    expect(item.targets[0]).toMatchObject({
      peerId: decodeHex(id(9)),
      peerName: 'Office PC',
      state: 'sending',
      retryLimit: 5,
      bytesDone: 40,
    });
    expect(item.deliveryState).toBe('sending');
    expect(item.deliveryPeers[decodeHex(id(9))].copies).toHaveProperty(decodeHex(id(8)));
    expect(item.deliveryPeers[decodeHex(id(9))].copies).toHaveProperty(decodeHex(id(5)));
  });

  it('uses the same reason normalization and terminal precedence as desktop', () => {
    expect(projectFileTargetOutcome('rejected', 'recipient_declined')).toBe('declined');
    expect(projectFileTargetOutcome('rejected', 'recipient_cancelled')).toBe('cancelled');
    expect(projectFileTargetOutcome('rejected', 'storage_full')).toBe('failed');
    expect(projectFileTargetOutcome('cancelled', 'checksum_mismatch')).toBe('failed');
    expect(
      aggregateProjectedDeliveryCopies({
        a: { state: 'delivered', updatedAtMs: 1 },
        b: { state: 'failed', reason: 'retry_limit', updatedAtMs: 2 },
      }),
    ).toEqual({ state: 'delivered', reason: '' });
    expect(
      aggregateProjectedDeliveryCopies({
        a: { state: 'delivered', updatedAtMs: 1 },
        b: { state: 'cancelled', reason: 'cancelled', updatedAtMs: 2 },
      }),
    ).toEqual({ state: 'delivered', reason: '' });
  });

  it('summarizes outgoing delivery by logical recipient and exposes partial delivery', () => {
    expect(aggregateProjectedFileDeliveryTargets([{ state: 'delivered' }, { state: 'sending' }])).toEqual({
      state: 'sending',
      reason: '',
      total: 2,
      delivered: 1,
    });
    expect(
      aggregateProjectedFileDeliveryTargets([{ state: 'delivered' }, { state: 'failed', reason: 'retry_limit' }]),
    ).toEqual({ state: 'partial_delivered', reason: '', total: 2, delivered: 1 });
    expect(aggregateProjectedFileDeliveryTargets([{ state: 'delivered' }, { state: 'delivered' }])).toEqual({
      state: 'delivered',
      reason: '',
      total: 2,
      delivered: 2,
    });
    expect(aggregateProjectedFileDeliveryTargets([{ state: 'pending' }, { state: 'sending' }])).toEqual({
      state: 'sending',
      reason: '',
      total: 2,
      delivered: 0,
    });
  });

  it('does not let a failed duplicate group copy hide a delivered recipient', () => {
    const rows = [
      transfer({ transferId: id(1), groupId: id(8), updatedAtMs: 10 }),
      transfer({ transferId: id(4), groupId: id(5), updatedAtMs: 20 }),
    ];
    const targets = new Map([
      [id(1), [target({ transferId: id(1), state: 'delivered', updatedAtMs: 10 })]],
      [id(4), [target({ transferId: id(4), state: 'failed', reason: 'retry_limit', updatedAtMs: 20 })]],
    ]);
    const [item] = projectFileTransfers(rows, targets);
    expect(item.targets).toHaveLength(1);
    expect(item.targets[0].state).toBe('delivered');
    expect(item.deliveryState).toBe('delivered');
  });

  it('projects incoming receive outcomes from the same transfer rows', () => {
    const [item] = projectFileTransfers(
      [transfer({ direction: 'in', state: 'rejected', error: 'recipient_declined' })],
      new Map(),
    );
    expect(item.receiveState).toBe('declined');
    expect(item.receiveReason).toBe('recipient_declined');
  });

  it('keeps terminal targets absorbing and retries budgeted through the memory ledger', async () => {
    const ledger = new MemoryTransferLedger();
    await ledger.addTargets(id(1), [id(9)], 1);
    await ledger.setTargetRoute({ ...target(), nextTryMs: 0 });
    const first = await ledger.recordRetry(id(1), id(9), 1, 2000, 'lan_failed', 1000);
    expect(first).toEqual({ retryCount: 1, exhausted: false });
    const second = await ledger.recordRetry(id(1), id(9), 1, 4000, 'lan_failed', 2000);
    expect(second).toEqual({ retryCount: 2, exhausted: true });
    const targets = await ledger.listTargets(id(1));
    expect(targets[0]).toMatchObject({ state: 'failed', reason: 'retry_limit' });
    expect(await ledger.setTargetState(id(1), id(9), 'sending', '', 3000)).toBe(false);
  });
});

function decodeHex(base64: string): string {
  const bytes = Buffer.from(base64, 'base64');
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
