import { describe, expect, it } from 'vitest';
import {
  MemberSession,
  MessageTypes,
  SealedKind,
  blobId,
  decodeChunkFrame,
  decodeEnvelope,
  decodeFileOffer,
  decodeManifest,
  encodeControl,
  encodeFileAccept,
  encodeFileDone,
  encodeEnvelope,
  encodeKeyGrant,
  keyGrantID,
  openChunk,
  openClipPut,
  openEnvelope,
  sealEnvelopeCBOR,
  sealKeyGrant,
  type MemberTransport,
  type SealedMessage,
} from '../src';
import { getBytes, getUint, type CborMap } from '../src/cbor';
import { generateIdentity } from '../src/identity';

function control(type: number, msg: CborMap): SealedMessage {
  return { kind: SealedKind.Control, payload: encodeControl({ type, msg }) };
}

class FakeMemberTransport implements MemberTransport {
  result: { peerDeviceId: Uint8Array; peerEd25519Public: Uint8Array; capabilities: number | bigint };
  queue: SealedMessage[] = [];
  sentEnvelopes: Uint8Array[] = [];
  controls: { type: number; msg: CborMap }[] = [];
  delivered: Uint8Array[][] = [];
  closed = false;
  constructor(peerDeviceId: Uint8Array, peerEd: Uint8Array) {
    this.result = { peerDeviceId, peerEd25519Public: peerEd, capabilities: 15 };
  }
  sendControl(type: number, msg: Map<number, any>): void {
    this.controls.push({ type, msg });
    if (type === MessageTypes.Ping) {
      this.queue.push(
        control(
          MessageTypes.Pong,
          new Map<number, any>([
            [1, getBytes(msg, 1)],
            [2, msg.get(2) ?? 0],
          ]),
        ),
      );
    }
  }
  sendEnvelope(bytes: Uint8Array): void {
    this.sentEnvelopes.push(bytes);
    const env = decodeEnvelope(bytes);
    this.queue.push(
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
    this.delivered.push(ids);
  }
  sendChunkFrame(_payload: Uint8Array): void {}
  async receiveMessage(): Promise<SealedMessage> {
    const m = this.queue.shift();
    if (!m) throw new Error('no queued test message');
    return m;
  }
  close(): void {
    this.closed = true;
  }
  setChunkHandler(_handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {}
}

describe('MemberSession', () => {
  it("announces the member's display profile on connect", async () => {
    const identity = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xab),
      hubEd = generateIdentity().ed25519Public;
    const transport = new FakeMemberTransport(hubId, hubEd);
    await MemberSession.connect({
      identity,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId: new Uint8Array(16).fill(0x11) },
      keys: [{ epoch: 1, key: new Uint8Array(32).fill(1) }],
      transport,
      deviceName: '书房电脑',
      platform: 1,
      capabilities: 0x1b,
    });
    const profile = transport.controls.find((c) => c.type === MessageTypes.MemberProfile);
    expect(profile).toBeTruthy();
    expect(profile!.msg.get(1)).toBe('书房电脑');
    expect(profile!.msg.get(2)).toBe(1);
    expect(profile!.msg.get(3)).toBe(0x1b);
  });

  it('sends a signed ClipPut and waits for EnvelopeAck', async () => {
    const identity = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xab),
      hubEd = generateIdentity().ed25519Public;
    const k1 = new Uint8Array(32).fill(1);
    const transport = new FakeMemberTransport(hubId, hubEd);
    const session = await MemberSession.connect({
      identity,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId: new Uint8Array(16).fill(0x11) },
      keys: [{ epoch: 1, key: k1 }],
      nextSeq: 5,
      transport,
      nowMs: () => 1_766_000_000_000,
    });
    const res = await session.sendClipPut('hello');
    expect(res.seq).toBe(5);
    expect(res.epoch).toBe(1);
    expect(session.nextSequence).toBe(6);
    expect(transport.sentEnvelopes).toHaveLength(1);
    const env = decodeEnvelope(transport.sentEnvelopes[0]);
    expect(env.epoch).toBe(1);
    expect(env.bodyType).toBe(MessageTypes.ClipPut);
    expect(env.recipients).toEqual([]);
    const clip = openClipPut(env, k1, identity.ed25519Public);
    expect(new TextDecoder().decode(clip.payload.inline!)).toBe('hello');
    expect(clip.seq).toBe(5);
    expect(clip.origin).toEqual(identity.deviceId);
    expect(clip.preview).toBe('hello');
  });

  it('installs a sealed KeyGrant during sync and sends KeyAck', async () => {
    const identity = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xab),
      hubEd = generateIdentity().ed25519Public;
    const k1 = new Uint8Array(32).fill(1),
      k2 = new Uint8Array(32).fill(2);
    const transport = new FakeMemberTransport(hubId, hubEd);
    const session = await MemberSession.connect({
      identity,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId: new Uint8Array(16).fill(0x11) },
      keys: [{ epoch: 1, key: k1 }],
      nextSeq: 1,
      transport,
      nowMs: () => 1_766_000_000_000,
    });
    const g = sealKeyGrant({
      groupId: new Uint8Array(16).fill(0x11),
      recipientDeviceId: identity.deviceId,
      recipientXPub: identity.x25519Public,
      epoch: 2,
      entries: [{ epoch: 2, key: k2 }],
      issuedAtMs: 1_766_000_000_000,
      random: (n) => new Uint8Array(n).fill(7),
    });
    transport.queue.push({ kind: SealedKind.KeyGrant, payload: encodeKeyGrant(g) });
    await session.sync();
    expect(session.currentEpoch()).toBe(2);
    const ack = transport.controls.find((c) => c.type === MessageTypes.KeyAck);
    expect(ack).toBeTruthy();
    expect(getUint(ack!.msg, 1)).toBe(2);
    expect(getBytes(ack!.msg, 2)).toEqual(keyGrantID(g));
    const res = await session.sendClipPut('after grant');
    expect(res.epoch).toBe(2);
    const env = decodeEnvelope(transport.sentEnvelopes[transport.sentEnvelopes.length - 1]);
    expect(openClipPut(env, k2, identity.ed25519Public).preview).toBe('after grant');
  });
});

