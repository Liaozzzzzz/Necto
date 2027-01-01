import { describe, expect, it } from 'vitest';
import {
  ClipAckResult,
  ClipKind,
  DeviceCapabilities,
  DeviceSession,
  MessageTypes,
  SealedKind,
  decodeEnvelope,
  decodeChunkFetch,
  decodeChunkFrame,
  decodeFileOffer,
  decodeNotifyPut,
  decodeNotifyReply,
  encodeCbor,
  encodeClipPut,
  encodeControl,
  encodeEnvelope,
  openClipAck,
  encodeFileAccept,
  encodeFileDone,
  decodeFileDone,
  encodeKeyGrant,
  encodeNotifyPut,
  encodeNotifyReply,
  encodeClipPin,
  encodeClipDelete,
  encodeItemState,
  ItemStateOp,
  encodeChunkFrame,
  encodeManifest,
  decodeManifest,
  computeManifestId,
  sealChunk,
  fastCdcSplit,
  CHUNKER_FASTCDC,
  CHUNKER_WHOLE_FILE,
  COMPRESS_NONE,
  contentId,
  blobId,
  openChunk,
  openClipPut,
  openEnvelope,
  sealEnvelopeCBOR,
  sealKeyGrant,
  uuidV7,
  type EnvelopeHeader,
  type MemberTransport,
  type SealedMessage,
} from '../src';
import { generateIdentity, type DeviceIdentity } from '../src/identity';

function hexBytes(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function control(type: number, msg: Map<number, any>): SealedMessage {
  return { kind: SealedKind.Control, payload: encodeControl({ type, msg }) };
}

class FakeTransport implements MemberTransport {
  readonly result = {
    peerDeviceId: new Uint8Array(16).fill(0xab),
    peerEd25519Public: generateIdentity().ed25519Public,
    capabilities: 0x1b,
  };
  readonly queue: SealedMessage[] = [];
  readonly waiters: { resolve: (msg: SealedMessage) => void; reject: (err: Error) => void }[] = [];
  readonly sentEnvelopes: Uint8Array[] = [];
  readonly controls: { type: number; msg: Map<number, any> }[] = [];
  readonly delivered: Uint8Array[][] = [];
  readonly chunks: Uint8Array[] = [];
  closed = false;
  autoAck = true;
  private chunkHandler: ((payload: Uint8Array) => void | Promise<void>) | undefined;

  sendControl(type: number, msg: Map<number, any>): void {
    this.controls.push({ type, msg });
    if (type === MessageTypes.Ping) {
      this.push(
        control(
          MessageTypes.Pong,
          new Map<number, any>([
            [1, msg.get(1)],
            [2, msg.get(2) ?? 0],
          ]),
        ),
      );
    }
  }

  sendEnvelope(bytes: Uint8Array): void {
    this.sentEnvelopes.push(bytes);
    if (!this.autoAck) return;
    const env = decodeEnvelope(bytes);
    this.push(
      control(
        MessageTypes.EnvelopeAck,
        new Map<number, any>([
          [1, env.msgId],
          [2, 1],
        ]),
      ),
    );
  }

  sendDeliveredAck(ids: Uint8Array[]): void {
    this.delivered.push(ids.map((id) => id.slice()));
  }

  sendChunkFrame(payload: Uint8Array): void {
    this.chunks.push(payload.slice());
    void this.chunkHandler;
  }

  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {
    this.chunkHandler = handler;
  }

  async deliverChunk(payload: Uint8Array): Promise<void> {
    await this.chunkHandler?.(payload);
  }

  receiveMessage(): Promise<SealedMessage> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  push(message: SealedMessage): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(message);
    else this.queue.push(message);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('transport closed'));
  }
}

async function waitFor(condition: () => boolean, what = 'condition', timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const hubId = new Uint8Array(16).fill(0xab);
const hubEd = generateIdentity().ed25519Public;
const groupId = new Uint8Array(16).fill(0x11);
const k1 = new Uint8Array(32).fill(1);

function baseSession(
  identity: DeviceIdentity,
  transport: FakeTransport,
  extra: Partial<Parameters<typeof DeviceSession.connect>[0]> = {},
): Promise<DeviceSession> {
  return DeviceSession.connect({
    identity,
    hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId },
    keys: [{ epoch: 1, key: k1 }],
    transport,
    nowMs: () => 1_766_000_000_000,
    random: (n) => new Uint8Array(n).fill(9),
    ...extra,
  });
}

function devList(devices: DeviceIdentity[]): SealedMessage {
  const rows = devices.map(
    (d) =>
      new Map<number, any>([
        [1, d.deviceId],
        [2, 'Peer'],
        [3, true],
        [5, 41],
        [6, 3],
        [9, d.ed25519Public],
        [10, d.x25519Public],
      ]),
  );
  return control(MessageTypes.DevList, new Map<number, any>([[1, rows]]));
}

function clipEnvelope(
  sender: DeviceIdentity,
  text: string,
  seq: number,
  sensitive = false,
): {
  env: ReturnType<typeof sealEnvelopeCBOR>;
  header: EnvelopeHeader;
  eventId: Uint8Array;
} {
  const now = 1_766_000_000_000;
  const eventId = uuidV7(now, new Uint8Array(10).fill(seq));
  const msgId = uuidV7(now, new Uint8Array(10).fill(seq + 50));
  const inline = new TextEncoder().encode(text);
  const cid = contentId(ClipKind.Text, inline);
  const body = encodeClipPut({
    eventId,
    origin: sender.deviceId.slice(),
    originId: new Uint8Array(16).fill(0x5a),
    seq,
    createdAtMs: now,
    contentId: cid,
    kind: ClipKind.Text,
    payload: { inline, len: inline.length },
    sensitive,
    preview: text,
    mime: 'text/plain',
    pinned: false,
    ttlMs: 0,
    ts: now,
    schema: 1,
  });
  const header: EnvelopeHeader = {
    groupId,
    epoch: 1,
    sender: sender.deviceId.slice(),
    msgId,
    sentAtMs: now,
    ttlMs: 0,
    recipients: [],
    bodyType: MessageTypes.ClipPut,
  };
  return { env: sealEnvelopeCBOR(header, k1, sender.ed25519Seed, body), header, eventId };
}

