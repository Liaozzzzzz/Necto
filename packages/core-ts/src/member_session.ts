import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';
import { decodeControl } from './message';
import { MessageTypes, SealedKind, type SealedMessage } from './message';
import { WssClient, type WssClientConfig } from './wss_client';
import { asMap, getBytes, getText, getUint } from './cbor';
import { decodeEnvelope, encodeEnvelope, openEnvelope, sealEnvelopeCBOR, type EnvelopeHeader } from './envelope';
import { ClipKind, encodeClipPut, type ClipPut } from './clipboard';
import { StreamingFastCdc, fastCdcSplit } from './chunker';
import { CHUNKER_FASTCDC, COMPRESS_NONE, computeManifestId, encodeManifest, type ChunkRef } from './manifest';
import { sealChunk } from './crypto';
import {
  decodeFileAccept,
  decodeFileCancel,
  decodeFileDone,
  encodeChunkFrame,
  encodeFileOffer,
  type FileAccept,
  type FileCancel,
  type FileDone,
  type FileOffer,
} from './transfer';
import { blobId, contentId, uuidV7 } from './ids';
import { decodeKeyGrant, keyGrantID, openKeyGrant } from './keygrant';
import type { KeyEntry } from './pairwrap';
import type { DeviceIdentity, RandomBytes } from './identity';

export class MemberSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemberSessionError';
  }
}

export interface HubBindingInfo {
  url: string;
  /** Hub/server device_id (not the local browser member). */
  deviceId: Uint8Array;
  ed25519Public: Uint8Array;
  groupId: Uint8Array;
}

/** Subset of WssClient used by MemberSession; replaceable in unit tests. */
export interface MemberTransport {
  readonly result: { peerDeviceId: Uint8Array; peerEd25519Public: Uint8Array; capabilities: number | bigint };
  sendControl(type: number, msg: Map<number, any>): void;
  /** Optional raw sealed-frame write, needed for rotation KeyGrants. */
  sendMessage?(message: SealedMessage): void;
  sendEnvelope(envelopeBytes: Uint8Array): void;
  sendChunkFrame?(payload: Uint8Array): void | Promise<void>;
  sendDeliveredAck(msgIds: Uint8Array[]): void;
  /** Optional transport keepalive; the WSS client implements this. */
  sendTransportPing?(payload: Uint8Array): void;
  receiveMessage(): Promise<SealedMessage>;
  close(): void;
  /** Drop the transport now, even when queued writes are stalled. */
  abort?(): void;
  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void;
  /**
   * Optional fast path for a native prepared file. QuicClient implements it
   * when the Android bridge can write the sealed frames itself; returning null
   * means the caller must fall back to sendChunkFrame().
   */
  uploadPreparedFile?(
    fileHandle: number,
    options?: { signal?: AbortSignal },
  ): Promise<{ chunkCount: number; uploadedBytes: number } | null>;
}

export interface MemberSessionConfig {
  identity: DeviceIdentity;
  hub: HubBindingInfo;
  keys: KeyEntry[];
  nextSeq?: number;
  capabilities?: number | bigint;
  /** Self-reported display name announced via MemberProfile on connect. */
  deviceName?: string;
  /** Protocol platform id (5 = web member). */
  platform?: number;
  random?: RandomBytes;
  nowMs?: () => number;
  /** Optional pre-connected transport. Production callers omit this. */
  transport?: MemberTransport;
}

export interface SendClipOptions {
  seq?: number | bigint;
  recipients?: Uint8Array[];
  ttlMs?: number | bigint;
  envelopeTtlMs?: number | bigint;
  preview?: string;
  pinned?: boolean;
  sensitive?: boolean;
}

export interface SendClipResult {
  msgId: Uint8Array;
  eventId: Uint8Array;
  originId: Uint8Array;
  seq: number;
  epoch: number;
  contentId: Uint8Array;
}

