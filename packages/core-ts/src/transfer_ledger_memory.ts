import type {
  ChunkRefLedgerRow,
  SpoolPolicy,
  SpoolReportRow,
  TargetLedgerRow,
  TransferLedgerBridge,
  TransferLedgerRow,
} from './transfer_ledger';
import type { TargetState } from './transfer_coordinator';

const TERMINAL: ReadonlySet<TargetState> = new Set(['delivered', 'rejected', 'failed', 'cancelled']);

function cloneTransfer(row: TransferLedgerRow): TransferLedgerRow {
  return { ...row };
}

function cloneTarget(row: TargetLedgerRow): TargetLedgerRow {
  return { ...row };
}

/**
 * Process-local implementation of the same ledger contract the Android
 * quicbridge embeds (core/localstore). It keeps the single PC state machine
 * available on platforms without a native transfer store (notably iOS) and in
 * unit tests, while documenting that those hosts do not get cross-process
 * persistence. It is never the primary store on Android or desktop.
 */
export class MemoryTransferLedger implements TransferLedgerBridge {
  readonly available = true;
  private readonly transfers = new Map<string, TransferLedgerRow>();
  private readonly targets = new Map<string, Map<string, TargetLedgerRow>>();
  private readonly refs = new Map<string, ChunkRefLedgerRow[]>();
  private readonly chunks = new Map<string, Uint8Array>();
  private lastCleanupMs = 0;

  async open(_baseDir: string): Promise<void> {}
  async close(): Promise<void> {}

  async saveTransfer(transfer: TransferLedgerRow): Promise<void> {
    this.transfers.set(transfer.transferId, cloneTransfer(transfer));
  }

  async getTransfer(transferId: string): Promise<TransferLedgerRow | null> {
    const row = this.transfers.get(transferId);
    return row ? cloneTransfer(row) : null;
  }