describe('DeviceSession', () => {
  it('resolves an application-level Ping with its matching Pong and times out a silent peer', async () => {
    const identity = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(identity, transport, { directPeer: true });
    session.start();
    await session.ping(200);
    expect(transport.controls.some((entry) => entry.type === MessageTypes.Ping)).toBe(true);
    await session.stop();

    const silent = new FakeTransport();
    const sendControl = silent.sendControl.bind(silent);
    silent.sendControl = (type, msg) => {
      if (type === MessageTypes.Ping) return;
      sendControl(type, msg);
    };
    const timedOut = await baseSession(identity, silent, { directPeer: true });
    timedOut.start();
    await expect(timedOut.ping(25)).rejects.toThrow(/ping timeout/);
    await timedOut.stop();
  });

  it('accepts a replayed ItemState whose actor differs from the envelope sender', async () => {
    const receiver = generateIdentity();
    const origin = generateIdentity();
    const replayingPeer = generateIdentity();
    const transport = new FakeTransport();
    const states: any[] = [];
    const session = await baseSession(receiver, transport, {
      onItemState: (state) => {
        states.push(state);
      },
    });
    session.start();
    transport.push(devList([origin, replayingPeer]));
    await waitFor(() => session.devices().length === 2, 'DevList');
    const now = 1_766_000_000_000;
    const body = encodeItemState({
      originId: new Uint8Array(16).fill(0x22),
      originDevice: origin.deviceId,
      op: ItemStateOp.Pin,
      lamport: 2,
      actor: origin.deviceId,
      actionId: new Uint8Array(16).fill(0x33),
    });
    const header: EnvelopeHeader = {
      groupId,
      epoch: 1,
      sender: replayingPeer.deviceId.slice(),
      msgId: new Uint8Array(16).fill(0x44),
      sentAtMs: now,
      ttlMs: 60_000,
      recipients: [receiver.deviceId.slice()],
      bodyType: MessageTypes.ItemState,
    };
    const env = sealEnvelopeCBOR(header, k1, replayingPeer.ed25519Seed, body);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => states.length === 1, 'replayed ItemState');
    expect(states[0].actor).toEqual(origin.deviceId);
    expect(states[0].originDevice).toEqual(origin.deviceId);
    expect(states[0].op).toBe(ItemStateOp.Pin);
    await session.stop();
  });

  it('verifies, dedupes and acknowledges inbound ClipPut', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const states: any[] = [];
    const session = await baseSession(receiver, transport, {
      onClip: (record) => {
        records.push(record);
      },
      onStateChange: (state) => {
        states.push(state);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    expect(session.devices()[0].idPub).toEqual(sender.ed25519Public);

    const { env, header } = clipEnvelope(sender, 'hello phone', 1);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => records.length === 1, 'clip callback');
    await waitFor(() => transport.delivered.length === 1, 'DeliveredAck');
    expect(records[0].text).toBe('hello phone');
    expect(records[0].origin).toEqual(sender.deviceId);
    expect(records[0].seq).toBe(1);
    expect(transport.delivered[0]).toEqual([header.msgId]);
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck envelope');
    const ackEnv = decodeEnvelope(transport.sentEnvelopes[0]);
    expect(ackEnv.bodyType).toBe(MessageTypes.ClipAck);
    const ack = openClipAck(ackEnv, k1, receiver.ed25519Public);
    expect(ack.origin).toEqual(sender.deviceId);
    expect(ack.seq).toBe(1);
    expect(ack.result).toBe(ClipAckResult.Applied);

    // The same envelope delivered twice must not be applied twice, but it is
    // still acknowledged so the hub can drop the duplicate.
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => transport.delivered.length === 2, 'second DeliveredAck');
    expect(records).toHaveLength(1);
    await waitFor(() => transport.sentEnvelopes.length === 2, 'second ClipAck');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[1]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );

    // Sensitive clips reach the handler so the caller can store them, but the
    // caller must not auto-apply them. The sender gets an explicit Stored ack.
    const sensitive = clipEnvelope(sender, 'secret', 2, true);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(sensitive.env) });
    await waitFor(() => transport.delivered.length === 3, 'sensitive DeliveredAck');
    expect(records).toHaveLength(2);
    expect(records[1].text).toBe('secret');
    expect(records[1].sensitive).toBe(true);
    await waitFor(() => transport.sentEnvelopes.length === 3, 'sensitive ClipAck');
    const stored = openClipAck(decodeEnvelope(transport.sentEnvelopes[2]), k1, receiver.ed25519Public);
    expect(stored.result).toBe(ClipAckResult.Stored);
    expect(stored.reason).toBe('sensitive: stored; manual confirmation required');

    const state = session.stateSnapshot();
    expect(state.nextSeq).toBe(1);
    expect(state.seenMessageIds).toContain(header.msgId.reduce((s, b) => s + b.toString(16).padStart(2, '0'), ''));
    expect(state.peers[0].deviceId).toEqual(sender.deviceId);
    expect(states.length).toBeGreaterThan(0);
    await session.stop();
  });

  it('redelivers a previously seen sensitive clip that has no stored outcome', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const sensitive = clipEnvelope(sender, 'legacy secret', 2, true);
    const session = await baseSession(receiver, transport, {
      onClip: (record) => {
        records.push(record);
      },
      seenMessageIds: [hexId(sensitive.header.msgId)],
      seenEventIds: [hexId(sensitive.eventId)],
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList for legacy clip');
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(sensitive.env) });
    await waitFor(() => records.length === 1, 'legacy sensitive clip callback');
    expect(records[0].sensitive).toBe(true);
    await waitFor(() => transport.sentEnvelopes.length === 1, 'Stored ClipAck for legacy clip');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Stored,
    );

    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(sensitive.env) });
    await waitFor(() => transport.delivered.length === 2, 'delivered ack for duplicate');
    await waitFor(() => transport.sentEnvelopes.length === 2, 'duplicate Stored ClipAck');
    expect(records).toHaveLength(1);
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[1]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Stored,
    );
    await session.stop();
  });

  it('reports Applied for a previously seen non-sensitive clip that has no stored outcome', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const clip = clipEnvelope(sender, 'already applied', 1);
    // The message id can be merged from another session (for example an
    // inbound LAN session and an outbound hub session to the same peer).
    // That session knows the id but not the in-memory ClipAck outcome.
    const session = await baseSession(receiver, transport, {
      onClip: (record) => {
        records.push(record);
      },
      seenMessageIds: [hexId(clip.header.msgId)],
      seenEventIds: [hexId(clip.eventId)],
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList for replay');
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clip.env) });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck for replay');
    expect(records).toHaveLength(0);
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );
    await session.stop();
  });

  it('sends a signed text ClipPut and advances seq only after it is queued', async () => {
    const identity = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(identity, transport);
    session.start();
    const result = await session.sendText('hello pc', { timeoutMs: 1000 });
    expect(result.seq).toBe(1);
    expect(result.epoch).toBe(1);
    expect(session.nextSequence).toBe(2);
    expect(transport.sentEnvelopes).toHaveLength(1);
    const env = decodeEnvelope(transport.sentEnvelopes[0]);
    expect(env.bodyType).toBe(MessageTypes.ClipPut);
    const clip = openClipPut(env, k1, identity.ed25519Public);
    expect(new TextDecoder().decode(clip.payload.inline!)).toBe('hello pc');
    expect(clip.seq).toBe(1);
    expect(clip.origin).toEqual(identity.deviceId);

    await session.sendText('second', { timeoutMs: 1000 });
    expect(session.nextSequence).toBe(3);
    expect(decodeEnvelope(transport.sentEnvelopes[1]).bodyType).toBe(MessageTypes.ClipPut);
    await session.stop();
  });

  it('sends a failed ClipAck when the clipboard apply callback throws', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(receiver, transport, {
      onClip: () => {
        throw new Error('clipboard unavailable');
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const { env } = clipEnvelope(sender, 'cannot apply', 1);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'failed ClipAck');
    const ack = openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public);
    expect(ack.result).toBe(ClipAckResult.Failed);
    expect(ack.reason).toBe('clipboard apply failed');
    await session.stop();
  });

  it('installs a KeyGrant and returns a KeyAck', async () => {
    const identity = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(identity, transport);
    session.start();
    const k2 = new Uint8Array(32).fill(2);
    const grant = sealKeyGrant({
      groupId,
      recipientDeviceId: identity.deviceId,
      recipientXPub: identity.x25519Public,
      epoch: 2,
      entries: [{ epoch: 2, key: k2 }],
      issuedAtMs: 1_766_000_000_000,
      random: (n) => new Uint8Array(n).fill(7),
    });
    transport.push({ kind: SealedKind.KeyGrant, payload: encodeKeyGrant(grant) });
    await waitFor(() => session.currentEpoch() === 2, 'KeyGrant install');
    expect(session.stateSnapshot().keys.some((k) => k.epoch === 2)).toBe(true);
    const ack = transport.controls.find((c) => c.type === MessageTypes.KeyAck);
    expect(ack).toBeTruthy();
    expect(ack!.msg.get(1)).toBe(2);
    await session.stop();
  });

  it('uploads chunks and completes a file drop on FileDone', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 17) & 0xff);
    const progress: number[] = [];
    const sendPromise = session.sendFile(data, 'photo.bin', {
      mime: 'application/octet-stream',
      onProgress: (done) => progress.push(done),
      timeoutMs: 2000,
    });
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offer.name).toBe('photo.bin');
    expect(offer.chunks?.length).toBe(transport.chunks.length);
    expect(progress[progress.length - 1]).toBe(transport.chunks.length);

    const doneBody = encodeFileDone({
      transferId: offer.transferId.slice(),
      blobId: new Uint8Array(32).fill(5),
      size: data.length,
      chunkCount: offer.chunkCount,
      ok: true,
    });
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x66),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      doneBody,
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBe(transport.chunks.length);
    expect(result.blobId).toEqual(new Uint8Array(32).fill(5));
    await session.stop();
  });

  it('reports a durable file plan before the first FileOffer is sent', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const deliveredPeerIds: string[] = [];
    const session = await baseSession(sender, transport, {
      onFileTargetDelivered: (event) => {
        deliveredPeerIds.push([...event.peerId].map((b) => b.toString(16).padStart(2, '0')).join(''));
      },
    });
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 12_000 }, (_, i) => (i * 23) & 0xff);
    let planned: any;
    let finished: any;
    const sendPromise = session.sendFile(data, 'planned.bin', {
      mime: 'application/octet-stream',
      timeoutMs: 2000,
      onFilePlanned: (plan) => {
        planned = plan;
        // The hook must run before the FileOffer enters the transport.
        expect(transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer)).toBe(
          false,
        );
      },
      onFileFinished: (outcome) => {
        finished = outcome;
      },
    });
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    expect(planned).toBeTruthy();
    expect(planned.offer.name).toBe('planned.bin');
    expect(planned.offer.fileKey).toHaveLength(32);
    expect(planned.offer.contentId).toEqual(blobId(data));
    expect(planned.route).toBe('hub');
    expect(planned.groupId).toEqual(groupId);
    expect(planned.targets).toHaveLength(1);
    expect(planned.targets[0]).toEqual(transport.result.peerDeviceId);
    expect(planned.chunks).toHaveLength(transport.chunks.length);
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offered = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offered.fileKey).toEqual(planned.offer.fileKey);
    expect(offered.contentId).toEqual(planned.offer.contentId);
    // Finish the pending send so the session can stop cleanly.
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x67),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offered.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offered.transferId.slice(),
        blobId: blobId(data),
        size: data.length,
        chunkCount: offered.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    await sendPromise;
    expect(finished).toEqual({ transferId: planned.transferId, ok: true });
    expect(deliveredPeerIds).toContain([...receiver.deviceId].map((b) => b.toString(16).padStart(2, '0')).join(''));
    await session.stop();
  });

  it('resumes the same FileOffer and uploads only chunks missing from FileAccept.Have', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 40_000 }, (_, i) => (i * 31) & 0xff);
    const fileKey = new Uint8Array(32).fill(0x71);
    const contentIdValue = blobId(data);
    const parts = fastCdcSplit(data);
    const refs: any[] = [];
    const cipherById = new Map<string, Uint8Array>();
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const sealed = sealChunk(fileKey, contentIdValue, i, offset, part);
      refs.push({
        offset,
        len: part.length,
        chunkId: sealed.chunkId,
        plainLen: part.length,
        cid: sealed.cid,
      });
      cipherById.set([...sealed.chunkId].map((b) => b.toString(16).padStart(2, '0')).join(''), sealed.ciphertext);
      offset += part.length;
    }
    const manifest = {
      version: 1,
      name: 'resume.bin',
      size: data.length,
      chunker: CHUNKER_FASTCDC,
      epoch: 1,
      chunks: refs,
      createdAtMs: 1_766_000_000_000,
      compress: COMPRESS_NONE,
    };
    const manifestBytes = encodeManifest(manifest);
    const transferId = new Uint8Array(16).fill(0x72);
    const offer = {
      transferId,
      name: manifest.name,
      size: manifest.size,
      manifestDigest: computeManifestId(manifest),
      chunkCount: refs.length,
      chunks: refs,
      manifest: manifestBytes,
      compress: manifest.compress,
      mode: 0,
      keepSeed: false,
      ttlMs: 0,
      originId: new Uint8Array(16).fill(0x73),
      contentId: contentIdValue,
      fileKey,
    };
    const loaded: string[] = [];
    const resumePromise = session.resumeFileOffer(offer, manifestBytes, {
      recipients: [transport.result.peerDeviceId],
      timeoutMs: 3000,
      loadChunk: async (chunkId) => {
        const hex = [...chunkId].map((b) => b.toString(16).padStart(2, '0')).join('');
        loaded.push(hex);
        return cipherById.get(hex) ?? null;
      },
    });
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'resumed FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offered = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offered.transferId).toEqual(transferId);
    expect(offered.fileKey).toEqual(fileKey);
    const missingId = [...refs[0].chunkId].map((b) => b.toString(16).padStart(2, '0')).join('');
    const accept = encodeFileAccept({
      transferId,
      accept: true,
      needManifest: false,
      have: refs.slice(1).map((ref) => ref.chunkId),
      concurrency: 4,
    });
    const acceptEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x74),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileAccept,
        threadId: transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      accept,
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(acceptEnv) });
    await waitFor(() => transport.chunks.length === 1, 'only missing chunk upload');
    expect(loaded).toEqual([missingId]);
    expect(decodeChunkFrame(transport.chunks[0]).chunk).toEqual(cipherById.get(missingId));
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x75),
        sentAtMs: 1_766_000_000_002,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId,
        blobId: blobId(data),
        size: data.length,
        chunkCount: refs.length,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await resumePromise;
    expect(result.transferId).toEqual(transferId);
    expect(result.blobId).toEqual(blobId(data));
    await session.stop();
  });

  it('rejects resuming a file after the group epoch rotated', async () => {
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport, {
      keys: [{ epoch: 2, key: new Uint8Array(32).fill(0x7a) }],
    });
    session.start();
    const manifest = {
      version: 1,
      name: 'stale.bin',
      size: 0,
      chunker: CHUNKER_WHOLE_FILE,
      epoch: 1,
      chunks: [],
      createdAtMs: 1_766_000_000_000,
      compress: COMPRESS_NONE,
    };
    const manifestBytes = encodeManifest(manifest);
    await expect(
      session.resumeFileOffer(
        {
          transferId: new Uint8Array(16).fill(0x7b),
          name: manifest.name,
          size: 0,
          manifestDigest: computeManifestId(manifest),
          chunkCount: 0,
          chunks: [],
          manifest: manifestBytes,
          compress: COMPRESS_NONE,
          mode: 0,
          keepSeed: false,
          ttlMs: 0,
          originId: new Uint8Array(16).fill(0x7c),
          contentId: new Uint8Array(32).fill(0x7d),
          fileKey: new Uint8Array(32).fill(0x7e),
        },
        manifestBytes,
        { loadChunk: async () => null },
      ),
    ).rejects.toThrow('epoch is stale');
    await session.stop();
  });

  it('throttles durable file progress to one percent or one second', async () => {
    let now = 1_000;
    const events: any[] = [];
    const session = await baseSession(generateIdentity(), new FakeTransport(), {
      nowMs: () => now,
      onFileTransferProgress: (event) => {
        events.push(event);
      },
    });
    const transferId = new Uint8Array(16).fill(0x6b);
    const report = (
      session as unknown as {
        reportFileProgress(transferId: Uint8Array, bytesDone: number, size: number): void;
      }
    ).reportFileProgress.bind(session);
    report(transferId, 1, 1000);
    report(transferId, 2, 1000);
    expect(events).toHaveLength(1);
    report(transferId, 11, 1000);
    expect(events).toHaveLength(2);
    now = 1_500;
    report(transferId, 12, 1000);
    expect(events).toHaveLength(2);
    now = 2_100;
    report(transferId, 12, 1000);
    expect(events).toHaveLength(3);
    report(transferId, 1000, 1000);
    expect(events.at(-1)).toMatchObject({ bytesDone: 1000, size: 1000 });
    await session.stop();
  });

  it('uploads hub-mode chunks only after FileAccept when uploadPolicy is lazy', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 19) & 0xff);
    const sendPromise = session.sendFile(data, 'lazy.bin', {
      timeoutMs: 2000,
      uploadPolicy: 'lazy',
    });
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(transport.chunks).toHaveLength(0);
    const acceptEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x68),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileAccept,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileAccept({
        transferId: offer.transferId.slice(),
        accept: true,
        needManifest: false,
        have: [],
        concurrency: 4,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(acceptEnv) });
    await waitFor(() => transport.chunks.length === offer.chunkCount, 'lazy chunks after FileAccept');
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x69),
        sentAtMs: 1_766_000_000_002,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(6),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBe(offer.chunkCount);
    await session.stop();
  });

  it('streams an eager hub file upload without retaining the whole file', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 750_000 }, (_, i) => (i * 13 + Math.floor(i / 307)) & 0xff);
    async function* source(): AsyncGenerator<Uint8Array> {
      for (let offset = 0; offset < data.length; offset += 19_321) {
        yield data.subarray(offset, Math.min(offset + 19_321, data.length));
      }
    }
    const bytesProgress: number[] = [];
    const sendPromise = session.sendFileStream(source(), data.length, 'clip.mp4', {
      contentId: blobId(data),
      mime: 'video/mp4',
      timeoutMs: 2000,
      onBytesProgress: (uploaded) => bytesProgress.push(uploaded),
    });
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offer.name).toBe('clip.mp4');
    expect(offer.size).toBe(data.length);
    expect(offer.mime).toBe('video/mp4');
    expect(offer.chunks?.length).toBe(transport.chunks.length);
    expect(transport.chunks.length).toBe(offer.chunkCount);
    expect(transport.chunks.some((bytes) => decodeChunkFrame(bytes).offset === 0)).toBe(true);
    expect(bytesProgress[bytesProgress.length - 1]).toBe(data.length);

    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x6d),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(9),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(result.name).toBe('clip.mp4');
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBe(offer.chunkCount);
    expect(result.blobId).toEqual(new Uint8Array(32).fill(9));
    await session.stop();
  });

  it('waits for transport backpressure before streaming the next chunk', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 600_000 }, (_, i) => (i * 7) & 0xff);
    async function* source(): AsyncGenerator<Uint8Array> {
      yield data;
    }
    let releaseFirst!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    const originalSend = transport.sendChunkFrame.bind(transport);
    transport.sendChunkFrame = (payload: Uint8Array): void | Promise<void> => {
      originalSend(payload);
      calls += 1;
      return calls === 1 ? blocked : undefined;
    };
    const sendPromise = session.sendFileStream(source(), data.length, 'backpressure.bin', {
      contentId: blobId(data),
      timeoutMs: 2000,
    });
    await waitFor(() => calls === 1, 'first chunk write');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    expect(transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer)).toBe(
      false,
    );
    releaseFirst();
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x6e),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(10),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    await sendPromise;
    await session.stop();
  });

  it('cancels a streamed upload while a chunk write is waiting', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 600_000 }, (_, i) => (i * 11) & 0xff);
    async function* source(): AsyncGenerator<Uint8Array> {
      yield data;
    }
    let blockWrite = true;
    const originalSend = transport.sendChunkFrame.bind(transport);
    transport.sendChunkFrame = (payload: Uint8Array): void | Promise<void> => {
      originalSend(payload);
      if (!blockWrite) return undefined;
      blockWrite = false;
      return new Promise<void>(() => undefined);
    };
    const controller = new AbortController();
    const sendPromise = session.sendFileStream(source(), data.length, 'cancel.bin', {
      contentId: blobId(data),
      timeoutMs: 2000,
      signal: controller.signal,
    });
    await waitFor(() => transport.chunks.length === 1, 'first chunk');
    controller.abort();
    await expect(sendPromise).rejects.toThrow('cancelled');
    expect(transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer)).toBe(
      false,
    );
    await session.stop();
  });

  it('uploads a prepared native-sealed file and builds its FileOffer', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 29 + i / 607) & 0xff);
    let closed = false;
    const sendPromise = session.sendPreparedFile(
      async (ctx) => {
        const parts = fastCdcSplit(data);
        let offset = 0;
        const frames = parts.map((part, index) => {
          const sealed = sealChunk(ctx.fileKey, ctx.contentId, index, offset, part);
          const frame = encodeChunkFrame({
            transferId: ctx.transferId,
            index,
            offset,
            chunkLen: sealed.ciphertext.length,
            chunk: sealed.ciphertext,
          });
          const ref = {
            offset,
            len: part.length,
            chunkId: sealed.chunkId,
            plainLen: part.length,
            cid: sealed.cid,
          };
          offset += part.length;
          return { frame, plainLen: part.length, ref };
        });
        let cursor = 0;
        return {
          size: data.length,
          async nextFrame() {
            const item = frames[cursor++];
            return item ? { frame: item.frame, plainLen: item.plainLen } : null;
          },
          async finish(meta) {
            const manifest = {
              version: 1,
              name: meta.name,
              size: data.length,
              chunker: CHUNKER_FASTCDC,
              epoch: meta.epoch,
              chunks: frames.map((item) => item.ref),
              mime: meta.mime,
              createdAtMs: meta.createdAtMs,
              compress: COMPRESS_NONE,
            };
            return {
              manifest: encodeManifest(manifest),
              chunkCount: frames.length,
              size: data.length,
            };
          },
          close() {
            closed = true;
          },
        };
      },
      'prepared.mp4',
      { contentId: blobId(data), mime: 'video/mp4', timeoutMs: 2000 },
    );
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offer.name).toBe('prepared.mp4');
    expect(offer.size).toBe(data.length);
    expect(offer.mime).toBe('video/mp4');
    expect(offer.chunks).toBeUndefined();
    expect(offer.manifest).toBeTruthy();
    const manifest = decodeManifest(offer.manifest!);
    expect(manifest.chunks.length).toBe(transport.chunks.length);
    expect(manifest.chunks.length).toBe(offer.chunkCount);
    expect(computeManifestId(manifest)).toEqual(offer.manifestDigest);

    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x6f),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(11),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBe(offer.chunkCount);
    expect(result.blobId).toEqual(new Uint8Array(32).fill(11));
    expect(closed).toBe(true);
    await session.stop();
  });

  it('skips an already uploaded hub chunk prefix on retry', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 29 + i / 607) & 0xff);
    const parts = fastCdcSplit(data);
    expect(parts.length).toBeGreaterThan(1);
    const resumeBytes = parts[0].length;
    const uploadTransferId = Uint8Array.from({ length: 16 }, (_, i) => i + 0x30);
    let nextFrameCalls = 0;
    let uploadDirectCalls = 0;
    let closed = false;
    const sendPromise = session.sendPreparedFile(
      async (ctx) => {
        let offset = 0;
        const frames = parts.map((part, index) => {
          const sealed = sealChunk(ctx.fileKey, ctx.contentId, index, offset, part);
          const frame = encodeChunkFrame({
            transferId: ctx.transferId,
            index,
            offset,
            chunkLen: sealed.ciphertext.length,
            chunk: sealed.ciphertext,
          });
          const ref = {
            offset,
            len: part.length,
            chunkId: sealed.chunkId,
            plainLen: part.length,
            cid: sealed.cid,
          };
          offset += part.length;
          return { frame, plainLen: part.length, ref };
        });
        let cursor = 0;
        return {
          size: data.length,
          async nextFrame() {
            nextFrameCalls += 1;
            const item = frames[cursor++];
            return item ? { frame: item.frame, plainLen: item.plainLen } : null;
          },
          async finish(meta: { name: string; mime?: string; epoch: number; createdAtMs: number }) {
            return {
              manifest: encodeManifest({
                version: 1,
                name: meta.name,
                size: data.length,
                chunker: CHUNKER_FASTCDC,
                epoch: meta.epoch,
                chunks: frames.map((item) => item.ref),
                mime: meta.mime,
                createdAtMs: meta.createdAtMs,
                compress: COMPRESS_NONE,
              }),
              chunkCount: frames.length,
              size: data.length,
            };
          },
          async uploadDirect() {
            uploadDirectCalls += 1;
            throw new Error('resumed upload must not call uploadDirect');
          },
          close() {
            closed = true;
          },
        };
      },
      'resumed.mp4',
      {
        contentId: blobId(data),
        mime: 'video/mp4',
        timeoutMs: 2000,
        transferId: uploadTransferId,
        fileCreatedAtMs: 1_766_000_001_234,
        uploadResumeBytes: resumeBytes,
      },
    );
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes
      .map(decodeEnvelope)
      .find((env) => env.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offer.transferId).toEqual(uploadTransferId);
    expect(decodeManifest(offer.manifest!).createdAtMs).toBe(1_766_000_001_234);
    expect(offer.chunkCount).toBe(parts.length);
    expect(transport.chunks).toHaveLength(parts.length - 1);
    expect(decodeChunkFrame(transport.chunks[0]).index).toBe(1);
    expect(nextFrameCalls).toBe(parts.length + 1);
    expect(uploadDirectCalls).toBe(0);
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x71),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(13),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(result.size).toBe(data.length);
    expect(closed).toBe(true);
    await session.stop();
  });

  it('lets a transport upload prepared chunks directly without pulling them through JS', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(sender, transport);
    session.start();
    transport.push(devList([receiver]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const data = Uint8Array.from({ length: 650_000 }, (_, i) => (i * 19 + i / 503) & 0xff);
    let closed = false;
    let nextFrameCalls = 0;
    let directUploadCalls = 0;
    const sendPromise = session.sendPreparedFile(
      async (ctx) => {
        const parts = fastCdcSplit(data);
        let offset = 0;
        const frames = parts.map((part, index) => {
          const sealed = sealChunk(ctx.fileKey, ctx.contentId, index, offset, part);
          const frame = encodeChunkFrame({
            transferId: ctx.transferId,
            index,
            offset,
            chunkLen: sealed.ciphertext.length,
            chunk: sealed.ciphertext,
          });
          const ref = {
            offset,
            len: part.length,
            chunkId: sealed.chunkId,
            plainLen: part.length,
            cid: sealed.cid,
          };
          offset += part.length;
          return { frame, ref };
        });
        return {
          size: data.length,
          async nextFrame() {
            nextFrameCalls += 1;
            throw new Error('nextFrame must not run after a direct upload');
          },
          async finish(meta) {
            const manifest = {
              version: 1,
              name: meta.name,
              size: data.length,
              chunker: CHUNKER_FASTCDC,
              epoch: meta.epoch,
              chunks: frames.map((item) => item.ref),
              mime: meta.mime,
              createdAtMs: meta.createdAtMs,
              compress: COMPRESS_NONE,
            };
            return {
              manifest: encodeManifest(manifest),
              chunkCount: frames.length,
              size: data.length,
            };
          },
          close() {
            closed = true;
          },
          async uploadDirect(viaTransport, uploadCtx) {
            directUploadCalls += 1;
            expect(viaTransport).toBe(transport);
            expect(uploadCtx.transferId).toEqual(ctx.transferId);
            expect(uploadCtx.epoch).toBe(1);
            expect(uploadCtx.nowMs).toBe(1_766_000_000_000);
            for (const item of frames) viaTransport.sendChunkFrame!(item.frame);
            uploadCtx.onBytesProgress?.(data.length, data.length);
            return { chunkCount: frames.length, uploadedBytes: data.length };
          },
        };
      },
      'direct.mp4',
      { contentId: blobId(data), mime: 'video/mp4', timeoutMs: 2000 },
    );
    await waitFor(
      () => transport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerEnv = transport.sentEnvelopes.map(decodeEnvelope).find((e) => e.bodyType === MessageTypes.FileOffer)!;
    const offer = decodeFileOffer(openEnvelope(offerEnv, k1, sender.ed25519Public).msgBytes);
    expect(offer.name).toBe('direct.mp4');
    expect(offer.size).toBe(data.length);
    expect(offer.chunkCount).toBe(transport.chunks.length);
    expect(offer.chunks).toBeUndefined();
    expect(offer.manifest).toBeTruthy();
    const doneEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: receiver.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x70),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [sender.deviceId.slice()],
        bodyType: MessageTypes.FileDone,
        threadId: offer.transferId.slice(),
      },
      k1,
      receiver.ed25519Seed,
      encodeFileDone({
        transferId: offer.transferId.slice(),
        blobId: new Uint8Array(32).fill(12),
        size: data.length,
        chunkCount: offer.chunkCount,
        ok: true,
      }),
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(doneEnv) });
    const result = await sendPromise;
    expect(directUploadCalls).toBe(1);
    expect(nextFrameCalls).toBe(0);
    expect(result.chunkCount).toBe(offer.chunkCount);
    expect(result.blobId).toEqual(new Uint8Array(32).fill(12));
    expect(closed).toBe(true);
    await session.stop();
  });

  it('rejects a streaming file whose bytes do not match the declared size', async () => {
    const transport = new FakeTransport();
    const session = await baseSession(generateIdentity(), transport);
    session.start();
    async function* source(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2, 3]);
    }
    await expect(
      session.sendFileStream(source(), 4, 'bad.bin', { contentId: blobId(new Uint8Array([1, 2, 3])), timeoutMs: 1000 }),
    ).rejects.toThrow('yielded 3 bytes');
    await session.stop();
  });

  it('announces text/file capabilities through MemberProfile', async () => {
    const identity = generateIdentity();
    const transport = new FakeTransport();
    await baseSession(identity, transport, {
      deviceName: 'Pixel',
      capabilities: DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest,
    });
    const profile = transport.controls.find((c) => c.type === MessageTypes.MemberProfile);
    expect(profile).toBeTruthy();
    expect(profile!.msg.get(1)).toBe('Pixel');
    expect(profile!.msg.get(2)).toBe(3);
    expect(profile!.msg.get(3)).toBe(41);
  });
});