describe('MemberSession.sendFile', () => {
  it('uploads FastCDC chunks, offers the manifest, and completes on FileDone', async () => {
    const browser = generateIdentity();
    const receiver = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xac);
    const hubEd = generateIdentity().ed25519Public;
    const groupId = new Uint8Array(16).fill(0x11);
    const k1 = new Uint8Array(32).fill(1);
    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 31 + Math.floor(i / 251)) & 0xff);
    const queue: SealedMessage[] = [];
    const chunks: Uint8Array[] = [];
    const receivedChunks: Uint8Array[] = [];
    const transport: MemberTransport = {
      result: { peerDeviceId: hubId, peerEd25519Public: hubEd, capabilities: 15 },
      sendControl(type, msg) {
        if (type === MessageTypes.Ping) {
          queue.push(
            control(
              MessageTypes.Pong,
              new Map<number, any>([
                [1, getBytes(msg, 1)],
                [2, msg.get(2) ?? 0],
              ]),
            ),
          );
        }
      },
      sendEnvelope(bytes) {
        const env = decodeEnvelope(bytes);
        queue.push(
          control(
            MessageTypes.EnvelopeAck,
            new Map<number, any>([
              [1, env.msgId],
              [2, 1],
            ]),
          ),
        );
        if (env.bodyType !== MessageTypes.FileOffer) return;
        const opened = openEnvelope(env, k1, browser.ed25519Public);
        const offer = decodeFileOffer(opened.msgBytes);
        expect(env.threadId).toEqual(offer.transferId);
        expect(offer.chunks?.length).toBe(chunks.length);
        let offset = 0;
        for (let i = 0; i < chunks.length; i++) {
          const ref = offer.chunks![i];
          const frame = decodeChunkFrame(chunks[i]);
          expect(frame.index).toBe(i);
          expect(frame.offset).toBe(offset);
          expect(frame.offset).toBe(ref.offset);
          expect(frame.chunkLen).toBe(ref.plainLen + 16);
          const plain = openChunk(offer.fileKey!, offer.contentId!, i, offset, frame.chunk, ref.cid, ref.plainLen);
          receivedChunks.push(plain);
          offset += ref.plainLen;
        }
        expect(offset).toBe(data.length);
        const reply = (bodyType: number, body: Uint8Array, fill: number): SealedMessage => ({
          kind: SealedKind.Envelope,
          payload: encodeEnvelope(
            sealEnvelopeCBOR(
              {
                groupId,
                epoch: 1,
                sender: receiver.deviceId,
                msgId: new Uint8Array(16).fill(fill),
                sentAtMs: 1_766_000_000_001,
                ttlMs: 0,
                recipients: [browser.deviceId],
                bodyType,
              },
              k1,
              receiver.ed25519Seed,
              body,
            ),
          ),
        });
        queue.push(
          reply(
            MessageTypes.FileAccept,
            encodeFileAccept({
              transferId: offer.transferId,
              accept: true,
              needManifest: false,
              have: offer.chunks!.map((c) => c.chunkId),
              concurrency: 4,
            }),
            0xa1,
          ),
        );
        queue.push(
          reply(
            MessageTypes.FileDone,
            encodeFileDone({
              transferId: offer.transferId,
              blobId: blobId(data),
              size: data.length,
              chunkCount: offer.chunkCount,
              ok: true,
            }),
            0xa2,
          ),
        );
      },
      sendChunkFrame(payload) {
        chunks.push(payload);
      },
      sendDeliveredAck() {},
      async receiveMessage() {
        const m = queue.shift();
        if (!m) throw new Error('no queued test message');
        return m;
      },
      close() {},
      setChunkHandler() {},
    };
    const session = await MemberSession.connect({
      identity: browser,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId },
      keys: [{ epoch: 1, key: k1 }],
      nowMs: () => 1_766_000_000_000,
      transport,
    });
    // DevList teaches the browser the receiver's Ed25519 key for response verification.
    queue.push(
      control(
        MessageTypes.DevList,
        new Map<number, any>([
          [
            1,
            [
              new Map<number, any>([
                [1, receiver.deviceId],
                [9, receiver.ed25519Public],
                [10, receiver.x25519Public],
              ]),
            ],
          ],
          [2, true],
          [3, 123],
        ]),
      ),
    );
    const progress: number[] = [];
    const result = await session.sendFile(data, 'doc.bin', {
      mime: 'application/octet-stream',
      onProgress: (done) => progress.push(done),
    });
    const rebuilt = new Uint8Array(receivedChunks.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const part of receivedChunks) {
      rebuilt.set(part, off);
      off += part.length;
    }
    expect(rebuilt).toEqual(data);
    expect(progress[progress.length - 1]).toBe(result.chunkCount);
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBeGreaterThan(1);
    expect(result.blobId).toEqual(blobId(data));
  });
});