export interface SendFileOptions {
  recipients?: Uint8Array[];
  envelopeTtlMs?: number | bigint;
  mime?: string;
  keepSeed?: boolean;
  /** Override the protocol's 512-chunk inline cutoff (1..512, mostly for tests). */
  inlineChunkLimit?: number;
  onProgress?: (uploadedChunks: number, totalChunks: number) => void;
  contentId?: Uint8Array;
  /** Random per-item content key; reusing it across group copies shares chunks. */
  fileKey?: Uint8Array;
}

export const INLINE_CHUNK_LIMIT = 512;
export const MAX_MANIFEST_BYTES = 512 << 10;

export interface SendFileResult {
  msgId: Uint8Array;
  transferId: Uint8Array;
  name: string;
  size: number;
  chunkCount: number;
  manifestDigest: Uint8Array;
  blobId: Uint8Array;
  epoch: number;
}

export interface SendFileStreamOptions extends Omit<SendFileOptions, 'onProgress'> {
  /** totalChunks is null until the end of the stream because it is not known yet. */
  onProgress?: (uploadedChunks: number, totalChunks: number | null) => void;
}

interface PeerKey {
  idPub: Uint8Array;
  xPub?: Uint8Array;
}

interface PendingFile {
  transferId: Uint8Array;
  accepted?: FileAccept;
  done?: FileDone;
  cancelled?: FileCancel;
  manifestSent?: boolean;
}

/** A paired browser member connected over WSS. It handles KeyGrant updates on
 * the read path and can publish signed ClipPut envelopes. */
export class MemberSession {
  private readonly keys = new Map<number, Uint8Array>();
  private readonly random: RandomBytes;
  private nextSeq: number;
  private closed = false;
  private readonly peers = new Map<string, PeerKey>();
  private fileWaiter: PendingFile | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(
    readonly identity: DeviceIdentity,
    readonly hub: HubBindingInfo,
    private readonly transport: MemberTransport,
    keys: KeyEntry[],
    nextSeq: number,
    private readonly now: () => number,
    random: RandomBytes,
  ) {
    for (const entry of keys) this.keys.set(entry.epoch, entry.key.slice());
    if (this.keys.size === 0) throw new MemberSessionError('member: at least one epoch key is required');
    this.nextSeq = nextSeq;
    this.random = random;
    transport.setChunkHandler(() => undefined);
    // A browser member has no receive loop of its own. Without transport PINGs
    // the hub's authenticated-session idle deadline would close a perfectly
    // healthy, idle Send page.
    if (typeof transport.sendTransportPing === 'function') {
      this.pingTimer = setInterval(() => {
        if (this.closed) return;
        try {
          const payload = this.random(8);
          if (payload.length === 8) transport.sendTransportPing?.(payload);
        } catch {
          // A send error surfaces on the next real operation; keep the timer
          // from becoming an unhandled exception in the browser console.
        }
      }, 5_000);
    }
  }

  static async connect(config: MemberSessionConfig): Promise<MemberSession> {
    if (
      config.identity.deviceId.length !== 16 ||
      config.hub.deviceId.length !== 16 ||
      config.hub.groupId.length !== 16
    ) {
      throw new MemberSessionError('member: invalid identity/hub binding lengths');
    }
    if (config.identity.x25519Private.length !== 32) throw new MemberSessionError('member: invalid identity');
    const random = config.random ?? nobleRandomBytes;
    const now = config.nowMs ?? (() => Date.now());
    let transport = config.transport;
    if (!transport) {
      const clientConfig: WssClientConfig = {
        identity: config.identity,
        capabilities: config.capabilities ?? 1,
        random,
        peerLookup: (id) => (equalBytes(id, config.hub.deviceId) ? config.hub.ed25519Public : undefined),
      };
      const client = await WssClient.connect(config.hub.url, clientConfig);
      if (!equalBytes(client.result.peerDeviceId, config.hub.deviceId)) {
        client.close();
        throw new MemberSessionError('member: connected hub device_id does not match the saved binding');
      }
      transport = client;
    }
    const session = new MemberSession(
      config.identity,
      config.hub,
      transport,
      config.keys,
      config.nextSeq ?? 1,
      now,
      random,
    );
    if (config.deviceName) {
      session.announceProfile(config.deviceName, config.platform ?? 0, config.capabilities ?? 1);
    }
    return session;
  }