describe('DeviceSession notification mirror', () => {
  it('sends NotifyPut, receives it with dedupe and routes replies to the origin', async () => {
    const phone = generateIdentity();
    const laptop = generateIdentity();
    const transport = new FakeTransport();
    const notifications: any[] = [];
    const replies: any[] = [];
    const session = await baseSession(phone, transport, {
      onNotification: (record) => {
        notifications.push(record);
      },
      onNotificationReply: (record) => {
        replies.push(record);
      },
    });
    session.start();
    transport.push(devList([laptop]));
    await waitFor(() => session.devices().length === 1, 'DevList');

    const notificationId = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    const put = {
      id: notificationId,
      appName: 'Messages',
      package: 'com.example.messages',
      title: 'Alice',
      text: 'Are you there?',
      postedAtMs: 1_766_000_000_000,
      replyable: true,
    };
    const result = await session.sendNotification(put, { timeoutMs: 1000 });
    expect(result.epoch).toBe(1);
    const sent = decodeEnvelope(transport.sentEnvelopes[transport.sentEnvelopes.length - 1]);
    expect(sent.bodyType).toBe(MessageTypes.NotifyPut);
    expect(sent.recipients).toEqual([]);
    expect(decodeNotifyPut(openEnvelope(sent, k1, phone.ed25519Public).msgBytes)).toEqual(put);

    const incoming = encodeNotifyPut({ ...put, text: 'from laptop' });
    const incomingEnv = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: laptop.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x71),
        sentAtMs: 1_766_000_000_001,
        ttlMs: 0,
        recipients: [],
        bodyType: MessageTypes.NotifyPut,
      },
      k1,
      laptop.ed25519Seed,
      incoming,
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(incomingEnv) });
    await waitFor(() => notifications.length === 1, 'notification callback');
    expect(notifications[0].sender).toEqual(laptop.deviceId);
    expect(notifications[0].text).toBe('from laptop');
    await waitFor(() => transport.delivered.length === 1, 'notification DeliveredAck');
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(incomingEnv) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(notifications).toHaveLength(1);

    const replyResult = await session.sendNotificationReply(notificationId, 'On my way', laptop.deviceId, {
      timeoutMs: 1000,
    });
    expect(replyResult.epoch).toBe(1);
    const replyEnv = decodeEnvelope(transport.sentEnvelopes[transport.sentEnvelopes.length - 1]);
    expect(replyEnv.bodyType).toBe(MessageTypes.NotifyReply);
    expect(replyEnv.recipients).toEqual([laptop.deviceId]);
    const decodedReply = decodeNotifyReply(openEnvelope(replyEnv, k1, phone.ed25519Public).msgBytes);
    expect(decodedReply.notificationId).toEqual(notificationId);
    expect(decodedReply.text).toBe('On my way');

    const incomingReply = encodeNotifyReply({
      notificationId,
      text: 'On my way too',
      sentAtMs: 1_766_000_000_002,
    });
    const replyIn = sealEnvelopeCBOR(
      {
        groupId,
        epoch: 1,
        sender: laptop.deviceId.slice(),
        msgId: new Uint8Array(16).fill(0x72),
        sentAtMs: 1_766_000_000_002,
        ttlMs: 0,
        recipients: [phone.deviceId.slice()],
        bodyType: MessageTypes.NotifyReply,
      },
      k1,
      laptop.ed25519Seed,
      incomingReply,
    );
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(replyIn) });
    await waitFor(() => replies.length === 1, 'notification reply callback');
    expect(replies[0].sender).toEqual(laptop.deviceId);
    expect(replies[0].text).toBe('On my way too');
    await session.stop();
  });
});

