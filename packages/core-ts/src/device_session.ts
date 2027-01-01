import { asMap, decodeCbor, getBool, getBytes, getText, getUint } from './cbor';
import { decodeControl, MessageTypes, SealedKind, type SealedMessage } from './message';
import { WssClient, type WssClientConfig } from './wss_client';
import {
  decodeEnvelope,
  encodeEnvelope,
  openEnvelope,
  sealEnvelopeCBOR,
  type Envelope,
  type EnvelopeHeader,
} from './envelope';
import {
  ClipAckResult,
  ClipKind,
  decodeClipAck,
  decodeClipPut,
  encodeClipAck,
  encodeClipPut,
  type ClipAck,
  type ClipPut,
} from './clipboard';
import { decodeItemState, encodeItemState, type ItemState } from './itemstate';
import { decodeGroupLeave, encodeGroupLeave } from './group_leave';
import { StreamingFastCdc, fastCdcSplit } from './chunker';
import {
  CHUNKER_FASTCDC,
  COMPRESS_NONE,
  computeManifestId,
  decodeManifest,
  encodeManifest,
  type ChunkRef,
  type Manifest,
} from './manifest';
import { openChunk, sealChunk } from './crypto';
import {
  CancelReason,
  decodeChunkFrame,
  decodeFileAccept,
  decodeFileCancel,
  decodeFileDone,
  decodeFileOffer,
  encodeChunkFetch,
  encodeChunkFrame,
  encodeFileAccept,
  encodeFileCancel,
  encodeFileDone,
  encodeFileOffer,
  type ChunkFetch,
  type ChunkWant,
  type FileAccept,
  type FileCancel,
  type FileDone,
  type FileOffer,
} from './transfer';
import { blobId, chunkId, contentId, manifestId, uuidV7 } from './ids';
import { decodeBase64, encodeBase64 } from './base64';
import { decodeKeyGrant, encodeKeyGrant, keyGrantID, openKeyGrant, sealKeyGrant } from './keygrant';
import {
  decodeNotifyPut,
  decodeNotifyReply,
  encodeNotifyPut,
  encodeNotifyReply,
  type NotifyPut,
  type NotifyReply,
} from './notify';
import {
  ContentType,
  RejectReason,
  contentTypeForClip,
  decodePeerPolicy,
  encodePeerPolicy,
  receiveDisabledReason,
  type PeerPolicySnapshot,
} from './content_policy';
import type { KeyEntry } from './pairwrap';
import type { DeviceIdentity, RandomBytes } from './identity';
import type { HubBindingInfo, MemberTransport, SendClipResult, SendFileResult } from './member_session';
import type { NativeIncomingChunkProgress, NativeIncomingFileOpenResult } from './quic_client';
import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';

export class DeviceSessionError extends Error {
  /** True when retrying the same operation cannot succeed. */
  readonly terminal?: boolean;
  /** Structured FileCancel reason when the peer ended a file transfer. */
  readonly cancelReason?: CancelReason;

  constructor(message: string, details?: { terminal?: boolean; cancelReason?: CancelReason }) {
    super(message);
    this.name = 'DeviceSessionError';
    if (details?.terminal !== undefined) this.terminal = details.terminal;
    if (details?.cancelReason !== undefined) this.cancelReason = details.cancelReason;
  }
}

/** Capability bits from docs/protocol.md §9.2 used by the Android app. */
export const DeviceCapabilities = {
  Text: 1,
  FileDrop: 8,
  Relay: 16,
  Manifest: 32,
  Notify: 128,
  ContentPolicy: 2048,
} as const;

/** A member as carried in DevList. Keys are optional for pre-v0.12 hubs. */
export interface DevicePeerRecord {
  deviceId: Uint8Array;
  name?: string;
  online: boolean;
  platform: number;
  capabilities: number | bigint;
  idPub?: Uint8Array;
  xPub?: Uint8Array;
}

/** One envelope that left the outbox queue but has no EnvelopeAck/Reject yet. */
export interface PendingOutboxEntry {
  /** Hex msg_id of the sealed envelope. */
  msgId: string;
  /** Base64 of the encoded envelope. */
  payload: string;
  createdAtMs: number;
  attempts: number;
  kind: 'clip' | 'clip_ack' | 'control' | 'notify' | 'file';
  /** Content-policy class of a queued clip/file; absent in older state. */
  contentType?: number;
  /** Hex recipient device ids; empty means an explicitly unknown/broadcast target. */
  recipients?: string[];
  /** Hex event id (clip) or msg id (file) used to settle the history row. */
  eventId?: string;
}

/** Durable per-device sync state. Callers persist this between runs. */
export interface DeviceSessionState {
  nextSeq: number;
  keys: KeyEntry[];
  seenMessageIds: string[];
  seenEventIds: string[];
  peers: DevicePeerRecord[];
  /**
   * Hex device ids removed from a server-less group. These tombstones are
   * durable and win over a later stale active roster entry. A fresh
   * pairing/reactivation removes the tombstone explicitly.
   */
  revokedPeerIds?: string[];
  /** Highest clip seq accepted per origin device (hex device id). */
  originSeqs?: Record<string, number>;
  /** Envelopes still waiting for the hub's EnvelopeAck. */
  outbox?: PendingOutboxEntry[];
}

/** One decrypted ClipPut delivered to the device. Text is already decoded. */
export interface DeviceClipRecord {
  eventId: Uint8Array;
  origin: Uint8Array;
  originId?: Uint8Array;
  /** Group this copy arrived through (hex reported by runtime). */
  groupId?: Uint8Array;
  seq: number;
  contentId: Uint8Array;
  createdAtMs: number;
  receivedAtMs: number;
  kind: number;
  text: string;
  /** Inline payload for a rich ClipPut accepted by the caller. */
  inline?: Uint8Array;
  preview?: string;
  mime?: string;
  sensitive: boolean;
  pinned: boolean;
}

/** One receiver application-level acknowledgement for an outgoing clip. */
export interface DeviceClipAck {
  sender: Uint8Array;
  /** Group whose copy produced this application-level ack. */
  groupId?: Uint8Array;
  eventId: Uint8Array;
  seq: number | bigint;
  result: number;
  reason?: string;
  appliedAtMs: number;
}

/** A NotifyPut received from another member (notification mirror). */
export interface DeviceNotification extends NotifyPut {
  sender: Uint8Array;
}

/** A NotifyReply addressed to this device (notification mirror reply). */
export interface DeviceNotificationReply extends NotifyReply {
  sender: Uint8Array;
}

/** A completed incoming file (already decrypted and size/hash verified). */
export interface DeviceFileRecord {
  transferId: Uint8Array;
  sender: Uint8Array;
  /** Stable item identity shared by every group's copy of this file. */
  originId?: Uint8Array;
  contentId?: Uint8Array;
  groupId?: Uint8Array;
  name: string;
  mime?: string;
  size: number;
  blobId: Uint8Array;
  data: Uint8Array;
  /** Native-staged plaintext path when the fast receiver path was used. */
  stagedPath?: string;
}

/** Receiver-side progress for an incoming file, emitted while chunks arrive. */
export interface DeviceFileProgress {
  transferId: Uint8Array;
  sender: Uint8Array;
  groupId?: Uint8Array;
  name: string;
  mime?: string;
  size: number;
  receivedBytes: number;
  receivedChunks: number;
  chunkCount: number;
  phase: 'receiving' | 'saving' | 'done' | 'failed' | 'cancelled';
  reason?: string;
  originId?: Uint8Array;
  contentId?: Uint8Array;
  source?: 'lan' | 'server';
}

/** Inputs for an optional native receiver-side chunk decryptor. */
export interface IncomingFileChunkInput {
  groupKey: Uint8Array;
  fileKey: Uint8Array;
  contentId: Uint8Array;
  transferId: Uint8Array;
  index: number;
  offset: number;
  ciphertext: Uint8Array;
  cid: Uint8Array;
  plainLen: number;
}

export interface DeviceSendNotificationOptions {
  recipients?: Uint8Array[];
  envelopeTtlMs?: number;
  timeoutMs?: number;
}

export interface DeviceNotificationSendResult {
  msgId: Uint8Array;
  epoch: number;
}

export interface DeviceSendTextOptions {
  /** Group this copy belongs to (defaults to the session's primary group). */
  groupId?: Uint8Array;
  /** Reuse one action's identity/order across every group copy. */
  eventId?: Uint8Array;
  originId?: Uint8Array;
  seq?: number;
  recipients?: Uint8Array[];
  ttlMs?: number;
  envelopeTtlMs?: number;
  preview?: string;
  pinned?: boolean;
  sensitive?: boolean;
  timeoutMs?: number;
  /** Called with the ids as soon as the envelope is queued, before the ack wait. */
  onQueued?: (sent: { msgId: Uint8Array; eventId: Uint8Array; seq: number }) => void;
}

export interface DeviceSendClipOptions extends DeviceSendTextOptions {
  /** MIME hint stored in ClipPut (defaults to text/plain for sendText). */
  mime?: string;
}

/** Desktop LAN timeouts mirrored for direct-peer sends: 5s accept, 15s no-progress. */
export const DIRECT_ACCEPT_TIMEOUT_MS = 5_000;
export const DIRECT_STALL_TIMEOUT_MS = 15_000;

export interface DeviceSendFileOptions {
  recipients?: Uint8Array[];
  /** Group this copy belongs to (defaults to the session's primary group). */
  groupId?: Uint8Array;
  /** Reuse one file item's identity across group copies. */
  originId?: Uint8Array;
  contentId?: Uint8Array;
  /** Reuse one random per-item content key across group copies of the item. */
  fileKey?: Uint8Array;
  envelopeTtlMs?: number;
  mime?: string;
  timeoutMs?: number;
  /** Hub file sends: "lazy" waits for FileAccept before uploading chunks. */
  uploadPolicy?: 'eager' | 'lazy';
  /** Direct-peer file sends only: resend chunks after a FileDone timeout (default 2). */
  directRetries?: number;
  /** Direct-peer sends only: FileAccept wait (default 5s, the desktop LAN timeout). */
  directAcceptTimeoutMs?: number;
  /** Direct-peer sends only: max wait for one chunk write or FileDone without progress (default 15s). */
  directStallTimeoutMs?: number;
  /** Hub prepared uploads only: reuse already uploaded plaintext prefix after retry. */
  uploadResumeBytes?: number;
  /** Hub file uploads: keep the manifest timestamp stable across retries. */
  fileCreatedAtMs?: number;
  /** Direct-peer sends only: abort between chunks and send FileCancel. */
  signal?: AbortSignal;
  /** Reuse a transfer id when retrying the same file in a new connection. */
  transferId?: Uint8Array;
  onProgress?: (uploadedChunks: number, totalChunks: number) => void;
  /** Eager transfer progress by plaintext bytes; used by the mobile share UI. */
  onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
  /**
   * Called after charging/sealing has produced a durable FileOffer but before
   * any FileOffer is transmitted. Hosts persist the item/transfer/target
   * ledger and protected file key here, so there can be no offered-but-
   * unrecorded copy.
   */
  onFilePlanned?: (plan: FilePlannedEvent) => void | Promise<void>;
  /** Called after the final FileDone for a successfully transmitted file. */
  onFileFinished?: (outcome: FileFinishedEvent) => void | Promise<void>;
}

export interface FilePlannedEvent {
  offer: FileOffer;
  chunks: ChunkRef[];
  transferId: Uint8Array;
  groupId: Uint8Array;
  targets: Uint8Array[];
  route: 'lan' | 'hub';
  uploadPolicy: 'eager' | 'lazy';
}

export interface FileFinishedEvent {
  transferId: Uint8Array;
  ok: boolean;
  reason?: string;
}

/** Inputs the sender must supply when opening a native-prepared file stream. */
export interface PreparedFileContext {
  transferId: Uint8Array;
  epoch: number;
  groupKey: Uint8Array;
  fileKey: Uint8Array;
  contentId: Uint8Array;
  nowMs: number;
}

/** One already-encrypted CBOR ChunkFrame body and its plaintext length. */
export interface PreparedFileChunk {
  frame: Uint8Array;
  plainLen: number;
}

/**
 * A pull-based file source that has already performed FastCDC and convergent
 * chunk encryption (for example in the Android Go core). The session still
 * owns the FileOffer send, ack, retry/cancel and history state machine.
 */
export interface PreparedFileChunks {
  readonly size: number;
  nextFrame(): Promise<PreparedFileChunk | null>;
  /**
   * Compute the manifest without uploading chunks. Direct peers need it
   * before waiting for FileAccept, while the same prepared source is still
   * available for the later upload pass.
   */
  prepareManifest?(meta: {
    name: string;
    mime?: string;
    epoch: number;
    createdAtMs: number;
  }): Promise<{ manifest: Uint8Array; chunkCount: number; size: number }>;
  finish(meta: {
    name: string;
    mime?: string;
    epoch: number;
    createdAtMs: number;
  }): Promise<{ manifest: Uint8Array; chunkCount: number; size: number }>;
  close(): void | Promise<void>;
  /**
   * Optional fast path. When the transport can consume the still-unconsumed
   * frames natively (for example the Android QUIC bridge), this avoids pulling
   * every chunk through the JS thread. Return null when the transport has no
   * such capability; the session then falls back to nextFrame().
   */
  uploadDirect?(
    transport: MemberTransport,
    context: PreparedFileDirectUploadContext,
  ): Promise<PreparedFileDirectUploadResult | null>;
}

export interface PreparedFileDirectUploadContext {
  transferId: Uint8Array;
  epoch: number;
  groupKey: Uint8Array;
  nowMs: number;
  signal?: AbortSignal;
  onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
}

export interface PreparedFileDirectUploadResult {
  chunkCount: number;
  uploadedBytes: number;
}

export interface DeviceGroupKeySet {
  groupId: Uint8Array;
  keys: KeyEntry[];
}

export interface DeviceSessionConfig {
  identity: DeviceIdentity;
  hub: HubBindingInfo;
  keys: KeyEntry[];
  /** Additional groups this device-level session can verify and send to. */
  groupKeySets?: DeviceGroupKeySet[];
  /** Active member ids per group (hex), used for envelope authorization. */
  groupMembers?: Record<string, string[]>;
  /** Live group-membership check; takes precedence over the static map. */
  isGroupMember?: (groupId: Uint8Array, sender: Uint8Array) => boolean;
  nextSeq?: number;
  seenMessageIds?: string[];
  seenEventIds?: string[];
  peers?: DevicePeerRecord[];
  /** Durable server-less group tombstones carried from the runtime state. */
  revokedPeerIds?: string[];
  capabilities?: number | bigint;
  deviceName?: string;
  /** Protocol platform id (0 win, 1 mac, 2 linux, 3 android, 4 server, 5 web). */
  platform?: number;
  /** Per-origin max clip seq from a previous run. */
  originSeqs?: Record<string, number>;
  /** Outbox entries restored from a previous connection. */
  outbox?: PendingOutboxEntry[];
  random?: RandomBytes;
  nowMs?: () => number;
  /** Pre-connected transport (WSS/QUIC); production callers normally omit it. */
  transport?: MemberTransport;
  /**
   * Direct peer-to-peer connection (no NAS in the path). The remote peer acts
   * as the queue/ack endpoint, so received envelopes are answered with
   * EnvelopeAck just like a hub. File transfers over a direct link are not
   * implemented yet and throw a clear error.
   */
  directPeer?: boolean;
  /** Local-pair group ids accepted for a best-effort dissolution notice. */
  localGroupIds?: string[];
  /** Clipboard kinds this caller can apply. Defaults to plain text only. */
  acceptedClipKinds?: number[];
  /**
   * Called for every verified ClipPut, including sensitive ones. A sensitive
   * record must be stored for manual confirmation by the caller, not written
   * to the clipboard automatically.
   */
  onClip?: (record: DeviceClipRecord) => void | Promise<void>;
  /** Multi-group item-level state (pin/unpin/delete) addressed by origin_id. */
  onItemState?: (state: ItemState, context: { groupId: Uint8Array; sender: Uint8Array }) => void | Promise<void>;
  onClipAck?: (record: DeviceClipAck) => void | Promise<void>;
  onNotification?: (record: DeviceNotification) => void | Promise<void>;
  onNotificationReply?: (record: DeviceNotificationReply) => void | Promise<void>;
  /** Called after an incoming FileOffer's bytes are fully verified. Defaults to dropping the data. */
  onFileReceived?: (record: DeviceFileRecord) => void | Promise<void>;
  /** Live receiver progress for an accepted incoming file. */
  onFileProgress?: (progress: DeviceFileProgress) => void;
  /**
   * Shared active file-transfer state for every session in one runtime.
   * Defaults to a state private to this session (standalone/test sessions).
   */
  fileState?: DeviceFileTransferState;
  /** Optional native chunk opener (decrypt + CID verification). */
  openIncomingChunk?: (input: IncomingFileChunkInput) => Promise<Uint8Array>;
  /** Optional native direct-peer receiving session (decrypt + write + hash). */
  openIncomingFile?: (
    manifest: Uint8Array,
    groupKey: Uint8Array,
    transferId: Uint8Array,
    fileKey?: Uint8Array,
    contentId?: Uint8Array,
  ) => Promise<NativeIncomingFileOpenResult>;
  consumeIncomingFileChunk?: (chunkFrame: Uint8Array) => Promise<NativeIncomingChunkProgress | null>;
  closeIncomingFile?: (handle: number) => Promise<void>;
  /** Upper bound for one incoming file (default 128 MiB). */
  maxIncomingFileBytes?: number;
  /** Default hub upload policy when a send does not specify one. */
  defaultUploadPolicy?: 'eager' | 'lazy';
  /** Reject FileOffer instead of accepting it automatically when false. */
  autoAcceptFiles?: boolean;
  /** Max incoming files downloading concurrently; further offers queue. 0 = unlimited. */
  maxConcurrentIncomingFiles?: number;
  /** Optional process-wide limiter shared by all sessions. */
  incomingFileLimiter?: IncomingFileLimiter;
  /** Remote clips older than this are stored but not written to the clipboard. 0 = always apply. */
  autoApplyMaxAgeMs?: number;
  /** Optional encrypted-chunk spool for durable hub resume across restarts. */
  incomingChunkSpool?: DeviceIncomingChunkSpool;
  /** Persist the incoming transfer before the FileAccept is emitted. */
  onIncomingFilePlanned?: (event: IncomingFilePlannedEvent) => void | Promise<void>;
  /** Called for each authenticated FileDone, before the sender's terminal target is persisted. */
  onFileTargetDelivered?: (event: FileTargetDeliveredEvent) => void | Promise<void>;
  /** Throttled durable progress callback (>=1s or >=1% of size). */
  onFileTransferProgress?: (event: FileTransferProgressEvent) => void | Promise<void>;
  /** Optional durable spool capacity gate; false rejects with storage_full. */
  spoolCanAdmit?: (requiredBytes: number) => boolean | Promise<boolean>;
  onStateChange?: (state: DeviceSessionState) => void;
  /** Called after the hub's authoritative DevList replaces the peer table. */
  onDevicesChanged?: (peers: DevicePeerRecord[], authoritative?: boolean) => void;
  /** A local-pair peer sent an authenticated, encrypted dissolution notice. */
  onLocalGroupLeave?: (groupId: Uint8Array) => void | Promise<void>;
  /** Per-peer consent snapshot received from a verified envelope. */
  onPeerPolicy?: (sender: Uint8Array, snapshot: PeerPolicySnapshot) => void | Promise<void>;
  /** Receiver-side content consent check. Absent means all categories allowed. */
  receiveAllowed?: (senderHex: string, contentType: number) => boolean | Promise<boolean>;
  /**
   * True when this exact transfer was explicitly declined before. A new send
   * of the same content gets a new transfer_id and must be offered normally.
   */
  fileTransferDeclined?: (transferId: Uint8Array) => boolean | Promise<boolean>;
  /** Reconnect catch-up preference; false rejects pre-connection backlog. */
  catchUpEnabled?: boolean;
  onError?: (error: Error) => void;
  /** Called once when the session is intentionally stopped. */
  onStopped?: () => void;
}

