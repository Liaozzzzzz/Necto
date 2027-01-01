import type { QuicBridgePort } from './quic_client';
import type { TargetRoute, TargetState } from './transfer_coordinator';
import { decodeBase64, encodeBase64 } from './base64';

/**
 * Serialized transfer/target rows for the Android quicbridge LedgerBridge.
 * Byte fields use standard base64, matching the rest of the native bridge.
 */
export interface TransferLedgerRow {
  transferId: string;
  direction: 'in' | 'out';
  state: 'offer' | 'active' | 'done' | 'failed' | 'cancelled' | 'rejected';
  name: string;
  size: number;
  mime?: string;
  blobId?: string;
  manifestDigest?: string;
  manifest?: string;
  offer: string;
  sender?: string;
  localPath?: string;
  createdAtMs: number;
  updatedAtMs: number;
  bytesDone: number;
  error?: string;
  acceptedAtMs: number;
  uploadPolicy?: string;
  groupId?: string;
  originDevice?: string;
  originId?: string;
}

export interface TargetLedgerRow {
  transferId: string;
  peerId: string;
  state: TargetState;
  retryCount: number;
  retryBudget: number;
  reason?: string;
  updatedAtMs: number;
  route: TargetRoute;
  routeEpoch: number;
  nextTryMs: number;
  lastError?: string;
  lastProgressAtMs?: number;
  bytesDone: number;
}

export interface ChunkRefLedgerRow {
  transferId: string;
  chunkId: string;
  sizeBytes: number;
  createdAtMs: number;
  lastProgressAtMs: number;
}

export interface SpoolReportRow {
  used_bytes: number;
  max_bytes: number;
  reclaimable_bytes: number;
  last_cleanup_ms: number;
  freed_bytes?: number;
  deleted_chunks?: number;
  over_limit: boolean;
  expired_chunks?: number;
  terminal_chunks?: number;
  orphan_chunks?: number;
}

export interface SpoolPolicy {
  maxBytes: number;
  ttlHours: number;
  orphanGraceMs?: number;
}

/**
 * The narrow native operations promised by the proposal's LedgerBridge and
 * SpoolBridge. The reducer stays in TypeScript; this facade only commits and
 * reads durable state.
 */
export interface TransferLedgerBridge {
  open(baseDir: string): Promise<void>;
  close(): Promise<void>;
  saveTransfer(transfer: TransferLedgerRow): Promise<void>;
  getTransfer(transferId: string): Promise<TransferLedgerRow | null>;
  listTransfers(activeOnly?: boolean, limit?: number): Promise<TransferLedgerRow[]>;
  addTargets(transferId: string, peers: string[], nowMs: number): Promise<void>;
  listTargets(transferId: string): Promise<TargetLedgerRow[]>;
  setTargetState(
    transferId: string,
    peerId: string,
    state: TargetState,
    reason: string,
    nowMs: number,
  ): Promise<boolean>;
  setTargetRoute(row: TargetLedgerRow): Promise<boolean>;
  recordRetry(
    transferId: string,
    peerId: string,
    retryBudget: number,
    nextTryMs: number,
    reason: string,
    nowMs: number,
  ): Promise<{ retryCount: number; exhausted: boolean }>;
  /** Adopt a changed device retry setting on one non-terminal target. */
  setTargetRetryBudget(transferId: string, peerId: string, retryBudget: number): Promise<void>;
  /** Reset one failed target to a fresh pending attempt due at nowMs. */
  resetTargetManual(transferId: string, peerId: string, nowMs: number): Promise<boolean>;
  updateTargetProgress(transferId: string, peerId: string, bytesDone: number, nowMs: number): Promise<boolean>;
  /** Refresh the sliding-TTL anchors of one transfer's chunk refs and non-terminal targets. */
  touchTransferProgress(transferId: string, nowMs: number): Promise<number>;
  listDueTargets(nowMs: number, dueOnly?: boolean, limit?: number): Promise<TargetLedgerRow[]>;
  touchTargetProgress(transferId: string, peerId: string, nowMs: number): Promise<boolean>;
  expireTargets(cutoffMs: number, nowMs: number): Promise<number>;
  addChunkRefs(refs: ChunkRefLedgerRow[]): Promise<void>;
  touchChunkRefs(transferId: string, chunkIds: string[], nowMs: number): Promise<void>;
  protectedChunkIds(): Promise<string[]>;
  spoolStats(policy: SpoolPolicy, nowMs?: number): Promise<SpoolReportRow>;
  spoolSweep(policy: SpoolPolicy, nowMs?: number): Promise<SpoolReportRow>;
}