  /** Tell the hub this member's display name, platform and capabilities. The
   * hub applies it only to the authenticated sender's own member entry. */
  private announceProfile(name: string, platform: number, capabilities: number | bigint): void {
    this.transport.sendControl(
      MessageTypes.MemberProfile,
      new Map<number, any>([
        [1, name],
        [2, platform],
        [3, capabilities],
      ]),
    );
  }

  get nextSequence(): number {
    return this.nextSeq;
  }

  currentEpoch(): number {
    let epoch = 0;
    for (const e of this.keys.keys()) if (e > epoch) epoch = e;
    return epoch;
  }

  private keyForEpoch(epoch: number): Uint8Array {
    const key = this.keys.get(epoch);
    if (!key || key.length !== 32) throw new MemberSessionError(`member: missing epoch ${epoch} key`);
    return key;
  }

  /** Send an App-level Ping and process all earlier queued messages up to Pong.
   * This applies queued KeyGrants before the next ClipPut is sealed. */
  async sync(): Promise<void> {
    const nonce = this.random(8);
    if (nonce.length !== 8) throw new MemberSessionError('member: random source returned too few bytes');
    this.transport.sendControl(
      MessageTypes.Ping,
      new Map<number, any>([
        [1, nonce],
        [2, this.now()],
      ]),
    );
    for (;;) {
      const message = await this.transport.receiveMessage();
      if ((await this.dispatch(message, undefined, nonce)) === 'pong') return;
    }
  }

  private async dispatch(
    message: SealedMessage,
    awaitAckId?: Uint8Array,
    pingNonce?: Uint8Array,
  ): Promise<'pong' | 'ack' | null> {
    switch (message.kind) {
      case SealedKind.KeyGrant: {
        const grant = decodeKeyGrant(message.payload);
        if (!equalBytes(grant.groupId, this.hub.groupId) || !equalBytes(grant.grantTo, this.identity.deviceId))
          return null;
        const entries = openKeyGrant(grant, this.identity.x25519Private);
        for (const entry of entries) this.keys.set(entry.epoch, entry.key.slice());
        this.transport.sendControl(
          MessageTypes.KeyAck,
          new Map<number, any>([
            [1, grant.epoch],
            [2, keyGrantID(grant)],
          ]),
        );
        return null;
      }
      case SealedKind.Envelope: {
        // A send-only web member acknowledges transported envelopes. File
        // responses are additionally verified and routed to the active sender.
        try {
          const env = decodeEnvelope(message.payload);
          this.routeFileResponse(env);
          this.transport.sendDeliveredAck([env.msgId]);
        } catch {
          /* malformed envelope or bad peer signature: leave unacknowledged */
        }
        return null;
      }
      case SealedKind.Control: {
        const control = decodeControl(message.payload);
        switch (control.type) {
          case MessageTypes.Ping: {
            const nonce = getBytes(control.msg, 1);
            const sentAt = control.msg.get(2) ?? 0;
            this.transport.sendControl(
              MessageTypes.Pong,
              new Map<number, any>([
                [1, nonce],
                [2, sentAt],
              ]),
            );
            return null;
          }
          case MessageTypes.Pong: {
            const nonce = getBytes(control.msg, 1);
            if (pingNonce && equalBytes(nonce, pingNonce)) return 'pong';
            return null;
          }
          case MessageTypes.EnvelopeAck: {
            const id = getBytes(control.msg, 1);
            if (awaitAckId && equalBytes(id, awaitAckId)) return 'ack';
            return null;
          }
          case MessageTypes.EnvelopeReject: {
            const id = getBytes(control.msg, 1);
            if (!awaitAckId || !equalBytes(id, awaitAckId)) return null;
            let code = 0;
            try {
              code = getUint(control.msg, 2);
            } catch {
              /* optional */
            }
            let reason = '';
            try {
              reason = getText(control.msg, 3);
            } catch {
              /* optional */
            }
            throw new MemberSessionError(
              `member: envelope rejected (0x${code.toString(16)})${reason ? `: ${reason}` : ''}`,
            );
          }
          case MessageTypes.Error: {
            let code = 0,
              reason = '';
            try {
              code = getUint(control.msg, 1);
            } catch {
              /* optional */
            }
            try {
              reason = getText(control.msg, 2);
            } catch {
              /* optional */
            }
            throw new MemberSessionError(`member: hub error (0x${code.toString(16)})${reason ? `: ${reason}` : ''}`);
          }
          case MessageTypes.DevList:
            this.applyDevList(control.msg);
            return null;
          default:
            return null;
        }
      }
      default:
        return null;
    }
  }

