import { asMap, decodeCbor, getBool, getBytes, getText, getUint } from "./cbor";
import { decodeControl, MessageTypes, SealedKind, type SealedMessage } from "./message";
import { WssClient, type WssClientConfig } from "./wss_client";
import { decodeEnvelope, encodeEnvelope, openEnvelope, sealEnvelopeCBOR, type Envelope, type EnvelopeHeader } from "./envelope";
import { ClipAckResult, ClipKind, decodeClipPut, encodeClipAck, encodeClipPut, type ClipAck, type ClipPut } from "./clipboard";
import { decodeClipDelete, decodeClipPin, encodeClipDelete, encodeClipPin } from "./clipcontrol";
import { StreamingFastCdc, fastCdcSplit } from "./chunker";
import { CHUNKER_FASTCDC, COMPRESS_NONE, computeManifestId, decodeManifest, encodeManifest, type ChunkRef, type Manifest } from "./manifest";
import { openChunk, sealChunk } from "./crypto";
import {
  CancelReason, decodeChunkFrame, decodeFileAccept, decodeFileCancel, decodeFileDone, decodeFileOffer,
  encodeChunkFetch, encodeChunkFrame, encodeFileAccept, encodeFileCancel, encodeFileDone, encodeFileOffer,
  type ChunkFetch, type ChunkWant, type FileAccept, type FileCancel, type FileDone, type FileOffer,
} from "./transfer";
import { blobId, contentId, manifestId, uuidV7 } from "./ids";
import { decodeKeyGrant, keyGrantID, openKeyGrant } from "./keygrant";
import { decodeNotifyPut, decodeNotifyReply, encodeNotifyPut, encodeNotifyReply, type NotifyPut, type NotifyReply } from "./notify";
import type { KeyEntry } from "./pairwrap";
import type { DeviceIdentity, RandomBytes } from "./identity";
import type { HubBindingInfo, MemberTransport, SendClipResult, SendFileResult } from "./member_session";
import { randomBytes as nobleRandomBytes } from "@noble/hashes/utils.js";

export class DeviceSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceSessionError";
  }
}