describe('MemberSession.sendFileStream', () => {
  it('uploads canonical FastCDC chunks from an async stream and completes', async () => {
    const browser = generateIdentity();
    const receiver = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xad);
    const hubEd = generateIdentity().ed25519Public;
    const groupId = new Uint8Array(16).fill(0x12);
    const k1 = new Uint8Array(32).fill(1);
    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 37 + Math.floor(i / 199)) & 0xff);
    const queue: SealedMessage[] = [];
    const chunks: Uint8Array[] = [];
    const transport: MemberTransport = {
      result: { peerDeviceId: hubId, peerEd25519Public: hubEd, capabilities: 15 },
      sendControl(type, msg) {
        if (type === MessageTypes.Ping) {
          queue.push(
            control(
              MessageTypes.Pong,
              new Map<number, any>([
                [1, getBytes(msg, 1)],
                [2, msg.get(2) ?? 0],
              ]),
            ),
          );
        }
      },
      sendEnvelope(bytes) {
        const env = decodeEnvelope(bytes);
        queue.push(
          control(
            MessageTypes.EnvelopeAck,
            new Map<number, any>([
              [1, env.msgId],
              [2, 1],
            ]),
          ),
        );
        if (env.bodyType !== MessageTypes.FileOffer) return;
        const opened = openEnvelope(env, k1, browser.ed25519Public);
        const offer = decodeFileOffer(opened.msgBytes);
        const reply = (bodyType: number, body: Uint8Array, fill: number): SealedMessage => ({
          kind: SealedKind.Envelope,
          payload: encodeEnvelope(
            sealEnvelopeCBOR(
              {
                groupId,
                epoch: 1,
                sender: receiver.deviceId,
                msgId: new Uint8Array(16).fill(fill),
                sentAtMs: 1_766_000_000_001,
                ttlMs: 0,
                recipients: [browser.deviceId],
                bodyType,
              },
              k1,
              receiver.ed25519Seed,
              body,
            ),
          ),
        });
        queue.push(
          reply(
            MessageTypes.FileAccept,
            encodeFileAccept({
              transferId: offer.transferId,
              accept: true,
              needManifest: false,
              have: offer.chunks!.map((c) => c.chunkId),
              concurrency: 4,
            }),
            0xb1,
          ),
        );
        queue.push(
          reply(
            MessageTypes.FileDone,
            encodeFileDone({
              transferId: offer.transferId,
              blobId: blobId(data),
              size: data.length,
              chunkCount: offer.chunkCount,
              ok: true,
            }),
            0xb2,
          ),
        );
        replays.push(offer);
      },
      sendChunkFrame(payload) {
        chunks.push(payload);
      },
      sendDeliveredAck() {},
      async receiveMessage() {
        const m = queue.shift();
        if (!m) throw new Error('no queued test message');
        return m;
      },
      close() {},
      setChunkHandler() {},
    };
    const replays: any[] = [];
    const session = await MemberSession.connect({
      identity: browser,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId },
      keys: [{ epoch: 1, key: k1 }],
      nowMs: () => 1_766_000_000_000,
      transport,
    });
    queue.push(
      control(
        MessageTypes.DevList,
        new Map<number, any>([
          [
            1,
            [
              new Map<number, any>([
                [1, receiver.deviceId],
                [9, receiver.ed25519Public],
                [10, receiver.x25519Public],
              ]),
            ],
          ],
          [2, true],
          [3, 123],
        ]),
      ),
    );

    async function* source(): AsyncGenerator<Uint8Array> {
      let offset = 0;
      const sizes = [1000, 65536, 131072, 1000000];
      let i = 0;
      while (offset < data.length) {
        const end = Math.min(offset + sizes[i % sizes.length], data.length);
        yield data.subarray(offset, end);
        offset = end;
        i++;
      }
    }
    const progress: Array<[number, number | null]> = [];
    const result = await session.sendFileStream(source(), data.length, 'stream.bin', {
      mime: 'application/octet-stream',
      contentId: blobId(data),
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(result.size).toBe(data.length);
    expect(result.chunkCount).toBeGreaterThan(1);
    expect(progress[0][1]).toBeNull();
    expect(progress[progress.length - 1][1]).toBe(result.chunkCount);
    const offer = replays[0];
    expect(offer.chunks.length).toBe(chunks.length);
    let offset = 0;
    const rebuilt = new Uint8Array(data.length);
    for (let i = 0; i < chunks.length; i++) {
      const ref = offer.chunks[i];
      const frame = decodeChunkFrame(chunks[i]);
      const plain = openChunk(offer.fileKey!, offer.contentId!, i, offset, frame.chunk, ref.cid, ref.plainLen);
      rebuilt.set(plain, offset);
      offset += plain.length;
    }
    expect(offset).toBe(data.length);
    expect(rebuilt).toEqual(data);
  });

  it('rejects a stream whose byte count does not match the declared size', async () => {
    const browser = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xae);
    const hubEd = generateIdentity().ed25519Public;
    const transport = new FakeMemberTransport(hubId, hubEd);
    const session = await MemberSession.connect({
      identity: browser,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId: new Uint8Array(16).fill(0x13) },
      keys: [{ epoch: 1, key: new Uint8Array(32).fill(1) }],
      transport,
    });
    // The fake transport queues a Pong for sync(), but no FileOffer is sent
    // because the declared size mismatch is detected while streaming chunks.
    await expect(
      session.sendFileStream(
        (async function* () {
          yield new Uint8Array([1, 2, 3]);
        })(),
        4,
        'bad.bin',
        { contentId: blobId(new Uint8Array([1, 2, 3])) },
      ),
    ).rejects.toThrow(/declared size/);
  });
});