describe('DeviceSession inbound files', () => {
  it('accepts a FileOffer, pulls missing chunks via ChunkFetch and reports FileDone', async () => {
    const sender = generateIdentity();
    const receiver = generateIdentity();
    const senderTransport = new FakeTransport();
    const receiverTransport = new FakeTransport();
    const received: any[] = [];
    const progress: any[] = [];
    let openedChunks = 0;
    let incomingPlan: any;
    const spool = new Map<string, Uint8Array>();
    const senderSession = await baseSession(sender, senderTransport);
    const receiverSession = await baseSession(receiver, receiverTransport, {
      onFileReceived: (record) => {
        received.push(record);
      },
      onFileProgress: (event) => {
        progress.push(event);
      },
      onIncomingFilePlanned: (event) => {
        incomingPlan = event;
      },
      incomingChunkSpool: {
        read: async (chunkId) => spool.get(hexBytes(chunkId)) ?? null,
        write: async (_transferId, chunkId, ciphertext) => {
          spool.set(hexBytes(chunkId), ciphertext.slice());
        },
      },
      openIncomingChunk: async (input) => {
        openedChunks += 1;
        return openChunk(
          input.fileKey,
          input.contentId,
          input.index,
          input.offset,
          input.ciphertext,
          input.cid,
          input.plainLen,
        );
      },
      maxIncomingFileBytes: 4 * 1024 * 1024,
    });
    senderSession.start();
    receiverSession.start();
    senderTransport.push(devList([receiver]));
    receiverTransport.push(devList([sender]));
    await waitFor(() => senderSession.devices().length === 1 && receiverSession.devices().length === 1, 'DevLists');

    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 31 + Math.floor(i / 251)) & 0xff);
    const sendPromise = senderSession.sendFile(data, 'photo.bin', {
      mime: 'image/png',
      timeoutMs: 5000,
    });
    await waitFor(
      () => senderTransport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'FileOffer',
    );
    const offerBytes = senderTransport.sentEnvelopes.find(
      (bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer,
    )!;
    receiverTransport.push({ kind: SealedKind.Envelope, payload: offerBytes });

    await waitFor(() => receiverTransport.controls.some((c) => c.type === MessageTypes.ChunkFetch), 'ChunkFetch');
    const fetchControl = receiverTransport.controls.find((c) => c.type === MessageTypes.ChunkFetch)!;
    const fetch = decodeChunkFetch(encodeCbor(fetchControl.msg as any));
    expect(fetch.want.length).toBeGreaterThan(0);
    const framesByIndex = new Map(
      senderTransport.chunks.map((encoded) => {
        const frame = decodeChunkFrame(encoded);
        return [frame.index, encoded] as const;
      }),
    );
    for (const want of fetch.want) {
      const encoded = framesByIndex.get(want.index);
      expect(encoded).toBeTruthy();
      await receiverTransport.deliverChunk(encoded!);
    }
    await waitFor(() => received.length === 1, 'onFileReceived');
    expect(received[0].name).toBe('photo.bin');
    expect(received[0].size).toBe(data.length);
    expect(received[0].sender).toEqual(sender.deviceId);
    expect(received[0].data).toEqual(data);
    expect(incomingPlan.offer.name).toBe('photo.bin');
    expect(incomingPlan.manifest.chunks.length).toBeGreaterThan(0);
    expect(spool.size).toBe(incomingPlan.manifest.chunks.length);
    expect(progress.some((event) => event.phase === 'receiving' && event.receivedBytes > 0)).toBe(true);
    expect(progress.some((event) => event.phase === 'saving')).toBe(true);
    expect(progress[progress.length - 1]).toMatchObject({
      name: 'photo.bin',
      size: data.length,
      receivedBytes: data.length,
      receivedChunks: progress[progress.length - 1].chunkCount,
      phase: 'done',
    });
    expect(openedChunks).toBeGreaterThan(0);

    await waitFor(
      () => receiverTransport.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileDone),
      'FileDone',
    );
    const doneBytes = receiverTransport.sentEnvelopes.find(
      (bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileDone,
    )!;
    senderTransport.push({ kind: SealedKind.Envelope, payload: doneBytes });
    const result = await sendPromise;
    expect(result.size).toBe(data.length);
    expect(result.blobId).toEqual(received[0].blobId);

    // A brand-new receiver session over a different transport must rebuild
    // Have from the encrypted spool alone and finish without another
    // ChunkFetch (no sender-side chunk delivery is provided here).
    const resumedReceived: any[] = [];
    const resumedTransport = new FakeTransport();
    const resumedSession = await baseSession(receiver, resumedTransport, {
      onFileReceived: (record) => {
        resumedReceived.push(record);
      },
      incomingChunkSpool: {
        read: async (chunkId) => spool.get(hexBytes(chunkId)) ?? null,
        write: async (_transferId, chunkId, ciphertext) => {
          spool.set(hexBytes(chunkId), ciphertext.slice());
        },
      },
      maxIncomingFileBytes: 4 * 1024 * 1024,
    });
    resumedSession.start();
    resumedTransport.push(devList([sender]));
    await waitFor(() => resumedSession.devices().length === 1, 'resumed DevList');
    resumedTransport.push({ kind: SealedKind.Envelope, payload: offerBytes });
    await waitFor(() => resumedReceived.length === 1, 'spool-rebuilt resume');
    expect(resumedReceived[0].data).toEqual(data);
    expect(resumedTransport.controls.some((c) => c.type === MessageTypes.ChunkFetch)).toBe(false);
    await resumedSession.stop();

    await senderSession.stop();
    await receiverSession.stop();
  });

  it('queues extra incoming files behind the concurrent limit', async () => {
    const senderA = generateIdentity();
    const senderB = generateIdentity();
    const receiver = generateIdentity();
    const transportA = new FakeTransport();
    const transportB = new FakeTransport();
    const transportR = new FakeTransport();
    const received: any[] = [];
    const receiverSession = await baseSession(receiver, transportR, {
      onFileReceived: (record) => {
        received.push(record);
      },
      maxIncomingFileBytes: 4 * 1024 * 1024,
      maxConcurrentIncomingFiles: 1,
    });
    const senderSessionA = await baseSession(senderA, transportA, {
      random: (n) => new Uint8Array(n).fill(0xa1),
    });
    const senderSessionB = await baseSession(senderB, transportB, {
      random: (n) => new Uint8Array(n).fill(0xb2),
    });
    for (const session of [receiverSession, senderSessionA, senderSessionB]) session.start();
    transportR.push(devList([senderA, senderB]));
    transportA.push(devList([receiver]));
    transportB.push(devList([receiver]));
    await waitFor(
      () =>
        receiverSession.devices().length === 2 &&
        senderSessionA.devices().length === 1 &&
        senderSessionB.devices().length === 1,
      'DevLists',
    );

    const dataA = Uint8Array.from({ length: 500_000 }, (_, i) => (i * 7 + 1) & 0xff);
    const dataB = Uint8Array.from({ length: 500_000 }, (_, i) => (i * 13 + 5) & 0xff);
    const promiseA = senderSessionA.sendFile(dataA, 'a.bin', { timeoutMs: 8000 });
    await waitFor(
      () => transportA.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'offer A',
    );
    const offerABytes = transportA.sentEnvelopes.find(
      (bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer,
    )!;
    const offerA = decodeFileOffer(openEnvelope(decodeEnvelope(offerABytes), k1, senderA.ed25519Public).msgBytes);
    transportR.push({ kind: SealedKind.Envelope, payload: offerABytes });
    await waitFor(() => transportR.controls.some((c) => c.type === MessageTypes.ChunkFetch), 'first ChunkFetch');

    const promiseB = senderSessionB.sendFile(dataB, 'b.bin', { timeoutMs: 8000 });
    await waitFor(
      () => transportB.sentEnvelopes.some((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer),
      'offer B',
    );
    const offerBBytes = transportB.sentEnvelopes.find(
      (bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileOffer,
    )!;
    const offerB = decodeFileOffer(openEnvelope(decodeEnvelope(offerBBytes), k1, senderB.ed25519Public).msgBytes);
    transportR.push({ kind: SealedKind.Envelope, payload: offerBBytes });
    await waitFor(
      () =>
        transportR.sentEnvelopes.filter((bytes) => decodeEnvelope(bytes).bodyType === MessageTypes.FileAccept)
          .length === 2,
      'both FileAccept envelopes',
    );
    const fetches = () =>
      transportR.controls
        .filter((c) => c.type === MessageTypes.ChunkFetch)
        .map((c) => decodeChunkFetch(encodeCbor(c.msg as any)));
    expect(fetches().some((f) => hexId(f.transferId) === hexId(offerA.transferId))).toBe(true);
    expect(fetches().some((f) => hexId(f.transferId) === hexId(offerB.transferId))).toBe(false);

    const deliver = async (senderTransport: FakeTransport, fetch: ReturnType<typeof decodeChunkFetch>) => {
      const byIndex = new Map(
        senderTransport.chunks.map((encoded) => {
          const frame = decodeChunkFrame(encoded);
          return [frame.index, encoded] as const;
        }),
      );
      for (const want of fetch.want) await transportR.deliverChunk(byIndex.get(want.index)!);
    };
    const fetchA = fetches().find((f) => hexId(f.transferId) === hexId(offerA.transferId))!;
    await deliver(transportA, fetchA);
    await waitFor(() => received.length === 1, 'first file received');
    await waitFor(
      () => fetches().some((f) => hexId(f.transferId) === hexId(offerB.transferId)),
      'second ChunkFetch after slot frees',
    );
    const fetchB = fetches().find((f) => hexId(f.transferId) === hexId(offerB.transferId))!;
    await deliver(transportB, fetchB);
    await waitFor(() => received.length === 2, 'second file received');
    expect(received.find((r) => r.name === 'a.bin')!.data).toEqual(dataA);
    expect(received.find((r) => r.name === 'b.bin')!.data).toEqual(dataB);

    for (const bytes of transportR.sentEnvelopes) {
      const env = decodeEnvelope(bytes);
      if (env.bodyType !== MessageTypes.FileDone) continue;
      const done = decodeFileDone(openEnvelope(env, k1, receiver.ed25519Public).msgBytes);
      if (hexId(done.transferId) === hexId(offerA.transferId)) {
        transportA.push({ kind: SealedKind.Envelope, payload: bytes });
      } else if (hexId(done.transferId) === hexId(offerB.transferId)) {
        transportB.push({ kind: SealedKind.Envelope, payload: bytes });
      }
    }
    await Promise.all([promiseA, promiseB]);
    await receiverSession.stop();
    await senderSessionA.stop();
    await senderSessionB.stop();
  });
});

describe('DeviceSession backlog limits', () => {
  it('stores a stale ClipPut without applying and acknowledges Stored', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await baseSession(receiver, transport, {
      onClip: (record) => {
        records.push(record);
      },
      autoApplyMaxAgeMs: 60_000,
      nowMs: () => 1_766_000_100_000,
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');

    const { env } = clipEnvelope(sender, 'stale backlog', 7);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => records.length === 1, 'stale clip callback');
    await waitFor(() => transport.sentEnvelopes.length === 1, 'stale ClipAck');
    const ack = openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public);
    expect(ack.result).toBe(ClipAckResult.Stored);
    expect(ack.reason).toContain('stale');
    await session.stop();
  });
});

function hexId(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
}

describe('DeviceSession cross-transport dedupe', () => {
  it('acknowledges but does not re-apply a ClipPut already seen on another transport', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await baseSession(receiver, transport, {
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');

    const { env, header, eventId } = clipEnvelope(sender, 'already seen directly', 1);
    session.mergeSeenIds([hexId(header.msgId)], [hexId(eventId)]);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => transport.delivered.length === 1, 'DeliveredAck for merged seen id');
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck for merged seen id');
    expect(records).toHaveLength(0);
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );
    await session.stop();
  });
});