  private applyDevList(msg: Map<number, any>): void {
    let devices: unknown[];
    try {
      devices = msg.get(1) as unknown[];
    } catch {
      return;
    }
    if (!Array.isArray(devices)) return;
    const next = new Map<string, PeerKey>();
    for (const raw of devices) {
      try {
        const device = asMap(raw as never);
        const id = getBytes(device, 1);
        const idPub = device.get(9);
        const xPub = device.get(10);
        if (!(idPub instanceof Uint8Array) || idPub.length !== 32) continue;
        const key: PeerKey = { idPub: idPub.slice() };
        if (xPub instanceof Uint8Array && xPub.length === 32) key.xPub = xPub.slice();
        next.set(hexBytes(id), key);
      } catch {
        /* skip malformed member */
      }
    }
    this.peers.clear();
    for (const [id, key] of next) this.peers.set(id, key);
  }

  private routeFileResponse(env: ReturnType<typeof decodeEnvelope>): void {
    if (
      env.bodyType !== MessageTypes.FileAccept &&
      env.bodyType !== MessageTypes.FileDone &&
      env.bodyType !== MessageTypes.FileCancel
    )
      return;
    const waiter = this.fileWaiter;
    if (!waiter) return;
    const peer = this.peers.get(hexBytes(env.sender));
    const key = this.keys.get(env.epoch);
    if (!peer || !key) return;
    const opened = openEnvelope(env, key, peer.idPub);
    if (env.bodyType === MessageTypes.FileAccept) {
      const accept = decodeFileAccept(opened.msgBytes);
      if (equalBytes(accept.transferId, waiter.transferId)) {
        waiter.accepted = accept;
        if (accept.needManifest) waiter.manifestSent = false;
      }
    } else if (env.bodyType === MessageTypes.FileDone) {
      const done = decodeFileDone(opened.msgBytes);
      if (equalBytes(done.transferId, waiter.transferId)) waiter.done = done;
    } else {
      const cancel = decodeFileCancel(opened.msgBytes);
      if (equalBytes(cancel.transferId, waiter.transferId)) waiter.cancelled = cancel;
    }
  }