describe('MemberSession manifest exchange', () => {
  it('re-sends a manifest-only FileOffer when the receiver asks need_manifest', async () => {
    const browser = generateIdentity();
    const receiver = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xaf);
    const hubEd = generateIdentity().ed25519Public;
    const groupId = new Uint8Array(16).fill(0x14);
    const k1 = new Uint8Array(32).fill(1);
    const data = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 19 + 7) & 0xff);
    const queue: SealedMessage[] = [];
    const offers: any[] = [];
    const transport: MemberTransport = {
      result: { peerDeviceId: hubId, peerEd25519Public: hubEd, capabilities: 15 },
      sendControl(type, msg) {
        if (type === MessageTypes.Ping) {
          queue.push(
            control(
              MessageTypes.Pong,
              new Map<number, any>([
                [1, getBytes(msg, 1)],
                [2, msg.get(2) ?? 0],
              ]),
            ),
          );
        }
      },
      sendEnvelope(bytes) {
        const env = decodeEnvelope(bytes);
        queue.push(
          control(
            MessageTypes.EnvelopeAck,
            new Map<number, any>([
              [1, env.msgId],
              [2, 1],
            ]),
          ),
        );
        if (env.bodyType !== MessageTypes.FileOffer) return;
        const offer = decodeFileOffer(openEnvelope(env, k1, browser.ed25519Public).msgBytes);
        offers.push(offer);
        const reply = (bodyType: number, body: Uint8Array, fill: number): SealedMessage => ({
          kind: SealedKind.Envelope,
          payload: encodeEnvelope(
            sealEnvelopeCBOR(
              {
                groupId,
                epoch: 1,
                sender: receiver.deviceId,
                msgId: new Uint8Array(16).fill(fill),
                sentAtMs: 1_766_000_000_001,
                ttlMs: 0,
                recipients: [browser.deviceId],
                bodyType,
              },
              k1,
              receiver.ed25519Seed,
              body,
            ),
          ),
        });
        if (offers.length === 1) {
          expect(offer.chunks).toBeUndefined();
          expect(offer.manifest).toBeUndefined();
          queue.push(
            reply(
              MessageTypes.FileAccept,
              encodeFileAccept({
                transferId: offer.transferId,
                accept: true,
                needManifest: true,
                have: [],
                concurrency: 4,
              }),
              0xc1,
            ),
          );
        } else {
          expect(offer.chunks).toBeUndefined();
          expect(offer.manifest).toBeDefined();
          expect(offer.manifestDigest).toEqual(offers[0].manifestDigest);
          const manifest = decodeManifest(offer.manifest!);
          queue.push(
            reply(
              MessageTypes.FileAccept,
              encodeFileAccept({
                transferId: offer.transferId,
                accept: true,
                needManifest: false,
                have: manifest.chunks.map((chunk) => chunk.chunkId),
                concurrency: 4,
              }),
              0xc2,
            ),
          );
          queue.push(
            reply(
              MessageTypes.FileDone,
              encodeFileDone({
                transferId: offer.transferId,
                blobId: blobId(data),
                size: data.length,
                chunkCount: offer.chunkCount,
                ok: true,
              }),
              0xc3,
            ),
          );
        }
      },
      sendChunkFrame() {},
      sendDeliveredAck() {},
      async receiveMessage() {
        const m = queue.shift();
        if (!m) throw new Error('no queued test message');
        return m;
      },
      close() {},
      setChunkHandler() {},
    };
    const session = await MemberSession.connect({
      identity: browser,
      hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId },
      keys: [{ epoch: 1, key: k1 }],
      nowMs: () => 1_766_000_000_000,
      transport,
    });
    queue.push(
      control(
        MessageTypes.DevList,
        new Map<number, any>([
          [
            1,
            [
              new Map<number, any>([
                [1, receiver.deviceId],
                [9, receiver.ed25519Public],
                [10, receiver.x25519Public],
              ]),
            ],
          ],
          [2, true],
          [3, 123],
        ]),
      ),
    );
    const result = await session.sendFile(data, 'manifest.bin', { inlineChunkLimit: 1 });
    expect(offers).toHaveLength(2);
    expect(offers[0].chunkCount).toBe(result.chunkCount);
    expect(offers[1].chunkCount).toBe(result.chunkCount);
    expect(result.size).toBe(data.length);
  });
});