function richClipEnvelope(
  sender: DeviceIdentity,
  kind: number,
  inline: Uint8Array,
  seq: number,
): {
  env: ReturnType<typeof sealEnvelopeCBOR>;
  header: EnvelopeHeader;
  eventId: Uint8Array;
} {
  const now = 1_766_000_000_000;
  const eventId = uuidV7(now, new Uint8Array(10).fill(seq + 80));
  const msgId = uuidV7(now, new Uint8Array(10).fill(seq + 90));
  const cid = contentId(kind, inline);
  const body = encodeClipPut({
    eventId,
    origin: sender.deviceId.slice(),
    originId: new Uint8Array(16).fill(0x5a),
    seq,
    createdAtMs: now,
    contentId: cid,
    kind,
    payload: { inline, len: inline.length },
    sensitive: false,
    preview: 'rich preview',
    mime: undefined,
    pinned: false,
    ttlMs: 0,
    ts: now,
    schema: 1,
  });
  const header: EnvelopeHeader = {
    groupId,
    epoch: 1,
    sender: sender.deviceId.slice(),
    msgId,
    sentAtMs: now,
    ttlMs: 0,
    recipients: [],
    bodyType: MessageTypes.ClipPut,
  };
  return { env: sealEnvelopeCBOR(header, k1, sender.ed25519Seed, body), header, eventId };
}

