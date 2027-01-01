import { describe, expect, it } from 'vitest';
import type { QuicBridgePort } from '../src/quic_client';
import { NativeTransferBridge } from '../src/transfer_ledger';

describe('NativeTransferBridge', () => {
  it('forwards the narrow ledger/spool JSON commands', async () => {
    const calls: Array<{ method: string; payload: unknown }> = [];
    const port = {
      transferRequest: async (method: string, raw: string) => {
        calls.push({ method, payload: JSON.parse(raw) });
        if (method === 'listTargets') return { targets: [{ transferId: 'AA==', peerId: 'AQ==', state: 'pending' }] };
        if (method === 'listDueTargets') return { targets: [] };
        if (method === 'protectedChunkIds') return { chunkIds: ['Ag=='] };
        if (method === 'spoolStats' || method === 'spoolSweep') {
          return { used_bytes: 10, max_bytes: 512 << 20, reclaimable_bytes: 0, last_cleanup_ms: 0, over_limit: false };
        }
        return { ok: true, changed: true, expired: 2 };
      },
    } as unknown as Pick<QuicBridgePort, 'transferRequest'>;
    const bridge = new NativeTransferBridge(port);
    expect(bridge.available).toBe(true);
    await bridge.open('/data/transfers');
    await bridge.addTargets('AA==', ['AQ=='], 100);
    expect(await bridge.listTargets('AA==')).toHaveLength(1);
    expect(await bridge.listDueTargets(200, true)).toEqual([]);
    expect(await bridge.expireTargets(150, 200)).toBe(2);
    expect(await bridge.protectedChunkIds()).toEqual(['Ag==']);
    const report = await bridge.spoolSweep({ maxBytes: 512 << 20, ttlHours: 24 }, 1000);
    expect(report.used_bytes).toBe(10);
    expect(calls.at(-1)?.method).toBe('spoolSweep');
    expect(calls.at(-1)?.payload).toEqual({
      nowMs: 1000,
      maxBytes: 512 << 20,
      ttlHours: 24,
    });
    expect(calls[0]).toEqual({ method: 'open', payload: { baseDir: '/data/transfers' } });
  });

  it('fails clearly without a native bridge', async () => {
    const bridge = new NativeTransferBridge(undefined);
    expect(bridge.available).toBe(false);
    await expect(bridge.open('/data/transfers')).rejects.toThrow('unavailable');
    await expect(bridge.close()).resolves.toBeUndefined();
  });

  it('serializes bridge requests so concurrent progress writes cannot interleave', async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    let count = 0;
    const bridge = new NativeTransferBridge({
      transferRequest: async () => {
        count += 1;
        const current = count;
        events.push(`start${current}`);
        if (current === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        events.push(`end${current}`);
        return { changed: true };
      },
    });
    const first = bridge.updateTransferProgress('AA==', 10, 1);
    const second = bridge.updateTransferProgress('AA==', 20, 2);
    await Promise.resolve();
    expect(events).toEqual(['start1']);
    releaseFirst();
    await Promise.all([first, second]);
    expect(events).toEqual(['start1', 'end1', 'start2', 'end2']);
  });
});