  /**
   * Eager file drop: FastCDC chunk -> convergent chunk seal -> upload each
   * BLOB_CHUNK to the hub CAS -> send a FileOffer with inline manifest/chunks
   * -> wait for FileAccept/FileDone from a device that has keys from DevList.
   */
  async sendFile(data: Uint8Array, name: string, options: SendFileOptions = {}): Promise<SendFileResult> {
    if (this.closed) throw new MemberSessionError('member: session is closed');
    if (typeof this.transport.sendChunkFrame !== 'function')
      throw new MemberSessionError('member: transport cannot upload chunks');
    if (this.fileWaiter) throw new MemberSessionError('member: another file transfer is in progress');
    await this.sync();
    const now = this.now();
    const epoch = this.currentEpoch();
    const groupKey = this.keyForEpoch(epoch);
    const transferId = this.random(16);
    if (transferId.length !== 16) throw new MemberSessionError('member: random source returned too few bytes');
    const contentIdValue = options.contentId ? options.contentId.slice() : blobId(data);
    if (contentIdValue.length !== 32) throw new MemberSessionError('member: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new MemberSessionError('member: file_key must be 32 bytes');
    const parts = fastCdcSplit(data);
    const refs: ChunkRef[] = [];
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const sealed = sealChunk(fileKey, contentIdValue, i, offset, part);
      const frame = encodeChunkFrame({
        transferId,
        index: i,
        offset,
        chunkLen: sealed.ciphertext.length,
        chunk: sealed.ciphertext,
      });
      const pending = this.transport.sendChunkFrame(frame);
      refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
      offset += part.length;
      if (pending) await pending;
      options.onProgress?.(i + 1, parts.length);
    }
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
    if (manifestBytes.length > MAX_MANIFEST_BYTES)
      throw new MemberSessionError('member: manifest is too large for FileOffer');
    const manifestDigest = computeManifestId(manifest);
    const inlineLimit = options.inlineChunkLimit ?? INLINE_CHUNK_LIMIT;
    if (!Number.isInteger(inlineLimit) || inlineLimit < 1 || inlineLimit > INLINE_CHUNK_LIMIT) {
      throw new MemberSessionError(`member: inlineChunkLimit must be 1..${INLINE_CHUNK_LIMIT}`);
    }
    const inline = refs.length <= inlineLimit;
    const offer: FileOffer = {
      transferId,
      name,
      size: data.length,
      mime: options.mime,
      manifestDigest,
      chunkCount: refs.length,
      chunks: inline ? refs : undefined,
      manifest: inline ? manifestBytes : undefined,
      compress: COMPRESS_NONE,
      mode: 0,
      keepSeed: options.keepSeed ?? false,
      ttlMs: 0,
      originId: this.random(16),
      contentId: contentIdValue,
      fileKey,
    };
    const offerBody = encodeFileOffer(offer);
    const msgId = uuidV7(now, this.random(10));
    const env = sealEnvelopeCBOR(
      {
        groupId: this.hub.groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: options.envelopeTtlMs ?? 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
      },
      groupKey,
      this.identity.ed25519Seed,
      offerBody,
    );
    const waiter: PendingFile = { transferId };
    this.fileWaiter = waiter;
    try {
      this.transport.sendEnvelope(encodeEnvelope(env));
      let acked = false;
      while (!waiter.done) {
        const message = await this.transport.receiveMessage();
        const result = await this.dispatch(message, acked ? undefined : msgId);
        if (result === 'ack') acked = true;
        if (waiter.cancelled)
          throw new MemberSessionError(`member: file transfer cancelled (${waiter.cancelled.reason})`);
        if (waiter.accepted && !waiter.accepted.accept) {
          throw new MemberSessionError(
            `member: file offer rejected${waiter.accepted.reason ? `: ${waiter.accepted.reason}` : ''}`,
          );
        }
        if (waiter.accepted?.needManifest && !waiter.manifestSent) {
          const followNow = this.now();
          const followMsgId = uuidV7(followNow, this.random(10));
          const manifestOffer: FileOffer = { ...offer, chunks: undefined, manifest: manifestBytes };
          const followEnv = sealEnvelopeCBOR(
            {
              groupId: this.hub.groupId.slice(),
              epoch,
              sender: this.identity.deviceId.slice(),
              msgId: followMsgId,
              sentAtMs: followNow,
              ttlMs: options.envelopeTtlMs ?? 0,
              recipients: options.recipients ?? [],
              bodyType: MessageTypes.FileOffer,
              threadId: transferId.slice(),
            },
            groupKey,
            this.identity.ed25519Seed,
            encodeFileOffer(manifestOffer),
          );
          this.transport.sendEnvelope(encodeEnvelope(followEnv));
          waiter.manifestSent = true;
        }
      }
      const done = waiter.done;
      if (!done.ok)
        throw new MemberSessionError(`member: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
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
    } finally {
      this.fileWaiter = null;
      for (const ref of refs) ref.cid.fill(0);
    }
  }

  /**
   * Same eager file drop as sendFile, but consumes a bounded-memory byte stream.
   * Callers pass the known total size; the streamed bytes must match it exactly.
   */
  async sendFileStream(
    source: AsyncIterable<Uint8Array>,
    size: number,
    name: string,
    options: SendFileStreamOptions = {},
  ): Promise<SendFileResult> {
    if (this.closed) throw new MemberSessionError('member: session is closed');
    const sendChunkFrame = this.transport.sendChunkFrame;
    if (typeof sendChunkFrame !== 'function') throw new MemberSessionError('member: transport cannot upload chunks');
    if (this.fileWaiter) throw new MemberSessionError('member: another file transfer is in progress');
    if (!Number.isSafeInteger(size) || size < 0) throw new MemberSessionError('member: invalid file size');
    await this.sync();
    const now = this.now();
    const epoch = this.currentEpoch();
    const groupKey = this.keyForEpoch(epoch);
    const transferId = this.random(16);
    if (transferId.length !== 16) throw new MemberSessionError('member: random source returned too few bytes');
    if (!options.contentId) throw new MemberSessionError('member: file send requires content_id');
    const contentIdValue = options.contentId.slice();
    if (contentIdValue.length !== 32) throw new MemberSessionError('member: content_id must be 32 bytes');
    const fileKey = options.fileKey ? options.fileKey.slice() : this.random(32);
    if (fileKey.length !== 32) throw new MemberSessionError('member: file_key must be 32 bytes');
    const chunker = new StreamingFastCdc();
    const refs: ChunkRef[] = [];
    let offset = 0;
    let index = 0;
    const upload = async (part: Uint8Array) => {
      const sealed = sealChunk(fileKey, contentIdValue, index, offset, part);
      const frame = encodeChunkFrame({
        transferId,
        index,
        offset,
        chunkLen: sealed.ciphertext.length,
        chunk: sealed.ciphertext,
      });
      const pending = sendChunkFrame.call(this.transport, frame);
      refs.push({ offset, len: part.length, chunkId: sealed.chunkId, plainLen: part.length, cid: sealed.cid });
      offset += part.length;
      index++;
      if (pending) await pending;
      options.onProgress?.(index, null);
    };
    for await (const piece of source) {
      if (!(piece instanceof Uint8Array)) throw new MemberSessionError('member: file stream yielded a non-byte chunk');
      for (const part of chunker.push(piece)) await upload(part);
    }
    for (const part of chunker.finish()) await upload(part);
    if (offset !== size)
      throw new MemberSessionError(`member: file stream yielded ${offset} bytes, declared size is ${size}`);
    options.onProgress?.(refs.length, refs.length);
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
    if (manifestBytes.length > MAX_MANIFEST_BYTES)
      throw new MemberSessionError('member: manifest is too large for FileOffer');
    const manifestDigest = computeManifestId(manifest);
    const inlineLimit = options.inlineChunkLimit ?? INLINE_CHUNK_LIMIT;
    if (!Number.isInteger(inlineLimit) || inlineLimit < 1 || inlineLimit > INLINE_CHUNK_LIMIT) {
      throw new MemberSessionError(`member: inlineChunkLimit must be 1..${INLINE_CHUNK_LIMIT}`);
    }
    const inline = refs.length <= inlineLimit;
    const offer: FileOffer = {
      transferId,
      name,
      size,
      mime: options.mime,
      manifestDigest,
      chunkCount: refs.length,
      chunks: inline ? refs : undefined,
      manifest: inline ? manifestBytes : undefined,
      compress: COMPRESS_NONE,
      mode: 0,
      keepSeed: options.keepSeed ?? false,
      ttlMs: 0,
      contentId: contentIdValue,
      fileKey,
    };
    const offerBody = encodeFileOffer(offer);
    const msgId = uuidV7(now, this.random(10));
    const env = sealEnvelopeCBOR(
      {
        groupId: this.hub.groupId.slice(),
        epoch,
        sender: this.identity.deviceId.slice(),
        msgId,
        sentAtMs: now,
        ttlMs: options.envelopeTtlMs ?? 0,
        recipients: options.recipients ?? [],
        bodyType: MessageTypes.FileOffer,
        threadId: transferId.slice(),
      },
      groupKey,
      this.identity.ed25519Seed,
      offerBody,
    );
    const waiter: PendingFile = { transferId };
    this.fileWaiter = waiter;
    try {
      this.transport.sendEnvelope(encodeEnvelope(env));
      let acked = false;
      while (!waiter.done) {
        const message = await this.transport.receiveMessage();
        const result = await this.dispatch(message, acked ? undefined : msgId);
        if (result === 'ack') acked = true;
        if (waiter.cancelled)
          throw new MemberSessionError(`member: file transfer cancelled (${waiter.cancelled.reason})`);
        if (waiter.accepted && !waiter.accepted.accept) {
          throw new MemberSessionError(
            `member: file offer rejected${waiter.accepted.reason ? `: ${waiter.accepted.reason}` : ''}`,
          );
        }
        if (waiter.accepted?.needManifest && !waiter.manifestSent) {
          const followNow = this.now();
          const followMsgId = uuidV7(followNow, this.random(10));
          const manifestOffer: FileOffer = { ...offer, chunks: undefined, manifest: manifestBytes };
          const followEnv = sealEnvelopeCBOR(
            {
              groupId: this.hub.groupId.slice(),
              epoch,
              sender: this.identity.deviceId.slice(),
              msgId: followMsgId,
              sentAtMs: followNow,
              ttlMs: options.envelopeTtlMs ?? 0,
              recipients: options.recipients ?? [],
              bodyType: MessageTypes.FileOffer,
              threadId: transferId.slice(),
            },
            groupKey,
            this.identity.ed25519Seed,
            encodeFileOffer(manifestOffer),
          );
          this.transport.sendEnvelope(encodeEnvelope(followEnv));
          waiter.manifestSent = true;
        }
      }
      const done = waiter.done;
      if (!done.ok)
        throw new MemberSessionError(`member: file transfer failed${done.reason ? `: ${done.reason}` : ''}`);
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
    } finally {
      this.fileWaiter = null;
      for (const ref of refs) ref.cid.fill(0);
    }
  }

  async sendClipPut(text: string, options: SendClipOptions = {}): Promise<SendClipResult> {
    if (this.closed) throw new MemberSessionError('member: session is closed');
    await this.sync();
    const now = this.now();
    const textBytes = new TextEncoder().encode(text);
    const seq = options.seq === undefined ? this.nextSeq : Number(options.seq);
    if (!Number.isSafeInteger(seq) || seq < 0)
      throw new MemberSessionError('member: seq must be a non-negative safe integer');
    const eventId = uuidV7(now, this.random(10));
    const msgId = uuidV7(now, this.random(10));
    const cid = contentId(ClipKind.Text, textBytes);
    const preview = options.preview ?? (text.length > 0 ? [...text].slice(0, 200).join('') : undefined);
    const originId = eventId.slice();
    const clip: ClipPut = {
      eventId,
      origin: this.identity.deviceId.slice(),
      originId,
      seq,
      createdAtMs: now,
      contentId: cid,
      kind: ClipKind.Text,
      payload: { inline: textBytes, len: textBytes.length },
      sensitive: options.sensitive ?? false,
      preview,
      mime: 'text/plain',
      pinned: options.pinned ?? false,
      ttlMs: options.ttlMs ?? 0,
      ts: now,
      schema: 1,
    };
    const body = encodeClipPut(clip);
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      groupId: this.hub.groupId.slice(),
      epoch,
      sender: this.identity.deviceId.slice(),
      msgId,
      sentAtMs: now,
      ttlMs: options.envelopeTtlMs ?? 0,
      recipients: options.recipients ?? [],
      bodyType: MessageTypes.ClipPut,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    this.transport.sendEnvelope(encodeEnvelope(env));
    this.nextSeq = Math.max(this.nextSeq + 1, seq + 1);
    for (;;) {
      const message = await this.transport.receiveMessage();
      if ((await this.dispatch(message, msgId)) === 'ack') {
        return { msgId, eventId, originId, seq, epoch, contentId: cid };
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.transport.close();
    for (const key of this.keys.values()) key.fill(0);
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function hexBytes(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}