describe('DeviceSession inline rich ClipPut', () => {
  it('dispatches inline HTML when the caller accepts that kind', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await baseSession(receiver, transport, {
      acceptedClipKinds: [ClipKind.Text, ClipKind.HTML],
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const html = new TextEncoder().encode('<p>rich <b>text</b></p>');
    const { env } = richClipEnvelope(sender, ClipKind.HTML, html, 1);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => records.length === 1, 'rich clip callback');
    expect(records[0].kind).toBe(ClipKind.HTML);
    expect(records[0].text).toBe('');
    expect(records[0].inline).toEqual(html);
    await waitFor(() => transport.sentEnvelopes.length === 1, 'rich ClipAck');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );
    await session.stop();
  });

  it('skips inline HTML when the caller only accepts text', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    let applied = 0;
    const session = await baseSession(receiver, transport, {
      onClip: () => {
        applied += 1;
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const { env } = richClipEnvelope(sender, ClipKind.HTML, new TextEncoder().encode('<b>nope</b>'), 2);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'skipped ClipAck');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Skipped,
    );
    expect(applied).toBe(0);
    await session.stop();
  });
});

describe('DeviceSession inline PNG ClipPut', () => {
  it('dispatches inline PNG when the caller declares that kind', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await baseSession(receiver, transport, {
      acceptedClipKinds: [ClipKind.Text, ClipKind.ImagePNG],
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { env } = richClipEnvelope(sender, ClipKind.ImagePNG, png, 3);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => records.length === 1, 'PNG clip callback');
    expect(records[0].kind).toBe(ClipKind.ImagePNG);
    expect(records[0].inline).toEqual(png);
    await waitFor(() => transport.sentEnvelopes.length === 1, 'PNG ClipAck');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );
    await session.stop();
  });
});