  async listTransfers(activeOnly = false, limit = 500): Promise<TransferLedgerRow[]> {
    const rows = [...this.transfers.values()]
      .filter((row) => !activeOnly || row.state === 'offer' || row.state === 'active')
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.transferId.localeCompare(b.transferId));
    return rows.slice(0, Math.max(0, limit)).map(cloneTransfer);
  }

  async updateTransferProgress(transferId: string, bytesDone: number, nowMs: number): Promise<boolean> {
    const row = this.transfers.get(transferId);
    if (!row || row.state === 'done' || bytesDone <= row.bytesDone) return false;
    row.bytesDone = bytesDone;
    row.updatedAtMs = Math.max(row.updatedAtMs, nowMs);
    return true;
  }

  async addTargets(transferId: string, peers: string[], nowMs: number): Promise<void> {
    let rows = this.targets.get(transferId);
    if (!rows) {
      rows = new Map();
      this.targets.set(transferId, rows);
    }
    peers.forEach((peerId, index) => {
      if (rows!.has(peerId)) return;
      rows!.set(peerId, {
        transferId,
        peerId,
        state: 'pending',
        retryCount: 0,
        retryBudget: 5,
        updatedAtMs: nowMs,
        route: '',
        routeEpoch: 0,
        nextTryMs: 0,
        lastProgressAtMs: nowMs + index,
        bytesDone: 0,
        lastError: '',
      });
    });
  }

  async listTargets(transferId: string): Promise<TargetLedgerRow[]> {
    const rows = this.targets.get(transferId);
    if (!rows) return [];
    return [...rows.values()].sort((a, b) => a.peerId.localeCompare(b.peerId)).map(cloneTarget);
  }

  async setTargetState(
    transferId: string,
    peerId: string,
    state: TargetState,
    reason: string,
    nowMs: number,
  ): Promise<boolean> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || TERMINAL.has(target.state)) return false;
    target.state = state;
    target.reason = reason;
    target.lastError = reason;
    target.updatedAtMs = nowMs;
    if (TERMINAL.has(state)) target.nextTryMs = 0;
    return true;
  }

  async setTargetRoute(row: TargetLedgerRow): Promise<boolean> {
    const target = this.targets.get(row.transferId)?.get(row.peerId);
    if (!target || TERMINAL.has(target.state) || row.routeEpoch <= target.routeEpoch) return false;
    target.route = row.route;
    target.routeEpoch = row.routeEpoch;
    target.nextTryMs = row.nextTryMs;
    target.lastError = row.lastError ?? '';
    target.updatedAtMs = row.updatedAtMs;
    if (!target.lastProgressAtMs) target.lastProgressAtMs = row.updatedAtMs;
    return true;
  }

  async recordRetry(
    transferId: string,
    peerId: string,
    retryBudget: number,
    nextTryMs: number,
    reason: string,
    nowMs: number,
  ): Promise<{ retryCount: number; exhausted: boolean }> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || TERMINAL.has(target.state)) return { retryCount: 0, exhausted: false };
    target.retryCount += 1;
    const exhausted = target.retryCount > retryBudget;
    if (exhausted) {
      target.state = 'failed';
      target.reason = 'retry_limit';
      target.lastError = reason;
      target.nextTryMs = 0;
    } else {
      target.nextTryMs = nextTryMs;
      target.lastError = reason;
    }
    target.updatedAtMs = nowMs;
    return { retryCount: target.retryCount, exhausted };
  }

  async setTargetRetryBudget(transferId: string, peerId: string, retryBudget: number): Promise<void> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || TERMINAL.has(target.state)) return;
    target.retryBudget = retryBudget;
  }

  async resetTargetManual(transferId: string, peerId: string, nowMs: number): Promise<boolean> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || !TERMINAL.has(target.state)) return false;
    target.state = 'pending';
    target.retryCount = 0;
    target.reason = '';
    target.lastError = '';
    target.route = '';
    target.nextTryMs = nowMs;
    target.routeEpoch += 1;
    target.updatedAtMs = nowMs;
    return true;
  }

  async updateTargetProgress(transferId: string, peerId: string, bytesDone: number, nowMs: number): Promise<boolean> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || TERMINAL.has(target.state) || bytesDone <= target.bytesDone) return false;
    target.bytesDone = bytesDone;
    target.lastProgressAtMs = Math.max(target.lastProgressAtMs ?? 0, nowMs);
    target.updatedAtMs = Math.max(target.updatedAtMs, nowMs);
    return true;
  }

  async listDueTargets(nowMs: number, dueOnly = false, limit = 500): Promise<TargetLedgerRow[]> {
    const out: TargetLedgerRow[] = [];
    for (const rows of this.targets.values()) {
      for (const target of rows.values()) {
        if (TERMINAL.has(target.state)) continue;
        if (dueOnly) {
          if (!(target.nextTryMs > 0 && target.nextTryMs <= nowMs)) continue;
        } else if (target.nextTryMs !== 0 && target.nextTryMs > nowMs) {
          continue;
        }
        out.push(target);
      }
    }
    out.sort(
      (a, b) =>
        a.nextTryMs - b.nextTryMs ||
        a.updatedAtMs - b.updatedAtMs ||
        a.transferId.localeCompare(b.transferId) ||
        a.peerId.localeCompare(b.peerId),
    );
    return out.slice(0, Math.max(0, limit)).map(cloneTarget);
  }

  async touchTargetProgress(transferId: string, peerId: string, nowMs: number): Promise<boolean> {
    const target = this.targets.get(transferId)?.get(peerId);
    if (!target || TERMINAL.has(target.state)) return false;
    target.lastProgressAtMs = Math.max(target.lastProgressAtMs ?? 0, nowMs);
    return true;
  }

  async touchTransferProgress(transferId: string, nowMs: number): Promise<number> {
    for (const row of this.refs.get(transferId) ?? []) {
      row.lastProgressAtMs = Math.max(row.lastProgressAtMs, nowMs);
    }
    let touched = 0;
    for (const target of this.targets.get(transferId)?.values() ?? []) {
      if (TERMINAL.has(target.state)) continue;
      target.lastProgressAtMs = Math.max(target.lastProgressAtMs ?? 0, nowMs);
      touched += 1;
    }
    return touched;
  }

  async expireTargets(cutoffMs: number, nowMs: number): Promise<number> {
    let expired = 0;
    for (const rows of this.targets.values()) {
      for (const target of rows.values()) {
        if (TERMINAL.has(target.state)) continue;
        const last = target.lastProgressAtMs || target.updatedAtMs;
        if (last > cutoffMs) continue;
        target.state = 'failed';
        target.reason = 'expired';
        target.lastError = 'expired';
        target.nextTryMs = 0;
        target.updatedAtMs = nowMs;
        expired += 1;
      }
    }
    return expired;
  }

  async addChunkRefs(rows: ChunkRefLedgerRow[]): Promise<void> {
    for (const row of rows) {
      const existing = this.refs.get(row.transferId) ?? [];
      const current = existing.find((ref) => ref.chunkId === row.chunkId);
      if (current) {
        current.lastProgressAtMs = Math.max(current.lastProgressAtMs, row.lastProgressAtMs);
        current.sizeBytes = Math.max(current.sizeBytes, row.sizeBytes);
      } else {
        existing.push({ ...row });
      }
      this.refs.set(row.transferId, existing);
    }
  }

  async touchChunkRefs(transferId: string, chunkIds: string[], nowMs: number): Promise<void> {
    const rows = this.refs.get(transferId) ?? [];
    for (const row of rows) {
      if (chunkIds.includes(row.chunkId)) row.lastProgressAtMs = Math.max(row.lastProgressAtMs, nowMs);
    }
  }

  private protectedRefs(): Map<string, number> {
    const protectedMtimes = new Map<string, number>();
    for (const [transferId, rows] of this.refs) {
      const transfer = this.transfers.get(transferId);
      if (
        !transfer ||
        transfer.state === 'done' ||
        transfer.state === 'failed' ||
        transfer.state === 'cancelled' ||
        transfer.state === 'rejected'
      )
        continue;
      for (const row of rows) {
        protectedMtimes.set(row.chunkId, Math.max(protectedMtimes.get(row.chunkId) ?? 0, row.lastProgressAtMs));
      }
    }
    return protectedMtimes;
  }

  async protectedChunkIds(): Promise<string[]> {
    return [...this.protectedRefs().keys()];
  }

  private report(policy: SpoolPolicy, nowMs: number, sweep: boolean): SpoolReportRow {
    const protectedMtimes = this.protectedRefs();
    let used = 0;
    let reclaimable = 0;
    let freed = 0;
    for (const [chunkId, data] of this.chunks) {
      used += data.length;
      const isProtected = protectedMtimes.has(chunkId);
      if (!isProtected && sweep) {
        this.chunks.delete(chunkId);
        freed += data.length;
      } else if (!isProtected) {
        reclaimable += data.length;
      }
    }
    if (sweep) this.lastCleanupMs = nowMs;
    return {
      used_bytes: used - freed,
      max_bytes: policy.maxBytes,
      reclaimable_bytes: reclaimable,
      last_cleanup_ms: this.lastCleanupMs,
      freed_bytes: freed,
      over_limit: used - freed > policy.maxBytes,
    };
  }

  async spoolStats(policy: SpoolPolicy, nowMs = Date.now()): Promise<SpoolReportRow> {
    return this.report(policy, nowMs, false);
  }

  async spoolSweep(policy: SpoolPolicy, nowMs = Date.now()): Promise<SpoolReportRow> {
    return this.report(policy, nowMs, true);
  }

  async spoolPut(chunkId: string, ciphertext: Uint8Array): Promise<void> {
    this.chunks.set(chunkId, ciphertext.slice());
  }

  async spoolGet(chunkId: string): Promise<Uint8Array | null> {
    const data = this.chunks.get(chunkId);
    return data ? data.slice() : null;
  }
}
