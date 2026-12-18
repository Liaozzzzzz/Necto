import { randomBytes as nobleRandomBytes } from "@noble/hashes/utils.js";
import { decodeControl } from "./message";
import { MessageTypes, SealedKind, type SealedMessage } from "./message";
import { WssClient, type WssClientConfig } from "./wss_client";
import { getBytes, getText, getUint } from "./cbor";
import { decodeEnvelope, encodeEnvelope, sealEnvelopeCBOR, type EnvelopeHeader } from "./envelope";
import { ClipKind, encodeClipPut, type ClipPut } from "./clipboard";
import { contentId, uuidV7 } from "./ids";
import { decodeKeyGrant, keyGrantID, openKeyGrant } from "./keygrant";
import type { KeyEntry } from "./pairwrap";
import type { DeviceIdentity, RandomBytes } from "./identity";

export class MemberSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemberSessionError";
  }
}

export interface HubBindingInfo {
  url: string;
  /** Hub/server device_id (not the local browser member). */
  deviceId: Uint8Array;
  ed25519Public: Uint8Array;
  knotId: Uint8Array;
}

/** Subset of WssClient used by MemberSession; replaceable in unit tests. */
export interface MemberTransport {
  readonly result: { peerDeviceId: Uint8Array; peerEd25519Public: Uint8Array; capabilities: number | bigint };
  sendControl(type: number, msg: Map<number, any>): void;
  sendEnvelope(envelopeBytes: Uint8Array): void;
  sendDeliveredAck(msgIds: Uint8Array[]): void;
  receiveMessage(): Promise<SealedMessage>;
  close(): void;
  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void;
}

export interface MemberSessionConfig {
  identity: DeviceIdentity;
  hub: HubBindingInfo;
  keys: KeyEntry[];
  nextSeq?: number;
  capabilities?: number | bigint;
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
  seq: number;
  epoch: number;
  contentId: Uint8Array;
}

/** A paired browser member connected over WSS. It handles KeyGrant updates on
 * the read path and can publish signed ClipPut envelopes. */