/** Process-wide incoming-file slot limiter (one shared instance per MobileRuntime). */
export class IncomingFileLimiter {
  private active = new Set<object>();
  private listeners = new Set<() => void>();
  private limit = 0;

  constructor(limit = 0) {
    this.limit = Math.max(0, Math.floor(limit) || 0);
  }

  setLimit(limit: number): void {
    this.limit = Math.max(0, Math.floor(limit) || 0);
    this.notify();
  }

  tryAcquire(slot: object): boolean {
    if (this.limit === 0 || this.active.has(slot) || this.active.size < this.limit) {
      this.active.add(slot);
      return true;
    }
    return false;
  }

  release(slot: object): void {
    if (this.active.delete(slot)) this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export interface DeviceIncomingChunkSpool {
  /** Read ciphertext by its BLAKE3 ChunkID, or null when absent. */
  read(chunkId: Uint8Array): Promise<Uint8Array | null>;
  /** Persist verified ciphertext for a transfer-owned chunk. */
  write(transferId: Uint8Array, chunkId: Uint8Array, ciphertext: Uint8Array): Promise<void>;
}

export interface IncomingFilePlannedEvent {
  offer: FileOffer;
  manifest: Manifest;
  transferId: Uint8Array;
  groupId: Uint8Array;
  sender: Uint8Array;
}

export interface FileTargetDeliveredEvent {
  transferId: Uint8Array;
  peerId: Uint8Array;
  ok: boolean;
  reason?: string;
}

export interface FileTransferProgressEvent {
  transferId: Uint8Array;
  bytesDone: number;
  size: number;
}

export interface ResumeFileTransferOptions {
  groupId?: Uint8Array;
  recipients?: Uint8Array[];
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Return the already-sealed ciphertext for one manifest chunk id. */
  loadChunk: (chunkId: Uint8Array) => Promise<Uint8Array | null>;
}

interface PendingAck {
  resolve: () => void;
  reject: (err: Error) => void;
}

interface PendingFile {
  transferId: Uint8Array;
  groupId?: Uint8Array;
  /** Session that owns this transfer's transport and promises. */
  owner: DeviceSession;
  resolve: (done: FileDone) => void;
  reject: (err: Error) => void;
  /** Direct-peer transfers wait for FileAccept before streaming chunks. */
  resolveAccept?: (accept: FileAccept) => void;
  rejectAccept?: (err: Error) => void;
  /** Direct peer used for FileCancel from cancelFile(). */
  peer?: Uint8Array;
  /** Stop an in-flight direct upload when the receiver cancels/declines it. */
  onRemoteCancel?: (error: Error) => void;
  /** Abort transport/native work that cannot observe the session itself. */
  onStop?: () => void;
}

interface IncomingFile {
  transferId: Uint8Array;
  groupId?: Uint8Array;
  /** Session that owns this transfer's transport and callbacks. */
  owner: DeviceSession;
  sender: Uint8Array;
  offer: FileOffer;
  manifest?: Manifest;
  chunks: Map<number, Uint8Array>;
  finalizing: boolean;
  /** True once this transfer has a concurrent-download slot and asked for chunks. */
  started?: boolean;
  /** A direct transfer waiting for a global incoming slot before FileAccept. */
  pendingDirectAccept?: boolean;
  /** Native file staging session; JS handles protocol state and display only. */
  native?: {
    handle: number;
    path: string;
    receivedBytes: number;
    receivedChunks: number;
    receivedIndices?: Set<number>;
  };
}

/**
 * Process-wide active file transfer state, shared by every DeviceSession in
 * one MobileRuntime. The desktop Service keeps the same maps at service
 * scope: a FileAccept/FileDone/FileCancel is looked up by transfer_id and is
 * valid no matter which authenticated connection delivered it. The hub and
 * direct DeviceSessions must therefore all reference the same instance,
 * exactly like the desktop's single outgoingFiles/incomingFiles map.
 */
export class DeviceFileTransferState {
  readonly pendingFiles = new Map<string, PendingFile>();
  readonly incomingFiles = new Map<string, IncomingFile>();
  /** FIFO queue shared by all sessions for the shared incoming limiter. */
  readonly incomingQueue: string[] = [];
}

const DEFAULT_MAX_INCOMING_FILE_BYTES = 128 * 1024 * 1024;

const MAX_SEEN = 5000;
const MAX_OUTBOX = 2000;
/** Entries older than this are retried on every flush. */
// Hub error codes that describe a transient condition (see Go
// protocol.ErrorRetryable): the envelope is worth resending later.
const RETRYABLE_ENVELOPE_REJECT_CODES = new Set([0x0007, 0x0008, 0x0009, 0x000a, 0x0102]);

const OUTBOX_RETRY_MS = 30_000;
const OUTBOX_FLUSH_INTERVAL_MS = 25_000;
const TRANSPORT_PING_INTERVAL_MS = 5_000;

function hexBytes(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** Message of the decode-time content_id check in clipboard.ts. */
const CONTENT_ID_MISMATCH = 'clipboard: content_id does not match inline payload';

/**
 * eventId/origin/seq of a ClipPut whose payload failed validation, so the
 * receiver can still answer with a ClipAck instead of dropping it silently.
 */
function clipIdentityFields(msgBytes: Uint8Array): Pick<ClipPut, 'eventId' | 'origin' | 'seq'> | null {
  try {
    const map = asMap(decodeCbor(msgBytes));
    const eventId = getBytes(map, 1);
    const origin = getBytes(map, 2);
    const seq = map.get(3);
    if (eventId.length !== 16 || origin.length !== 16) return null;
    if (typeof seq !== 'number' && typeof seq !== 'bigint') return null;
    return { eventId, origin, seq };
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined, what: string): Promise<T> {
  if (timeoutMs === undefined || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeviceSessionError(`device: timeout waiting for ${what}`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DeviceSessionError('device: file transfer cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DeviceSessionError('device: file transfer cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function capabilityNumber(value: unknown): number | bigint {
  return typeof value === 'number' || typeof value === 'bigint' ? value : 0;
}

function clonePeer(peer: DevicePeerRecord): DevicePeerRecord {
  return {
    deviceId: peer.deviceId.slice(),
    name: peer.name,
    online: peer.online,
    platform: peer.platform,
    capabilities: peer.capabilities,
    idPub: peer.idPub?.slice(),
    xPub: peer.xPub?.slice(),
  };
}

/**
 * A trusted, long-lived member (the Android app) rather than a browser web
 * member. It owns the receive pump used by the app: inbound ClipPut/KeyGrant/
 * DevList messages are verified and acknowledged, while sendText/sendFile wait
 * for the corresponding hub/peer acknowledgements without racing the pump.
 *
 * Call start() after construction so pending sends can be acknowledged. Call
 * stateSnapshot() (or consume onStateChange) to persist keys/sequence/seen ids.
 */
export class DeviceSession {
  readonly identity: DeviceIdentity;
  readonly hub: HubBindingInfo;

  private readonly transport: MemberTransport;
  private readonly random: RandomBytes;
  private readonly now: () => number;
  private readonly capabilities: number | bigint;
  private readonly platform: number;
  private readonly acceptedClipKinds: Set<number>;
  private readonly onClip?: (record: DeviceClipRecord) => void | Promise<void>;
  private readonly onItemState?: (
    state: ItemState,
    context: { groupId: Uint8Array; sender: Uint8Array },
  ) => void | Promise<void>;
  private readonly onClipAck?: (record: DeviceClipAck) => void | Promise<void>;
  private readonly onNotification?: (record: DeviceNotification) => void | Promise<void>;
  private readonly onNotificationReply?: (record: DeviceNotificationReply) => void | Promise<void>;
  private readonly onFileReceived?: (record: DeviceFileRecord) => void | Promise<void>;
  private readonly onFileProgress?: (progress: DeviceFileProgress) => void;
  private readonly openIncomingChunk?: (input: IncomingFileChunkInput) => Promise<Uint8Array>;
  private readonly incomingLimiterUnsubscribe: () => void;
  private readonly openIncomingFile?: (
    manifest: Uint8Array,
    groupKey: Uint8Array,
    transferId: Uint8Array,
    fileKey?: Uint8Array,
    contentId?: Uint8Array,
  ) => Promise<NativeIncomingFileOpenResult>;
  private readonly consumeIncomingFileChunk?: (chunkFrame: Uint8Array) => Promise<NativeIncomingChunkProgress | null>;
  private readonly closeIncomingFile?: (handle: number) => Promise<void>;
  private readonly maxIncomingFileBytes: number;
  private readonly defaultUploadPolicy: 'eager' | 'lazy';
  private readonly autoAcceptFiles: boolean;
  private readonly incomingFileLimiter: IncomingFileLimiter;
  private autoApplyMaxAgeMs: number;
  private readonly fileState: DeviceFileTransferState;
  private readonly incomingChunkSpool?: DeviceIncomingChunkSpool;
  private readonly onIncomingFilePlanned?: (event: IncomingFilePlannedEvent) => void | Promise<void>;
  private readonly onFileTargetDelivered?: (event: FileTargetDeliveredEvent) => void | Promise<void>;
  private readonly onFileTransferProgress?: (event: FileTransferProgressEvent) => void | Promise<void>;
  private readonly persistedProgress = new Map<string, { bytes: number; at: number }>();
  private readonly spoolCanAdmit?: (requiredBytes: number) => boolean | Promise<boolean>;
  private readonly directPeer: boolean;
  private readonly onStateChange?: (state: DeviceSessionState) => void;
  private readonly onDevicesChanged?: (peers: DevicePeerRecord[], authoritative?: boolean) => void;
  private readonly onLocalGroupLeave?: (groupId: Uint8Array) => void | Promise<void>;
  private readonly localGroupIds = new Set<string>();
  private readonly onError?: (error: Error) => void;
  private readonly onStopped?: () => void;
  private readonly onPeerPolicy?: (sender: Uint8Array, snapshot: PeerPolicySnapshot) => void | Promise<void>;
  private readonly receiveAllowed?: (senderHex: string, contentType: number) => boolean | Promise<boolean>;
  private readonly fileTransferDeclined?: (transferId: Uint8Array) => boolean | Promise<boolean>;
  private catchUpEnabled: boolean;

  private readonly keys = new Map<number, Uint8Array>();
  private readonly extraGroupKeys = new Map<string, Map<number, Uint8Array>>();
  private readonly groupMemberSets = new Map<string, Set<string>>();
  private readonly isGroupMember?: (groupId: Uint8Array, sender: Uint8Array) => boolean;
  private readonly keyReceivedAt = new Map<number, number>();
  private hubEpoch = 0;
  private epochWaiters: {
    epoch: number;
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  private readonly lastSeqByOrigin = new Map<string, number>();
  private readonly peers = new Map<string, DevicePeerRecord>();
  private readonly revokedPeers = new Set<string>();
  private readonly seenMessageSet = new Set<string>();
  private readonly seenEventSet = new Set<string>();
  private readonly clipOutcomes = new Map<string, { result: number; reason?: string; appliedAtMs: number }>();
  private seenMessages: string[];
  private seenEvents: string[];
  private readonly pendingAcks = new Map<string, PendingAck>();
  private get pendingFiles(): Map<string, PendingFile> {
    return this.fileState.pendingFiles;
  }
  private get incomingFiles(): Map<string, IncomingFile> {
    return this.fileState.incomingFiles;
  }
  private get incomingQueue(): string[] {
    return this.fileState.incomingQueue;
  }
  /** Outstanding application-level Ping nonces waiting for their Pong. */
  private readonly pongWaiters = new Map<
    string,
    {
      resolve: () => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private nextSeq: number;
  private outbox: PendingOutboxEntry[] = [];
  /** msgIds (hex) whose last transport write threw; retried on the next flush. */
  private readonly failedWrites = new Set<string>();
  private running = false;
  private closed = false;
  private loopPromise: Promise<void> | null = null;
  private lastError: Error | null = null;
  private lastPeerActivityAt = 0;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(config: DeviceSessionConfig, transport: MemberTransport, random: RandomBytes, now: () => number) {
    this.identity = config.identity;
    this.hub = config.hub;
    this.transport = transport;
    this.random = random;
    this.now = now;
    this.capabilities =
      config.capabilities ?? DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest;
    this.platform = config.platform ?? 3;
    this.acceptedClipKinds = new Set(config.acceptedClipKinds ?? [ClipKind.Text]);
    this.onClip = config.onClip;
    this.onItemState = config.onItemState;
    this.onClipAck = config.onClipAck;
    this.onNotification = config.onNotification;
    this.onNotificationReply = config.onNotificationReply;
    this.onFileReceived = config.onFileReceived;
    this.onFileTransferProgress = config.onFileTransferProgress;
    this.openIncomingChunk = config.openIncomingChunk;
    this.openIncomingFile = config.openIncomingFile;
    this.consumeIncomingFileChunk = config.consumeIncomingFileChunk;
    this.closeIncomingFile = config.closeIncomingFile;
    this.maxIncomingFileBytes = config.maxIncomingFileBytes ?? DEFAULT_MAX_INCOMING_FILE_BYTES;
    this.defaultUploadPolicy = config.defaultUploadPolicy === 'lazy' ? 'lazy' : 'eager';
    this.autoAcceptFiles = config.autoAcceptFiles !== false;
    // Concurrency is process-wide (one shared limiter for every hub/direct
    // session); the config number only seeds a standalone limiter for tests.
    const incomingLimit = Number(config.maxConcurrentIncomingFiles ?? 0);
    this.fileState = config.fileState ?? new DeviceFileTransferState();
    this.incomingFileLimiter =
      config.incomingFileLimiter ??
      new IncomingFileLimiter(Number.isFinite(incomingLimit) && incomingLimit > 0 ? Math.floor(incomingLimit) : 0);
    this.incomingLimiterUnsubscribe = this.incomingFileLimiter.subscribe(() => this.pumpIncomingFiles());
    const maxAge = Number(config.autoApplyMaxAgeMs ?? 0);
    this.autoApplyMaxAgeMs = Number.isFinite(maxAge) && maxAge > 0 ? Math.floor(maxAge) : 0;
    this.incomingChunkSpool = config.incomingChunkSpool;
    this.onIncomingFilePlanned = config.onIncomingFilePlanned;
    this.onFileTargetDelivered = config.onFileTargetDelivered;
    this.onFileProgress = config.onFileProgress;
    this.spoolCanAdmit = config.spoolCanAdmit;
    this.directPeer = config.directPeer ?? false;
    for (const id of config.localGroupIds ?? []) this.localGroupIds.add(id.toLowerCase());
    this.onStateChange = config.onStateChange;
    this.onDevicesChanged = config.onDevicesChanged;
    this.onLocalGroupLeave = config.onLocalGroupLeave;
    this.onPeerPolicy = config.onPeerPolicy;
    this.receiveAllowed = config.receiveAllowed;
    this.fileTransferDeclined = config.fileTransferDeclined;
    this.catchUpEnabled = config.catchUpEnabled ?? true;
    this.onError = config.onError;
    this.onStopped = config.onStopped;
    this.nextSeq = config.nextSeq ?? 1;
    this.seenMessages = [];
    this.seenEvents = [];
    for (const entry of config.keys) {
      this.keys.set(entry.epoch, entry.key.slice());
      if (entry.receivedAtMs !== undefined) this.keyReceivedAt.set(entry.epoch, entry.receivedAtMs);
    }
    for (const group of config.groupKeySets ?? []) {
      if (group.groupId.length !== 16) continue;
      if (equalBytes(group.groupId, this.hub.groupId)) {
        for (const entry of group.keys) this.keys.set(entry.epoch, entry.key.slice());
        continue;
      }
      const map = new Map<number, Uint8Array>();
      for (const entry of group.keys) map.set(entry.epoch, entry.key.slice());
      this.extraGroupKeys.set(hexBytes(group.groupId), map);
    }
    for (const [groupIdHex, members] of Object.entries(config.groupMembers ?? {})) {
      this.groupMemberSets.set(groupIdHex.toLowerCase(), new Set(members.map((id) => id.toLowerCase())));
    }
    this.isGroupMember = config.isGroupMember;
    if (this.keys.size === 0) throw new DeviceSessionError('device: at least one epoch key is required');
    for (const [origin, seq] of Object.entries(config.originSeqs ?? {})) {
      if (Number.isSafeInteger(seq) && seq >= 0) this.lastSeqByOrigin.set(origin, seq);
    }
    for (const entry of config.outbox ?? []) {
      if (entry && typeof entry.msgId === 'string' && typeof entry.payload === 'string') {
        this.outbox.push({ ...entry, attempts: 0 });
      }
    }
    for (const peer of config.peers ?? []) {
      if (peer.deviceId.length !== 16 || equalBytes(peer.deviceId, this.identity.deviceId)) continue;
      this.peers.set(hexBytes(peer.deviceId), clonePeer(peer));
    }
    for (const id of config.revokedPeerIds ?? []) {
      if (/^[0-9a-f]{32}$/.test(id)) this.revokedPeers.add(id);
    }
    for (const id of config.seenMessageIds ?? []) this.remember(this.seenMessageSet, this.seenMessages, id);
    for (const id of config.seenEventIds ?? []) this.remember(this.seenEventSet, this.seenEvents, id);
  }

  /** Change reconnect catch-up for future receive decisions in this session. */
  setCatchUpEnabled(enabled: boolean): void {
    this.catchUpEnabled = enabled;
  }

  static async connect(config: DeviceSessionConfig): Promise<DeviceSession> {
    if (
      config.identity.deviceId.length !== 16 ||
      config.hub.deviceId.length !== 16 ||
      config.hub.groupId.length !== 16
    ) {
      throw new DeviceSessionError('device: invalid identity/hub binding lengths');
    }
    const random = config.random ?? nobleRandomBytes;
    const now = config.nowMs ?? (() => Date.now());
    let transport = config.transport;
    if (!transport) {
      const capabilities =
        config.capabilities ?? DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest;
      const clientConfig: WssClientConfig = {
        identity: config.identity,
        capabilities,
        random,
        peerLookup: (id) => (equalBytes(id, config.hub.deviceId) ? config.hub.ed25519Public : undefined),
      };
      const client = await WssClient.connect(config.hub.url, clientConfig);
      if (!equalBytes(client.result.peerDeviceId, config.hub.deviceId)) {
        client.close();
        throw new DeviceSessionError('device: connected hub device_id does not match the saved binding');
      }
      transport = client;
    } else if (!equalBytes(transport.result.peerDeviceId, config.hub.deviceId)) {
      throw new DeviceSessionError('device: transport peer device_id does not match the saved binding');
    }
    const session = new DeviceSession(config, transport, random, now);
    transport.setChunkHandler((payload) => {
      session.lastPeerActivityAt = now();
      return session.receiveChunkFrame(payload);
    });
    const nativeChunkTransport = transport as typeof transport & {
      setNativeChunkHandler?: (handler?: (progress: NativeIncomingChunkProgress) => void | Promise<void>) => void;
    };
    nativeChunkTransport.setNativeChunkHandler?.((progress) => {
      session.lastPeerActivityAt = now();
      return session.handleNativeIncomingChunk(progress);
    });
    if (config.deviceName) session.announceProfile(config.deviceName);
    return session;
  }

  /** Starts the single receive pump. Without it, only receiveOnce() works. */
  start(): void {
    if (this.closed) throw new DeviceSessionError('device: session is closed');
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
    // Retrying the outbox and pinging the transport keep this session alive.
    this.flushTimer = setInterval(() => this.flushOutbox(), OUTBOX_FLUSH_INTERVAL_MS);
    this.pingTimer = setInterval(() => this.sendTransportPing(), TRANSPORT_PING_INTERVAL_MS);
    for (const timer of [this.flushTimer, this.pingTimer]) {
      if (timer && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        (timer as unknown as { unref: () => void }).unref();
      }
    }
    this.flushOutbox();
  }

  /** True while an outgoing file transfer still owns pending file state. */
  get isSendingFile(): boolean {
    return this.pendingFiles.size > 0;
  }

  /** Hub keep-alive: a transport-level ping that expects no application reply. */
  private sendTransportPing(): void {
    if (this.closed || !this.running) return;
    const ping = (this.transport as { sendTransportPing?: (payload: Uint8Array) => void }).sendTransportPing;
    if (typeof ping !== 'function') return;
    try {
      ping.call(this.transport, this.random(8));
    } catch {
      /* heartbeat is best effort */
    }
  }

  /**
   * Send an application-level Ping and wait for its matching Pong. Unlike the
   * transport PING above, this proves that the peer's receive loop is still
   * alive instead of relying on the transport's much longer idle timeout.
   */
  ping(timeoutMs = 2_000): Promise<void> {
    if (this.closed || !this.running) {
      return Promise.reject(new DeviceSessionError('device: session is not running'));
    }
    const nonce = this.random(8);
    const key = hexBytes(nonce);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pongWaiters.delete(key);
        reject(new DeviceSessionError('device: ping timeout'));
      }, timeoutMs);
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        (timer as unknown as { unref: () => void }).unref();
      }
      this.pongWaiters.set(key, { resolve, reject, timer });
      try {
        this.transport.sendControl(
          MessageTypes.Ping,
          new Map<number, any>([
            [1, nonce],
            [2, this.now()],
          ]),
        );
      } catch (err) {
        clearTimeout(timer);
        this.pongWaiters.delete(key);
        reject(err instanceof Error ? err : new DeviceSessionError(String(err)));
      }
    });
  }

  /** Wait for one inbound message and dispatch it. Useful in tests and for a caller-owned pump. */
  async receiveOnce(): Promise<void> {
    if (this.closed) throw new DeviceSessionError('device: session is closed');
    const message = await this.transport.receiveMessage();
    this.lastPeerActivityAt = this.now();
    await this.dispatch(message);
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let message: SealedMessage;
      try {
        message = await this.transport.receiveMessage();
      } catch (err) {
        if (this.running) this.noteError(err);
        break;
      }
      if (!this.running) break;
      this.lastPeerActivityAt = this.now();
      try {
        await this.dispatch(message);
      } catch (err) {
        this.noteError(err);
      }
    }
    this.running = false;
  }

  private async dispatch(message: SealedMessage): Promise<void> {
    switch (message.kind) {
      case SealedKind.KeyGrant:
        this.handleKeyGrant(message.payload);
        return;
      case SealedKind.Envelope:
        await this.handleEnvelope(message.payload);
        return;
      case SealedKind.Control:
        await this.handleControl(message.payload);
        return;
      default:
        return;
    }
  }

  private noteError(value: unknown): void {
    const err = errorFrom(value);
    this.lastError = err;
    try {
      this.onError?.(err);
    } catch {
      /* a reporting callback must not stop the pump */
    }
  }

  private announceProfile(name: string): void {
    this.transport.sendControl(
      MessageTypes.MemberProfile,
      new Map<number, any>([
        [1, name],
        [2, this.platform],
        [3, this.capabilities],
      ]),
    );
  }

  get nextSequence(): number {
    return this.nextSeq;
  }
  get isRunning(): boolean {
    return this.running;
  }
  get error(): Error | null {
    return this.lastError;
  }
  /** Wall-clock time of the last message received from the peer. */
  get lastPeerActivityMs(): number {
    return this.lastPeerActivityAt;
  }

  currentEpoch(): number {
    let epoch = 0;
    for (const e of this.keys.keys()) if (e > epoch) epoch = e;
    return epoch;
  }

  private keyForEpoch(epoch: number): Uint8Array {
    const key = this.keys.get(epoch);
    if (!key || key.length !== 32) throw new DeviceSessionError(`device: missing epoch ${epoch} key`);
    return key;
  }

  /** Add/refresh another group's epoch keys on an already running session. */
  mergeGroupKeySet(groupId: Uint8Array, keys: KeyEntry[]): void {
    if (groupId.length !== 16) return;
    if (equalBytes(groupId, this.hub.groupId)) {
      let changed = false;
      for (const entry of keys) {
        const old = this.keys.get(entry.epoch);
        if (!old || !equalBytes(old, entry.key)) {
          this.keys.set(entry.epoch, entry.key.slice());
          changed = true;
        }
      }
      if (changed) this.emitState();
      return;
    }
    const key = hexBytes(groupId);
    let map = this.extraGroupKeys.get(key);
    if (!map) {
      map = new Map();
      this.extraGroupKeys.set(key, map);
    }
    for (const entry of keys) map.set(entry.epoch, entry.key.slice());
  }

  /**
   * A local group may be paired after this device-level session was already
   * established (for example a second LAN pairing with an existing shared
   * peer). Let the running session accept its encrypted dissolution notice.
   */
  mergeLocalGroupIds(groupIds: string[]): void {
    for (const id of groupIds) {
      const value = id.toLowerCase();
      if (/^[0-9a-f]{32}$/.test(value)) this.localGroupIds.add(value);
    }
  }

  private groupKeyMap(groupId: Uint8Array): Map<number, Uint8Array> | undefined {
    if (equalBytes(groupId, this.hub.groupId)) return this.keys;
    return this.extraGroupKeys.get(hexBytes(groupId));
  }

  private groupKeyForEpoch(groupId: Uint8Array, epoch: number): Uint8Array {
    const map = this.groupKeyMap(groupId);
    const key = map?.get(epoch);
    if (!key || key.length !== 32)
      throw new DeviceSessionError(`device: missing group ${hexBytes(groupId)} epoch ${epoch} key`);
    return key;
  }

  private groupEpoch(groupId: Uint8Array): number {
    const map = this.groupKeyMap(groupId);
    let epoch = 0;
    if (map) for (const e of map.keys()) if (e > epoch) epoch = e;
    return epoch;
  }

  /** A defensive snapshot of the durable sync state. */
  stateSnapshot(): DeviceSessionState {
    const state: DeviceSessionState = {
      nextSeq: this.nextSeq,
      keys: [...this.keys.entries()].map(([epoch, key]) => {
        const receivedAtMs = this.keyReceivedAt.get(epoch);
        return receivedAtMs === undefined ? { epoch, key: key.slice() } : { epoch, key: key.slice(), receivedAtMs };
      }),
      seenMessageIds: this.seenMessages.slice(),
      seenEventIds: this.seenEvents.slice(),
      peers: this.devices().map(clonePeer),
    };
    if (this.revokedPeers.size > 0) state.revokedPeerIds = [...this.revokedPeers].sort();
    if (this.lastSeqByOrigin.size > 0) state.originSeqs = Object.fromEntries(this.lastSeqByOrigin);
    if (this.outbox.length > 0) state.outbox = this.outbox.map((entry) => ({ ...entry }));
    return state;
  }

  /**
   * Merge message/event ids observed on another transport (for example a LAN
   * direct peer session) into this session's durable dedupe sets. The runtime
   * calls this for its hub session so a copy received directly and later via
   * the NAS queue is applied only once.
   */
  mergeSeenIds(messageIds: string[], eventIds: string[]): void {
    let changed = false;
    for (const id of messageIds) {
      if (this.remember(this.seenMessageSet, this.seenMessages, id)) changed = true;
    }
    for (const id of eventIds) {
      if (this.remember(this.seenEventSet, this.seenEvents, id)) changed = true;
    }
    if (changed) this.emitState();
  }

  /** Never allocate a seq at or below n; used when another transport advanced the shared counter. */
  bumpNextSeq(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0 || n <= this.nextSeq) return;
    this.nextSeq = n;
    this.emitState();
  }

  /**
   * Merge per-origin max clip seqs observed on another transport. This is
   * bookkeeping only; it must never drop a clip whose sequence counter
   * restarted at the sender.
   */
  mergeOriginSeqs(record: Record<string, number> | undefined): void {
    if (!record) return;
    let changed = false;
    for (const [origin, seq] of Object.entries(record)) {
      if (!Number.isSafeInteger(seq) || seq < 0) continue;
      if (seq > (this.lastSeqByOrigin.get(origin) ?? -1)) {
        this.lastSeqByOrigin.set(origin, seq);
        changed = true;
      }
    }
    if (changed) this.emitState();
  }

  /**
   * Adopt epoch keys learned by another transport. A LAN direct session is
   * long-lived and otherwise keeps the key map it was constructed with: after
   * a revocation/rotation it would silently drop every envelope sealed with
   * the new epoch.
   */
  mergeKeys(entries: KeyEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      const current = this.keys.get(entry.epoch);
      if (current && equalBytes(current, entry.key)) continue;
      this.keys.set(entry.epoch, entry.key.slice());
      if (entry.receivedAtMs !== undefined) this.keyReceivedAt.set(entry.epoch, entry.receivedAtMs);
      changed = true;
    }
    if (changed) this.emitState();
  }

  /**
   * Replace the peer view with the runtime's current one. In particular a
   * revoked member must disappear from already-open direct sessions, which
   * otherwise keep authorising its envelopes from the construction snapshot.
   */
  mergePeers(peers: DevicePeerRecord[]): void {
    let changed = false;
    const next = new Map<string, DevicePeerRecord>();
    for (const peer of peers) {
      if (peer.deviceId.length !== 16 || equalBytes(peer.deviceId, this.identity.deviceId)) continue;
      const id = hexBytes(peer.deviceId);
      // The runtime only passes peers after applying its own tombstone
      // filter, so this is also the explicit evidence that a fresh pairing
      // or a legitimate reactivation may clear an old tombstone.
      if (this.revokedPeers.delete(id)) changed = true;
      next.set(id, clonePeer(peer));
    }
    if (next.size !== this.peers.size) changed = true;
    if (!changed) {
      for (const [id, peer] of next) {
        const current = this.peers.get(id);
        if (
          !current ||
          (current.idPub === undefined && peer.idPub !== undefined) ||
          (current.xPub === undefined && peer.xPub !== undefined) ||
          (peer.name ?? '') !== (current.name ?? '') ||
          peer.online !== current.online
        ) {
          changed = true;
          break;
        }
        if (
          (current.idPub && peer.idPub && !equalBytes(current.idPub, peer.idPub)) ||
          (current.xPub && peer.xPub && !equalBytes(current.xPub, peer.xPub))
        ) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.peers.clear();
    for (const [id, peer] of next) this.peers.set(id, peer);
    this.emitState();
  }

  /** Persist a local removal before/while the runtime drops the peer view. */
  markPeerRevoked(deviceId: Uint8Array): void {
    if (deviceId.length !== 16) return;
    const id = hexBytes(deviceId);
    if (id === hexBytes(this.identity.deviceId)) return;
    const changed = this.revokedPeers.add(id);
    const removed = this.peers.delete(id);
    if (changed || removed) this.emitState();
  }

  /** Envelopes still waiting for an EnvelopeAck or EnvelopeReject. */
  outboxEntries(): PendingOutboxEntry[] {
    return this.outbox.map((entry) => ({ ...entry }));
  }

  /**
   * Drop queued clip/file envelopes that no longer pass the current
   * permission precheck. Returns the removed entries so the caller can settle
   * its history row; a pending send waiter is rejected immediately instead of
   * waiting for the envelope-ack timeout.
   */
  cancelOutboxEntries(allowed: (entry: PendingOutboxEntry) => boolean): PendingOutboxEntry[] {
    const removed: PendingOutboxEntry[] = [];
    for (const entry of this.outbox.slice()) {
      if (entry.contentType === undefined || (entry.kind !== 'clip' && entry.kind !== 'file')) continue;
      if (allowed(entry)) continue;
      if (!this.removeOutbox(entry.msgId)) continue;
      const waiter = this.pendingAcks.get(entry.msgId);
      if (waiter) {
        this.pendingAcks.delete(entry.msgId);
        waiter.reject(new DeviceSessionError('device: send permission changed'));
      }
      removed.push({ ...entry });
    }
    if (removed.length > 0) this.emitState();
    return removed;
  }

  /** Adopt outbox entries persisted by a previous connection. */
  restoreOutbox(entries: PendingOutboxEntry[]): void {
    for (const entry of entries) {
      if (!entry || typeof entry.msgId !== 'string' || typeof entry.payload !== 'string') continue;
      if (this.outbox.some((existing) => existing.msgId === entry.msgId)) continue;
      // Writes counted by the previous connection say nothing about this one.
      this.outbox.push({ ...entry, attempts: 0 });
    }
    this.trimOutbox();
  }

  private removeOutbox(msgIdHex: string): boolean {
    const index = this.outbox.findIndex((entry) => entry.msgId === msgIdHex);
    if (index < 0) return false;
    this.outbox.splice(index, 1);
    this.failedWrites.delete(msgIdHex);
    return true;
  }

  /** Cap the queue; redundant receiver acks are dropped before user content. */
  private trimOutbox(): void {
    while (this.outbox.length > MAX_OUTBOX) {
      const ackIndex = this.outbox.findIndex((entry) => entry.kind === 'clip_ack');
      this.outbox.splice(ackIndex >= 0 ? ackIndex : 0, 1);
    }
  }

  /**
   * Queue an envelope durably, then write it once. A failed write leaves the
   * entry for flushOutbox(); the caller still waits for the EnvelopeAck.
   */
  private sendReliable(
    kind: PendingOutboxEntry['kind'],
    envBytes: Uint8Array,
    msgId: Uint8Array,
    meta?: Pick<PendingOutboxEntry, 'contentType' | 'recipients' | 'eventId'>,
  ): void {
    const entry: PendingOutboxEntry = {
      msgId: hexBytes(msgId),
      payload: encodeBase64(envBytes),
      createdAtMs: this.now(),
      attempts: 0,
      kind,
      ...(meta ?? {}),
    };
    this.outbox.push(entry);
    this.trimOutbox();
    this.emitState();
    this.writeOutboxEntry(entry);
  }

  /** One transport write; reports success instead of throwing. */
  private writeOutboxEntry(entry: PendingOutboxEntry): boolean {
    entry.attempts += 1;
    try {
      this.transport.sendEnvelope(decodeBase64(entry.payload));
      this.failedWrites.delete(entry.msgId);
      return true;
    } catch (err) {
      this.failedWrites.add(entry.msgId);
      this.noteError(err);
      return false;
    }
  }

  /** Re-send entries the hub has not acknowledged; never throws. */
  flushOutbox(): void {
    if (this.closed || !this.running || this.outbox.length === 0) return;
    const now = this.now();
    for (const entry of this.outbox.slice()) {
      if (this.closed || !this.running) return;
      // A fresh entry that was written is left alone; one whose write failed
      // or that has gone unacknowledged for OUTBOX_RETRY_MS is sent again.
      const writtenRecently =
        !this.failedWrites.has(entry.msgId) && entry.attempts > 0 && now - entry.createdAtMs < OUTBOX_RETRY_MS;
      if (writtenRecently) continue;
      this.writeOutboxEntry(entry);
    }
  }

  /** Known members from the latest DevList (self excluded), in DevList order. */
  devices(): DevicePeerRecord[] {
    return [...this.peers.values()].filter((peer) => !this.revokedPeers.has(hexBytes(peer.deviceId))).map(clonePeer);
  }

  private emitState(): void {
    if (!this.onStateChange) return;
    try {
      this.onStateChange(this.stateSnapshot());
    } catch (err) {
      this.noteError(err);
    }
  }

  /** Wait for a hub DevList that confirms the requested epoch. */
  private waitForHubEpoch(epoch: number, timeoutMs = 5000): Promise<void> {
    if (this.hubEpoch >= epoch) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        epoch,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.epochWaiters = this.epochWaiters.filter((item) => item !== waiter);
          reject(new DeviceSessionError('device: waiting for server confirmation timed out'));
        }, timeoutMs),
      };
      this.epochWaiters.push(waiter);
    });
  }

  private resolveEpochWaiters(): void {
    const remaining: typeof this.epochWaiters = [];
    for (const waiter of this.epochWaiters) {
      if (this.hubEpoch >= waiter.epoch) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      } else {
        remaining.push(waiter);
      }
    }
    this.epochWaiters = remaining;
  }

  /**
   * Mark content created while every addressed peer is known to be offline
   * on the hub. This replaces the old cross-device wall-clock comparison for
   * the reconnect-catch-up policy. A direct authenticated session is live by
   * construction, and an unknown/broadcast recipient is never guessed.
   */
  private backlogFor(recipients: Uint8Array[] | undefined): boolean {
    if (this.directPeer || !recipients || recipients.length === 0) return false;
    return recipients.every((recipient) => {
      const peer = this.peers.get(hexBytes(recipient));
      return peer !== undefined && peer.online === false;
    });
  }

  private fileOutboxMeta(
    options: { recipients?: Uint8Array[] },
    msgId: Uint8Array,
  ): Pick<PendingOutboxEntry, 'contentType' | 'recipients' | 'eventId'> {
    return {
      contentType: ContentType.File,
      recipients: (options.recipients ?? (this.directPeer ? [this.hub.deviceId] : [])).map(hexBytes),
      eventId: hexBytes(msgId),
    };
  }

  /** Persist outgoing ciphertext so a restarted sender can resume the same transfer. */
  private async persistOutgoingCiphertext(transferId: Uint8Array, ciphertext: Uint8Array): Promise<void> {
    if (!this.incomingChunkSpool) return;
    await this.incomingChunkSpool.write(transferId, chunkId(ciphertext), ciphertext);
  }

  private reportFileProgress(transferId: Uint8Array, bytesDone: number, size: number): void {
    const callback = this.onFileTransferProgress;
    if (!callback || size <= 0) return;
    const bounded = Math.max(0, Math.min(size, Math.floor(bytesDone)));
    const key = hexBytes(transferId);
    const now = this.now();
    const last = this.persistedProgress.get(key);
    const step = Math.max(1, Math.floor(size / 100));
    const finished = bounded >= size;
    if (!finished && last && now - last.at < 1000 && bounded - last.bytes < step) return;
    this.persistedProgress.set(key, { bytes: bounded, at: now });
    if (finished) this.persistedProgress.delete(key);
    try {
      void Promise.resolve(
        callback({
          transferId: transferId.slice(),
          bytesDone: bounded,
          size,
        }),
      ).catch((err) => this.noteError(err));
    } catch (err) {
      this.noteError(err);
    }
  }

  private remember(set: Set<string>, order: string[], value: string): boolean {
    if (set.has(value)) return false;
    set.add(value);
    order.push(value);
    if (order.length > MAX_SEEN) {
      const oldest = order.shift();
      if (oldest !== undefined) set.delete(oldest);
    }
    return true;
  }

  private rememberMessage(id: Uint8Array): boolean {
    return this.remember(this.seenMessageSet, this.seenMessages, hexBytes(id));
  }

  private rememberEvent(id: Uint8Array): boolean {
    return this.remember(this.seenEventSet, this.seenEvents, hexBytes(id));
  }

  private waitForAck(msgId: Uint8Array, timeoutMs?: number): Promise<void> {
    const key = hexBytes(msgId);
    if (this.closed) {
      return Promise.reject(new DeviceSessionError('device: session is closed'));
    }
    if (!this.running) {
      return Promise.reject(new DeviceSessionError('device: session is stopped'));
    }
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (timer !== undefined) clearTimeout(timer);
        this.pendingAcks.delete(key);
      };
      const waiter: PendingAck = {
        resolve: () => {
          finish();
          resolve();
        },
        reject: (err) => {
          finish();
          reject(err);
        },
      };
      this.pendingAcks.set(key, waiter);
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(
          () => waiter.reject(new DeviceSessionError('device: timeout waiting for EnvelopeAck')),
          timeoutMs,
        );
      }
    });
  }

  /** Send one item-level ItemState action (pin/unpin/delete) to this session's group. */
  async sendItemState(
    state: ItemState,
    options: { timeoutMs?: number; recipients?: Uint8Array[]; groupId?: Uint8Array } = {},
  ): Promise<void> {
    this.ensureRunning();
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    const header: EnvelopeHeader = {
      groupId,
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: 7 * 24 * 60 * 60 * 1000,
      recipients: options.recipients ?? [],
      bodyType: MessageTypes.ItemState,
    };
    const env = sealEnvelopeCBOR(
      header,
      this.groupKeyForEpoch(groupId, epoch),
      this.identity.ed25519Seed,
      encodeItemState(state),
    );
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.sendReliable('control', encodeEnvelope(env), msgId);
    await ack;
  }

  /** Publish a text ClipPut and wait for the hub's EnvelopeAck. */
  async sendText(text: string, options: DeviceSendTextOptions = {}): Promise<SendClipResult> {
    const textBytes = new TextEncoder().encode(text);
    const preview = options.preview ?? (text.length > 0 ? [...text].slice(0, 200).join('') : undefined);
    return this.sendClip(ClipKind.Text, textBytes, { ...options, preview, mime: 'text/plain' });
  }

  /**
   * Send an arbitrary inline ClipPut. Callers must only use kinds the receiver
   * announced acceptance for; the current Android app accepts Text/HTML/RTF/PNG
   * and returns ClipAck Skipped for anything it cannot apply.
   */
  async sendClip(kind: number, payload: Uint8Array, options: DeviceSendClipOptions = {}): Promise<SendClipResult> {
    this.ensureRunning();
    const now = this.now();
    const seq = options.seq === undefined ? this.nextSeq : options.seq;
    if (!Number.isSafeInteger(seq) || seq < 0) {
      throw new DeviceSessionError('device: seq must be a non-negative safe integer');
    }
    const eventId = options.eventId ? options.eventId.slice() : uuidV7(now, this.random(10));
    if (eventId.length !== 16) throw new DeviceSessionError('device: event_id must be 16 bytes');
    const msgId = uuidV7(now, this.random(10));
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    if (groupId.length !== 16) throw new DeviceSessionError('device: group_id must be 16 bytes');
    const cid = contentId(kind, payload);
    const originId = options.originId ? options.originId.slice() : eventId.slice();
    const clip: ClipPut = {
      eventId,
      origin: this.identity.deviceId.slice(),
      originId,
      seq,
      createdAtMs: now,
      contentId: cid,
      kind,
      payload: { inline: payload.slice(), len: payload.length },
      sensitive: options.sensitive ?? false,
      preview: options.preview,
      mime: options.mime,
      pinned: options.pinned ?? false,
      ttlMs: options.ttlMs ?? 0,
      ts: now,
      schema: 1,
    };
    const body = encodeClipPut(clip);
    const epoch = this.groupEpoch(groupId);
    const header: EnvelopeHeader = {
      groupId,
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: options.envelopeTtlMs ?? 0,
      recipients: options.recipients ?? [],
      bodyType: MessageTypes.ClipPut,
      backlog: this.backlogFor(options.recipients),
    };
    const env = sealEnvelopeCBOR(header, this.groupKeyForEpoch(groupId, epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.sendReliable('clip', encodeEnvelope(env), msgId, {
      contentType: contentTypeForClip(kind, payload),
      recipients: (options.recipients ?? (this.directPeer ? [this.hub.deviceId] : [])).map(hexBytes),
      eventId: hexBytes(eventId),
    });
    if (equalBytes(groupId, this.hub.groupId)) {
      this.nextSeq = Math.max(this.nextSeq + 1, seq + 1);
      this.emitState();
    }
    try {
      options.onQueued?.({ msgId: msgId.slice(), eventId: eventId.slice(), seq });
    } catch (err) {
      this.noteError(err);
    }
    await ack;
    return { msgId, eventId, originId, seq, epoch, contentId: cid };
  }

  /** Alias with the protocol's name; the mobile UI calls it sendText. */
  async sendClipPut(text: string, options: DeviceSendTextOptions = {}): Promise<SendClipResult> {
    return this.sendText(text, options);
  }

  /**
   * File drop: FastCDC -> seal chunks -> FileOffer. In hub mode chunks are
   * uploaded before the offer for the NAS CAS; in directPeer mode the offer
   * carries the manifest and chunks are streamed only after FileAccept. The
   * receive pump routes FileAccept/FileDone/Cancel back to the pending transfer.
   */
  async sendFile(data: Uint8Array, name: string, options: DeviceSendFileOptions = {}): Promise<SendFileResult> {
    this.ensureRunning();
    if (typeof this.transport.sendChunkFrame !== 'function') {
      throw new DeviceSessionError('device: transport cannot upload chunks');
    }
    if (this.directPeer) {
      const peer = this.peers.get(hexBytes(this.hub.deviceId));
      if (peer && (Number(peer.capabilities) & DeviceCapabilities.FileDrop) === 0) {
        throw new DeviceSessionError('device: direct peer does not advertise FILE_DROP');
      }
    }
    const now = options.fileCreatedAtMs ?? this.now();
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    const groupKey = this.groupKeyForEpoch(groupId, epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError('device: random source returned too few bytes');
    const contentIdValue = options.contentId ? options.contentId.slice() : blobId(data);
    if (contentIdValue.length !== 32) throw new DeviceSessionError('device: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new DeviceSessionError('device: file_key must be 32 bytes');
    const parts = fastCdcSplit(data);
    const refs: ChunkRef[] = [];
    const frames: Uint8Array[] = [];
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const sealed = sealChunk(fileKey, contentIdValue, i, offset, part);
      frames.push(
        encodeChunkFrame({
          transferId,
          index: i,
          offset,
          chunkLen: sealed.ciphertext.length,
          chunk: sealed.ciphertext,
        }),
      );
      refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
      offset += part.length;
    }
    const lazy = this.directPeer || (options.uploadPolicy ?? this.defaultUploadPolicy) === 'lazy';
    const manifest = {
      version: 1,
      name,
      size: data.length,
      chunker: CHUNKER_FASTCDC,
      epoch,
      chunks: refs,
      mime: options.mime,
      createdAtMs: now,
      compress: COMPRESS_NONE,
    };
    const manifestBytes = encodeManifest(manifest);
    const manifestDigest = computeManifestId(manifest);
    const offer: FileOffer = {
      transferId,
      name,
      size: data.length,
      mime: options.mime,
      manifestDigest,
      chunkCount: refs.length,
      chunks: refs,
      manifest: manifestBytes,
      compress: COMPRESS_NONE,
      mode: 0,
      keepSeed: false,
      ttlMs: 0,
      originId: options.originId ? options.originId.slice() : this.random(16),
      contentId: contentIdValue,
      fileKey,
    };
    const offerBody = encodeFileOffer(offer);
    await options.onFilePlanned?.({
      offer,
      chunks: refs,
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      targets: options.recipients?.length ? options.recipients.map((id) => id.slice()) : [this.hub.deviceId.slice()],
      route: this.directPeer ? 'lan' : 'hub',
      uploadPolicy: lazy ? 'lazy' : 'eager',
    });
    this.ensureRunning();
    if (this.incomingChunkSpool) {
      for (let i = 0; i < frames.length; i++) {
        const frame = decodeChunkFrame(frames[i]);
        await this.incomingChunkSpool.write(transferId, refs[i].chunkId, frame.chunk);
      }
    }
    // Plan/ledger first, then any network IO: an eager upload must not send
    // bytes for a transfer that has no durable item/transfer/target row yet.
    if (!lazy) {
      for (let i = 0; i < frames.length; i++) {
        const pending = this.transport.sendChunkFrame(frames[i]);
        if (pending) await withAbort(pending, options.signal);
        options.onProgress?.(i + 1, frames.length);
        options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
        this.reportFileProgress(transferId, refs[i].offset + refs[i].len, data.length);
      }
    }
    const msgId = uuidV7(now, this.random(10));
    const header: EnvelopeHeader = {
      groupId: groupId.slice(),
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: options.envelopeTtlMs ?? 0,
      recipients: options.recipients ?? [],
      bodyType: MessageTypes.FileOffer,
      threadId: transferId.slice(),
      backlog: this.backlogFor(options.recipients),
    };
    const env = sealEnvelopeCBOR(header, groupKey, this.identity.ed25519Seed, offerBody);
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    // Keep the promise observed even if the ack path fails first.
    outcome.catch(() => undefined);
    let accepted: Promise<FileAccept> | undefined;
    let resolveAccept: ((accept: FileAccept) => void) | undefined;
    let rejectAccept: ((err: Error) => void) | undefined;
    if (lazy) {
      accepted = new Promise<FileAccept>((resolve, reject) => {
        resolveAccept = resolve;
        rejectAccept = reject;
      });
      accepted.catch(() => undefined);
    }
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      resolve: resolveOutcome,
      reject: rejectOutcome,
      resolveAccept,
      rejectAccept,
      peer: this.directPeer ? this.hub.deviceId.slice() : undefined,
      owner: this,
    });
    const ensureNotAborted = (): void => {
      if (options.signal?.aborted) throw new DeviceSessionError('device: file transfer cancelled');
    };
    let transferFinished = false;
    let transferFailureReason: string | undefined;
    try {
      const directTimeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
      const acceptTimeoutMs =
        options.directAcceptTimeoutMs && options.directAcceptTimeoutMs > 0
          ? options.directAcceptTimeoutMs
          : Math.min(DIRECT_ACCEPT_TIMEOUT_MS, directTimeoutMs);
      const stallTimeoutMs =
        options.directStallTimeoutMs && options.directStallTimeoutMs > 0
          ? options.directStallTimeoutMs
          : Math.min(DIRECT_STALL_TIMEOUT_MS, directTimeoutMs);
      // A direct peer must acknowledge the offer promptly. Waiting for the
      // whole multi-minute send timeout here leaves a stale LAN session at
      // "sending" without ever scheduling the target's retry.
      const ack = this.waitForAck(msgId, this.directPeer ? acceptTimeoutMs : options.timeoutMs);
      this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
      await ack;
      let done: FileDone;
      if (this.directPeer) {
        let accept = await withTimeout(accepted!, acceptTimeoutMs, 'FileAccept');
        if (!accept.accept)
          throw new DeviceSessionError(`device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`);
        const retries = Math.max(0, Math.min(5, options.directRetries ?? 2));
        let completed: FileDone | undefined;
        for (let attempt = 0; attempt <= retries; attempt++) {
          ensureNotAborted();
          const have = new Set(accept.have.map((id) => hexBytes(id)));
          let sentThisRound = 0;
          for (let i = 0; i < frames.length; i++) {
            ensureNotAborted();
            // FileAccept.have is the receiver's persisted prefix. Resume by
            // sending only missing chunk ids; a plain retry used to resend all.
            if (have.has(hexBytes(refs[i].chunkId))) continue;
            const pending = this.transport.sendChunkFrame!(frames[i]);
            sentThisRound += 1;
            if (pending) await withTimeout(withAbort(pending, options.signal), stallTimeoutMs, 'chunk send');
            options.onProgress?.(have.size + sentThisRound, frames.length);
            options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
            this.reportFileProgress(transferId, refs[i].offset + refs[i].len, data.length);
          }
          try {
            completed = await withTimeout(outcome, stallTimeoutMs, 'FileDone');
            break;
          } catch (err) {
            // A remote decline/cancel is terminal; never re-offer the file
            // just because the receiver deliberately ended the transfer.
            if (err instanceof DeviceSessionError && err.terminal) throw err;
            if (attempt >= retries) throw err;
            // Ask the receiver for a fresh FileAccept.have. The receiver
            // keeps already-open chunks for the same transfer_id and manifest.
            let resolveRetry!: (value: FileAccept) => void;
            let rejectRetry!: (reason: Error) => void;
            const retryAccept = new Promise<FileAccept>((resolve, reject) => {
              resolveRetry = resolve;
              rejectRetry = reject;
            });
            retryAccept.catch(() => undefined);
            const pending = this.pendingFiles.get(transferKey);
            if (!pending) throw err;
            pending.resolveAccept = resolveRetry;
            pending.rejectAccept = rejectRetry;
            this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
            accept = await withTimeout(retryAccept, acceptTimeoutMs, 'FileAccept');
            if (!accept.accept)
              throw new DeviceSessionError(
                `device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`,
              );
          }
        }
        if (!completed) throw new DeviceSessionError('device: direct file send ended without FileDone');
        done = completed;
      } else {
        if (lazy) {
          const accept = await withTimeout(accepted!, options.timeoutMs, 'FileAccept');
          if (!accept.accept)
            throw new DeviceSessionError(`device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`);
          // FileAccept.have applies to the lazy hub route too: never upload
          // chunks the receiver already holds on a LAN attempt that fell back
          // to hub (same rule as the desktop hub-union upload).
          const acceptedHave = new Set((accept.have ?? []).map((id) => hexBytes(id)));
          for (let i = 0; i < frames.length; i++) {
            options.onProgress?.(i + 1, frames.length);
            options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
            this.reportFileProgress(transferId, refs[i].offset + refs[i].len, data.length);
            if (acceptedHave.has(hexBytes(refs[i].chunkId))) continue;
            const pending = this.transport.sendChunkFrame!(frames[i]);
            if (pending) await withAbort(pending, options.signal);
          }
        }
        done = await withTimeout(outcome, options.timeoutMs, 'FileDone');
      }
      if (!done.ok)
        throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
      transferFinished = true;
      return {
        msgId,
        transferId: transferId.slice(),
        name,
        size: data.length,
        chunkCount: refs.length,
        manifestDigest,
        blobId: done.blobId.slice(),
        epoch,
      };
    } catch (err) {
      transferFailureReason = err instanceof Error ? err.message : String(err);
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError('device: file transfer cancelled');
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      fileKey.fill(0);
      for (const ref of refs) ref.cid.fill(0);
      await options.onFileFinished?.({
        transferId: transferId.slice(),
        ok: transferFinished,
        ...(transferFinished || !transferFailureReason ? {} : { reason: transferFailureReason }),
      });
    }
  }

  /**
   * Resume an already-planned outgoing transfer from durable ledger/spool
   * state. It re-sends the same transfer_id and FileOffer, uploads only chunks
   * the receiver's FileAccept.Have does not contain, and never re-chunks or
   * re-encrypts plaintext. A rotated group epoch is a terminal error.
   */
  async resumeFileOffer(
    offer: FileOffer,
    manifestBytes: Uint8Array,
    options: ResumeFileTransferOptions,
  ): Promise<SendFileResult> {
    this.ensureRunning();
    if (typeof this.transport.sendChunkFrame !== 'function') {
      throw new DeviceSessionError('device: transport cannot upload chunks');
    }
    const manifest = decodeManifest(manifestBytes);
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    if (manifest.epoch !== epoch) {
      throw new DeviceSessionError('device: file transfer epoch is stale', {
        terminal: true,
      });
    }
    if (!offer.fileKey || offer.fileKey.length !== 32) {
      throw new DeviceSessionError('device: resume requires the protected file_key');
    }
    const transferId = offer.transferId.slice();
    if (transferId.length !== 16) {
      throw new DeviceSessionError('device: invalid resume FileOffer');
    }
    const transferKey = hexBytes(transferId);
    const groupKey = this.groupKeyForEpoch(groupId, epoch);
    const now = this.now();
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    outcome.catch(() => undefined);
    let resolveAccept!: (accept: FileAccept) => void;
    let rejectAccept!: (err: Error) => void;
    const accepted = new Promise<FileAccept>((resolve, reject) => {
      resolveAccept = resolve;
      rejectAccept = reject;
    });
    accepted.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      resolve: resolveOutcome,
      reject: rejectOutcome,
      resolveAccept,
      rejectAccept,
      owner: this,
    });
    try {
      const offerBody = encodeFileOffer(offer);
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        groupId: groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
        backlog: this.backlogFor(options.recipients),
      };
      const env = sealEnvelopeCBOR(header, groupKey, this.identity.ed25519Seed, offerBody);
      const resumeTimeoutMs = options.timeoutMs ?? 30_000;
      const acceptTimeoutMs = this.directPeer ? Math.min(DIRECT_ACCEPT_TIMEOUT_MS, resumeTimeoutMs) : resumeTimeoutMs;
      const ackTimeoutMs = this.directPeer ? acceptTimeoutMs : options.timeoutMs;
      const ack = this.waitForAck(msgId, ackTimeoutMs);
      this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
      await withAbort(ack, options.signal);
      let accept = await withTimeout(accepted, acceptTimeoutMs, 'FileAccept');
      if (!accept.accept) {
        throw new DeviceSessionError(`device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`);
      }
      if (accept.needManifest) {
        let resolveRetry!: (value: FileAccept) => void;
        let rejectRetry!: (reason: Error) => void;
        const retryAccept = new Promise<FileAccept>((resolve, reject) => {
          resolveRetry = resolve;
          rejectRetry = reject;
        });
        retryAccept.catch(() => undefined);
        const pending = this.pendingFiles.get(transferKey);
        if (!pending) throw new DeviceSessionError('device: resume transfer disappeared');
        pending.resolveAccept = resolveRetry;
        pending.rejectAccept = rejectRetry;
        const followOffer: FileOffer = {
          ...offer,
          chunks: undefined,
          manifest: manifestBytes,
        };
        const followBody = encodeFileOffer(followOffer);
        const followNow = this.now();
        const followId = uuidV7(followNow, this.random(10));
        const followEnv = sealEnvelopeCBOR(
          {
            ...header,
            msgId: followId,
            sentAtMs: followNow,
            ttlMs: 0,
          },
          groupKey,
          this.identity.ed25519Seed,
          followBody,
        );
        const followAck = this.waitForAck(followId, ackTimeoutMs);
        this.sendReliable('file', encodeEnvelope(followEnv), followId, this.fileOutboxMeta(options, followId));
        await withAbort(followAck, options.signal);
        accept = await withTimeout(retryAccept, acceptTimeoutMs, 'FileAccept');
        if (!accept.accept) {
          throw new DeviceSessionError(`device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`);
        }
      }
      const have = new Set(accept.have.map(hexBytes));
      for (let index = 0; index < manifest.chunks.length; index++) {
        const ref = manifest.chunks[index];
        if (have.has(hexBytes(ref.chunkId))) continue;
        const ciphertext = await options.loadChunk(ref.chunkId);
        if (!ciphertext || ciphertext.length !== ref.len + 16) {
          throw new DeviceSessionError('device: file transfer source_missing', {
            terminal: true,
          });
        }
        const frame = encodeChunkFrame({
          transferId,
          index,
          offset: ref.offset,
          chunkLen: ciphertext.length,
          chunk: ciphertext,
        });
        const pending = this.transport.sendChunkFrame(frame);
        if (pending) await withAbort(pending, options.signal);
      }
      const done = await withTimeout(outcome, resumeTimeoutMs, 'FileDone');
      if (!done.ok) {
        throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
      }
      return {
        msgId,
        transferId: transferId.slice(),
        name: offer.name,
        size: manifest.size,
        chunkCount: manifest.chunks.length,
        manifestDigest: offer.manifestDigest.slice(),
        blobId: done.blobId.slice(),
        epoch,
      };
    } finally {
      this.pendingFiles.delete(transferKey);
    }
  }

  /**
   * Eager hub-mode file drop that consumes a byte stream without retaining the
   * file or the sealed chunk frames in memory. Direct-peer and lazy uploads
   * need a second pass over the source, so callers should keep using sendFile
   * for those paths.
   */
  async sendFileStream(
    source: AsyncIterable<Uint8Array>,
    size: number,
    name: string,
    options: DeviceSendFileOptions = {},
  ): Promise<SendFileResult> {
    this.ensureRunning();
    if (typeof this.transport.sendChunkFrame !== 'function') {
      throw new DeviceSessionError('device: transport cannot upload chunks');
    }
    if (this.directPeer || (options.uploadPolicy ?? this.defaultUploadPolicy) === 'lazy') {
      throw new DeviceSessionError('device: streaming file send requires an eager hub upload');
    }
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new DeviceSessionError('device: invalid file size');
    }
    const now = this.now();
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    const groupKey = this.groupKeyForEpoch(groupId, epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError('device: random source returned too few bytes');
    if (!options.contentId) throw new DeviceSessionError('device: file send requires content_id');
    const contentIdValue = options.contentId.slice();
    if (contentIdValue.length !== 32) throw new DeviceSessionError('device: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new DeviceSessionError('device: file_key must be 32 bytes');
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    outcome.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      resolve: resolveOutcome,
      reject: rejectOutcome,
      owner: this,
    });
    const refs: ChunkRef[] = [];
    let offset = 0;
    let index = 0;
    let transferFinished = false;
    let transferFailureReason: string | undefined;
    try {
      const chunker = new StreamingFastCdc();
      let lastYieldAt = Date.now();
      const upload = async (part: Uint8Array): Promise<void> => {
        if (options.signal?.aborted) throw new DeviceSessionError('device: file transfer cancelled');
        const sealed = sealChunk(fileKey, contentIdValue, index, offset, part);
        await this.persistOutgoingCiphertext(transferId, sealed.ciphertext);
        const pending = this.transport.sendChunkFrame!(
          encodeChunkFrame({
            transferId,
            index,
            offset,
            chunkLen: sealed.ciphertext.length,
            chunk: sealed.ciphertext,
          }),
        );
        refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
        offset += part.length;
        index += 1;
        if (pending) await withAbort(pending, options.signal);
        options.onBytesProgress?.(offset, size);
        this.reportFileProgress(transferId, offset, size);
        if (Date.now() - lastYieldAt >= 8) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          lastYieldAt = Date.now();
        }
      };
      for await (const piece of source) {
        if (!(piece instanceof Uint8Array)) {
          throw new DeviceSessionError('device: file stream yielded a non-byte chunk');
        }
        if (piece.length === 0) continue;
        for (const part of chunker.push(piece)) await upload(part);
      }
      for (const part of chunker.finish()) await upload(part);
      if (offset !== size) {
        throw new DeviceSessionError(`device: file stream yielded ${offset} bytes, declared size is ${size}`);
      }
      if (options.signal?.aborted) throw new DeviceSessionError('device: file transfer cancelled');

      const manifest = {
        version: 1,
        name,
        size,
        chunker: CHUNKER_FASTCDC,
        epoch,
        chunks: refs,
        mime: options.mime,
        createdAtMs: now,
        compress: COMPRESS_NONE,
      };
      const manifestBytes = encodeManifest(manifest);
      const manifestDigest = computeManifestId(manifest);
      const offer: FileOffer = {
        transferId,
        name,
        size,
        mime: options.mime,
        manifestDigest,
        chunkCount: refs.length,
        chunks: refs,
        manifest: manifestBytes,
        compress: COMPRESS_NONE,
        mode: 0,
        keepSeed: false,
        ttlMs: 0,
        originId: options.originId ? options.originId.slice() : this.random(16),
        contentId: contentIdValue,
        fileKey,
      };
      const offerBody = encodeFileOffer(offer);
      await options.onFilePlanned?.({
        offer,
        chunks: refs,
        transferId: transferId.slice(),
        groupId: groupId.slice(),
        targets: options.recipients?.length ? options.recipients.map((id) => id.slice()) : [this.hub.deviceId.slice()],
        route: 'hub',
        uploadPolicy: 'eager',
      });
      this.ensureRunning();
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        groupId: groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: options.envelopeTtlMs ?? 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
        backlog: this.backlogFor(options.recipients),
      };
      const env = sealEnvelopeCBOR(header, groupKey, this.identity.ed25519Seed, offerBody);
      const ack = this.waitForAck(msgId, options.timeoutMs);
      this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
      await withAbort(ack, options.signal);
      const done = await withAbort(withTimeout(outcome, options.timeoutMs, 'FileDone'), options.signal);
      if (!done.ok)
        throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
      transferFinished = true;
      options.onProgress?.(refs.length, refs.length);
      return {
        msgId,
        transferId: transferId.slice(),
        name,
        size,
        chunkCount: refs.length,
        manifestDigest,
        blobId: done.blobId.slice(),
        epoch,
      };
    } catch (err) {
      transferFailureReason = err instanceof Error ? err.message : String(err);
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError('device: file transfer cancelled');
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      fileKey.fill(0);
      for (const ref of refs) ref.cid.fill(0);
      await options.onFileFinished?.({
        transferId: transferId.slice(),
        ok: transferFinished,
        ...(transferFinished || !transferFailureReason ? {} : { reason: transferFailureReason }),
      });
    }
  }

  /**
   * Eager hub-mode file drop whose chunk scanning and sealing were already
   * done by a native helper. Only sealed CBOR ChunkFrame bodies cross from the
   * helper; the session still sends the offer, waits for FileDone, supports
   * cancellation and reports backpressure just like sendFileStream.
   */
  async sendPreparedFile(
    open: (context: PreparedFileContext) => Promise<PreparedFileChunks>,
    name: string,
    options: DeviceSendFileOptions = {},
  ): Promise<SendFileResult> {
    this.ensureRunning();
    if (typeof this.transport.sendChunkFrame !== 'function') {
      throw new DeviceSessionError('device: transport cannot upload chunks');
    }
    if ((options.uploadPolicy ?? this.defaultUploadPolicy) === 'lazy') {
      throw new DeviceSessionError('device: prepared file send requires an eager hub upload');
    }
    if (this.directPeer) {
      return this.sendPreparedFileDirect(open, name, options);
    }
    const now = options.fileCreatedAtMs ?? this.now();
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    const groupKey = this.groupKeyForEpoch(groupId, epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError('device: random source returned too few bytes');
    if (!options.contentId) throw new DeviceSessionError('device: file send requires content_id');
    const contentIdValue = options.contentId.slice();
    if (contentIdValue.length !== 32) throw new DeviceSessionError('device: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new DeviceSessionError('device: file_key must be 32 bytes');
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    outcome.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      resolve: resolveOutcome,
      reject: rejectOutcome,
      owner: this,
    });
    let prepared: PreparedFileChunks | undefined;
    let uploadedBytes = 0;
    let chunkCount = 0;
    let lastYieldAt = Date.now();
    let transferFinished = false;
    let transferFailureReason: string | undefined;
    try {
      prepared = await open({
        transferId: transferId.slice(),
        epoch,
        groupKey,
        fileKey,
        contentId: contentIdValue,
        nowMs: now,
      });
      const declaredSize = prepared.size;
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
        throw new DeviceSessionError('device: invalid prepared file size');
      }
      let uploadedDirectly = false;
      if (prepared.uploadDirect && !(options.uploadResumeBytes ?? 0)) {
        const direct = await prepared.uploadDirect(this.transport, {
          transferId: transferId.slice(),
          epoch,
          groupKey,
          nowMs: now,
          signal: options.signal,
          onBytesProgress: options.onBytesProgress,
        });
        if (direct) {
          if (
            !Number.isSafeInteger(direct.chunkCount) ||
            direct.chunkCount < 0 ||
            !Number.isSafeInteger(direct.uploadedBytes) ||
            direct.uploadedBytes < 0
          ) {
            throw new DeviceSessionError('device: prepared file returned invalid upload counts');
          }
          uploadedBytes = direct.uploadedBytes;
          chunkCount = direct.chunkCount;
          uploadedDirectly = true;
        }
      }
      if (!uploadedDirectly) {
        const resumeBytes = Math.max(0, Math.min(options.uploadResumeBytes ?? 0, declaredSize));
        if (resumeBytes > 0) {
          options.onBytesProgress?.(resumeBytes, declaredSize);
          this.reportFileProgress(transferId, resumeBytes, declaredSize);
        }
        let scannedBytes = 0;
        for (;;) {
          if (options.signal?.aborted) throw new DeviceSessionError('device: file transfer cancelled');
          const next = await prepared.nextFrame();
          if (!next) break;
          if (!(next.frame instanceof Uint8Array) || next.frame.length === 0 || next.plainLen <= 0) {
            throw new DeviceSessionError('device: prepared file yielded an invalid chunk');
          }
          await this.persistOutgoingCiphertext(transferId, decodeChunkFrame(next.frame).chunk);
          scannedBytes += next.plainLen;
          if (scannedBytes <= resumeBytes) {
            chunkCount += 1;
            uploadedBytes += next.plainLen;
            continue;
          }
          const pending = this.transport.sendChunkFrame!(next.frame);
          if (pending) await withAbort(pending, options.signal);
          chunkCount += 1;
          uploadedBytes += next.plainLen;
          options.onBytesProgress?.(uploadedBytes, declaredSize);
          this.reportFileProgress(transferId, uploadedBytes, declaredSize);
          if (Date.now() - lastYieldAt >= 8) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            lastYieldAt = Date.now();
          }
        }
      }
      if (uploadedBytes !== declaredSize) {
        throw new DeviceSessionError(
          `device: prepared file yielded ${uploadedBytes} bytes, declared size is ${declaredSize}`,
        );
      }
      if (uploadedDirectly) {
        options.onBytesProgress?.(uploadedBytes, declaredSize);
        this.reportFileProgress(transferId, uploadedBytes, declaredSize);
      }
      if (options.signal?.aborted) throw new DeviceSessionError('device: file transfer cancelled');
      const finished = await prepared.finish({ name, mime: options.mime, epoch, createdAtMs: now });
      if (finished.size !== declaredSize || finished.chunkCount !== chunkCount) {
        throw new DeviceSessionError('device: prepared file manifest does not match its chunks');
      }
      const manifestDigest = manifestId(finished.manifest);
      const offer: FileOffer = {
        transferId,
        name,
        size: declaredSize,
        mime: options.mime,
        manifestDigest,
        chunkCount,
        manifest: finished.manifest,
        compress: COMPRESS_NONE,
        mode: 0,
        keepSeed: false,
        ttlMs: 0,
        originId: options.originId ? options.originId.slice() : this.random(16),
        contentId: contentIdValue,
        fileKey,
      };
      const offerBody = encodeFileOffer(offer);
      await options.onFilePlanned?.({
        offer,
        chunks: decodeManifest(finished.manifest).chunks,
        transferId: transferId.slice(),
        groupId: groupId.slice(),
        targets: options.recipients?.length ? options.recipients.map((id) => id.slice()) : [this.hub.deviceId.slice()],
        route: 'hub',
        uploadPolicy: 'eager',
      });
      this.ensureRunning();
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        groupId: groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: options.envelopeTtlMs ?? 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
        backlog: this.backlogFor(options.recipients),
      };
      const env = sealEnvelopeCBOR(header, groupKey, this.identity.ed25519Seed, offerBody);
      const ack = this.waitForAck(msgId, options.timeoutMs);
      this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
      await withAbort(ack, options.signal);
      const done = await withAbort(withTimeout(outcome, options.timeoutMs, 'FileDone'), options.signal);
      if (!done.ok)
        throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
      transferFinished = true;
      options.onProgress?.(chunkCount, chunkCount);
      return {
        msgId,
        transferId: transferId.slice(),
        name,
        size: declaredSize,
        chunkCount,
        manifestDigest,
        blobId: done.blobId.slice(),
        epoch,
      };
    } catch (err) {
      transferFailureReason = err instanceof Error ? err.message : String(err);
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError('device: file transfer cancelled');
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      if (prepared) {
        try {
          await prepared.close();
        } catch {
          /* best effort cleanup */
        }
      }
      await options.onFileFinished?.({
        transferId: transferId.slice(),
        ok: transferFinished,
        ...(transferFinished || !transferFailureReason ? {} : { reason: transferFailureReason }),
      });
    }
  }

  /**
   * Direct-peer prepared file send. A direct receiver requires an accepted
   * FileOffer before it accepts chunks, so the first native preparation pass
   * produces only the manifest; after FileAccept the prepared source uploads
   * its sealed chunks natively. This keeps FastCDC and chunk sealing off the
   * Hermes thread for large LAN files.
   */
  async sendPreparedFileDirect(
    open: (context: PreparedFileContext) => Promise<PreparedFileChunks>,
    name: string,
    options: DeviceSendFileOptions = {},
  ): Promise<SendFileResult> {
    this.ensureRunning();
    if (typeof this.transport.sendChunkFrame !== 'function') {
      throw new DeviceSessionError('device: transport cannot upload chunks');
    }
    if (!this.directPeer) {
      throw new DeviceSessionError('device: prepared direct file send requires a direct peer');
    }
    const peer = this.peers.get(hexBytes(this.hub.deviceId));
    if (peer && (Number(peer.capabilities) & DeviceCapabilities.FileDrop) === 0) {
      throw new DeviceSessionError('device: direct peer does not advertise FILE_DROP');
    }
    // Retries reuse the same transfer id; the manifest timestamp must stay
    // fixed too or its digest changes and the receiver rejects the resumed
    // offer as different immutable metadata.
    const now = options.fileCreatedAtMs ?? this.now();
    const groupId = options.groupId ? options.groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(groupId);
    const groupKey = this.groupKeyForEpoch(groupId, epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) {
      throw new DeviceSessionError('device: random source returned too few bytes');
    }
    if (!options.contentId) throw new DeviceSessionError('device: file send requires content_id');
    const contentIdValue = options.contentId.slice();
    if (contentIdValue.length !== 32) throw new DeviceSessionError('device: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new DeviceSessionError('device: file_key must be 32 bytes');
    const transferKey = hexBytes(transferId);
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    const outcome = new Promise<FileDone>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    outcome.catch(() => undefined);
    let resolveAccept!: (accept: FileAccept) => void;
    let rejectAccept!: (err: Error) => void;
    const accepted = new Promise<FileAccept>((resolve, reject) => {
      resolveAccept = resolve;
      rejectAccept = reject;
    });
    accepted.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(),
      groupId: groupId.slice(),
      resolve: resolveOutcome,
      reject: rejectOutcome,
      resolveAccept,
      rejectAccept,
      peer: this.hub.deviceId.slice(),
      owner: this,
    });
    let remoteCancelError: Error | undefined;
    const uploadAbort = new AbortController();
    const forwardAbort = () => uploadAbort.abort();
    if (options.signal?.aborted) uploadAbort.abort();
    else options.signal?.addEventListener('abort', forwardAbort, { once: true });
    this.pendingFiles.get(transferKey)!.onRemoteCancel = (error) => {
      remoteCancelError = error;
      uploadAbort.abort();
    };
    this.pendingFiles.get(transferKey)!.onStop = () => uploadAbort.abort();
    let prepared: PreparedFileChunks | undefined;
    let transferFinished = false;
    let transferFailureReason: string | undefined;
    try {
      prepared = await open({
        transferId: transferId.slice(),
        epoch,
        groupKey,
        fileKey,
        contentId: contentIdValue,
        nowMs: now,
      });
      const declaredSize = prepared.size;
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
        throw new DeviceSessionError('device: invalid prepared file size');
      }
      if (!prepared.prepareManifest) {
        throw new DeviceSessionError('device: direct prepared file source cannot build a manifest');
      }
      const finished = await prepared.prepareManifest({
        name,
        mime: options.mime,
        epoch,
        createdAtMs: now,
      });
      const manifest = decodeManifest(finished.manifest);
      if (
        finished.size !== declaredSize ||
        manifest.size !== declaredSize ||
        finished.chunkCount !== manifest.chunks.length
      ) {
        throw new DeviceSessionError('device: prepared file manifest does not match its file');
      }
      const manifestDigest = manifestId(finished.manifest);
      const offer: FileOffer = {
        transferId,
        name,
        size: declaredSize,
        mime: options.mime,
        manifestDigest,
        chunkCount: finished.chunkCount,
        manifest: finished.manifest,
        compress: COMPRESS_NONE,
        mode: 0,
        keepSeed: false,
        ttlMs: 0,
        originId: options.originId ? options.originId.slice() : this.random(16),
        contentId: contentIdValue,
        fileKey,
      };
      const offerBody = encodeFileOffer(offer);
      await options.onFilePlanned?.({
        offer,
        chunks: decodeManifest(finished.manifest).chunks,
        transferId: transferId.slice(),
        groupId: groupId.slice(),
        targets: options.recipients?.length ? options.recipients.map((id) => id.slice()) : [this.hub.deviceId.slice()],
        route: 'lan',
        uploadPolicy: 'lazy',
      });
      this.ensureRunning();
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        groupId: groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: options.envelopeTtlMs ?? 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
        backlog: this.backlogFor(options.recipients),
      };
      const env = sealEnvelopeCBOR(header, groupKey, this.identity.ed25519Seed, offerBody);
      const directTimeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
      const acceptTimeoutMs =
        options.directAcceptTimeoutMs && options.directAcceptTimeoutMs > 0
          ? options.directAcceptTimeoutMs
          : Math.min(DIRECT_ACCEPT_TIMEOUT_MS, directTimeoutMs);
      const stallTimeoutMs =
        options.directStallTimeoutMs && options.directStallTimeoutMs > 0
          ? options.directStallTimeoutMs
          : Math.min(DIRECT_STALL_TIMEOUT_MS, directTimeoutMs);
      // FileAccept is the direct sender's real deadline. Do not let a lost
      // transport-level EnvelopeAck swallow the whole file timeout.
      const ack = this.waitForAck(msgId, acceptTimeoutMs);
      this.sendReliable('file', encodeEnvelope(env), msgId, this.fileOutboxMeta(options, msgId));
      await ack;
      const accept = await withTimeout(accepted, acceptTimeoutMs, 'FileAccept');
      if (!accept.accept) {
        throw new DeviceSessionError(`device: file offer was rejected${accept.reason ? `: ${accept.reason}` : ''}`);
      }
      if (options.signal?.aborted) {
        throw new DeviceSessionError('device: file transfer cancelled');
      }
      const have = new Set(accept.have.map(hexBytes));
      let uploaded: { chunkCount: number; uploadedBytes: number } | null;
      if (have.size === 0) {
        if (!prepared.uploadDirect) {
          throw new DeviceSessionError('device: direct prepared file upload is unavailable');
        }
        uploaded = await prepared.uploadDirect(this.transport, {
          transferId: transferId.slice(),
          epoch,
          groupKey,
          nowMs: now,
          signal: uploadAbort.signal,
          onBytesProgress: options.onBytesProgress,
        });
      } else {
        let chunkCount = 0;
        let uploadedBytes = 0;
        for (let index = 0; ; index++) {
          if (uploadAbort.signal.aborted) {
            throw new DeviceSessionError('device: file transfer cancelled');
          }
          const next = await prepared.nextFrame();
          if (!next) break;
          const ref = manifest.chunks[index];
          if (!ref) throw new DeviceSessionError('device: prepared file yielded too many chunks');
          await this.persistOutgoingCiphertext(transferId, decodeChunkFrame(next.frame).chunk);
          chunkCount += 1;
          uploadedBytes += next.plainLen;
          if (!have.has(hexBytes(ref.chunkId))) {
            const pending = this.transport.sendChunkFrame!(next.frame);
            if (pending) await withTimeout(withAbort(pending, uploadAbort.signal), stallTimeoutMs, 'chunk send');
          }
          options.onBytesProgress?.(uploadedBytes, declaredSize);
          this.reportFileProgress(transferId, uploadedBytes, declaredSize);
        }
        uploaded = { chunkCount, uploadedBytes };
      }
      if (!uploaded) {
        throw new DeviceSessionError('device: direct prepared file upload is unavailable');
      }
      if (uploaded.uploadedBytes !== declaredSize || uploaded.chunkCount !== finished.chunkCount) {
        throw new DeviceSessionError('device: prepared file manifest does not match its chunks');
      }
      await prepared.finish({
        name,
        mime: options.mime,
        epoch,
        createdAtMs: now,
      });
      if (remoteCancelError) throw remoteCancelError;
      if (options.signal?.aborted) {
        throw new DeviceSessionError('device: file transfer cancelled');
      }
      const done = await withTimeout(outcome, stallTimeoutMs, 'FileDone');
      if (!done.ok) {
        throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
      }
      options.onBytesProgress?.(declaredSize, declaredSize);
      this.reportFileProgress(transferId, declaredSize, declaredSize);
      options.onProgress?.(finished.chunkCount, finished.chunkCount);
      transferFinished = true;
      return {
        msgId,
        transferId: transferId.slice(),
        name,
        size: declaredSize,
        chunkCount: finished.chunkCount,
        manifestDigest,
        blobId: done.blobId.slice(),
        epoch,
      };
    } catch (err) {
      // A receiver's FileCancel aborts the in-flight upload so the socket
      // write stops, but the abort error is only a local consequence. Report
      // the peer's structured terminal reason to onFileFinished instead so a
      // declined transfer is persisted as rejected, never as cancelled.
      const failure =
        remoteCancelError ??
        (options.signal?.aborted ? new DeviceSessionError('device: file transfer cancelled') : err);
      transferFailureReason = failure instanceof Error ? failure.message : String(failure);
      if (remoteCancelError) throw remoteCancelError;
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw failure;
      }
      throw err;
    } finally {
      options.signal?.removeEventListener('abort', forwardAbort);
      this.pendingFiles.delete(transferKey);
      if (prepared) {
        try {
          await prepared.close();
        } catch {
          /* best effort cleanup */
        }
      }
      await options.onFileFinished?.({
        transferId: transferId.slice(),
        ok: transferFinished,
        ...(transferFinished || !transferFailureReason ? {} : { reason: transferFailureReason }),
      });
    }
  }

  /**
   * Abort one file transfer, send FileCancel to the peer and drop the local
   * in-flight state. Safe to call for either direction; returns false when the
   * transfer is no longer active.
   */
  cancelFile(transferId: Uint8Array): boolean {
    const key = hexBytes(transferId);
    const pending = this.pendingFiles.get(key);
    if (pending && pending.owner !== this) return pending.owner.cancelFile(transferId);
    if (pending) {
      const peer = pending.peer ?? this.hub.deviceId;
      this.pendingFiles.delete(key);
      const err = new DeviceSessionError('device: file transfer cancelled');
      pending.reject(err);
      pending.rejectAccept?.(err);
      const cancel: FileCancel = { transferId: transferId.slice(), reason: CancelReason.Cancelled };
      void this.sendFileBody(
        peer,
        MessageTypes.FileCancel,
        encodeFileCancel(cancel),
        transferId,
        pending.groupId,
      ).catch((failure) => this.noteError(failure));
      return true;
    }
    const incoming = this.incomingFiles.get(key);
    if (incoming && incoming.owner !== this) return incoming.owner.cancelFile(transferId);
    if (incoming) {
      this.forgetIncoming(key);
      this.pumpIncomingFiles();
      return true;
    }
    return false;
  }

  /**
   * Reject an incoming file on the local user's behalf. The sender receives a
   * FileCancel with the protocol's Rejected reason, distinct from automatic
   * policy/size/unsupported rejections.
   */
  async declineIncomingFile(transferId: Uint8Array): Promise<boolean> {
    const key = hexBytes(transferId);
    const incoming = this.incomingFiles.get(key);
    if (!incoming) return false;
    // The shared state lets the UI find the transfer from any session, but
    // the peer reply must go over the owning connection. Delegating here
    // keeps the PC-style global lookup without sending FileCancel on an
    // unrelated transport.
    if (incoming.owner !== this) return incoming.owner.declineIncomingFile(transferId);
    if (incoming.finalizing) return false;
    await this.failIncoming(incoming, CancelReason.Rejected, 'declined');
    return true;
  }

  /** Publish a notification mirror record (NotifyPut) and await EnvelopeAck. */
  async sendNotification(
    put: NotifyPut,
    options: DeviceSendNotificationOptions = {},
  ): Promise<DeviceNotificationSendResult> {
    this.ensureRunning();
    const body = encodeNotifyPut(put);
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      groupId: this.hub.groupId.slice(),
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: options.envelopeTtlMs ?? 0,
      recipients: options.recipients ?? [],
      bodyType: MessageTypes.NotifyPut,
      threadId: put.id.length === 16 ? put.id.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.sendReliable('notify', encodeEnvelope(env), msgId);
    await ack;
    return { msgId, epoch };
  }

  /** Reply to a notification; the Envelope is addressed only to its origin device. */
  async sendNotificationReply(
    notificationId: Uint8Array,
    text: string,
    originDeviceId: Uint8Array,
    options: { timeoutMs?: number; envelopeTtlMs?: number } = {},
  ): Promise<DeviceNotificationSendResult> {
    this.ensureRunning();
    if (originDeviceId.length !== 16) throw new DeviceSessionError('device: notification origin must be 16 bytes');
    const reply: NotifyReply = { notificationId: notificationId.slice(), text, sentAtMs: this.now() };
    const body = encodeNotifyReply(reply);
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      groupId: this.hub.groupId.slice(),
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: options.envelopeTtlMs ?? 0,
      recipients: [originDeviceId.slice()],
      bodyType: MessageTypes.NotifyReply,
      threadId: notificationId.length === 16 ? notificationId.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.sendReliable('notify', encodeEnvelope(env), msgId);
    await ack;
    return { msgId, epoch };
  }

  private ensureRunning(): void {
    if (this.closed) throw new DeviceSessionError('device: session is closed');
    if (!this.running) throw new DeviceSessionError('device: receive pump is not running; call start() first');
  }

  private handleKeyGrant(payload: Uint8Array): void {
    const grant = decodeKeyGrant(payload);
    if (!equalBytes(grant.groupId, this.hub.groupId) || !equalBytes(grant.grantTo, this.identity.deviceId)) return;
    const entries = openKeyGrant(grant, this.identity.x25519Private);
    const receivedAtMs = this.now();
    for (const entry of entries) {
      this.keys.set(entry.epoch, entry.key.slice());
      this.keyReceivedAt.set(entry.epoch, receivedAtMs);
    }
    this.emitState();
    this.transport.sendControl(
      MessageTypes.KeyAck,
      new Map<number, any>([
        [1, grant.epoch],
        [2, keyGrantID(grant)],
      ]),
    );
  }

  private async handleEnvelope(payload: Uint8Array): Promise<void> {
    const env = decodeEnvelope(payload);
    const now = this.now();
    if (Number(env.ttlMs) > 0 && now > env.sentAtMs + Number(env.ttlMs) + 5 * 60_000) {
      this.noteError(new DeviceSessionError('device: expired envelope'));
      return;
    }
    if (
      env.recipients.length > 0 &&
      !env.recipients.some((recipient) => equalBytes(recipient, this.identity.deviceId))
    ) {
      this.noteError(new DeviceSessionError('device: envelope is not addressed to this device'));
      return;
    }
    let routed = true;
    try {
      await this.routeEnvelope(env);
    } catch (err) {
      routed = false;
      this.noteError(err);
    } finally {
      try {
        this.transport.sendDeliveredAck([env.msgId]);
      } catch (err) {
        this.noteError(err);
      }
      if (this.directPeer) {
        try {
          if (routed) {
            this.transport.sendControl(
              MessageTypes.EnvelopeAck,
              new Map<number, any>([
                [1, env.msgId.slice()],
                [2, this.now()],
              ]),
            );
          } else {
            this.transport.sendControl(
              MessageTypes.EnvelopeReject,
              new Map<number, any>([
                [1, env.msgId.slice()],
                [2, 0x0105],
                [3, 'peer envelope rejected'],
              ]),
            );
          }
        } catch (err) {
          this.noteError(err);
        }
      }
    }
  }

  private async routeEnvelope(env: Envelope): Promise<void> {
    const key = this.groupKeyMap(env.groupId)?.get(env.epoch);
    if (!key) return;
    if (equalBytes(env.sender, this.identity.deviceId)) return;
    const peer = this.peers.get(hexBytes(env.sender));
    if (!peer || !peer.idPub || peer.idPub.length !== 32) return;
    const groupMembers = this.groupMemberSets.get(hexBytes(env.groupId));
    if (groupMembers && !groupMembers.has(hexBytes(env.sender))) return;
    if (this.isGroupMember && !this.isGroupMember(env.groupId, env.sender)) return;
    const opened = openEnvelope(env, key, peer.idPub);
    switch (env.bodyType) {
      case MessageTypes.ClipPut:
        await this.acceptClipPut(env, opened.msgBytes);
        return;
      case MessageTypes.ClipAck: {
        const ack = decodeClipAck(opened.msgBytes);
        if (equalBytes(ack.origin, this.identity.deviceId) && this.onClipAck) {
          await this.onClipAck({
            sender: env.sender.slice(),
            eventId: ack.eventId.slice(),
            seq: ack.seq,
            groupId: env.groupId.slice(),
            result: ack.result,
            reason: ack.reason,
            appliedAtMs: ack.appliedAtMs,
          });
        }
        return;
      }
      case MessageTypes.FileOffer:
        await this.handleFileOffer(env, opened.msgBytes);
        return;
      case MessageTypes.FileAccept:
        this.handleFileAccept(opened.msgBytes);
        return;
      case MessageTypes.FileDone:
        this.handleFileDone(opened.msgBytes, env.sender);
        return;
      case MessageTypes.FileCancel:
        this.handleFileCancel(opened.msgBytes, env.sender);
        return;
      case MessageTypes.ItemState: {
        const state = decodeItemState(opened.msgBytes);
        if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
        // A device can replay another actor's winning record to a newly
        // joined group (§9.4), so the authenticated envelope sender need not
        // be the actor stored in the signed record.
        if (state.actor.length === 0) state.actor = env.sender.slice();
        this.rememberMessage(env.msgId);
        if (this.onItemState)
          await this.onItemState(state, {
            groupId: env.groupId.slice(),
            sender: env.sender.slice(),
          });
        return;
      }
      case MessageTypes.Revoke: {
        // Appendix A.11: only an encrypted envelope can dissolve a local
        // pair. Verify the signed body against both the envelope and this
        // device before handing a removal to the runtime.
        const leave = decodeGroupLeave(opened.msgBytes);
        if (!equalBytes(leave.groupId, env.groupId)) return;
        if (!equalBytes(leave.targetDevice, this.identity.deviceId)) return;
        if (!this.localGroupIds.has(hexBytes(env.groupId))) return;
        if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
        this.rememberMessage(env.msgId);
        await this.onLocalGroupLeave?.(env.groupId.slice());
        return;
      }
      case MessageTypes.NotifyPut:
        await this.handleNotificationPut(env, opened.msgBytes);
        return;
      case MessageTypes.NotifyReply:
        await this.handleNotificationReply(env, opened.msgBytes);
        return;
      case MessageTypes.PeerPolicy: {
        const snapshot = decodePeerPolicy(opened.msgBytes);
        if (this.onPeerPolicy) await this.onPeerPolicy(env.sender, snapshot);
        return;
      }
      case MessageTypes.ClipPin:
      case MessageTypes.ClipDelete:
        throw new DeviceSessionError('device: retired ClipPin/ClipDelete message');
      default:
        return;
    }
  }

  private async acceptClipPut(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    let clip: ClipPut;
    try {
      clip = decodeClipPut(msgBytes);
    } catch (err) {
      // The decoder refuses a ClipPut whose content_id does not match its
      // payload. Answer Rejected so the sender learns instead of timing out.
      if (err instanceof Error && err.message === CONTENT_ID_MISMATCH) {
        const fields = clipIdentityFields(msgBytes);
        if (fields && equalBytes(fields.origin, env.sender)) {
          this.sendClipAck(env, fields, ClipAckResult.Rejected, 'content_id does not match payload');
          return;
        }
      }
      throw err;
    }
    if (!equalBytes(clip.origin, env.sender))
      throw new DeviceSessionError('device: ClipPut origin does not match envelope sender');
    const contentType = contentTypeForClip(clip.kind, clip.payload.inline);
    const outcomeKey = hexBytes(clip.eventId);
    const sendOutcome = (result: number, reason?: string, appliedAtMs = this.now()) => {
      this.clipOutcomes.set(outcomeKey, { result, reason, appliedAtMs });
      if (this.clipOutcomes.size > MAX_SEEN) {
        const oldest = this.clipOutcomes.keys().next().value;
        if (oldest !== undefined) this.clipOutcomes.delete(oldest);
      }
      this.sendClipAck(env, clip, result, reason, appliedAtMs);
    };
    const messageSeen = this.seenMessageSet.has(hexBytes(env.msgId));
    if (messageSeen) {
      const prior = this.clipOutcomes.get(outcomeKey);
      if (prior) {
        this.sendClipAck(env, clip, prior.result, prior.reason, prior.appliedAtMs);
        return;
      }
      // seenMessageIds are merged across DeviceSession instances (hub and
      // direct LAN sessions, and a reconnected session). Another session may
      // therefore know this message without having its in-memory outcome.
      // Do not answer Skipped: that would turn a successful delivery into a
      // terminal "already handled" on the sender. Reconstruct the outcome the
      // same way the normal path would have reported it.
      if (!clip.sensitive) {
        const stale =
          this.autoApplyMaxAgeMs > 0 && clip.createdAtMs > 0 && this.now() - clip.createdAtMs > this.autoApplyMaxAgeMs;
        if (stale) {
          this.sendClipAck(env, clip, ClipAckResult.Stored, 'stale clipboard backlog; stored to history only');
        } else {
          this.sendClipAck(env, clip, ClipAckResult.Applied);
        }
        return;
      }
      // Older builds marked sensitive clips as seen while dropping them.
      // Let the caller store them again instead of acknowledging a loss.
    }
    // Dedupe on exact message/event ids above. A monotonic (origin, seq)
    // high-water mark is NOT a duplicate key: a sender can restart its local
    // sequence counter (fresh install / cleared history DB) while keeping
    // its identity. The Go receiver was fixed to accept that case; dropping
    // the same replay here would silently lose every clip up to the old max.
    // The seq high-water mark is kept only as a diagnostic/merge value.
    if (clip.payload.inline !== undefined && clip.kind !== ClipKind.FileList) {
      const expected = contentId(clip.kind, clip.payload.inline);
      if (!equalBytes(expected, clip.contentId)) {
        sendOutcome(ClipAckResult.Rejected, 'content_id does not match payload');
        return;
      }
    }
    const freshMessage = this.rememberMessage(env.msgId);
    this.rememberEvent(clip.eventId);
    const originKey = hexBytes(clip.origin);
    const clipSeq = Number(clip.seq);
    if (clipSeq > (this.lastSeqByOrigin.get(originKey) ?? -1)) this.lastSeqByOrigin.set(originKey, clipSeq);
    if (freshMessage) this.emitState();
    if (clip.payload.inline === undefined) {
      sendOutcome(ClipAckResult.Skipped, 'unsupported clip kind or payload');
      return;
    }
    if (!this.acceptedClipKinds.has(clip.kind)) {
      sendOutcome(ClipAckResult.Skipped, 'unsupported clip kind');
      return;
    }
    if (this.receiveAllowed && !(await this.receiveAllowed(hexBytes(env.sender), contentType))) {
      sendOutcome(ClipAckResult.Rejected, receiveDisabledReason(contentType));
      return;
    }
    if (!this.catchUpEnabled && env.backlog === true) {
      sendOutcome(ClipAckResult.Rejected, RejectReason.CatchUpDisabled);
      return;
    }
    if (!this.onClip) {
      sendOutcome(ClipAckResult.Skipped, 'no clipboard handler configured');
      return;
    }
    const text = clip.kind === ClipKind.Text ? new TextDecoder().decode(clip.payload.inline) : '';
    const record: DeviceClipRecord = {
      eventId: clip.eventId.slice(),
      origin: clip.origin.slice(),
      originId: clip.originId.slice(),
      groupId: env.groupId.slice(),
      seq: Number(clip.seq),
      contentId: clip.contentId.slice(),
      createdAtMs: clip.createdAtMs,
      receivedAtMs: this.now(),
      kind: clip.kind,
      text,
      inline: clip.payload.inline.slice(),
      preview: clip.preview,
      mime: clip.mime,
      sensitive: clip.sensitive,
      pinned: clip.pinned,
    };
    const stale =
      this.autoApplyMaxAgeMs > 0 && clip.createdAtMs > 0 && this.now() - clip.createdAtMs > this.autoApplyMaxAgeMs;
    try {
      await this.onClip(record);
      if (clip.sensitive) {
        sendOutcome(ClipAckResult.Stored, 'sensitive: stored; manual confirmation required');
      } else if (stale) {
        sendOutcome(ClipAckResult.Stored, 'stale clipboard backlog; stored to history only');
      } else {
        sendOutcome(ClipAckResult.Applied);
      }
    } catch (err) {
      this.noteError(err);
      sendOutcome(ClipAckResult.Failed, clip.sensitive ? 'sensitive clip store failed' : 'clipboard apply failed');
    }
  }

  private sendClipAck(
    env: Envelope,
    clip: { eventId: Uint8Array; origin: Uint8Array; seq: number | bigint; originId?: Uint8Array },
    result: number,
    reason?: string,
    appliedAtMs = this.now(),
  ): void {
    const key = this.groupKeyMap(env.groupId)?.get(env.epoch);
    if (!key) return;
    const ack: ClipAck = {
      eventId: clip.eventId.slice(),
      origin: clip.origin.slice(),
      originId: clip.originId?.slice(),
      seq: clip.seq,
      result,
      reason,
      appliedAtMs,
    };
    const now = this.now();
    const header: EnvelopeHeader = {
      groupId: env.groupId.slice(),
      epoch: env.epoch,
      sender: this.identity.deviceId.slice(),
      msgId: uuidV7(now, this.random(10)),
      sentAtMs: now,
      ttlMs: 0,
      recipients: [clip.origin.slice()],
      bodyType: MessageTypes.ClipAck,
    };
    const ackEnv = sealEnvelopeCBOR(header, key, this.identity.ed25519Seed, encodeClipAck(ack));
    this.sendReliable('clip_ack', encodeEnvelope(ackEnv), header.msgId);
  }

  private async sendFileBody(
    recipient: Uint8Array,
    bodyType: number,
    body: Uint8Array,
    threadId: Uint8Array,
    groupId?: Uint8Array,
  ): Promise<void> {
    const now = this.now();
    const gid = groupId && groupId.length === 16 ? groupId.slice() : this.hub.groupId.slice();
    const epoch = this.groupEpoch(gid);
    const msgId = uuidV7(now, this.random(10));
    const header: EnvelopeHeader = {
      groupId: gid,
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: 0,
      recipients: [recipient.slice()],
      bodyType,
      threadId: threadId.length === 16 ? threadId.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.groupKeyForEpoch(gid, epoch), this.identity.ed25519Seed, body);
    this.transport.sendEnvelope(encodeEnvelope(env));
  }

  /** Exchange this device's directional content consent with one peer. */
  sendPeerPolicy(recipient: Uint8Array, snapshot: PeerPolicySnapshot): void {
    this.ensureRunning();
    const now = this.now();
    const epoch = this.currentEpoch();
    const msgId = uuidV7(now, this.random(10));
    const header: EnvelopeHeader = {
      groupId: this.hub.groupId.slice(),
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: 0,
      recipients: [recipient.slice()],
      bodyType: MessageTypes.PeerPolicy,
    };
    const env = sealEnvelopeCBOR(
      header,
      this.keyForEpoch(epoch),
      this.identity.ed25519Seed,
      encodePeerPolicy(snapshot),
    );
    this.transport.sendEnvelope(encodeEnvelope(env));
  }

  /**
   * Revoke one active member and advance to the next epoch. This mirrors the
   * Go service's rotate path: install a fresh key, send one sealed KeyGrant to
   * every remaining peer, then announce KeyRotate and Revoke to the hub. A
   * failed transport write aborts the call, but the new local key is retained
   * exactly like the Go implementation so a retry is explicit rather than
   * silently reusing a revoked epoch.
   */
  async revokePeer(deviceId: Uint8Array): Promise<number> {
    this.ensureRunning();
    if (!this.transport.sendMessage) {
      throw new DeviceSessionError('device: this transport cannot send rotation grants');
    }
    if (deviceId.length !== 16 || equalBytes(deviceId, this.identity.deviceId)) {
      throw new DeviceSessionError('device: invalid revocation target');
    }
    const targetKey = hexBytes(deviceId);
    if (!this.peers.has(targetKey)) {
      throw new DeviceSessionError('device: revocation target is not an active peer');
    }
    const previousEpoch = this.currentEpoch();
    if (previousEpoch === 0xffffffff) throw new DeviceSessionError('device: epoch overflow');
    const newEpoch = previousEpoch + 1;
    const now = this.now();
    const newKey = this.random(32);
    if (newKey.length !== 32) throw new DeviceSessionError('device: random source returned too few bytes');
    const remaining: DevicePeerRecord[] = [];
    for (const peer of this.peers.values()) {
      if (equalBytes(peer.deviceId, deviceId) || equalBytes(peer.deviceId, this.identity.deviceId)) continue;
      if (!peer.xPub || peer.xPub.length !== 32) {
        throw new DeviceSessionError('device: remaining peer has no X25519 public key for rotation');
      }
      remaining.push(peer);
    }
    // Install the new key locally before the network writes, matching Go.
    this.keys.set(newEpoch, newKey.slice());
    for (const peer of remaining) {
      const grant = sealKeyGrant({
        groupId: this.hub.groupId.slice(),
        recipientDeviceId: peer.deviceId.slice(),
        recipientXPub: peer.xPub!,
        epoch: newEpoch,
        entries: [{ epoch: newEpoch, key: newKey }],
        issuedAtMs: now,
        random: this.random,
      });
      this.transport.sendMessage({ kind: SealedKind.KeyGrant, payload: encodeKeyGrant(grant) });
    }
    this.transport.sendControl(
      MessageTypes.KeyRotate,
      new Map<number, any>([
        [1, this.hub.groupId.slice()],
        [2, newEpoch],
        [3, previousEpoch],
        [4, now],
        [5, 4],
      ]),
    );
    this.transport.sendControl(
      MessageTypes.Revoke,
      new Map<number, any>([
        [1, this.hub.groupId.slice()],
        [2, deviceId.slice()],
        [3, newEpoch],
        [4, previousEpoch],
        [5, now],
        [6, 4],
      ]),
    );
    // Drop the member from the local view as soon as the revocation has been
    // announced, so a lagging confirmation cannot leave it in the device list.
    this.peers.delete(targetKey);
    this.emitState();
    // Match Go: wait for the hub's post-revoke DevList (new epoch) before
    // reporting success. A dropped control frame must not look like a
    // completed membership change.
    await this.waitForHubEpoch(newEpoch);
    return newEpoch;
  }

  /**
   * Leave the shared group as this device: rotate to a fresh epoch for every
   * remaining peer and announce Revoke naming ourselves. The hub evicts this
   * connection while applying the Revoke, so unlike revokePeer we cannot wait
   * for a post-revoke DevList. The caller removes the local group right away.
   */
  async leaveSharedGroup(): Promise<number> {
    this.ensureRunning();
    if (!this.transport.sendMessage) {
      throw new DeviceSessionError('device: this transport cannot send rotation grants');
    }
    const previousEpoch = this.currentEpoch();
    if (previousEpoch === 0xffffffff) throw new DeviceSessionError('device: epoch overflow');
    const newEpoch = previousEpoch + 1;
    const now = this.now();
    const newKey = this.random(32);
    if (newKey.length !== 32) throw new DeviceSessionError('device: random source returned too few bytes');
    const remaining: DevicePeerRecord[] = [];
    for (const peer of this.peers.values()) {
      if (equalBytes(peer.deviceId, this.identity.deviceId)) continue;
      if (!peer.xPub || peer.xPub.length !== 32) {
        throw new DeviceSessionError('device: remaining peer has no X25519 public key for rotation');
      }
      remaining.push(peer);
    }
    // Install the new key locally before the network writes, matching Go.
    this.keys.set(newEpoch, newKey.slice());
    for (const peer of remaining) {
      const grant = sealKeyGrant({
        groupId: this.hub.groupId.slice(),
        recipientDeviceId: peer.deviceId.slice(),
        recipientXPub: peer.xPub!,
        epoch: newEpoch,
        entries: [{ epoch: newEpoch, key: newKey }],
        issuedAtMs: now,
        random: this.random,
      });
      this.transport.sendMessage({ kind: SealedKind.KeyGrant, payload: encodeKeyGrant(grant) });
    }
    this.transport.sendControl(
      MessageTypes.KeyRotate,
      new Map<number, any>([
        [1, this.hub.groupId.slice()],
        [2, newEpoch],
        [3, previousEpoch],
        [4, now],
        [5, 4],
      ]),
    );
    this.transport.sendControl(
      MessageTypes.Revoke,
      new Map<number, any>([
        [1, this.hub.groupId.slice()],
        [2, this.identity.deviceId.slice()],
        [3, newEpoch],
        [4, previousEpoch],
        [5, now],
        [6, 4],
      ]),
    );
    return newEpoch;
  }

  /** Remove an incoming transfer from the map and wait queue (caller pumps slots). */
  private forgetIncoming(keyHex: string): void {
    const state = this.incomingFiles.get(keyHex);
    if (state && state.owner !== this) {
      state.owner.forgetIncoming(keyHex);
      return;
    }
    if (state?.started) this.incomingFileLimiter?.release(state);
    this.incomingFiles.delete(keyHex);
    const queued = this.incomingQueue.indexOf(keyHex);
    if (queued >= 0) this.incomingQueue.splice(queued, 1);
    if (state?.native && this.closeIncomingFile) {
      void this.closeIncomingFile(state.native.handle).catch(() => undefined);
    }
  }

  private emitFileProgress(state: IncomingFile, phase: DeviceFileProgress['phase'], reason?: string): void {
    if (state.owner !== this) {
      state.owner.emitFileProgress(state, phase, reason);
      return;
    }
    if (!this.onFileProgress) return;
    let receivedBytes = state.native?.receivedBytes ?? 0;
    let receivedChunks = state.native?.receivedChunks ?? 0;
    if (!state.native) {
      for (const chunk of state.chunks.values()) receivedBytes += chunk.length;
      receivedChunks = state.chunks.size;
    }
    const manifest = state.manifest;
    try {
      this.onFileProgress({
        transferId: state.transferId.slice(),
        sender: state.sender.slice(),
        ...(state.groupId ? { groupId: state.groupId.slice() } : {}),
        name: manifest?.name ?? state.offer.name,
        mime: manifest?.mime ?? state.offer.mime,
        size: manifest?.size ?? state.offer.size,
        receivedBytes,
        receivedChunks,
        chunkCount: manifest?.chunks.length ?? state.offer.chunkCount,
        phase,
        ...(reason ? { reason } : {}),
        ...(state.offer.originId ? { originId: state.offer.originId.slice() } : {}),
        ...(state.offer.contentId ? { contentId: state.offer.contentId.slice() } : {}),
        source: this.directPeer ? 'lan' : 'server',
      });
    } catch (err) {
      this.noteError(err);
    }
  }

  private async rejectIncoming(state: IncomingFile, reason: string): Promise<void> {
    this.emitFileProgress(state, 'failed', reason);
    this.forgetIncoming(hexBytes(state.transferId));
    const accept: FileAccept = {
      transferId: state.transferId.slice(),
      accept: false,
      needManifest: false,
      have: [],
      reason,
      concurrency: 1,
    };
    await this.sendFileBody(
      state.sender,
      MessageTypes.FileAccept,
      encodeFileAccept(accept),
      state.transferId,
      state.groupId,
    );
    this.pumpIncomingFiles();
  }

  private async failIncoming(state: IncomingFile, reason: CancelReason, detail?: string): Promise<void> {
    this.emitFileProgress(state, 'failed', detail ?? String(reason));
    this.forgetIncoming(hexBytes(state.transferId));
    const cancel: FileCancel = { transferId: state.transferId.slice(), reason };
    await this.sendFileBody(
      state.sender,
      MessageTypes.FileCancel,
      encodeFileCancel(cancel),
      state.transferId,
      state.groupId,
    );
    this.pumpIncomingFiles();
  }

  private sendChunkFetch(fetch: ChunkFetch): void {
    const body = encodeChunkFetch(fetch);
    const fields = asMap(decodeCbor(body)) as Map<number, any>;
    this.transport.sendControl(MessageTypes.ChunkFetch, fields);
  }

  private async handleFileOffer(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    let offer: FileOffer;
    try {
      offer = decodeFileOffer(msgBytes);
    } catch (err) {
      this.noteError(err);
      return;
    }
    const keyHex = hexBytes(offer.transferId);
    let state = this.incomingFiles.get(keyHex);
    if (state && !equalBytes(state.sender, env.sender)) return;
    if (!state) {
      if (!this.groupKeyMap(env.groupId)?.has(env.epoch)) return;
      state = {
        transferId: offer.transferId.slice(),
        groupId: env.groupId.slice(),
        sender: env.sender.slice(),
        offer,
        chunks: new Map(),
        finalizing: false,
        owner: this,
      };
      this.incomingFiles.set(keyHex, state);
    } else {
      state.offer = offer;
      // A retry can arrive on a fresh connection. The state is shared, so
      // move ownership to the connection that can still answer this peer.
      state.owner = this;
    }
    if (offer.mode === 0 && (!offer.fileKey || !offer.contentId)) {
      await this.rejectIncoming(state, 'unsupported');
      return;
    }
    if (this.fileTransferDeclined && (await this.fileTransferDeclined(offer.transferId))) {
      await this.rejectIncoming(state, 'recipient_declined');
      return;
    }
    if (this.receiveAllowed && !(await this.receiveAllowed(hexBytes(env.sender), ContentType.File))) {
      await this.rejectIncoming(state, receiveDisabledReason(ContentType.File));
      return;
    }
    if (!this.catchUpEnabled && env.backlog === true) {
      await this.rejectIncoming(state, RejectReason.CatchUpDisabled);
      return;
    }
    if (offer.compress !== COMPRESS_NONE) {
      await this.rejectIncoming(state, 'unsupported');
      return;
    }
    if (this.maxIncomingFileBytes > 0 && offer.size > this.maxIncomingFileBytes) {
      await this.rejectIncoming(state, 'too large');
      return;
    }
    if (!this.autoAcceptFiles) {
      await this.rejectIncoming(state, 'auto accept disabled');
      return;
    }
    if (this.spoolCanAdmit && !(await this.spoolCanAdmit(offer.size))) {
      await this.rejectIncoming(state, 'storage_full');
      return;
    }

    if (!offer.manifest) {
      const accept: FileAccept = {
        transferId: state.transferId.slice(),
        accept: true,
        needManifest: true,
        have: [],
        concurrency: 4,
      };
      await this.sendFileBody(
        env.sender,
        MessageTypes.FileAccept,
        encodeFileAccept(accept),
        state.transferId,
        env.groupId,
      );
      return;
    }
    let manifest: Manifest;
    try {
      manifest = decodeManifest(offer.manifest);
    } catch (err) {
      await this.rejectIncoming(state, 'invalid manifest');
      return;
    }
    if (manifest.epoch !== env.epoch) {
      await this.rejectIncoming(state, 'epoch mismatch');
      return;
    }
    if (manifest.compress !== COMPRESS_NONE) {
      await this.rejectIncoming(state, 'unsupported');
      return;
    }
    state.manifest = manifest;
    try {
      await this.onIncomingFilePlanned?.({
        offer,
        manifest,
        transferId: state.transferId.slice(),
        groupId: env.groupId.slice(),
        sender: env.sender.slice(),
      });
    } catch (err) {
      this.noteError(err);
      await this.rejectIncoming(state, 'storage unavailable');
      return;
    }
    let nativeCompleteBlob: Uint8Array | undefined;
    if (
      this.directPeer &&
      this.openIncomingFile &&
      !state.native &&
      state.chunks.size === 0 &&
      manifest.chunks.length > 0
    ) {
      const groupKey = this.groupKeyMap(state.groupId ?? this.hub.groupId)?.get(manifest.epoch);
      if (groupKey) {
        try {
          const opened = await this.openIncomingFile(
            offer.manifest,
            groupKey,
            state.transferId,
            offer.fileKey,
            offer.contentId,
          );
          if (opened.size !== manifest.size) {
            if (this.closeIncomingFile) {
              void this.closeIncomingFile(opened.handle).catch(() => undefined);
            }
            this.noteError(new DeviceSessionError('device: native receive file size does not match manifest'));
          } else {
            const haveHex = new Set((opened.have ?? []).map(hexBytes));
            const receivedIndices = new Set<number>();
            let receivedBytes = 0;
            manifest.chunks.forEach((ref, index) => {
              if (haveHex.has(hexBytes(ref.chunkId))) {
                receivedIndices.add(index);
                receivedBytes += ref.plainLen;
              }
            });
            state.native = {
              handle: opened.handle,
              path: opened.path,
              receivedBytes,
              receivedChunks: receivedIndices.size,
              receivedIndices,
            };
            if (opened.complete && opened.blobId) {
              nativeCompleteBlob = opened.blobId.slice();
            }
          }
        } catch (err) {
          this.noteError(err);
        }
      }
    }
    if (!state.native && this.incomingChunkSpool && state.chunks.size === 0) {
      // Rebuild Have from the durable encrypted-chunk spool. Only chunks that
      // still decrypt and match the manifest CID/plain length are accepted.
      for (let i = 0; i < manifest.chunks.length; i++) {
        const ref = manifest.chunks[i];
        const ciphertext = await this.incomingChunkSpool.read(ref.chunkId).catch(() => null);
        if (!ciphertext) continue;
        try {
          const plain = openChunk(offer.fileKey!, offer.contentId!, i, ref.offset, ciphertext, ref.cid, ref.plainLen);
          state.chunks.set(i, plain);
        } catch {
          // Corrupt/wrong-key spool bytes are equivalent to a missing chunk.
        }
      }
    }

    const have: Uint8Array[] = [];
    for (let i = 0; i < manifest.chunks.length; i++) {
      if (state.chunks.has(i) || state.native?.receivedIndices?.has(i)) {
        have.push(manifest.chunks[i].chunkId.slice());
      }
    }
    const accept: FileAccept = {
      transferId: state.transferId.slice(),
      accept: true,
      needManifest: false,
      have,
      concurrency: 4,
    };
    if (this.incomingFileLimiter && this.directPeer && !nativeCompleteBlob) {
      if (!this.incomingFileLimiter.tryAcquire(state)) {
        state.pendingDirectAccept = true;
        if (!this.incomingQueue.includes(keyHex)) this.incomingQueue.push(keyHex);
        return;
      }
      state.started = true;
    }
    await this.sendFileBody(
      env.sender,
      MessageTypes.FileAccept,
      encodeFileAccept(accept),
      state.transferId,
      env.groupId,
    );
    if (nativeCompleteBlob) {
      await this.handleNativeIncomingChunk({
        transferId: hexBytes(state.transferId),
        receivedBytes: manifest.size,
        receivedChunks: manifest.chunks.length,
        chunkCount: manifest.chunks.length,
        complete: true,
        blobId: nativeCompleteBlob,
      });
      return;
    }
    this.activateIncomingFile(keyHex);
    this.emitFileProgress(state, 'receiving');
    await this.finalizeIncomingIfComplete(keyHex);
  }

  /** Send ChunkFetch batches for a started hub transfer's missing chunks. */
  private sendMissingChunkRequests(state: IncomingFile): void {
    if (this.directPeer || !state.manifest) return;
    const missing: ChunkWant[] = [];
    state.manifest.chunks.forEach((ref, index) => {
      if (!state.chunks.has(index)) {
        missing.push({
          chunkId: ref.chunkId.slice(),
          index,
          offset: ref.offset,
          chunkLen: ref.len + 16,
        });
      }
    });
    for (let i = 0; i < missing.length; i += 256) {
      this.sendChunkFetch({ transferId: state.transferId.slice(), want: missing.slice(i, i + 256) });
    }
  }

  /** A queued direct peer gets its FileAccept only after a global slot opens. */
  private async acceptQueuedDirect(state: IncomingFile): Promise<void> {
    const keyHex = hexBytes(state.transferId);
    try {
      const manifest = state.manifest;
      if (!manifest) {
        this.forgetIncoming(keyHex);
        this.pumpIncomingFiles();
        return;
      }
      const have: Uint8Array[] = [];
      for (let i = 0; i < manifest.chunks.length; i++) {
        if (state.chunks.has(i) || state.native?.receivedIndices?.has(i)) {
          have.push(manifest.chunks[i].chunkId.slice());
        }
      }
      const accept: FileAccept = {
        transferId: state.transferId.slice(),
        accept: true,
        needManifest: false,
        have,
        concurrency: 4,
      };
      await this.sendFileBody(
        state.sender,
        MessageTypes.FileAccept,
        encodeFileAccept(accept),
        state.transferId,
        state.groupId,
      );
      this.emitFileProgress(state, 'receiving');
      await this.finalizeIncomingIfComplete(keyHex);
    } catch (err) {
      this.noteError(err);
      this.forgetIncoming(keyHex);
      this.pumpIncomingFiles();
    }
  }

  /**
   * Start chunk fetching when a concurrency slot is free; otherwise park the
   * offer in a FIFO queue. Already-started transfers keep their slot and are
   * re-asked for missing chunks on a repeated offer.
   */
  private activateIncomingFile(keyHex: string): void {
    const state = this.incomingFiles.get(keyHex);
    if (!state || !state.manifest) return;
    if (state.started) {
      this.sendMissingChunkRequests(state);
      return;
    }
    if (!this.incomingFileLimiter.tryAcquire(state)) {
      if (!this.incomingQueue.includes(keyHex)) this.incomingQueue.push(keyHex);
      return;
    }
    state.started = true;
    if (!this.directPeer) this.sendMissingChunkRequests(state);
  }

  private pumpIncomingFiles(): void {
    for (;;) {
      let next: IncomingFile | undefined;
      while (this.incomingQueue.length > 0) {
        const key = this.incomingQueue.shift()!;
        const state = this.incomingFiles.get(key);
        if (!state || state.started || !state.manifest) continue;
        next = state;
        if (!next.owner.incomingFileLimiter.tryAcquire(next)) {
          this.incomingQueue.unshift(key);
          return;
        }
        break;
      }
      if (!next) return;
      next.started = true;
      if (next.pendingDirectAccept) {
        next.pendingDirectAccept = false;
        void next.owner.acceptQueuedDirect(next);
      } else if (!next.owner.directPeer) {
        next.owner.sendMissingChunkRequests(next);
      }
    }
  }

  /** Update the stale-clipboard threshold used by subsequent ClipPut messages. */
  setAutoApplyMaxAgeMs(maxAgeMs: number): void {
    const n = Number(maxAgeMs);
    this.autoApplyMaxAgeMs = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /**
   * Announce a new display name to the hub on an already running session.
   * The hub answers with a fresh DevList, so peers learn the new name without
   * reconnecting.
   */
  setDeviceName(name: string): void {
    const trimmed = name.trim();
    if (!trimmed || [...trimmed].length > 120) {
      throw new DeviceSessionError('device: invalid device name');
    }
    if (this.running) this.announceProfile(trimmed);
  }

  /** Transport callback for BLOB_CHUNK frames returned by ChunkFetch. */
  async receiveChunkFrame(payload: Uint8Array): Promise<void> {
    if (this.consumeIncomingFileChunk) {
      let hasNative = false;
      for (const candidate of this.incomingFiles.values()) {
        if (candidate.native) {
          hasNative = true;
          break;
        }
      }
      if (hasNative) {
        if (this.receiveAllowed) {
          for (const candidate of [...this.incomingFiles.values()]) {
            if (!candidate.native || (await this.receiveAllowed(hexBytes(candidate.sender), ContentType.File))) {
              continue;
            }
            await this.rejectIncoming(candidate, receiveDisabledReason(ContentType.File));
            return;
          }
        }
        let handled: NativeIncomingChunkProgress | null = null;
        try {
          handled = await this.consumeIncomingFileChunk(payload);
        } catch (error) {
          this.noteError(error);
          try {
            const frame = decodeChunkFrame(payload);
            const state = this.incomingFiles.get(hexBytes(frame.transferId));
            if (state?.native) {
              await this.failIncoming(state, CancelReason.ChecksumMismatch).catch((failure) => this.noteError(failure));
            }
          } catch (decodeError) {
            this.noteError(decodeError);
          }
          return;
        }
        if (handled) {
          await this.handleNativeIncomingChunk(handled);
          return;
        }
      }
    }
    let frame;
    try {
      frame = decodeChunkFrame(payload);
    } catch (err) {
      this.noteError(err);
      return;
    }
    const keyHex = hexBytes(frame.transferId);
    const state = this.incomingFiles.get(keyHex);
    if (!state || !state.manifest) return;
    // File permission is checked when the offer arrives and again at every
    // chunk boundary. A receiver that revokes "allow files" after accepting
    // must not finalize the remaining chunks.
    if (this.receiveAllowed && !(await this.receiveAllowed(hexBytes(state.sender), ContentType.File))) {
      await this.rejectIncoming(state, receiveDisabledReason(ContentType.File));
      return;
    }
    const ref = state.manifest.chunks[frame.index];
    if (!ref) return;
    if (frame.offset !== ref.offset || frame.chunkLen !== ref.len + 16 || frame.chunk.length !== frame.chunkLen) return;
    if (state.chunks.has(frame.index)) {
      await this.finalizeIncomingIfComplete(keyHex);
      return;
    }
    const key = this.groupKeyMap(state.groupId ?? this.hub.groupId)?.get(state.manifest.epoch);
    const fileKey = state.offer.fileKey;
    const offerContentId = state.offer.contentId;
    if (!key || !fileKey || !offerContentId) return;
    try {
      const plain = this.openIncomingChunk
        ? await this.openIncomingChunk({
            groupKey: key,
            fileKey,
            contentId: offerContentId,
            transferId: frame.transferId,
            index: frame.index,
            offset: frame.offset,
            ciphertext: frame.chunk,
            cid: ref.cid,
            plainLen: ref.plainLen,
          })
        : openChunk(fileKey, offerContentId, frame.index, frame.offset, frame.chunk, ref.cid, ref.plainLen);
      await this.incomingChunkSpool?.write(state.transferId, ref.chunkId, frame.chunk);
      state.chunks.set(frame.index, plain);
      this.emitFileProgress(state, 'receiving');
    } catch (err) {
      this.noteError(err);
      await this.failIncoming(state, CancelReason.ChecksumMismatch).catch((failure) => this.noteError(failure));
      return;
    }
    await this.finalizeIncomingIfComplete(keyHex);
  }

  private async handleNativeIncomingChunk(result: NativeIncomingChunkProgress): Promise<void> {
    const keyHex = result.transferId;
    const state = this.incomingFiles.get(keyHex);
    if (!state?.native || !state.manifest || state.finalizing) return;
    state.native.receivedBytes = result.receivedBytes;
    state.native.receivedChunks = result.receivedChunks;
    if (typeof result.index === 'number') {
      state.native.receivedIndices?.add(result.index);
    }
    this.emitFileProgress(state, result.complete ? 'saving' : 'receiving');
    if (!result.complete) return;
    if (!result.blobId) {
      await this.failIncoming(state, CancelReason.ChecksumMismatch).catch((failure) => this.noteError(failure));
      return;
    }
    state.finalizing = true;
    const manifest = state.manifest;
    const record: DeviceFileRecord = {
      transferId: state.transferId.slice(),
      sender: state.sender.slice(),
      name: manifest.name,
      mime: manifest.mime ?? state.offer.mime,
      size: manifest.size,
      blobId: result.blobId.slice(),
      data: new Uint8Array(0),
      stagedPath: state.native.path,
      originId: state.offer.originId?.slice(),
      contentId: state.offer.contentId?.slice(),
      ...(state.groupId ? { groupId: state.groupId.slice() } : {}),
    };
    try {
      await this.onFileReceived?.(record);
      const done: FileDone = {
        transferId: state.transferId.slice(),
        blobId: result.blobId.slice(),
        size: manifest.size,
        chunkCount: manifest.chunks.length,
        ok: true,
      };
      await this.sendFileBody(
        state.sender,
        MessageTypes.FileDone,
        encodeFileDone(done),
        state.transferId,
        state.groupId,
      );
      this.emitFileProgress(state, 'done');
      this.forgetIncoming(keyHex);
      this.pumpIncomingFiles();
    } catch (err) {
      this.noteError(err);
      if (this.incomingFiles.has(keyHex)) {
        await this.failIncoming(state, CancelReason.StorageFull).catch((failure) => this.noteError(failure));
      }
    }
  }

  private async finalizeIncomingIfComplete(keyHex: string): Promise<void> {
    const state = this.incomingFiles.get(keyHex);
    if (!state || !state.manifest || state.finalizing) return;
    const manifest = state.manifest;
    if (state.chunks.size < manifest.chunks.length) return;
    state.finalizing = true;
    try {
      const data = new Uint8Array(manifest.size);
      let offset = 0;
      for (let i = 0; i < manifest.chunks.length; i++) {
        const ref = manifest.chunks[i];
        const chunk = state.chunks.get(i);
        if (!chunk || chunk.length !== ref.plainLen)
          throw new DeviceSessionError('device: incomplete or malformed incoming chunk');
        data.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== manifest.size) throw new DeviceSessionError('device: incoming file size does not match manifest');
      const digest = blobId(data);
      const record: DeviceFileRecord = {
        transferId: state.transferId.slice(),
        sender: state.sender.slice(),
        name: manifest.name,
        mime: manifest.mime ?? state.offer.mime,
        size: manifest.size,
        blobId: digest,
        data,
        originId: state.offer.originId?.slice(),
        contentId: state.offer.contentId?.slice(),
        ...(state.groupId ? { groupId: state.groupId.slice() } : {}),
      };
      this.emitFileProgress(state, 'saving');
      try {
        await this.onFileReceived?.(record);
      } catch (err) {
        this.noteError(err);
        await this.failIncoming(state, CancelReason.StorageFull).catch((failure) => this.noteError(failure));
        return;
      }
      const done: FileDone = {
        transferId: state.transferId.slice(),
        blobId: digest,
        size: manifest.size,
        chunkCount: manifest.chunks.length,
        ok: true,
      };
      await this.sendFileBody(
        state.sender,
        MessageTypes.FileDone,
        encodeFileDone(done),
        state.transferId,
        state.groupId,
      );
      this.emitFileProgress(state, 'done');
      this.forgetIncoming(keyHex);
      this.pumpIncomingFiles();
    } catch (err) {
      if (this.incomingFiles.has(keyHex)) {
        this.noteError(err);
        await this.failIncoming(state, CancelReason.ChecksumMismatch).catch((failure) => this.noteError(failure));
      }
    }
  }

  private handleFileAccept(msgBytes: Uint8Array): void {
    const accept: FileAccept = decodeFileAccept(msgBytes);
    const pending = this.pendingFiles.get(hexBytes(accept.transferId));
    if (!pending) return;
    if (!accept.accept) {
      const err = new DeviceSessionError(`device: file offer rejected${accept.reason ? `: ${accept.reason}` : ''}`);
      pending.reject(err);
      pending.rejectAccept?.(err);
      return;
    }
    pending.resolveAccept?.(accept);
  }

  private handleFileDone(msgBytes: Uint8Array, sender: Uint8Array): void {
    const done: FileDone = decodeFileDone(msgBytes);
    const pending = this.pendingFiles.get(hexBytes(done.transferId));
    if (pending) pending.resolve(done);
    Promise.resolve(
      this.onFileTargetDelivered?.({
        transferId: done.transferId.slice(),
        peerId: sender.slice(),
        ok: done.ok,
        ...(done.reason ? { reason: done.reason } : {}),
      }),
    ).catch((err) => this.noteError(err));
  }

  private handleFileCancel(msgBytes: Uint8Array, sender: Uint8Array): void {
    const cancel: FileCancel = decodeFileCancel(msgBytes);
    this.applyFileCancel(cancel, sender);
  }

  /**
   * Apply an authenticated peer's FileCancel to the shared active transfer
   * state. The transfer may have been started on another connection; looking
   * it up by transfer_id matches the desktop Service's global maps.
   */
  applyFileCancel(cancel: FileCancel, sender?: Uint8Array): boolean {
    let handled = false;
    const key = hexBytes(cancel.transferId);
    const pending = this.pendingFiles.get(key);
    if (pending) {
      handled = true;
      // Name the receiver-reported failure in the message too: hosts persist
      // the string reason and must not turn checksum/storage/timeout cancels
      // into a user cancellation.
      const failureToken =
        cancel.reason === CancelReason.ChecksumMismatch
          ? 'checksum_mismatch'
          : cancel.reason === CancelReason.StorageFull
            ? 'storage_full'
            : cancel.reason === CancelReason.Timeout
              ? 'timeout'
              : '';
      const message =
        cancel.reason === CancelReason.Rejected
          ? 'device: file offer was rejected: recipient_declined'
          : failureToken
            ? `device: file transfer failed: ${failureToken}`
            : `device: file transfer cancelled (${cancel.reason})`;
      const error = new DeviceSessionError(message, { terminal: true, cancelReason: cancel.reason });
      pending.reject(error);
      pending.rejectAccept?.(error);
      pending.onRemoteCancel?.(error);
    }
    const incoming = this.incomingFiles.get(key);
    if (incoming && (!sender || equalBytes(incoming.sender, sender))) {
      handled = true;
      this.emitFileProgress(incoming, 'cancelled', 'sender_cancelled');
      this.forgetIncoming(key);
      this.pumpIncomingFiles();
    }
    return handled;
  }

  private async handleNotificationPut(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
    const put = decodeNotifyPut(msgBytes);
    this.rememberMessage(env.msgId);
    this.emitState();
    const record: DeviceNotification = { ...put, sender: env.sender.slice() };
    try {
      await this.onNotification?.(record);
    } catch (err) {
      this.noteError(err);
    }
  }

  private async handleNotificationReply(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
    const reply = decodeNotifyReply(msgBytes);
    this.rememberMessage(env.msgId);
    this.emitState();
    const record: DeviceNotificationReply = { ...reply, sender: env.sender.slice() };
    try {
      await this.onNotificationReply?.(record);
    } catch (err) {
      this.noteError(err);
    }
  }

  private async handleControl(payload: Uint8Array): Promise<void> {
    const c = decodeControl(payload);
    switch (c.type) {
      case MessageTypes.Ping: {
        const nonce = getBytes(c.msg, 1);
        const sentAt = c.msg.get(2) ?? 0;
        this.transport.sendControl(
          MessageTypes.Pong,
          new Map<number, any>([
            [1, nonce],
            [2, sentAt],
          ]),
        );
        return;
      }
      case MessageTypes.Pong: {
        let nonce: Uint8Array;
        try {
          nonce = getBytes(c.msg, 1);
        } catch {
          return;
        }
        const key = hexBytes(nonce);
        const waiter = this.pongWaiters.get(key);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pongWaiters.delete(key);
          waiter.resolve();
        }
        return;
      }
      case MessageTypes.EnvelopeAck: {
        const key = hexBytes(getBytes(c.msg, 1));
        const pending = this.pendingAcks.get(key);
        if (pending) pending.resolve();
        if (this.removeOutbox(key)) this.emitState();
        return;
      }
      case MessageTypes.EnvelopeReject: {
        const key = hexBytes(getBytes(c.msg, 1));
        let code = 0;
        let reason = '';
        try {
          code = getUint(c.msg, 2);
        } catch {
          /* optional */
        }
        try {
          reason = getText(c.msg, 3);
        } catch {
          /* optional */
        }
        // A transient hub refusal (storage busy, quota, rate limit) stays in
        // the outbox so the retry timer offers it again; a permanent one
        // will never be acknowledged, so drop it.
        if (!RETRYABLE_ENVELOPE_REJECT_CODES.has(code) && this.removeOutbox(key)) this.emitState();
        const pending = this.pendingAcks.get(key);
        if (!pending) return;
        pending.reject(
          new DeviceSessionError(
            code === 0x000b || code === 0x0002
              ? `当前 Necto 版本与对端不兼容，请升级 Necto 后重试${reason ? `：${reason}` : ''}`
              : `device: envelope rejected (0x${code.toString(16)})${reason ? `: ${reason}` : ''}`,
          ),
        );
        return;
      }
      case MessageTypes.DevList:
        this.applyDevList(c.msg);
        return;
      case MessageTypes.MemberProfile: {
        // Direct LAN peers announce their display metadata on connect and
        // after a rename. The hub path rides DevList instead.
        if (!this.directPeer) return;
        let name = '';
        try {
          name = getText(c.msg, 1);
        } catch {
          return;
        }
        if (!name.trim()) return;
        const peer = this.peers.get(hexBytes(this.hub.deviceId));
        if (!peer) return;
        peer.name = name;
        try {
          peer.platform = Number(getUint(c.msg, 2));
        } catch {
          /* optional */
        }
        try {
          peer.capabilities = getUint(c.msg, 3);
        } catch {
          /* optional */
        }
        this.emitState();
        return;
      }
      case MessageTypes.Revoke: {
        // A bare control frame has no envelope-level group/recipient
        // authorization. A local-pair dissolution is accepted only from the
        // signed envelope branch in routeEnvelope (appendix A.11).
        return;
      }
      case MessageTypes.Error: {
        let code = 0;
        let reason = '';
        try {
          code = getUint(c.msg, 1);
        } catch {
          /* optional */
        }
        try {
          reason = getText(c.msg, 2);
        } catch {
          /* optional */
        }
        this.noteError(
          new DeviceSessionError(
            code === 0x000b || code === 0x0002
              ? `当前 Necto 版本与对端不兼容，请升级 Necto 后重试${reason ? `：${reason}` : ''}`
              : `device: hub error (0x${code.toString(16)})${reason ? `: ${reason}` : ''}`,
          ),
        );
        return;
      }
      default:
        return;
    }
  }

  private applyDevList(msg: Map<number, any>): void {
    const rawDevices = msg.get(1);
    if (!Array.isArray(rawDevices)) return;
    const next = new Map<string, DevicePeerRecord>();
    let listedEpoch = this.hubEpoch;
    for (const raw of rawDevices) {
      try {
        const device = asMap(raw as never);
        const id = getBytes(device, 1);
        if (id.length !== 16 || equalBytes(id, this.identity.deviceId)) continue;
        const idKey = hexBytes(id);
        if (this.revokedPeers.has(idKey)) continue;
        const previous = this.peers.get(idKey);
        let name: string | undefined;
        try {
          name = getText(device, 2);
        } catch {
          name = previous?.name;
        }
        let online = false;
        try {
          online = getBool(device, 3);
        } catch {
          /* optional */
        }
        let platform = previous?.platform ?? 0;
        try {
          platform = getUint(device, 6);
        } catch {
          /* optional */
        }
        const capabilities = capabilityNumber(device.get(5));
        const rawIdPub = device.get(9);
        const rawXPub = device.get(10);
        const idPub =
          rawIdPub instanceof Uint8Array && rawIdPub.length === 32 ? rawIdPub.slice() : previous?.idPub?.slice();
        const xPub = rawXPub instanceof Uint8Array && rawXPub.length === 32 ? rawXPub.slice() : previous?.xPub?.slice();
        next.set(idKey, { deviceId: id.slice(), name, online, platform, capabilities, idPub, xPub });
        try {
          const epoch = getUint(device, 8);
          if (epoch > listedEpoch) listedEpoch = epoch;
        } catch {
          /* optional */
        }
      } catch {
        /* skip malformed member */
      }
    }
    this.peers.clear();
    for (const [id, peer] of next) this.peers.set(id, peer);
    if (listedEpoch > this.hubEpoch) {
      this.hubEpoch = listedEpoch;
      this.resolveEpochWaiters();
    }
    this.emitState();
    if (this.onDevicesChanged) {
      try {
        this.onDevicesChanged(this.devices(), msg.get(2) === true);
      } catch (err) {
        this.noteError(err);
      }
    }
  }

  /**
   * Send one best-effort local-pair dissolution notice. It uses the normal
   * encrypted-envelope path and is deliberately not added to the durable
   * outbox: a peer that is offline misses it, which is the documented
   * no-authority boundary for local pairs.
   */
  sendLocalGroupLeave(target: Uint8Array, groupId: Uint8Array): boolean {
    this.ensureRunning();
    if (target.length !== 16 || groupId.length !== 16) return false;
    const keys = this.groupKeyMap(groupId);
    const key = keys?.get(1);
    if (!key) return false;
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const body = encodeGroupLeave({ groupId: groupId.slice(), targetDevice: target.slice() });
    const env = sealEnvelopeCBOR(
      {
        groupId: groupId.slice(),
        epoch: 1,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: 5 * 60_000,
        recipients: [target.slice()],
        bodyType: MessageTypes.Revoke,
      },
      key,
      this.identity.ed25519Seed,
      body,
    );
    this.transport.sendEnvelope(encodeEnvelope(env));
    return true;
  }

  /** Send one already-sealed KeyGrant over a live direct session. */
  sendKeyGrantPayload(payload: Uint8Array): void {
    this.ensureRunning();
    if (!this.transport.sendMessage) {
      throw new DeviceSessionError('device: this transport cannot send rotation grants');
    }
    this.transport.sendMessage({ kind: SealedKind.KeyGrant, payload });
  }

  /**
   * Ask the hub to admit a member that was paired over a direct LAN session.
   * MemberAdmit is idempotent on the hub, so callers may safely resend it
   * after a reconnect until the hub's DevList includes the member.
   */
  admitMember(member: {
    deviceId: Uint8Array;
    idPub: Uint8Array;
    xPub: Uint8Array;
    name?: string;
    platform?: number;
    capabilities?: number | bigint;
    joinedAtMs?: number;
  }): void {
    this.transport.sendControl(
      MessageTypes.MemberAdmit,
      new Map<number, any>([
        [1, member.deviceId.slice()],
        [2, member.idPub.slice()],
        [3, member.xPub.slice()],
        [4, member.name ?? 'Paired device'],
        [5, member.platform ?? 0],
        [6, member.capabilities ?? 0],
        [7, member.joinedAtMs ?? this.now()],
      ]),
    );
  }

  /** Stop the pump, reject pending waits, close the transport and wipe keys. */
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.running = false;
    if (this.flushTimer !== null) clearInterval(this.flushTimer);
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.flushTimer = null;
    this.pingTimer = null;
    this.incomingLimiterUnsubscribe();
    try {
      this.transport.close();
    } catch {
      /* best effort */
    }
    const stopped = () => new DeviceSessionError('device: session stopped');
    for (const waiter of [...this.pendingAcks.values()]) waiter.reject(stopped());
    this.pendingAcks.clear();
    for (const [key, pending] of [...this.pendingFiles]) {
      if (pending.owner !== this) continue;
      pending.reject(stopped());
      pending.rejectAccept?.(stopped());
      try {
        pending.onStop?.();
      } catch {
        /* best effort */
      }
      this.pendingFiles.delete(key);
    }
    for (const waiter of [...this.pongWaiters.values()]) {
      clearTimeout(waiter.timer);
      waiter.reject(stopped());
    }
    this.pongWaiters.clear();
    if (this.loopPromise) {
      try {
        await this.loopPromise;
      } catch {
        /* already reported */
      }
    }
    for (const [key, state] of [...this.incomingFiles]) {
      if (state.owner !== this) continue;
      this.emitFileProgress(state, 'cancelled');
      if (state.started) this.incomingFileLimiter.release(state);
      if (state.native && this.closeIncomingFile) {
        void this.closeIncomingFile(state.native.handle).catch(() => undefined);
      }
      this.incomingFiles.delete(key);
    }
    // Drop queue entries for this session's removed transfers; other
    // sessions' entries stay in the shared queue.
    for (let index = this.incomingQueue.length - 1; index >= 0; index -= 1) {
      if (!this.incomingFiles.has(this.incomingQueue[index])) {
        this.incomingQueue.splice(index, 1);
      }
    }
    for (const key of this.keys.values()) key.fill(0);
    this.keys.clear();
    this.keyReceivedAt.clear();
    this.failedWrites.clear();
    try {
      this.onStopped?.();
    } catch {
      /* best effort */
    }
  }
}