type NativeRequest = (method: string, payload: string) => Promise<unknown>;

/** Adapts QuicBridgePort.transferRequest to the narrow bridge contract. */
export class NativeTransferBridge implements TransferLedgerBridge {
  private readonly invoke?: NativeRequest;
  private readonly openNative?: () => Promise<unknown>;
  private requestChain: Promise<void> = Promise.resolve();

  constructor(port: Pick<QuicBridgePort, 'transferRequest' | 'openTransferStore'> | null | undefined) {
    this.invoke = port?.transferRequest ? (method, payload) => port.transferRequest!(method, payload) : undefined;
    this.openNative = port?.openTransferStore ? () => port.openTransferStore!() : undefined;
  }

  get available(): boolean {
    return this.invoke !== undefined;
  }

  private async request<T>(method: string, payload: unknown = {}): Promise<T> {
    if (!this.invoke) throw new Error('transfer ledger bridge is unavailable');
    const previous = this.requestChain;
    let release!: () => void;
    this.requestChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return (await this.invoke(method, JSON.stringify(payload))) as T;
    } finally {
      release();
    }
  }

  async open(baseDir: string): Promise<void> {
    await this.request('open', { baseDir });
  }

  /** Open the Android app-private `filesDir/transfers` store. */
  async openAppPrivate(): Promise<void> {
    if (!this.openNative) throw new Error('app-private transfer store is unavailable');
    await this.openNative();
  }

  async close(): Promise<void> {
    if (!this.invoke) return;
    await this.request('close');
  }

  async saveTransfer(transfer: TransferLedgerRow): Promise<void> {
    await this.request('saveTransfer', { transfer });
  }

  async getTransfer(transferId: string): Promise<TransferLedgerRow | null> {
    try {
      return await this.request<TransferLedgerRow>('getTransfer', { transferId });
    } catch {
      return null;
    }
  }

  async listTransfers(activeOnly = false, limit = 500): Promise<TransferLedgerRow[]> {
    const out = await this.request<{ transfers: TransferLedgerRow[] }>('listTransfers', { activeOnly, limit });
    return out.transfers;
  }

  async updateTransferProgress(transferId: string, bytesDone: number, nowMs: number): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('updateTransferProgress', {
          transferId,
          bytesDone,
          nowMs,
        })
      ).changed,
    );
  }

  async addTargets(transferId: string, peers: string[], nowMs: number): Promise<void> {
    await this.request('addTargets', { transferId, peers, nowMs });
  }

  async listTargets(transferId: string): Promise<TargetLedgerRow[]> {
    return (await this.request<{ targets: TargetLedgerRow[] }>('listTargets', { transferId })).targets;
  }

  async setTargetState(
    transferId: string,
    peerId: string,
    state: TargetState,
    reason: string,
    nowMs: number,
  ): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('setTargetState', {
          transferId,
          peerId,
          state,
          reason,
          nowMs,
        })
      ).changed,
    );
  }

  async setTargetRoute(row: TargetLedgerRow): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('setTargetRoute', {
          transferId: row.transferId,
          peerId: row.peerId,
          route: row.route,
          routeEpoch: row.routeEpoch,
          nextTryMs: row.nextTryMs,
          lastError: row.lastError ?? '',
          nowMs: row.updatedAtMs,
        })
      ).changed,
    );
  }

  async recordRetry(
    transferId: string,
    peerId: string,
    retryBudget: number,
    nextTryMs: number,
    reason: string,
    nowMs: number,
  ): Promise<{ retryCount: number; exhausted: boolean }> {
    return await this.request<{ retryCount: number; exhausted: boolean }>('recordRetry', {
      transferId,
      peerId,
      retryBudget,
      nextTryMs,
      reason,
      nowMs,
    });
  }

  async setTargetRetryBudget(transferId: string, peerId: string, retryBudget: number): Promise<void> {
    await this.request('setTargetRetryBudget', { transferId, peerId, retryBudget });
  }

  async resetTargetManual(transferId: string, peerId: string, nowMs: number): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('resetTargetManual', {
          transferId,
          peerId,
          nowMs,
        })
      ).changed,
    );
  }

  async updateTargetProgress(transferId: string, peerId: string, bytesDone: number, nowMs: number): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('targetProgress', {
          transferId,
          peerId,
          bytesDone,
          nowMs,
        })
      ).changed,
    );
  }

  async touchTransferProgress(transferId: string, nowMs: number): Promise<number> {
    return Number(
      (
        await this.request<{ touched: number }>('touchTransferProgress', {
          transferId,
          nowMs,
        })
      ).touched,
    );
  }

  async listDueTargets(nowMs: number, dueOnly = false, limit = 500): Promise<TargetLedgerRow[]> {
    return (
      await this.request<{ targets: TargetLedgerRow[] }>('listDueTargets', {
        nowMs,
        dueOnly,
        limit,
      })
    ).targets;
  }

  async touchTargetProgress(transferId: string, peerId: string, nowMs: number): Promise<boolean> {
    return Boolean(
      (
        await this.request<{ changed: boolean }>('touchTargetProgress', {
          transferId,
          peerId,
          nowMs,
        })
      ).changed,
    );
  }

  async expireTargets(cutoffMs: number, nowMs: number): Promise<number> {
    return Number((await this.request<{ expired: number }>('expireTargets', { cutoffMs, nowMs })).expired);
  }

  async addChunkRefs(refs: ChunkRefLedgerRow[]): Promise<void> {
    await this.request('addChunkRefs', { refs });
  }

  async touchChunkRefs(transferId: string, chunkIds: string[], nowMs: number): Promise<void> {
    await this.request('touchChunkRefs', { transferId, chunkIds, nowMs });
  }

  async protectedChunkIds(): Promise<string[]> {
    return (await this.request<{ chunkIds: string[] }>('protectedChunkIds')).chunkIds;
  }

  /** Persist one encrypted chunk into the native transfer-owned CAS spool. */
  async spoolPut(chunkId: string, ciphertext: Uint8Array): Promise<void> {
    await this.request('spoolPut', { chunkId, ciphertext: encodeBase64(ciphertext) });
  }

  /** Read one encrypted chunk by id; null means it is not in the spool. */
  async spoolGet(chunkId: string): Promise<Uint8Array | null> {
    const result = await this.request<{ found: boolean; ciphertext?: string }>('spoolGet', { chunkId });
    return result.found && result.ciphertext ? decodeBase64(result.ciphertext) : null;
  }

  async spoolStats(policy: SpoolPolicy, nowMs = Date.now()): Promise<SpoolReportRow> {
    return await this.request('spoolStats', {
      nowMs,
      maxBytes: policy.maxBytes,
      ttlHours: policy.ttlHours,
      ...(policy.orphanGraceMs ? { orphanGraceMs: policy.orphanGraceMs } : {}),
    });
  }

  async spoolSweep(policy: SpoolPolicy, nowMs = Date.now()): Promise<SpoolReportRow> {
    return await this.request('spoolSweep', {
      nowMs,
      maxBytes: policy.maxBytes,
      ttlHours: policy.ttlHours,
      ...(policy.orphanGraceMs ? { orphanGraceMs: policy.orphanGraceMs } : {}),
    });
  }
}