export class MemberSession {
  private readonly keys = new Map<number, Uint8Array>();
  private readonly random: RandomBytes;
  private nextSeq: number;
  private closed = false;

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
    if (this.keys.size === 0) throw new MemberSessionError("member: at least one epoch key is required");
    this.nextSeq = nextSeq;
    this.random = random;
    transport.setChunkHandler(() => undefined);
  }

  static async connect(config: MemberSessionConfig): Promise<MemberSession> {
    if (config.identity.deviceId.length !== 16 || config.hub.deviceId.length !== 16 || config.hub.knotId.length !== 16) {
      throw new MemberSessionError("member: invalid identity/hub binding lengths");
    }
    if (config.identity.x25519Private.length !== 32) throw new MemberSessionError("member: invalid identity");
    const random = config.random ?? nobleRandomBytes;
    const now = config.nowMs ?? (() => Date.now());
    let transport = config.transport;
    if (!transport) {
      const clientConfig: WssClientConfig = {
        identity: config.identity, capabilities: config.capabilities ?? 1, random,
        peerLookup: (id) => equalBytes(id, config.hub.deviceId) ? config.hub.ed25519Public : undefined,
      };
      const client = await WssClient.connect(config.hub.url, clientConfig);
      if (!equalBytes(client.result.peerDeviceId, config.hub.deviceId)) {
        client.close();
        throw new MemberSessionError("member: connected hub device_id does not match the saved binding");
      }
      transport = client;
    }
    return new MemberSession(config.identity, config.hub, transport, config.keys, config.nextSeq ?? 1, now, random);
  }

  get nextSequence(): number { return this.nextSeq; }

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
    if (nonce.length !== 8) throw new MemberSessionError("member: random source returned too few bytes");
    this.transport.sendControl(MessageTypes.Ping, new Map<number, any>([[1, nonce], [2, this.now()]]));
    for (;;) {
      const message = await this.transport.receiveMessage();
      if (await this.dispatch(message, undefined, nonce) === "pong") return;
    }
  }

  private async dispatch(message: SealedMessage, awaitAckId?: Uint8Array, pingNonce?: Uint8Array): Promise<"pong" | "ack" | null> {
    switch (message.kind) {
      case SealedKind.KeyGrant: {
        const grant = decodeKeyGrant(message.payload);
        if (!equalBytes(grant.knotId, this.hub.knotId) || !equalBytes(grant.grantTo, this.identity.deviceId)) return null;
        const entries = openKeyGrant(grant, this.identity.x25519Private);
        for (const entry of entries) this.keys.set(entry.epoch, entry.key.slice());
        this.transport.sendControl(MessageTypes.KeyAck, new Map<number, any>([
          [1, grant.epoch], [2, keyGrantID(grant)],
        ]));
        return null;
      }
      case SealedKind.Envelope: {
        // A send-only web member acknowledges transported envelopes without
        // applying their content, keeping its queue from blocking others.
        try {
          const env = decodeEnvelope(message.payload);
          this.transport.sendDeliveredAck([env.msgId]);
        } catch { /* malformed envelope: leave it unacknowledged */ }
        return null;
      }
      case SealedKind.Control: {
        const control = decodeControl(message.payload);
        switch (control.type) {
          case MessageTypes.Ping: {
            const nonce = getBytes(control.msg, 1);
            const sentAt = control.msg.get(2) ?? 0;
            this.transport.sendControl(MessageTypes.Pong, new Map<number, any>([[1, nonce], [2, sentAt]]));
            return null;
          }
          case MessageTypes.Pong: {
            const nonce = getBytes(control.msg, 1);
            if (pingNonce && equalBytes(nonce, pingNonce)) return "pong";
            return null;
          }
          case MessageTypes.EnvelopeAck: {
            const id = getBytes(control.msg, 1);
            if (awaitAckId && equalBytes(id, awaitAckId)) return "ack";
            return null;
          }
          case MessageTypes.EnvelopeReject: {
            const id = getBytes(control.msg, 1);
            if (!awaitAckId || !equalBytes(id, awaitAckId)) return null;
            let code = 0;
            try { code = getUint(control.msg, 2); } catch { /* optional */ }
            let reason = "";
            try { reason = getText(control.msg, 3); } catch { /* optional */ }
            throw new MemberSessionError(`member: envelope rejected (0x${code.toString(16)})${reason ? `: ${reason}` : ""}`);
          }
          case MessageTypes.Error: {
            let code = 0, reason = "";
            try { code = getUint(control.msg, 1); } catch { /* optional */ }
            try { reason = getText(control.msg, 2); } catch { /* optional */ }
            throw new MemberSessionError(`member: hub error (0x${code.toString(16)})${reason ? `: ${reason}` : ""}`);
          }
          default:
            return null;
        }
      }
      default:
        return null;
    }
  }

  async sendClipPut(text: string, options: SendClipOptions = {}): Promise<SendClipResult> {
    if (this.closed) throw new MemberSessionError("member: session is closed");
    await this.sync();
    const now = this.now();
    const textBytes = new TextEncoder().encode(text);
    const seq = options.seq === undefined ? this.nextSeq : Number(options.seq);
    if (!Number.isSafeInteger(seq) || seq < 0) throw new MemberSessionError("member: seq must be a non-negative safe integer");
    const eventId = uuidV7(now, this.random(10));
    const msgId = uuidV7(now, this.random(10));
    const cid = contentId(ClipKind.Text, textBytes);
    const preview = options.preview ?? (text.length > 0 ? [...text].slice(0, 200).join("") : undefined);
    const clip: ClipPut = {
      eventId, origin: this.identity.deviceId.slice(), seq, createdAtMs: now, contentId: cid,
      kind: ClipKind.Text, payload: { inline: textBytes, len: textBytes.length }, sensitive: options.sensitive ?? false,
      preview, mime: "text/plain", pinned: options.pinned ?? false, ttlMs: options.ttlMs ?? 0, ts: now, schema: 1,
    };
    const body = encodeClipPut(clip);
    const epoch = this.currentEpoch();
    const header: EnvelopeHeader = {
      knotId: this.hub.knotId.slice(), epoch, sender: this.identity.deviceId.slice(), msgId,
      sentAtMs: now, ttlMs: options.envelopeTtlMs ?? 0, recipients: options.recipients ?? [], bodyType: MessageTypes.ClipPut,
    };
    const env = sealEnvelopeCBOR(header, this.keyForEpoch(epoch), this.identity.ed25519Seed, body);
    this.transport.sendEnvelope(encodeEnvelope(env));
    this.nextSeq = Math.max(this.nextSeq + 1, seq + 1);
    for (;;) {
      const message = await this.transport.receiveMessage();
      if (await this.dispatch(message, msgId) === "ack") {
        return { msgId, eventId, seq, epoch, contentId: cid };
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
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