/** Capability bits from docs/protocol.md §9.2 used by the Android app. */
export const DeviceCapabilities = {
  Text: 1,
  FileDrop: 8,
  Relay: 16,
  Manifest: 32,
  Notify: 128,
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

/** Durable per-device sync state. Callers persist this between runs. */
export interface DeviceSessionState {
  nextSeq: number;
  keys: KeyEntry[];
  seenMessageIds: string[];
  seenEventIds: string[];
  peers: DevicePeerRecord[];
}

/** One decrypted ClipPut delivered to the device. Text is already decoded. */
export interface DeviceClipRecord {
  eventId: Uint8Array;
  origin: Uint8Array;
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
  name: string;
  mime?: string;
  size: number;
  blobId: Uint8Array;
  data: Uint8Array;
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
  seq?: number;
  recipients?: Uint8Array[];
  ttlMs?: number;
  envelopeTtlMs?: number;
  preview?: string;
  pinned?: boolean;
  sensitive?: boolean;
  timeoutMs?: number;
}

export interface DeviceSendClipOptions extends DeviceSendTextOptions {
  /** MIME hint stored in ClipPut (defaults to text/plain for sendText). */
  mime?: string;
}

export interface DeviceSendFileOptions {
  recipients?: Uint8Array[];
  envelopeTtlMs?: number;
  mime?: string;
  timeoutMs?: number;
  /** Hub file sends: "lazy" waits for FileAccept before uploading chunks. */
  uploadPolicy?: "eager" | "lazy";
  /** Direct-peer file sends only: resend chunks after a FileDone timeout (default 2). */
  directRetries?: number;
  /** Direct-peer sends only: abort between chunks and send FileCancel. */
  signal?: AbortSignal;
  /** Reuse a transfer id when retrying the same file in a new connection. */
  transferId?: Uint8Array;
  onProgress?: (uploadedChunks: number, totalChunks: number) => void;
  /** Eager transfer progress by plaintext bytes; used by the mobile share UI. */
  onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
}

/** Inputs the sender must supply when opening a native-prepared file stream. */
export interface PreparedFileContext {
  transferId: Uint8Array;
  epoch: number;
  knotKey: Uint8Array;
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
  knotKey: Uint8Array;
  nowMs: number;
  signal?: AbortSignal;
  onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void;
}

export interface PreparedFileDirectUploadResult {
  chunkCount: number;
  uploadedBytes: number;
}

/** Persisted receiver-side prefix used to resume a direct file after reconnect. */
export interface DeviceFileResumeState {
  manifest: Manifest;
  chunks: Map<number, Uint8Array>;
}

/**
 * Optional storage hook for cross-connection direct file resume. Supplying it
 * lets a new DeviceSession advertise already-received chunk ids in FileAccept
 * instead of asking the sender to start over.
 */
export interface DeviceFileResumeStore {
  load(sender: Uint8Array, transferId: Uint8Array): DeviceFileResumeState | undefined;
  save(sender: Uint8Array, transferId: Uint8Array, state: DeviceFileResumeState): void;
  remove(sender: Uint8Array, transferId: Uint8Array): void;
}

export interface DeviceSessionConfig {
  identity: DeviceIdentity;
  hub: HubBindingInfo;
  keys: KeyEntry[];
  nextSeq?: number;
  seenMessageIds?: string[];
  seenEventIds?: string[];
  peers?: DevicePeerRecord[];
  capabilities?: number | bigint;
  deviceName?: string;
  /** Protocol platform id (0 win, 1 mac, 2 linux, 3 android, 4 server, 5 web). */
  platform?: number;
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
  /** Clipboard kinds this caller can apply. Defaults to plain text only. */
  acceptedClipKinds?: number[];
  /**
   * Called for every verified ClipPut, including sensitive ones. A sensitive
   * record must be stored for manual confirmation by the caller, not written
   * to the clipboard automatically.
   */
  onClip?: (record: DeviceClipRecord) => void | Promise<void>;
  onClipPin?: (record: { eventId: Uint8Array; pinned: boolean }) => void | Promise<void>;
  onClipDelete?: (eventId: Uint8Array) => void | Promise<void>;
  onNotification?: (record: DeviceNotification) => void | Promise<void>;
  onNotificationReply?: (record: DeviceNotificationReply) => void | Promise<void>;
  /** Called after an incoming FileOffer's bytes are fully verified. Defaults to dropping the data. */
  onFileReceived?: (record: DeviceFileRecord) => void | Promise<void>;
  /** Upper bound for one incoming file (default 128 MiB). */
  maxIncomingFileBytes?: number;
  /** Max incoming files downloading concurrently; further offers queue. 0 = unlimited. */
  maxConcurrentIncomingFiles?: number;
  /** Remote clips older than this are stored but not written to the clipboard. 0 = always apply. */
  autoApplyMaxAgeMs?: number;
  /** Optional persistence hook for direct-peer resume across connections. */
  fileResumeStore?: DeviceFileResumeStore;
  onStateChange?: (state: DeviceSessionState) => void;
  /** Called after the hub's authoritative DevList replaces the peer table. */
  onDevicesChanged?: (peers: DevicePeerRecord[]) => void;
  onError?: (error: Error) => void;
}

interface PendingAck {
  resolve: () => void;
  reject: (err: Error) => void;
}

interface PendingFile {
  transferId: Uint8Array;
  resolve: (done: FileDone) => void;
  reject: (err: Error) => void;
  /** Direct-peer transfers wait for FileAccept before streaming chunks. */
  resolveAccept?: (accept: FileAccept) => void;
  rejectAccept?: (err: Error) => void;
  /** Direct peer used for FileCancel from cancelFile(). */
  peer?: Uint8Array;
}

interface IncomingFile {
  transferId: Uint8Array;
  sender: Uint8Array;
  offer: FileOffer;
  manifest?: Manifest;
  chunks: Map<number, Uint8Array>;
  finalizing: boolean;
  /** True once this transfer has a concurrent-download slot and asked for chunks. */
  started?: boolean;
}

const DEFAULT_MAX_INCOMING_FILE_BYTES = 128 * 1024 * 1024;

const MAX_SEEN = 5000;

function hexBytes(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined, what: string): Promise<T> {
  if (timeoutMs === undefined || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeviceSessionError(`device: timeout waiting for ${what}`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DeviceSessionError("device: file transfer cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(new DeviceSessionError("device: file transfer cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (err) => { signal.removeEventListener("abort", onAbort); reject(err); },
    );
  });
}

function capabilityNumber(value: unknown): number | bigint {
  return typeof value === "number" || typeof value === "bigint" ? value : 0;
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

function manifestShapeMatches(a: Manifest, b: Manifest): boolean {
  if (a.version !== b.version || a.name !== b.name || a.size !== b.size || a.epoch !== b.epoch ||
      a.chunker !== b.chunker || a.compress !== b.compress || a.chunks.length !== b.chunks.length) return false;
  for (let i = 0; i < a.chunks.length; i++) {
    const x = a.chunks[i], y = b.chunks[i];
    if (x.offset !== y.offset || x.len !== y.len || x.plainLen !== y.plainLen ||
        !equalBytes(x.chunkId, y.chunkId) || !equalBytes(x.cid, y.cid)) return false;
  }
  return true;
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
  private readonly onClipPin?: (record: { eventId: Uint8Array; pinned: boolean }) => void | Promise<void>;
  private readonly onClipDelete?: (eventId: Uint8Array) => void | Promise<void>;
  private readonly onNotification?: (record: DeviceNotification) => void | Promise<void>;
  private readonly onNotificationReply?: (record: DeviceNotificationReply) => void | Promise<void>;
  private readonly onFileReceived?: (record: DeviceFileRecord) => void | Promise<void>;
  private readonly maxIncomingFileBytes: number;
  private maxConcurrentIncomingFiles: number;
  private autoApplyMaxAgeMs: number;
  private readonly incomingQueue: string[] = [];
  private readonly fileResumeStore?: DeviceFileResumeStore;
  private readonly directPeer: boolean;
  private readonly onStateChange?: (state: DeviceSessionState) => void;
  private readonly onDevicesChanged?: (peers: DevicePeerRecord[]) => void;
  private readonly onError?: (error: Error) => void;

  private readonly keys = new Map<number, Uint8Array>();
  private readonly peers = new Map<string, DevicePeerRecord>();
  private readonly seenMessageSet = new Set<string>();
  private readonly seenEventSet = new Set<string>();
  private readonly clipOutcomes = new Map<string, { result: number; reason?: string; appliedAtMs: number }>();
  private seenMessages: string[];
  private seenEvents: string[];
  private readonly pendingAcks = new Map<string, PendingAck>();
  private readonly pendingFiles = new Map<string, PendingFile>();
  private readonly incomingFiles = new Map<string, IncomingFile>();

  private nextSeq: number;
  private running = false;
  private closed = false;
  private loopPromise: Promise<void> | null = null;
  private lastError: Error | null = null;

  private constructor(
    config: DeviceSessionConfig,
    transport: MemberTransport,
    random: RandomBytes,
    now: () => number,
  ) {
    this.identity = config.identity;
    this.hub = config.hub;
    this.transport = transport;
    this.random = random;
    this.now = now;
    this.capabilities = config.capabilities ?? (DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest);
    this.platform = config.platform ?? 3;
    this.acceptedClipKinds = new Set(config.acceptedClipKinds ?? [ClipKind.Text]);
    this.onClip = config.onClip;
    this.onClipPin = config.onClipPin;
    this.onClipDelete = config.onClipDelete;
    this.onNotification = config.onNotification;
    this.onNotificationReply = config.onNotificationReply;
    this.onFileReceived = config.onFileReceived;
    this.maxIncomingFileBytes = config.maxIncomingFileBytes ?? DEFAULT_MAX_INCOMING_FILE_BYTES;
    const incomingLimit = Number(config.maxConcurrentIncomingFiles ?? 0);
    this.maxConcurrentIncomingFiles = Number.isFinite(incomingLimit) && incomingLimit > 0 ? Math.floor(incomingLimit) : 0;
    const maxAge = Number(config.autoApplyMaxAgeMs ?? 0);
    this.autoApplyMaxAgeMs = Number.isFinite(maxAge) && maxAge > 0 ? Math.floor(maxAge) : 0;
    this.fileResumeStore = config.fileResumeStore;
    this.directPeer = config.directPeer ?? false;
    this.onStateChange = config.onStateChange;
    this.onDevicesChanged = config.onDevicesChanged;
    this.onError = config.onError;
    this.nextSeq = config.nextSeq ?? 1;
    this.seenMessages = [];
    this.seenEvents = [];
    for (const entry of config.keys) this.keys.set(entry.epoch, entry.key.slice());
    if (this.keys.size === 0) throw new DeviceSessionError("device: at least one epoch key is required");
    for (const peer of config.peers ?? []) {
      if (peer.deviceId.length !== 16 || equalBytes(peer.deviceId, this.identity.deviceId)) continue;
      this.peers.set(hexBytes(peer.deviceId), clonePeer(peer));
    }
    for (const id of config.seenMessageIds ?? []) this.remember(this.seenMessageSet, this.seenMessages, id);
    for (const id of config.seenEventIds ?? []) this.remember(this.seenEventSet, this.seenEvents, id);
  }

  static async connect(config: DeviceSessionConfig): Promise<DeviceSession> {
    if (config.identity.deviceId.length !== 16 || config.hub.deviceId.length !== 16 || config.hub.knotId.length !== 16) {
      throw new DeviceSessionError("device: invalid identity/hub binding lengths");
    }
    const random = config.random ?? nobleRandomBytes;
    const now = config.nowMs ?? (() => Date.now());
    let transport = config.transport;
    if (!transport) {
      const capabilities = config.capabilities
        ?? (DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest);
      const clientConfig: WssClientConfig = {
        identity: config.identity, capabilities, random,
        peerLookup: (id) => equalBytes(id, config.hub.deviceId) ? config.hub.ed25519Public : undefined,
      };
      const client = await WssClient.connect(config.hub.url, clientConfig);
      if (!equalBytes(client.result.peerDeviceId, config.hub.deviceId)) {
        client.close();
        throw new DeviceSessionError("device: connected hub device_id does not match the saved binding");
      }
      transport = client;
    } else if (!equalBytes(transport.result.peerDeviceId, config.hub.deviceId)) {
      throw new DeviceSessionError("device: transport peer device_id does not match the saved binding");
    }
    const session = new DeviceSession(config, transport, random, now);
    transport.setChunkHandler((payload) => session.receiveChunkFrame(payload));
    if (config.deviceName) session.announceProfile(config.deviceName);
    return session;
  }

  /** Starts the single receive pump. Without it, only receiveOnce() works. */
  start(): void {
    if (this.closed) throw new DeviceSessionError("device: session is closed");
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
  }

  /** Wait for one inbound message and dispatch it. Useful in tests and for a caller-owned pump. */
  async receiveOnce(): Promise<void> {
    if (this.closed) throw new DeviceSessionError("device: session is closed");
    const message = await this.transport.receiveMessage();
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
    try { this.onError?.(err); } catch { /* a reporting callback must not stop the pump */ }
  }

  private announceProfile(name: string): void {
    this.transport.sendControl(MessageTypes.MemberProfile, new Map<number, any>([
      [1, name], [2, this.platform], [3, this.capabilities],
    ]));
  }

  get nextSequence(): number { return this.nextSeq; }
  get isRunning(): boolean { return this.running; }
  get error(): Error | null { return this.lastError; }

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

  /** A defensive snapshot of the durable sync state. */
  stateSnapshot(): DeviceSessionState {
    return {
      nextSeq: this.nextSeq,
      keys: [...this.keys.entries()].map(([epoch, key]) => ({ epoch, key: key.slice() })),
      seenMessageIds: this.seenMessages.slice(),
      seenEventIds: this.seenEvents.slice(),
      peers: this.devices().map(clonePeer),
    };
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

  /** Known members from the latest DevList (self excluded), in DevList order. */
  devices(): DevicePeerRecord[] {
    return [...this.peers.values()].map(clonePeer);
  }

  private emitState(): void {
    if (!this.onStateChange) return;
    try { this.onStateChange(this.stateSnapshot()); } catch (err) { this.noteError(err); }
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
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (timer !== undefined) clearTimeout(timer);
        this.pendingAcks.delete(key);
      };
      const waiter: PendingAck = {
        resolve: () => { finish(); resolve(); },
        reject: (err) => { finish(); reject(err); },
      };
      this.pendingAcks.set(key, waiter);
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => waiter.reject(new DeviceSessionError("device: timeout waiting for EnvelopeAck")), timeoutMs);
      }
    });
  }

  /** Broadcast a signed ClipPin/ClipDelete control for one event id. */
  private async sendClipControl(controlType: number, body: Uint8Array, options: {timeoutMs?: number; recipients?: Uint8Array[]} = {}): Promise<void> {
    this.ensureRunning();
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: 0, recipients: options.recipients ?? [],
      bodyType: controlType,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.transport.sendEnvelope(encodeEnvelope(env));
    await ack;
  }

  async sendClipPin(eventId: Uint8Array, pinned: boolean, options: {timeoutMs?: number; recipients?: Uint8Array[]} = {}): Promise<void> {
    await this.sendClipControl(MessageTypes.ClipPin, encodeClipPin({eventId, pinned}), options);
  }

  async sendClipDelete(eventId: Uint8Array, options: {timeoutMs?: number; recipients?: Uint8Array[]} = {}): Promise<void> {
    await this.sendClipControl(MessageTypes.ClipDelete, encodeClipDelete({eventId}), options);
  }

  /** Publish a text ClipPut and wait for the hub's EnvelopeAck. */
  async sendText(text: string, options: DeviceSendTextOptions = {}): Promise<SendClipResult> {
    const textBytes = new TextEncoder().encode(text);
    const preview = options.preview ?? (text.length > 0 ? [...text].slice(0, 200).join("") : undefined);
    return this.sendClip(ClipKind.Text, textBytes, { ...options, preview, mime: "text/plain" });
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
      throw new DeviceSessionError("device: seq must be a non-negative safe integer");
    }
    const eventId = uuidV7(now, this.random(10));
    const msgId = uuidV7(now, this.random(10));
    const cid = contentId(kind, payload);
    const clip: ClipPut = {
      eventId, origin: this.identity.deviceId.slice(), seq, createdAtMs: now, contentId: cid,
      kind, payload: { inline: payload.slice(), len: payload.length },
      sensitive: options.sensitive ?? false, preview: options.preview, mime: options.mime,
      pinned: options.pinned ?? false, ttlMs: options.ttlMs ?? 0, ts: now, schema: 1,
    };
    const body = encodeClipPut(clip);
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [],
      bodyType: MessageTypes.ClipPut,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.transport.sendEnvelope(encodeEnvelope(env));
    this.nextSeq = Math.max(this.nextSeq + 1, seq + 1);
    this.emitState();
    await ack;
    return { msgId, eventId, seq, epoch, contentId: cid };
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
    if (typeof this.transport.sendChunkFrame !== "function") {
      throw new DeviceSessionError("device: transport cannot upload chunks");
    }
    if (this.directPeer) {
      const peer = this.peers.get(hexBytes(this.hub.deviceId));
      if (peer && (Number(peer.capabilities) & DeviceCapabilities.FileDrop) === 0) {
        throw new DeviceSessionError("device: direct peer does not advertise FILE_DROP");
      }
    }
    if (this.pendingFiles.size > 0) {
      throw new DeviceSessionError("device: another file transfer is in progress");
    }
    const now = this.now();
    const epoch = this.currentEpoch();
    const knotKey = this.keyForEpoch(epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError("device: random source returned too few bytes");
    const parts = fastCdcSplit(data);
    const refs: ChunkRef[] = [];
    const frames: Uint8Array[] = [];
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const sealed = sealChunk(knotKey, transferId, i, offset, part);
      frames.push(encodeChunkFrame({
        transferId, index: i, offset, chunkLen: sealed.ciphertext.length, chunk: sealed.ciphertext,
      }));
      refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
      offset += part.length;
    }
    const lazy = this.directPeer || options.uploadPolicy === "lazy";
    if (!lazy) {
      for (let i = 0; i < frames.length; i++) {
        const pending = this.transport.sendChunkFrame(frames[i]);
        if (pending) await withAbort(pending, options.signal);
        options.onProgress?.(i + 1, frames.length);
        options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
      }
    }
    const manifest = {
      version: 1, name, size: data.length, chunker: CHUNKER_FASTCDC, epoch, chunks: refs,
      mime: options.mime, createdAtMs: now, compress: COMPRESS_NONE,
    };
    const manifestBytes = encodeManifest(manifest);
    const manifestDigest = computeManifestId(manifest);
    const offer: FileOffer = {
      transferId, name, size: data.length, mime: options.mime, manifestDigest, chunkCount: refs.length,
      chunks: refs, manifest: manifestBytes, compress: COMPRESS_NONE, mode: 0,
      keepSeed: false, ttlMs: 0,
    };
    const offerBody = encodeFileOffer(offer);
    const msgId = uuidV7(now, this.random(10));
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [],
      bodyType: MessageTypes.FileOffer, threadId: transferId.slice(),
    };
    const env = sealEnvelopeCBOR(header, knotKey, this.identity.ed25519Seed, offerBody);
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => { resolveOutcome = resolve; rejectOutcome = reject; });
    // Keep the promise observed even if the ack path fails first.
    outcome.catch(() => undefined);
    let accepted: Promise<FileAccept> | undefined;
    let resolveAccept: ((accept: FileAccept) => void) | undefined;
    let rejectAccept: ((err: Error) => void) | undefined;
    if (lazy) {
      accepted = new Promise<FileAccept>((resolve, reject) => { resolveAccept = resolve; rejectAccept = reject; });
      accepted.catch(() => undefined);
    }
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(), resolve: resolveOutcome, reject: rejectOutcome, resolveAccept, rejectAccept,
      peer: this.directPeer ? this.hub.deviceId.slice() : undefined,
    });
    const ensureNotAborted = (): void => {
      if (options.signal?.aborted) throw new DeviceSessionError("device: file transfer cancelled");
    };
    try {
      const ack = this.waitForAck(msgId, options.timeoutMs);
      this.transport.sendEnvelope(encodeEnvelope(env));
      await ack;
      let done: FileDone;
      if (this.directPeer) {
        const directTimeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
        let accept = await withTimeout(accepted!, directTimeoutMs, "FileAccept");
        if (!accept.accept) throw new DeviceSessionError("device: file offer was rejected");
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
            if (pending) await withAbort(pending, options.signal);
            options.onProgress?.(have.size + sentThisRound, frames.length);
            options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
          }
          try {
            completed = await withTimeout(outcome, directTimeoutMs, "FileDone");
            break;
          } catch (err) {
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
            this.transport.sendEnvelope(encodeEnvelope(env));
            accept = await withTimeout(retryAccept, directTimeoutMs, "FileAccept");
            if (!accept.accept) throw new DeviceSessionError("device: file offer was rejected");
          }
        }
        if (!completed) throw new DeviceSessionError("device: direct file send ended without FileDone");
        done = completed;
      } else {
        if (lazy) {
          const accept = await withTimeout(accepted!, options.timeoutMs, "FileAccept");
          if (!accept.accept) throw new DeviceSessionError("device: file offer was rejected");
          for (let i = 0; i < frames.length; i++) {
            const pending = this.transport.sendChunkFrame!(frames[i]);
            if (pending) await withAbort(pending, options.signal);
            options.onProgress?.(i + 1, frames.length);
            options.onBytesProgress?.(refs[i].offset + refs[i].len, data.length);
          }
        }
        done = await withTimeout(outcome, options.timeoutMs, "FileDone");
      }
      if (!done.ok) throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ""}`);
      return {
        msgId, transferId: transferId.slice(), name, size: data.length, chunkCount: refs.length,
        manifestDigest, blobId: done.blobId.slice(), epoch,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError("device: file transfer cancelled");
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      for (const ref of refs) ref.cid.fill(0);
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
    if (typeof this.transport.sendChunkFrame !== "function") {
      throw new DeviceSessionError("device: transport cannot upload chunks");
    }
    if (this.directPeer || options.uploadPolicy === "lazy") {
      throw new DeviceSessionError("device: streaming file send requires an eager hub upload");
    }
    if (this.pendingFiles.size > 0) {
      throw new DeviceSessionError("device: another file transfer is in progress");
    }
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new DeviceSessionError("device: invalid file size");
    }
    const now = this.now();
    const epoch = this.currentEpoch();
    const knotKey = this.keyForEpoch(epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError("device: random source returned too few bytes");
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => { resolveOutcome = resolve; rejectOutcome = reject; });
    outcome.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(), resolve: resolveOutcome, reject: rejectOutcome,
    });
    const refs: ChunkRef[] = [];
    let offset = 0;
    let index = 0;
    try {
      const chunker = new StreamingFastCdc();
      let lastYieldAt = Date.now();
      const upload = async (part: Uint8Array): Promise<void> => {
        if (options.signal?.aborted) throw new DeviceSessionError("device: file transfer cancelled");
        const sealed = sealChunk(knotKey, transferId, index, offset, part);
        const pending = this.transport.sendChunkFrame!(encodeChunkFrame({
          transferId, index, offset, chunkLen: sealed.ciphertext.length, chunk: sealed.ciphertext,
        }));
        refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
        offset += part.length;
        index += 1;
        if (pending) await withAbort(pending, options.signal);
        options.onBytesProgress?.(offset, size);
        if (Date.now() - lastYieldAt >= 8) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          lastYieldAt = Date.now();
        }
      };
      for await (const piece of source) {
        if (!(piece instanceof Uint8Array)) {
          throw new DeviceSessionError("device: file stream yielded a non-byte chunk");
        }
        if (piece.length === 0) continue;
        for (const part of chunker.push(piece)) await upload(part);
      }
      for (const part of chunker.finish()) await upload(part);
      if (offset !== size) {
        throw new DeviceSessionError(`device: file stream yielded ${offset} bytes, declared size is ${size}`);
      }
      if (options.signal?.aborted) throw new DeviceSessionError("device: file transfer cancelled");

      const manifest = {
        version: 1, name, size, chunker: CHUNKER_FASTCDC, epoch, chunks: refs,
        mime: options.mime, createdAtMs: now, compress: COMPRESS_NONE,
      };
      const manifestBytes = encodeManifest(manifest);
      const manifestDigest = computeManifestId(manifest);
      const offer: FileOffer = {
        transferId, name, size, mime: options.mime, manifestDigest, chunkCount: refs.length,
        chunks: refs, manifest: manifestBytes, compress: COMPRESS_NONE, mode: 0,
        keepSeed: false, ttlMs: 0,
      };
      const offerBody = encodeFileOffer(offer);
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
        sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer, threadId: transferId.slice(),
      };
      const env = sealEnvelopeCBOR(header, knotKey, this.identity.ed25519Seed, offerBody);
      const ack = this.waitForAck(msgId, options.timeoutMs);
      this.transport.sendEnvelope(encodeEnvelope(env));
      await withAbort(ack, options.signal);
      const done = await withAbort(withTimeout(outcome, options.timeoutMs, "FileDone"), options.signal);
      if (!done.ok) throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ""}`);
      options.onProgress?.(refs.length, refs.length);
      return {
        msgId, transferId: transferId.slice(), name, size, chunkCount: refs.length,
        manifestDigest, blobId: done.blobId.slice(), epoch,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError("device: file transfer cancelled");
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      for (const ref of refs) ref.cid.fill(0);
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
    if (typeof this.transport.sendChunkFrame !== "function") {
      throw new DeviceSessionError("device: transport cannot upload chunks");
    }
    if (this.directPeer || options.uploadPolicy === "lazy") {
      throw new DeviceSessionError("device: prepared file send requires an eager hub upload");
    }
    if (this.pendingFiles.size > 0) {
      throw new DeviceSessionError("device: another file transfer is in progress");
    }
    const now = this.now();
    const epoch = this.currentEpoch();
    const knotKey = this.keyForEpoch(epoch);
    const transferId = options.transferId ? options.transferId.slice() : this.random(16);
    if (transferId.length !== 16) throw new DeviceSessionError("device: random source returned too few bytes");
    const transferKey = hexBytes(transferId);
    let outcome: Promise<FileDone>;
    let resolveOutcome!: (done: FileDone) => void;
    let rejectOutcome!: (err: Error) => void;
    outcome = new Promise<FileDone>((resolve, reject) => { resolveOutcome = resolve; rejectOutcome = reject; });
    outcome.catch(() => undefined);
    this.pendingFiles.set(transferKey, {
      transferId: transferId.slice(), resolve: resolveOutcome, reject: rejectOutcome,
    });
    let prepared: PreparedFileChunks | undefined;
    let uploadedBytes = 0;
    let chunkCount = 0;
    let lastYieldAt = Date.now();
    try {
      prepared = await open({ transferId: transferId.slice(), epoch, knotKey, nowMs: now });
      const declaredSize = prepared.size;
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
        throw new DeviceSessionError("device: invalid prepared file size");
      }
      let uploadedDirectly = false;
      if (prepared.uploadDirect) {
        const direct = await prepared.uploadDirect(this.transport, {
          transferId: transferId.slice(), epoch, knotKey, nowMs: now,
          signal: options.signal, onBytesProgress: options.onBytesProgress,
        });
        if (direct) {
          if (!Number.isSafeInteger(direct.chunkCount) || direct.chunkCount < 0 ||
              !Number.isSafeInteger(direct.uploadedBytes) || direct.uploadedBytes < 0) {
            throw new DeviceSessionError("device: prepared file returned invalid upload counts");
          }
          uploadedBytes = direct.uploadedBytes;
          chunkCount = direct.chunkCount;
          uploadedDirectly = true;
        }
      }
      if (!uploadedDirectly) {
        for (;;) {
          if (options.signal?.aborted) throw new DeviceSessionError("device: file transfer cancelled");
          const next = await prepared.nextFrame();
          if (!next) break;
          if (!(next.frame instanceof Uint8Array) || next.frame.length === 0 || next.plainLen <= 0) {
            throw new DeviceSessionError("device: prepared file yielded an invalid chunk");
          }
          const pending = this.transport.sendChunkFrame!(next.frame);
          if (pending) await withAbort(pending, options.signal);
          chunkCount += 1;
          uploadedBytes += next.plainLen;
          options.onBytesProgress?.(uploadedBytes, declaredSize);
          if (Date.now() - lastYieldAt >= 8) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            lastYieldAt = Date.now();
          }
        }
      }
      if (uploadedBytes !== declaredSize) {
        throw new DeviceSessionError(`device: prepared file yielded ${uploadedBytes} bytes, declared size is ${declaredSize}`);
      }
      if (uploadedDirectly) options.onBytesProgress?.(uploadedBytes, declaredSize);
      if (options.signal?.aborted) throw new DeviceSessionError("device: file transfer cancelled");
      const finished = await prepared.finish({ name, mime: options.mime, epoch, createdAtMs: now });
      if (finished.size !== declaredSize || finished.chunkCount !== chunkCount) {
        throw new DeviceSessionError("device: prepared file manifest does not match its chunks");
      }
      const manifestDigest = manifestId(finished.manifest);
      const offer: FileOffer = {
        transferId, name, size: declaredSize, mime: options.mime, manifestDigest, chunkCount,
        manifest: finished.manifest, compress: COMPRESS_NONE, mode: 0,
        keepSeed: false, ttlMs: 0,
      };
      const offerBody = encodeFileOffer(offer);
      const msgId = uuidV7(now, this.random(10));
      const header: EnvelopeHeader = {
        knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
        sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer, threadId: transferId.slice(),
      };
      const env = sealEnvelopeCBOR(header, knotKey, this.identity.ed25519Seed, offerBody);
      const ack = this.waitForAck(msgId, options.timeoutMs);
      this.transport.sendEnvelope(encodeEnvelope(env));
      await withAbort(ack, options.signal);
      const done = await withAbort(withTimeout(outcome, options.timeoutMs, "FileDone"), options.signal);
      if (!done.ok) throw new DeviceSessionError(`device: file transfer failed${done.reason ? `: ${done.reason}` : ""}`);
      options.onProgress?.(chunkCount, chunkCount);
      return {
        msgId, transferId: transferId.slice(), name, size: declaredSize, chunkCount,
        manifestDigest, blobId: done.blobId.slice(), epoch,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        this.cancelFile(transferId);
        throw new DeviceSessionError("device: file transfer cancelled");
      }
      throw err;
    } finally {
      this.pendingFiles.delete(transferKey);
      if (prepared) {
        try { await prepared.close(); } catch { /* best effort cleanup */ }
      }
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
    if (pending) {
      const peer = pending.peer ?? this.hub.deviceId;
      this.pendingFiles.delete(key);
      const err = new DeviceSessionError("device: file transfer cancelled");
      pending.reject(err);
      pending.rejectAccept?.(err);
      const cancel: FileCancel = { transferId: transferId.slice(), reason: CancelReason.Cancelled };
      void this.sendFileBody(peer, MessageTypes.FileCancel, encodeFileCancel(cancel), transferId)
        .catch((failure) => this.noteError(failure));
      return true;
    }
    const incoming = this.incomingFiles.get(key);
    if (incoming) {
      this.forgetIncoming(key);
      this.pumpIncomingFiles();
      return true;
    }
    return false;
  }

  /** Publish a notification mirror record (NotifyPut) and await EnvelopeAck. */
  async sendNotification(put: NotifyPut, options: DeviceSendNotificationOptions = {}): Promise<DeviceNotificationSendResult> {
    this.ensureRunning();
    const body = encodeNotifyPut(put);
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [],
      bodyType: MessageTypes.NotifyPut, threadId: put.id.length === 16 ? put.id.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.transport.sendEnvelope(encodeEnvelope(env));
    await ack;
    return {msgId, epoch};
  }

  /** Reply to a notification; the Envelope is addressed only to its origin device. */
  async sendNotificationReply(
    notificationId: Uint8Array, text: string, originDeviceId: Uint8Array,
    options: {timeoutMs?: number; envelopeTtlMs?: number} = {},
  ): Promise<DeviceNotificationSendResult> {
    this.ensureRunning();
    if (originDeviceId.length !== 16) throw new DeviceSessionError("device: notification origin must be 16 bytes");
    const reply: NotifyReply = {notificationId: notificationId.slice(), text, sentAtMs: this.now()};
    const body = encodeNotifyReply(reply);
    const now = this.now();
    const msgId = uuidV7(now, this.random(10));
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: [originDeviceId.slice()],
      bodyType: MessageTypes.NotifyReply, threadId: notificationId.length === 16 ? notificationId.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    const ack = this.waitForAck(msgId, options.timeoutMs);
    this.transport.sendEnvelope(encodeEnvelope(env));
    await ack;
    return {msgId, epoch};
  }

  private ensureRunning(): void {
    if (this.closed) throw new DeviceSessionError("device: session is closed");
    if (!this.running) throw new DeviceSessionError("device: receive pump is not running; call start() first");
  }

  private handleKeyGrant(payload: Uint8Array): void {
    const grant = decodeKeyGrant(payload);
    if (!equalBytes(grant.knotId, this.hub.knotId) || !equalBytes(grant.grantTo, this.identity.deviceId)) return;
    const entries = openKeyGrant(grant, this.identity.x25519Private);
    for (const entry of entries) this.keys.set(entry.epoch, entry.key.slice());
    this.emitState();
    this.transport.sendControl(MessageTypes.KeyAck, new Map<number, any>([
      [1, grant.epoch], [2, keyGrantID(grant)],
    ]));
  }

  private async handleEnvelope(payload: Uint8Array): Promise<void> {
    const env = decodeEnvelope(payload);
    let routed = true;
    try {
      await this.routeEnvelope(env);
    } catch (err) {
      routed = false;
      this.noteError(err);
    } finally {
      try { this.transport.sendDeliveredAck([env.msgId]); } catch (err) { this.noteError(err); }
      if (this.directPeer) {
        try {
          if (routed) {
            this.transport.sendControl(MessageTypes.EnvelopeAck, new Map<number, any>([
              [1, env.msgId.slice()], [2, this.now()],
            ]));
          } else {
            this.transport.sendControl(MessageTypes.EnvelopeReject, new Map<number, any>([
              [1, env.msgId.slice()], [2, 0x0105], [3, "peer envelope rejected"],
            ]));
          }
        } catch (err) { this.noteError(err); }
      }
    }
  }

  private async routeEnvelope(env: Envelope): Promise<void> {
    if (!equalBytes(env.knotId, this.hub.knotId)) return;
    const key = this.keys.get(env.epoch);
    if (!key) return;
    if (equalBytes(env.sender, this.identity.deviceId)) return;
    const peer = this.peers.get(hexBytes(env.sender));
    if (!peer || !peer.idPub || peer.idPub.length !== 32) return;
    const opened = openEnvelope(env, key, peer.idPub);
    switch (env.bodyType) {
      case MessageTypes.ClipPut:
        await this.acceptClipPut(env, opened.msgBytes);
        return;
      case MessageTypes.FileOffer:
        await this.handleFileOffer(env, opened.msgBytes);
        return;
      case MessageTypes.FileAccept:
        this.handleFileAccept(opened.msgBytes);
        return;
      case MessageTypes.FileDone:
        this.handleFileDone(opened.msgBytes);
        return;
      case MessageTypes.FileCancel:
        this.handleFileCancel(opened.msgBytes);
        return;
      case MessageTypes.ClipPin: {
        const pin = decodeClipPin(opened.msgBytes);
        if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
        this.rememberMessage(env.msgId);
        if (this.onClipPin) await this.onClipPin({eventId: pin.eventId.slice(), pinned: pin.pinned});
        return;
      }
      case MessageTypes.ClipDelete: {
        const del = decodeClipDelete(opened.msgBytes);
        if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
        this.rememberMessage(env.msgId);
        if (this.onClipDelete) await this.onClipDelete(del.eventId.slice());
        return;
      }
      case MessageTypes.NotifyPut:
        await this.handleNotificationPut(env, opened.msgBytes);
        return;
      case MessageTypes.NotifyReply:
        await this.handleNotificationReply(env, opened.msgBytes);
        return;
      default:
        return;
    }
  }

  private async acceptClipPut(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    const clip = decodeClipPut(msgBytes);
    if (!equalBytes(clip.origin, env.sender)) throw new DeviceSessionError("device: ClipPut origin does not match envelope sender");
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
    const eventSeen = this.seenEventSet.has(hexBytes(clip.eventId));
    if (messageSeen || eventSeen) {
      const prior = this.clipOutcomes.get(outcomeKey);
      if (prior) {
        this.sendClipAck(env, clip, prior.result, prior.reason, prior.appliedAtMs);
        return;
      }
      if (!clip.sensitive) {
        this.sendClipAck(env, clip, ClipAckResult.Skipped,
          messageSeen ? "duplicate or already handled" : "duplicate event");
        return;
      }
      // Older app builds marked sensitive clips as seen while dropping them.
      // Let the handler see them again; it ignores events already in history.
    }
    const freshMessage = this.rememberMessage(env.msgId);
    this.rememberEvent(clip.eventId);
    if (freshMessage) this.emitState();
    if (clip.payload.inline === undefined) {
      sendOutcome(ClipAckResult.Skipped, "unsupported clip kind or payload");
      return;
    }
    if (!this.acceptedClipKinds.has(clip.kind)) {
      sendOutcome(ClipAckResult.Skipped, "unsupported clip kind");
      return;
    }
    if (!this.onClip) {
      sendOutcome(ClipAckResult.Skipped, "no clipboard handler configured");
      return;
    }
    const text = clip.kind === ClipKind.Text ? new TextDecoder().decode(clip.payload.inline) : "";
    const record: DeviceClipRecord = {
      eventId: clip.eventId.slice(), origin: clip.origin.slice(), seq: Number(clip.seq),
      contentId: clip.contentId.slice(), createdAtMs: clip.createdAtMs, receivedAtMs: this.now(),
      kind: clip.kind, text, inline: clip.payload.inline.slice(),
      preview: clip.preview, mime: clip.mime, sensitive: clip.sensitive, pinned: clip.pinned,
    };
    const stale = this.autoApplyMaxAgeMs > 0 && clip.createdAtMs > 0 &&
      this.now() - clip.createdAtMs > this.autoApplyMaxAgeMs;
    try {
      await this.onClip(record);
      if (clip.sensitive) {
        sendOutcome(ClipAckResult.Stored, "sensitive: stored; manual confirmation required");
      } else if (stale) {
        sendOutcome(ClipAckResult.Stored, "stale clipboard backlog; stored to history only");
      } else {
        sendOutcome(ClipAckResult.Applied);
      }
    } catch (err) {
      this.noteError(err);
      sendOutcome(ClipAckResult.Failed,
        clip.sensitive ? "sensitive clip store failed" : "clipboard apply failed");
    }
  }

  private sendClipAck(env: Envelope, clip: ClipPut, result: number, reason?: string, appliedAtMs = this.now()): void {
    const key = this.keys.get(env.epoch);
    if (!key) return;
    const ack: ClipAck = {
      eventId: clip.eventId.slice(), origin: clip.origin.slice(), seq: clip.seq,
      result, reason, appliedAtMs,
    };
    const now = this.now();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch: env.epoch, sender: this.identity.deviceId.slice(),
      msgId: uuidV7(now, this.random(10)), sentAtMs: now, ttlMs: 0,
      recipients: [clip.origin.slice()], bodyType: MessageTypes.ClipAck,
    };
    const ackEnv = sealEnvelopeCBOR(header, key, this.identity.ed25519Seed, encodeClipAck(ack));
    this.transport.sendEnvelope(encodeEnvelope(ackEnv));
  }

  private async sendFileBody(
    recipient: Uint8Array, bodyType: number, body: Uint8Array, threadId: Uint8Array,
  ): Promise<void> {
    const now = this.now();
    const epoch = this.currentEpoch();
    const msgId = uuidV7(now, this.random(10));
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: 0, recipients: [recipient.slice()], bodyType,
      threadId: threadId.length === 16 ? threadId.slice() : undefined,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    this.transport.sendEnvelope(encodeEnvelope(env));
  }

  /** Remove an incoming transfer from the map and wait queue (caller pumps slots). */
  private forgetIncoming(keyHex: string): void {
    const state = this.incomingFiles.get(keyHex);
    this.incomingFiles.delete(keyHex);
    const queued = this.incomingQueue.indexOf(keyHex);
    if (queued >= 0) this.incomingQueue.splice(queued, 1);
    if (state) this.fileResumeStore?.remove(state.sender, state.transferId);
  }

  private async rejectIncoming(state: IncomingFile, reason: string): Promise<void> {
    this.forgetIncoming(hexBytes(state.transferId));
    const accept: FileAccept = {
      transferId: state.transferId.slice(), accept: false, needManifest: false,
      have: [], reason, concurrency: 1,
    };
    await this.sendFileBody(state.sender, MessageTypes.FileAccept, encodeFileAccept(accept), state.transferId);
    this.pumpIncomingFiles();
  }

  private async failIncoming(state: IncomingFile, reason: CancelReason): Promise<void> {
    this.forgetIncoming(hexBytes(state.transferId));
    const cancel: FileCancel = {transferId: state.transferId.slice(), reason};
    await this.sendFileBody(state.sender, MessageTypes.FileCancel, encodeFileCancel(cancel), state.transferId);
    this.pumpIncomingFiles();
  }

  private sendChunkFetch(fetch: ChunkFetch): void {
    const body = encodeChunkFetch(fetch);
    const fields = asMap(decodeCbor(body)) as Map<number, any>;
    this.transport.sendControl(MessageTypes.ChunkFetch, fields);
  }

  private async handleFileOffer(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    let offer: FileOffer;
    try { offer = decodeFileOffer(msgBytes); } catch (err) { this.noteError(err); return; }
    const keyHex = hexBytes(offer.transferId);
    let state = this.incomingFiles.get(keyHex);
    if (state && !equalBytes(state.sender, env.sender)) return;
    if (!state) {
      if (!this.keys.has(env.epoch)) return;
      state = {
        transferId: offer.transferId.slice(), sender: env.sender.slice(), offer,
        chunks: new Map(), finalizing: false,
      };
      this.incomingFiles.set(keyHex, state);
    } else {
      state.offer = offer;
    }
    if (offer.compress !== COMPRESS_NONE) { await this.rejectIncoming(state, "unsupported"); return; }
    if (offer.size > this.maxIncomingFileBytes) { await this.rejectIncoming(state, "too large"); return; }

    if (!offer.manifest) {
      const accept: FileAccept = {
        transferId: state.transferId.slice(), accept: true, needManifest: true,
        have: [], concurrency: 4,
      };
      await this.sendFileBody(env.sender, MessageTypes.FileAccept, encodeFileAccept(accept), state.transferId);
      return;
    }
    let manifest: Manifest;
    try { manifest = decodeManifest(offer.manifest); } catch (err) { await this.rejectIncoming(state, "invalid manifest"); return; }
    if (manifest.epoch !== env.epoch) { await this.rejectIncoming(state, "epoch mismatch"); return; }
    if (manifest.compress !== COMPRESS_NONE) { await this.rejectIncoming(state, "unsupported"); return; }
    state.manifest = manifest;
    if (this.directPeer && this.fileResumeStore && state.chunks.size === 0) {
      const saved = this.fileResumeStore.load(state.sender, state.transferId);
      if (saved && manifestShapeMatches(saved.manifest, manifest)) {
        for (const [index, plain] of saved.chunks) {
          const ref = manifest.chunks[index];
          if (!ref || plain.length !== ref.plainLen) continue;
          state.chunks.set(index, plain.slice());
        }
      }
    }

    const have: Uint8Array[] = [];
    for (let i = 0; i < manifest.chunks.length; i++) {
      if (state.chunks.has(i)) have.push(manifest.chunks[i].chunkId.slice());
    }
    const accept: FileAccept = {
      transferId: state.transferId.slice(), accept: true, needManifest: false,
      have, concurrency: 4,
    };
    await this.sendFileBody(env.sender, MessageTypes.FileAccept, encodeFileAccept(accept), state.transferId);
    this.activateIncomingFile(keyHex);
    await this.finalizeIncomingIfComplete(keyHex);
  }

  /** Send ChunkFetch batches for a started hub transfer's missing chunks. */
  private sendMissingChunkRequests(state: IncomingFile): void {
    if (this.directPeer || !state.manifest) return;
    const missing: ChunkWant[] = [];
    state.manifest.chunks.forEach((ref, index) => {
      if (!state.chunks.has(index)) {
        missing.push({
          chunkId: ref.chunkId.slice(), index, offset: ref.offset, chunkLen: ref.len + 16,
        });
      }
    });
    for (let i = 0; i < missing.length; i += 256) {
      this.sendChunkFetch({transferId: state.transferId.slice(), want: missing.slice(i, i + 256)});
    }
  }

  private activeIncomingCount(): number {
    let active = 0;
    for (const state of this.incomingFiles.values()) {
      if (state.started) active += 1;
    }
    return active;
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
    if (this.directPeer) {
      // Direct peers stream chunks right after FileAccept, without ChunkFetch.
      state.started = true;
      return;
    }
    if (this.maxConcurrentIncomingFiles > 0 && this.activeIncomingCount() >= this.maxConcurrentIncomingFiles) {
      if (!this.incomingQueue.includes(keyHex)) this.incomingQueue.push(keyHex);
      return;
    }
    state.started = true;
    this.sendMissingChunkRequests(state);
  }

  private pumpIncomingFiles(): void {
    for (;;) {
      if (this.maxConcurrentIncomingFiles > 0 && this.activeIncomingCount() >= this.maxConcurrentIncomingFiles) return;
      let next: IncomingFile | undefined;
      while (this.incomingQueue.length > 0) {
        const key = this.incomingQueue.shift()!;
        const state = this.incomingFiles.get(key);
        if (!state || state.started || !state.manifest) continue;
        next = state;
        break;
      }
      if (!next) return;
      next.started = true;
      this.sendMissingChunkRequests(next);
    }
  }

  /** Change the simultaneous incoming file limit; queued offers start immediately when room frees. */
  setMaxConcurrentIncomingFiles(limit: number): void {
    const n = Number(limit);
    this.maxConcurrentIncomingFiles = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    this.pumpIncomingFiles();
  }

  /** Update the stale-clipboard threshold used by subsequent ClipPut messages. */
  setAutoApplyMaxAgeMs(maxAgeMs: number): void {
    const n = Number(maxAgeMs);
    this.autoApplyMaxAgeMs = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /** Transport callback for BLOB_CHUNK frames returned by ChunkFetch. */
  async receiveChunkFrame(payload: Uint8Array): Promise<void> {
    let frame;
    try { frame = decodeChunkFrame(payload); } catch (err) { this.noteError(err); return; }
    const keyHex = hexBytes(frame.transferId);
    const state = this.incomingFiles.get(keyHex);
    if (!state || !state.manifest) return;
    const ref = state.manifest.chunks[frame.index];
    if (!ref) return;
    if (frame.offset !== ref.offset || frame.chunkLen !== ref.len + 16 || frame.chunk.length !== frame.chunkLen) return;
    if (state.chunks.has(frame.index)) {
      await this.finalizeIncomingIfComplete(keyHex);
      return;
    }
    const key = this.keys.get(state.manifest.epoch);
    if (!key) return;
    try {
      const plain = openChunk(key, frame.transferId, frame.index, frame.offset, frame.chunk, ref.cid, ref.plainLen);
      state.chunks.set(frame.index, plain);
      if (this.directPeer && this.fileResumeStore && state.manifest) {
        this.fileResumeStore.save(state.sender, state.transferId, {
          manifest: state.manifest, chunks: new Map(state.chunks),
        });
      }
    } catch (err) {
      this.noteError(err);
      await this.failIncoming(state, CancelReason.ChecksumMismatch).catch((failure) => this.noteError(failure));
      return;
    }
    await this.finalizeIncomingIfComplete(keyHex);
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
        if (!chunk || chunk.length !== ref.plainLen) throw new DeviceSessionError("device: incomplete or malformed incoming chunk");
        data.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== manifest.size) throw new DeviceSessionError("device: incoming file size does not match manifest");
      const digest = blobId(data);
      const record: DeviceFileRecord = {
        transferId: state.transferId.slice(), sender: state.sender.slice(), name: manifest.name,
        mime: manifest.mime ?? state.offer.mime, size: manifest.size, blobId: digest, data,
      };
      try {
        await this.onFileReceived?.(record);
      } catch (err) {
        this.noteError(err);
        await this.failIncoming(state, CancelReason.StorageFull).catch((failure) => this.noteError(failure));
        return;
      }
      const done: FileDone = {
        transferId: state.transferId.slice(), blobId: digest, size: manifest.size,
        chunkCount: manifest.chunks.length, ok: true,
      };
      await this.sendFileBody(state.sender, MessageTypes.FileDone, encodeFileDone(done), state.transferId);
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
      const err = new DeviceSessionError(`device: file offer rejected${accept.reason ? `: ${accept.reason}` : ""}`);
      pending.reject(err);
      pending.rejectAccept?.(err);
      return;
    }
    pending.resolveAccept?.(accept);
  }

  private handleFileDone(msgBytes: Uint8Array): void {
    const done: FileDone = decodeFileDone(msgBytes);
    const pending = this.pendingFiles.get(hexBytes(done.transferId));
    if (pending) pending.resolve(done);
  }

  private handleFileCancel(msgBytes: Uint8Array): void {
    const cancel: FileCancel = decodeFileCancel(msgBytes);
    const pending = this.pendingFiles.get(hexBytes(cancel.transferId));
    if (pending) pending.reject(new DeviceSessionError(`device: file transfer cancelled (${cancel.reason})`));
    const key = hexBytes(cancel.transferId);
    const incoming = this.incomingFiles.get(key);
    if (incoming) {
      this.forgetIncoming(key);
      this.pumpIncomingFiles();
    }
  }

  private async handleNotificationPut(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
    const put = decodeNotifyPut(msgBytes);
    this.rememberMessage(env.msgId);
    this.emitState();
    const record: DeviceNotification = {...put, sender: env.sender.slice()};
    try { await this.onNotification?.(record); } catch (err) { this.noteError(err); }
  }

  private async handleNotificationReply(env: Envelope, msgBytes: Uint8Array): Promise<void> {
    if (this.seenMessageSet.has(hexBytes(env.msgId))) return;
    const reply = decodeNotifyReply(msgBytes);
    this.rememberMessage(env.msgId);
    this.emitState();
    const record: DeviceNotificationReply = {...reply, sender: env.sender.slice()};
    try { await this.onNotificationReply?.(record); } catch (err) { this.noteError(err); }
  }

  private async handleControl(payload: Uint8Array): Promise<void> {
    const c = decodeControl(payload);
    switch (c.type) {
      case MessageTypes.Ping: {
        const nonce = getBytes(c.msg, 1);
        const sentAt = c.msg.get(2) ?? 0;
        this.transport.sendControl(MessageTypes.Pong, new Map<number, any>([[1, nonce], [2, sentAt]]));
        return;
      }
      case MessageTypes.Pong:
        return;
      case MessageTypes.EnvelopeAck: {
        const id = getBytes(c.msg, 1);
        const pending = this.pendingAcks.get(hexBytes(id));
        if (pending) pending.resolve();
        return;
      }
      case MessageTypes.EnvelopeReject: {
        const id = getBytes(c.msg, 1);
        const pending = this.pendingAcks.get(hexBytes(id));
        if (!pending) return;
        let code = 0;
        let reason = "";
        try { code = getUint(c.msg, 2); } catch { /* optional */ }
        try { reason = getText(c.msg, 3); } catch { /* optional */ }
        pending.reject(new DeviceSessionError(`device: envelope rejected (0x${code.toString(16)})${reason ? `: ${reason}` : ""}`));
        return;
      }
      case MessageTypes.DevList:
        this.applyDevList(c.msg);
        return;
      case MessageTypes.Error: {
        let code = 0;
        let reason = "";
        try { code = getUint(c.msg, 1); } catch { /* optional */ }
        try { reason = getText(c.msg, 2); } catch { /* optional */ }
        this.noteError(new DeviceSessionError(`device: hub error (0x${code.toString(16)})${reason ? `: ${reason}` : ""}`));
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
    for (const raw of rawDevices) {
      try {
        const device = asMap(raw as never);
        const id = getBytes(device, 1);
        if (id.length !== 16 || equalBytes(id, this.identity.deviceId)) continue;
        const idKey = hexBytes(id);
        const previous = this.peers.get(idKey);
        let name: string | undefined;
        try { name = getText(device, 2); } catch { name = previous?.name; }
        let online = false;
        try { online = getBool(device, 3); } catch { /* optional */ }
        let platform = previous?.platform ?? 0;
        try { platform = getUint(device, 6); } catch { /* optional */ }
        const capabilities = capabilityNumber(device.get(5));
        const rawIdPub = device.get(9);
        const rawXPub = device.get(10);
        const idPub = rawIdPub instanceof Uint8Array && rawIdPub.length === 32 ? rawIdPub.slice() : previous?.idPub?.slice();
        const xPub = rawXPub instanceof Uint8Array && rawXPub.length === 32 ? rawXPub.slice() : previous?.xPub?.slice();
        next.set(idKey, { deviceId: id.slice(), name, online, platform, capabilities, idPub, xPub });
      } catch { /* skip malformed member */ }
    }
    this.peers.clear();
    for (const [id, peer] of next) this.peers.set(id, peer);
    this.emitState();
    if (this.onDevicesChanged) {
      try { this.onDevicesChanged(this.devices()); } catch (err) { this.noteError(err); }
    }
  }

  /**
   * Ask the hub to admit a member that was paired over a direct LAN session.
   * MemberAdmit is idempotent on the hub, so callers may safely resend it
   * after a reconnect until the hub's DevList includes the member.
   */
  admitMember(member: {
    deviceId: Uint8Array; idPub: Uint8Array; xPub: Uint8Array;
    name?: string; platform?: number; capabilities?: number | bigint; joinedAtMs?: number;
  }): void {
    this.transport.sendControl(MessageTypes.MemberAdmit, new Map<number, any>([
      [1, member.deviceId.slice()], [2, member.idPub.slice()], [3, member.xPub.slice()],
      [4, member.name ?? "Paired device"], [5, member.platform ?? 0],
      [6, member.capabilities ?? 0], [7, member.joinedAtMs ?? this.now()],
    ]));
  }

  /** Stop the pump, reject pending waits, close the transport and wipe keys. */
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.running = false;
    try { this.transport.close(); } catch { /* best effort */ }
    const stopped = () => new DeviceSessionError("device: session stopped");
    for (const waiter of [...this.pendingAcks.values()]) waiter.reject(stopped());
    this.pendingAcks.clear();
    for (const pending of [...this.pendingFiles.values()]) pending.reject(stopped());
    this.pendingFiles.clear();
    if (this.loopPromise) {
      try { await this.loopPromise; } catch { /* already reported */ }
    }
    this.incomingFiles.clear();
    for (const key of this.keys.values()) key.fill(0);
    this.keys.clear();
  }
}