describe('DeviceSession inline RTF ClipPut', () => {
  it('dispatches inline RTF when the caller declares that kind', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await baseSession(receiver, transport, {
      acceptedClipKinds: [ClipKind.Text, ClipKind.RTF],
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const rtf = new TextEncoder().encode('{\\rtf1 hello}');
    const { env } = richClipEnvelope(sender, ClipKind.RTF, rtf, 4);
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(env) });
    await waitFor(() => records.length === 1, 'RTF clip callback');
    expect(records[0].kind).toBe(ClipKind.RTF);
    expect(records[0].inline).toEqual(rtf);
    await waitFor(() => transport.sentEnvelopes.length === 1, 'RTF ClipAck');
    expect(openClipAck(decodeEnvelope(transport.sentEnvelopes[0]), k1, receiver.ed25519Public).result).toBe(
      ClipAckResult.Applied,
    );
    await session.stop();
  });
});

describe('DeviceSession rich send', () => {
  it('sends an inline HTML ClipPut with caller MIME and preview', async () => {
    const identity = generateIdentity();
    const transport = new FakeTransport();
    const session = await baseSession(identity, transport);
    session.start();
    const html = new TextEncoder().encode('<p>send <b>rich</b></p>');
    const result = await session.sendClip(ClipKind.HTML, html, {
      mime: 'text/html',
      preview: 'send rich',
      timeoutMs: 1000,
    });
    expect(result.seq).toBe(1);
    expect(transport.sentEnvelopes).toHaveLength(1);
    const env = decodeEnvelope(transport.sentEnvelopes[0]);
    expect(env.bodyType).toBe(MessageTypes.ClipPut);
    const clip = openClipPut(env, k1, identity.ed25519Public);
    expect(clip.kind).toBe(ClipKind.HTML);
    expect(clip.mime).toBe('text/html');
    expect(clip.preview).toBe('send rich');
    expect(clip.payload.inline).toEqual(html);
    await session.stop();
  });
});

describe('DeviceSession clipboard controls', () => {
  it('rejects retired ClipPin and ClipDelete envelopes with an explicit error', async () => {
    const receiver = generateIdentity();
    const sender = generateIdentity();
    const transport = new FakeTransport();
    const errors: string[] = [];
    const session = await baseSession(receiver, transport, {
      onError: (error) => {
        errors.push(error.message);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    const now = 1_766_000_000_000;
    const eventId = new Uint8Array(16).fill(7);
    const header = (fill: number, bodyType: number): EnvelopeHeader => ({
      groupId,
      epoch: 1,
      sender: sender.deviceId.slice(),
      msgId: uuidV7(now, new Uint8Array(10).fill(fill)),
      sentAtMs: now,
      ttlMs: 0,
      recipients: [],
      bodyType,
    });
    transport.push({
      kind: SealedKind.Envelope,
      payload: encodeEnvelope(
        sealEnvelopeCBOR(
          header(21, MessageTypes.ClipPin),
          k1,
          sender.ed25519Seed,
          encodeClipPin({ eventId, pinned: true }),
        ),
      ),
    });
    transport.push({
      kind: SealedKind.Envelope,
      payload: encodeEnvelope(
        sealEnvelopeCBOR(header(22, MessageTypes.ClipDelete), k1, sender.ed25519Seed, encodeClipDelete({ eventId })),
      ),
    });
    await waitFor(
      () => errors.filter((message) => message.includes('retired ClipPin')).length === 2,
      'rejection errors for retired controls',
    );
    expect(errors.filter((message) => message.includes('retired ClipPin'))).toHaveLength(2);
    await session.stop();
  });
});
