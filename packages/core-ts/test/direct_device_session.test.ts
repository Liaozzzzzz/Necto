import { describe, expect, it } from 'vitest';
import {
  CHUNKER_FASTCDC,
  COMPRESS_NONE,
  CancelReason,
  DeviceFileTransferState,
  DeviceSession,
  DeviceSessionError,
  SealedKind,
  blobId,
  decodeChunkFrame,
  decodeEnvelope,
  decodeFileOffer,
  decodeManifest,
  encodeChunkFrame,
  encodeControl,
  encodeFileCancel,
  encodeManifest,
  fastCdcSplit,
  openChunk,
  openEnvelope,
  sealChunk,
  type DeviceClipRecord,
  type DeviceFileRecord,
  type DeviceIncomingChunkSpool,
  type DevicePeerRecord,
  type MemberTransport,
  type PreparedFileChunks,
  type PreparedFileContext,
  type SealedMessage,
} from '../src';
import { generateIdentity, type DeviceIdentity, type RandomBytes } from '../src/identity';

const hex = (bytes: Uint8Array): string => Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');

class MemoryTransport implements MemberTransport {
  peer?: MemoryTransport;
  readonly queue: SealedMessage[] = [];
  private readonly waiters: { resolve: (message: SealedMessage) => void; reject: (err: Error) => void }[] = [];
  closed = false;
  delivered = 0;
  chunkHandler: ((payload: Uint8Array) => void | Promise<void>) | undefined;
  result: { peerDeviceId: Uint8Array; peerEd25519Public: Uint8Array; capabilities: number };

  constructor(peerDeviceId: Uint8Array, peerEd25519Public: Uint8Array) {
    this.result = { peerDeviceId, peerEd25519Public, capabilities: 41 };
  }

  sendControl(type: number, msg: Map<number, any>): void {
    this.peer?.push({ kind: SealedKind.Control, payload: encodeControl({ type, msg }) });
  }

  sendEnvelope(envelopeBytes: Uint8Array): void {
    this.peer?.push({ kind: SealedKind.Envelope, payload: envelopeBytes.slice() });
  }

  sendDeliveredAck(_ids: Uint8Array[]): void {
    this.delivered++;
  }

  dropChunkFrames = 0;
  sendChunkFrame(payload: Uint8Array): void {
    if (this.dropChunkFrames > 0) {
      this.dropChunkFrames -= 1;
      return;
    }
    const handler = this.peer?.chunkHandler;
    if (handler) void Promise.resolve(handler(payload.slice())).catch(() => undefined);
  }

  setChunkHandler(handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {
    this.chunkHandler = handler;
  }

  receiveMessage(): Promise<SealedMessage> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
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

function counterRandom(start: number): RandomBytes {
  let next = start;
  return (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = next++ & 0xff;
    return out;
  };
}

function peerRecord(id: DeviceIdentity): DevicePeerRecord {
  return {
    deviceId: id.deviceId.slice(),
    name: 'peer',
    online: true,
    platform: 3,
    capabilities: 41,
    idPub: id.ed25519Public.slice(),
    xPub: id.x25519Public.slice(),
  };
}

function preparedFileSource(data: Uint8Array): {
  open: (context: PreparedFileContext) => Promise<PreparedFileChunks>;
  uploadCalls: { value: number };
} {
  const uploadCalls = { value: 0 };
  return {
    uploadCalls,
    open: async (context) => {
      const parts = fastCdcSplit(data);
      let offset = 0;
      const frames = parts.map((part, index) => {
        const sealed = sealChunk(context.fileKey, context.contentId, index, offset, part);
        const frame = encodeChunkFrame({
          transferId: context.transferId,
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
      const manifestFor = (meta: { name: string; mime?: string; epoch: number; createdAtMs: number }) => ({
        manifest: encodeManifest({
          version: 1,
          name: meta.name,
          size: data.length,
          chunker: CHUNKER_FASTCDC,
          epoch: meta.epoch,
          chunks: frames.map((frame) => frame.ref),
          mime: meta.mime,
          createdAtMs: meta.createdAtMs,
          compress: COMPRESS_NONE,
        }),
        chunkCount: frames.length,
        size: data.length,
      });
      return {
        size: data.length,
        async nextFrame() {
          throw new Error('direct prepared send must not pull frames through JS');
        },
        async prepareManifest(meta) {
          return manifestFor(meta);
        },
        async uploadDirect(transport) {
          uploadCalls.value += 1;
          for (const frame of frames) {
            const pending = transport.sendChunkFrame?.(frame.frame);
            if (pending) await pending;
          }
          return { chunkCount: frames.length, uploadedBytes: data.length };
        },
        async finish(meta) {
          return manifestFor(meta);
        },
        close() {
          /* nothing to release in the in-memory test source */
        },
      };
    },
  };
}

describe('DeviceSession direct peer mode', () => {
  it('carries text over a direct transport and returns a peer EnvelopeAck', async () => {
    const aId = generateIdentity(counterRandom(1));
    const bId = generateIdentity(counterRandom(90));
    const groupId = new Uint8Array(16).fill(0x22);
    const key = new Uint8Array(32).fill(5);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const received: DeviceClipRecord[] = [];

    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(30),
      nowMs: () => 1_766_000_000_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(60),
      nowMs: () => 1_766_000_000_000,
      capabilities: 41,
      onClip: (record) => {
        received.push(record);
      },
    });
    a.start();
    b.start();
    const sent = await a.sendText('hello over lan', { timeoutMs: 1000 });
    expect(sent.seq).toBe(1);
    const deadline = Date.now() + 1000;
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(received).toHaveLength(1);
    expect(received[0].text).toBe('hello over lan');
    expect(received[0].origin).toEqual(aId.deviceId);
    expect(aTransport.delivered).toBeGreaterThan(0);
    expect(bTransport.delivered).toBeGreaterThan(0);
    await a.stop();
    await b.stop();
  });

  it('accepts an encrypted local-group dissolution notice and ignores bare Revoke controls', async () => {
    const aId = generateIdentity(counterRandom(5));
    const bId = generateIdentity(counterRandom(95));
    const groupId = new Uint8Array(16).fill(0x2a);
    const key = new Uint8Array(32).fill(9);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    let leftGroup: Uint8Array | null = null;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      localGroupIds: [hex(groupId)],
      random: counterRandom(35),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      localGroupIds: [hex(groupId)],
      random: counterRandom(65),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
      onLocalGroupLeave: (groupId) => {
        leftGroup = groupId;
      },
    });
    a.start();
    b.start();
    a.sendLocalGroupLeave(bId.deviceId, groupId);
    const deadline = Date.now() + 1000;
    while (leftGroup === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(leftGroup).toEqual(groupId);
    await a.stop();
    await b.stop();
  });

  it('accepts a local-group dissolution notice after the group is added to a live session', async () => {
    const aId = generateIdentity(counterRandom(6));
    const bId = generateIdentity(counterRandom(96));
    const groupId = new Uint8Array(16).fill(0x2c);
    const key = new Uint8Array(32).fill(10);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    let leftGroup: Uint8Array | null = null;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      localGroupIds: [hex(groupId)],
      random: counterRandom(36),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
    });
    // The peer already had a device-level direct session before this local
    // group was paired, so its initial allowlist does not contain the group.
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(66),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
      onLocalGroupLeave: (groupId) => {
        leftGroup = groupId;
      },
    });
    a.start();
    b.start();
    b.mergeLocalGroupIds([hex(groupId)]);
    a.sendLocalGroupLeave(bId.deviceId, groupId);
    const deadline = Date.now() + 1000;
    while (leftGroup === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(leftGroup).toEqual(groupId);
    await a.stop();
    await b.stop();
  });

  it('streams file chunks over a direct link only after FileAccept', async () => {
    const aId = generateIdentity(counterRandom(3));
    const bId = generateIdentity(counterRandom(130));
    const groupId = new Uint8Array(16).fill(0x21);
    const key = new Uint8Array(32).fill(6);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const files: { name: string; data: Uint8Array; size: number }[] = [];
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(34),
      nowMs: () => 1_766_000_000_100,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(64),
      nowMs: () => 1_766_000_000_100,
      capabilities: 41,
      onFileReceived: (record) => {
        files.push({ name: record.name, data: record.data, size: record.size });
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(300 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + Math.floor(i / 251)) & 0xff;
    const progress: number[] = [];
    const sent = await a.sendFile(data, 'direct.bin', {
      timeoutMs: 3000,
      onProgress: (uploaded) => {
        progress.push(uploaded);
      },
    });
    const deadline = Date.now() + 1000;
    while (files.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('direct.bin');
    expect(files[0].size).toBe(data.length);
    expect(files[0].data).toEqual(data);
    expect(sent.size).toBe(data.length);
    expect(sent.chunkCount).toBeGreaterThan(0);
    expect(progress[progress.length - 1]).toBe(sent.chunkCount);
    await a.stop();
    await b.stop();
  });

  it('sends a native-prepared file over a direct peer after FileAccept', async () => {
    const aId = generateIdentity(counterRandom(4));
    const bId = generateIdentity(counterRandom(140));
    const groupId = new Uint8Array(16).fill(0x26);
    const key = new Uint8Array(32).fill(8);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const files: Uint8Array[] = [];
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(44),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(74),
      nowMs: () => 1_766_000_000_200,
      capabilities: 41,
      onFileReceived: (record) => {
        files.push(record.data);
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(300 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 23 + Math.floor(i / 197)) & 0xff;
    let manifestCalls = 0;
    let nextFrameCalls = 0;
    let uploadCalls = 0;
    const open = async (context: PreparedFileContext): Promise<PreparedFileChunks> => {
      const parts = fastCdcSplit(data);
      let offset = 0;
      const frames = parts.map((part, index) => {
        const sealed = sealChunk(context.fileKey, context.contentId, index, offset, part);
        const frame = encodeChunkFrame({
          transferId: context.transferId,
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
      const manifestFor = (meta: { name: string; mime?: string; epoch: number; createdAtMs: number }) => ({
        manifest: encodeManifest({
          version: 1,
          name: meta.name,
          size: data.length,
          chunker: CHUNKER_FASTCDC,
          epoch: meta.epoch,
          chunks: frames.map((frame) => frame.ref),
          mime: meta.mime,
          createdAtMs: meta.createdAtMs,
          compress: COMPRESS_NONE,
        }),
        chunkCount: frames.length,
        size: data.length,
      });
      return {
        size: data.length,
        async nextFrame() {
          nextFrameCalls += 1;
          throw new Error('direct prepared send must not pull frames through JS');
        },
        async prepareManifest(meta) {
          manifestCalls += 1;
          return manifestFor(meta);
        },
        async uploadDirect(transport) {
          uploadCalls += 1;
          for (const frame of frames) {
            const pending = transport.sendChunkFrame?.(frame.frame);
            if (pending) await pending;
          }
          return { chunkCount: frames.length, uploadedBytes: data.length };
        },
        async finish(meta) {
          return manifestFor(meta);
        },
        close() {
          /* nothing to release in the in-memory test source */
        },
      };
    };

    const sending = a.sendPreparedFile(open, 'prepared-direct.bin', {
      contentId: blobId(data),
      timeoutMs: 3000,
      mime: 'application/octet-stream',
    });
    expect(a.isSendingFile).toBe(true);
    const sent = await sending;
    expect(a.isSendingFile).toBe(false);
    const deadline = Date.now() + 1000;
    while (files.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual(data);
    expect(sent.size).toBe(data.length);
    expect(manifestCalls).toBe(1);
    expect(nextFrameCalls).toBe(0);
    expect(uploadCalls).toBe(1);
    await a.stop();
    await b.stop();
  });

  it('bounds a missing direct FileOffer EnvelopeAck by the accept timeout', async () => {
    const aId = generateIdentity(counterRandom(11));
    const bId = generateIdentity(counterRandom(111));
    const groupId = new Uint8Array(16).fill(0x2b);
    const key = new Uint8Array(32).fill(12);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    let dropOffer = false;
    const sendEnvelope = aTransport.sendEnvelope.bind(aTransport);
    aTransport.sendEnvelope = (bytes: Uint8Array) => {
      if (!dropOffer) sendEnvelope(bytes);
    };
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(51),
      nowMs: () => 1_766_000_000_500,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(81),
      nowMs: () => 1_766_000_000_500,
      capabilities: 41,
    });
    a.start();
    b.start();
    const data = new Uint8Array(64 << 10).fill(0x61);
    const source = preparedFileSource(data);
    const sending = a.sendPreparedFile(source.open, 'lost-ack.bin', {
      contentId: blobId(data),
      timeoutMs: 600_000,
      directAcceptTimeoutMs: 30,
      onFilePlanned: () => {
        dropOffer = true;
      },
    });
    const outcome = await Promise.race([
      sending.then(
        () => null,
        (error) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve('still-waiting'), 1000)),
    ]);
    await a.stop();
    await b.stop();
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toMatch(/EnvelopeAck/);
    expect(source.uploadCalls.value).toBe(0);
  });

  it('does not offer a file on a direct session stopped while its plan is persisted', async () => {
    const aId = generateIdentity(counterRandom(12));
    const bId = generateIdentity(counterRandom(112));
    const groupId = new Uint8Array(16).fill(0x2d);
    const key = new Uint8Array(32).fill(13);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(52),
      nowMs: () => 1_766_000_000_600,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(82),
      nowMs: () => 1_766_000_000_600,
      capabilities: 41,
    });
    a.start();
    b.start();
    const data = new Uint8Array(64 << 10).fill(0x62);
    const source = preparedFileSource(data);
    const sending = a.sendPreparedFile(source.open, 'stopped-plan.bin', {
      contentId: blobId(data),
      timeoutMs: 600_000,
      directAcceptTimeoutMs: 30,
      onFilePlanned: async () => {
        await a.stop();
      },
    });
    const outcome = await Promise.race([
      sending.then(
        () => null,
        (error) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve('still-waiting'), 1000)),
    ]);
    await b.stop();
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toMatch(/session is closed|session is stopped/);
    expect(source.uploadCalls.value).toBe(0);
  });

  it('aborts a native-prepared direct upload when the session stops', async () => {
    const aId = generateIdentity(counterRandom(13));
    const bId = generateIdentity(counterRandom(113));
    const groupId = new Uint8Array(16).fill(0x2e);
    const key = new Uint8Array(32).fill(14);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    let a!: DeviceSession;
    a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(53),
      nowMs: () => 1_766_000_000_700,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(83),
      nowMs: () => 1_766_000_000_700,
      capabilities: 41,
    });
    a.start();
    b.start();
    const data = new Uint8Array(64 << 10).fill(0x63);
    const source = preparedFileSource(data);
    const open = async (context: PreparedFileContext): Promise<PreparedFileChunks> => {
      const prepared = await source.open(context);
      return {
        ...prepared,
        uploadDirect: (_transport, uploadContext) =>
          new Promise((_resolve, reject) => {
            uploadContext.signal?.addEventListener(
              'abort',
              () => {
                reject(new Error('upload saw session stop'));
              },
              { once: true },
            );
            setTimeout(() => {
              void a.stop();
            }, 0);
          }),
      };
    };
    const sending = a.sendPreparedFile(open, 'stopped-upload.bin', {
      contentId: blobId(data),
      timeoutMs: 600_000,
      directAcceptTimeoutMs: 30,
    });
    const outcome = await Promise.race([
      sending.then(
        () => null,
        (error) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve('still-waiting'), 1000)),
    ]);
    await b.stop();
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toMatch(/session stop|upload saw/);
  });

  it('hands direct incoming file bytes to a native receive session only as progress', async () => {
    const aId = generateIdentity(counterRandom(5));
    const bId = generateIdentity(counterRandom(151));
    const groupId = new Uint8Array(16).fill(0x27);
    const key = new Uint8Array(32).fill(9);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const received: DeviceFileRecord[] = [];
    const closedHandles: number[] = [];
    let openedManifest: Uint8Array | undefined;
    let openedFileKey: Uint8Array | undefined;
    let openedContentId: Uint8Array | undefined;
    let chunks: Array<Uint8Array | undefined> = [];
    let consumeCalls = 0;
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(75),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
      onFileReceived: (record) => {
        received.push(record);
      },
      openIncomingFile: async (manifest, _groupKey, _transferId, fileKey, contentId) => {
        openedManifest = manifest;
        openedFileKey = fileKey?.slice();
        openedContentId = contentId?.slice();
        const decoded = decodeManifest(manifest);
        chunks = new Array(decoded.chunks.length);
        return { handle: 77, size: decoded.size, path: 'native-test.part' };
      },
      consumeIncomingFileChunk: async (chunkFrameBytes) => {
        consumeCalls += 1;
        const frame = decodeChunkFrame(chunkFrameBytes);
        const manifest = decodeManifest(openedManifest!);
        const ref = manifest.chunks[frame.index];
        const plain = openChunk(
          openedFileKey!,
          openedContentId!,
          frame.index,
          frame.offset,
          frame.chunk,
          ref.cid,
          ref.plainLen,
        );
        chunks[frame.index] = plain;
        const receivedChunks = chunks.filter(Boolean).length;
        const receivedBytes = chunks.reduce((total, chunk) => total + (chunk?.length ?? 0), 0);
        const complete = receivedChunks === manifest.chunks.length;
        let digest: Uint8Array | undefined;
        if (complete) {
          const data = new Uint8Array(manifest.size);
          let offset = 0;
          for (const chunk of chunks) {
            data.set(chunk!, offset);
            offset += chunk!.length;
          }
          digest = blobId(data);
        }
        return {
          transferId: hex(frame.transferId),
          receivedBytes,
          receivedChunks,
          chunkCount: manifest.chunks.length,
          complete,
          ...(digest ? { blobId: digest } : {}),
        };
      },
      closeIncomingFile: async (handle) => {
        closedHandles.push(handle);
      },
    });
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(45),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
    });
    a.start();
    b.start();
    const data = new Uint8Array(300 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 37 + Math.floor(i / 211)) & 0xff;

    const sent = await a.sendFile(data, 'native-receive.bin', { timeoutMs: 3000 });

    expect(sent.blobId).toEqual(blobId(data));
    expect(received).toHaveLength(1);
    expect(received[0].data).toHaveLength(0);
    expect(received[0].stagedPath).toBe('native-test.part');
    expect(received[0].blobId).toEqual(blobId(data));
    expect(consumeCalls).toBeGreaterThan(0);
    const deadline = Date.now() + 1000;
    while (closedHandles.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(closedHandles).toEqual([77]);
    await a.stop();
    await b.stop();
  });

  it('aborts a native-prepared direct upload when the receiver declines', async () => {
    const aId = generateIdentity(counterRandom(7));
    const bId = generateIdentity(counterRandom(153));
    const groupId = new Uint8Array(16).fill(0x29);
    const key = new Uint8Array(32).fill(11);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    let b!: DeviceSession;
    let receiverTransferId: Uint8Array | undefined;
    let uploadSawAbort = false;
    let declineStarted = false;
    let finished: { ok: boolean; reason?: string } | undefined;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(47),
      nowMs: () => 1_766_000_000_400,
      capabilities: 41,
    });
    b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(77),
      nowMs: () => 1_766_000_000_400,
      capabilities: 41,
      onFileProgress: (progress) => {
        if (progress.phase === 'receiving' && !receiverTransferId) {
          receiverTransferId = progress.transferId.slice();
        }
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(1 << 20);
    for (let i = 0; i < data.length; i++) data[i] = (i * 23 + Math.floor(i / 197)) & 0xff;
    const open = async (context: PreparedFileContext): Promise<PreparedFileChunks> => {
      const parts = fastCdcSplit(data);
      let offset = 0;
      const frames = parts.map((part, index) => {
        const sealed = sealChunk(context.fileKey, context.contentId, index, offset, part);
        const frame = encodeChunkFrame({
          transferId: context.transferId,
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
      const manifestFor = (meta: { name: string; mime?: string; epoch: number; createdAtMs: number }) => ({
        manifest: encodeManifest({
          version: 1,
          name: meta.name,
          size: data.length,
          chunker: CHUNKER_FASTCDC,
          epoch: meta.epoch,
          chunks: frames.map((frame) => frame.ref),
          mime: meta.mime,
          createdAtMs: meta.createdAtMs,
          compress: COMPRESS_NONE,
        }),
        chunkCount: frames.length,
        size: data.length,
      });
      return {
        size: data.length,
        async nextFrame() {
          throw new Error('unused');
        },
        async prepareManifest(meta) {
          return manifestFor(meta);
        },
        async uploadDirect(transport, uploadContext) {
          let uploaded = 0;
          for (const frame of frames) {
            if (uploadContext.signal?.aborted) {
              uploadSawAbort = true;
              throw new Error('upload aborted');
            }
            const pending = transport.sendChunkFrame?.(frame.frame);
            if (pending) await pending;
            uploaded += frame.plainLen;
            uploadContext.onBytesProgress?.(uploaded, data.length);
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (uploadContext.signal?.aborted) {
              uploadSawAbort = true;
              throw new Error('upload aborted');
            }
          }
          return { chunkCount: frames.length, uploadedBytes: data.length };
        },
        async finish(meta) {
          return manifestFor(meta);
        },
        close() {
          /* nothing to release in the in-memory test source */
        },
      };
    };

    await expect(
      a.sendPreparedFile(open, 'declined-prepared.bin', {
        contentId: blobId(data),
        timeoutMs: 1000,
        onFileFinished: (outcome) => {
          finished = outcome;
        },
        onBytesProgress: () => {
          if (declineStarted || !receiverTransferId) return;
          declineStarted = true;
          void b.declineIncomingFile(receiverTransferId).catch(() => undefined);
        },
      }),
    ).rejects.toThrow(/recipient_declined/);
    expect(declineStarted).toBe(true);
    expect(uploadSawAbort).toBe(true);
    expect(finished?.ok).toBe(false);
    expect(finished?.reason).toMatch(/recipient_declined|rejected/i);
    expect(finished?.reason).not.toMatch(/cancel/i);
    await a.stop();
    await b.stop();
  });

  it('lets the receiver manually decline an incoming file with a distinct reason', async () => {
    const aId = generateIdentity(counterRandom(6));
    const bId = generateIdentity(counterRandom(152));
    const groupId = new Uint8Array(16).fill(0x28);
    const key = new Uint8Array(32).fill(10);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const phases: string[] = [];
    let declined = false;
    let b!: DeviceSession;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(46),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
    });
    b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(76),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
      onFileProgress: (progress) => {
        phases.push(progress.phase);
        if (progress.phase === 'receiving' && !declined) {
          declined = true;
          void b.declineIncomingFile(progress.transferId);
        }
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(64 << 10).fill(0x51);

    const declineError = await a
      .sendFile(data, 'decline.bin', {
        timeoutMs: 1000,
        directRetries: 0,
      })
      .catch((error) => error);
    expect(declineError).toMatchObject({
      terminal: true,
      cancelReason: CancelReason.Rejected,
    });
    expect(String(declineError)).toMatch(/recipient_declined/);
    expect(declined).toBe(true);
    expect(phases).toContain('failed');
    await a.stop();
    await b.stop();
  });

  it('rejects a declined transfer but accepts a new send of the same file', async () => {
    const aId = generateIdentity(counterRandom(6));
    const bId = generateIdentity(counterRandom(162));
    const groupId = new Uint8Array(16).fill(0x28);
    const key = new Uint8Array(32).fill(10);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const declinedTransfers = new Set<string>();
    const received: Uint8Array[] = [];
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(46),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(76),
      nowMs: () => 1_766_000_000_300,
      capabilities: 41,
      fileTransferDeclined: (transferId) => declinedTransfers.has(hex(transferId)),
      onFileReceived: (record) => {
        received.push(record.data);
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(64 << 10).fill(0x51);
    const declinedTransferId = new Uint8Array(16).fill(0x61);
    declinedTransfers.add(hex(declinedTransferId));

    const refused = await a
      .sendFile(data, 'same-content.bin', {
        transferId: declinedTransferId,
        timeoutMs: 1000,
        directRetries: 0,
      })
      .catch((error) => error);
    expect(String(refused)).toMatch(/recipient_declined/);
    expect(received).toHaveLength(0);

    // The user selected the same file again: a new transfer_id must be
    // offered normally even though content_id is identical.
    const sent = await a.sendFile(data, 'same-content.bin', {
      timeoutMs: 1000,
      directRetries: 0,
    });
    expect(sent.size).toBe(data.length);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(data);
    await a.stop();
    await b.stop();
  });

  it('retries direct chunks after a FileDone timeout', async () => {
    const aId = generateIdentity(counterRandom(201));
    const bId = generateIdentity(counterRandom(240));
    const groupId = new Uint8Array(16).fill(0x23);
    const key = new Uint8Array(32).fill(6);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const files: { name: string; data: Uint8Array; size: number }[] = [];
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(244),
      nowMs: () => 1_766_000_000_100,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(254),
      nowMs: () => 1_766_000_000_100,
      capabilities: 41,
      onFileReceived: (record) => {
        files.push({ name: record.name, data: record.data, size: record.size });
      },
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1;
    const data = new Uint8Array(64 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 17) & 0xff;
    const sent = await a.sendFile(data, 'retry.bin', { timeoutMs: 120, directRetries: 1 });
    expect(sent.size).toBe(data.length);
    expect(files).toHaveLength(1);
    expect(files[0].data).toEqual(data);
    await a.stop();
    await b.stop();
  });

  it('resumes a direct file in a new connection using FileAccept.have and the durable chunk spool', async () => {
    const aId = generateIdentity(counterRandom(21));
    const bId = generateIdentity(counterRandom(41));
    const groupId = new Uint8Array(16).fill(0x24);
    const key = new Uint8Array(32).fill(7);
    const data = new Uint8Array(1500 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 19 + Math.floor(i / 233)) & 0xff;
    const transferId = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);
    const fileKey = new Uint8Array(32).fill(0x5a);
    const spool = new Map<string, Uint8Array>();
    const incomingChunkSpool: DeviceIncomingChunkSpool = {
      read: async (chunkId) => spool.get(hex(chunkId)) ?? null,
      write: async (_transferId, chunkId, ciphertext) => {
        spool.set(hex(chunkId), ciphertext.slice());
      },
    };
    const aTransport1 = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport1 = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport1.peer = bTransport1;
    bTransport1.peer = aTransport1;
    const a1 = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport1,
      directPeer: true,
      random: counterRandom(60),
      nowMs: () => 1_766_000_100_000,
      capabilities: 41,
    });
    const b1 = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport1,
      directPeer: true,
      random: counterRandom(80),
      nowMs: () => 1_766_000_100_000,
      capabilities: 41,
      incomingChunkSpool,
    });
    a1.start();
    b1.start();
    aTransport1.dropChunkFrames = 1;
    await expect(
      a1.sendFile(data, 'resume.bin', {
        transferId,
        fileKey,
        timeoutMs: 1000,
        directRetries: 0,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow(/FileDone/);
    const totalChunks = fastCdcSplit(data).length;
    expect(spool.size).toBeGreaterThan(0);
    expect(spool.size).toBeLessThan(totalChunks);
    const savedChunks = spool.size;
    await a1.stop();
    await b1.stop();

    const aTransport2 = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport2 = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport2.peer = bTransport2;
    bTransport2.peer = aTransport2;
    const files: Uint8Array[] = [];
    const a2 = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport2,
      directPeer: true,
      random: counterRandom(101),
      nowMs: () => 1_766_000_200_000,
      capabilities: 41,
    });
    const b2 = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport2,
      directPeer: true,
      random: counterRandom(121),
      nowMs: () => 1_766_000_200_000,
      capabilities: 41,
      incomingChunkSpool,
      onFileReceived: (record) => {
        files.push(record.data);
      },
    });
    a2.start();
    b2.start();
    const progress: number[] = [];
    const sent = await a2.sendFile(data, 'resume.bin', {
      transferId,
      fileKey,
      timeoutMs: 2000,
      directRetries: 0,
      onProgress: (uploaded) => {
        progress.push(uploaded);
      },
    });
    expect(sent.size).toBe(data.length);
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual(data);
    // The sender skipped the saved prefix and its first progress value is
    // already past it, rather than restarting at one.
    expect(progress[0]).toBeGreaterThan(savedChunks);
    expect(spool.size).toBe(totalChunks);
    await a2.stop();
    await b2.stop();
  });

  it('keeps the manifest timestamp when a prepared direct send is given a retry identity', async () => {
    const aId = generateIdentity(counterRandom(31));
    const bId = generateIdentity(counterRandom(51));
    const groupId = new Uint8Array(16).fill(0x2a);
    const key = new Uint8Array(32).fill(17);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const offers: Uint8Array[] = [];
    const sendEnvelope = aTransport.sendEnvelope.bind(aTransport);
    aTransport.sendEnvelope = (bytes: Uint8Array) => {
      offers.push(bytes.slice());
      sendEnvelope(bytes);
    };
    const selfNow = 1_766_000_500_000;
    const retryCreatedAtMs = 1_766_000_100_000;
    const transferId = Uint8Array.from({ length: 16 }, (_, i) => 0x80 + i);
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(52),
      nowMs: () => selfNow,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(82),
      nowMs: () => selfNow,
      capabilities: 41,
      onFileReceived: () => undefined,
    });
    a.start();
    b.start();
    const data = new Uint8Array(300 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 29 + Math.floor(i / 211)) & 0xff;
    const open = async (context: PreparedFileContext): Promise<PreparedFileChunks> => {
      const parts = fastCdcSplit(data);
      let offset = 0;
      const frames = parts.map((part, index) => {
        const sealed = sealChunk(context.fileKey, context.contentId, index, offset, part);
        const frame = encodeChunkFrame({
          transferId: context.transferId,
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
      const manifestFor = (meta: { name: string; mime?: string; epoch: number; createdAtMs: number }) => ({
        manifest: encodeManifest({
          version: 1,
          name: meta.name,
          size: data.length,
          chunker: CHUNKER_FASTCDC,
          epoch: meta.epoch,
          chunks: frames.map((frame) => frame.ref),
          mime: meta.mime,
          createdAtMs: meta.createdAtMs,
          compress: COMPRESS_NONE,
        }),
        chunkCount: frames.length,
        size: data.length,
      });
      return {
        size: data.length,
        async nextFrame() {
          throw new Error('prepared direct send must not pull frames through JS');
        },
        async prepareManifest(meta) {
          return manifestFor(meta);
        },
        async uploadDirect(transport) {
          for (const frame of frames) {
            const pending = transport.sendChunkFrame?.(frame.frame);
            if (pending) await pending;
          }
          return { chunkCount: frames.length, uploadedBytes: data.length };
        },
        async finish(meta) {
          return manifestFor(meta);
        },
        close() {
          /* nothing to release in the in-memory test source */
        },
      };
    };
    await a.sendPreparedFile(open, 'retry-identity.bin', {
      contentId: blobId(data),
      timeoutMs: 3000,
      mime: 'application/octet-stream',
      transferId,
      fileCreatedAtMs: retryCreatedAtMs,
    });
    expect(offers.length).toBeGreaterThan(0);
    const opened = openEnvelope(decodeEnvelope(offers[0]), key, aId.ed25519Public);
    const offer = decodeFileOffer(opened.msgBytes);
    const manifest = decodeManifest(offer.manifest!);
    // The wall clock advanced past the retry timestamp; the manifest must still
    // reuse the original time so its digest and the receiver's offer match.
    expect(manifest.createdAtMs).toBe(retryCreatedAtMs);
    await a.stop();
    await b.stop();
  });

  it('marks a receiver FileCancel as a terminal reason for the sender', async () => {
    const aId = generateIdentity(counterRandom(32));
    const bId = generateIdentity(counterRandom(52));
    const groupId = new Uint8Array(16).fill(0x2b);
    const key = new Uint8Array(32).fill(18);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(53),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(83),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      onFileReceived: () => undefined,
    });
    a.start();
    b.start();
    // Keep the transfer waiting after FileAccept so its receiver can issue a
    // manual Cancelled FileCancel while the sender still has a pending wait.
    aTransport.dropChunkFrames = 1000;
    const sending = a.sendFile(new Uint8Array(300 << 10), 'cancel-from-receiver.bin', {
      timeoutMs: 3000,
    });
    const incoming = (
      b as unknown as {
        incomingFiles: Map<string, { transferId: Uint8Array }>;
      }
    ).incomingFiles;
    const deadline = Date.now() + 1000;
    while (incoming.size === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const state = incoming.values().next().value;
    if (!state) throw new Error('receiver never accepted the file offer');
    await (
      b as unknown as {
        failIncoming(state: unknown, reason: CancelReason, detail?: string): Promise<void>;
      }
    ).failIncoming(state, CancelReason.Cancelled, 'cancelled');
    let caught: unknown;
    try {
      await sending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DeviceSessionError);
    expect(caught).toMatchObject({
      terminal: true,
      cancelReason: CancelReason.Cancelled,
    });
    await a.stop();
    await b.stop();
  });

  it('shares one active file state across separate DeviceSessions', async () => {
    const aId = generateIdentity(counterRandom(101));
    const bId = generateIdentity(counterRandom(111));
    const cId = generateIdentity(counterRandom(121));
    const groupId = new Uint8Array(16).fill(0x2c);
    const key = new Uint8Array(32).fill(19);
    const sharedState = new DeviceFileTransferState();
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(112),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      fileState: sharedState,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(122),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
    });
    // A second session for the same device (like the hub session beside a LAN
    // session in MobileRuntime) must see the exact same pending transfer.
    const otherTransport = new MemoryTransport(cId.deviceId, cId.ed25519Public);
    const other = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: cId.deviceId, ed25519Public: cId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(cId)],
      transport: otherTransport,
      directPeer: true,
      random: counterRandom(132),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      fileState: sharedState,
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1000;
    let transferId: Uint8Array | undefined;
    const sending = a.sendFile(new Uint8Array(300 << 10), 'shared-state.bin', {
      timeoutMs: 3000,
      onFilePlanned: (plan) => {
        transferId = plan.transferId.slice();
      },
    });
    const deadline = Date.now() + 1000;
    while ((!transferId || !a.isSendingFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(transferId).toBeDefined();
    expect(other.isSendingFile).toBe(true);
    (
      other as unknown as {
        handleFileCancel(msgBytes: Uint8Array, sender: Uint8Array): void;
      }
    ).handleFileCancel(encodeFileCancel({ transferId: transferId!, reason: CancelReason.Rejected }), bId.deviceId);
    let caught: unknown;
    try {
      await sending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DeviceSessionError);
    expect(caught).toMatchObject({ terminal: true, cancelReason: CancelReason.Rejected });
    await a.stop();
    await other.stop();
    await b.stop();
  });

  it('applies a forwarded FileCancel to a pending direct send', async () => {
    const aId = generateIdentity(counterRandom(141));
    const bId = generateIdentity(counterRandom(151));
    const groupId = new Uint8Array(16).fill(0x2d);
    const key = new Uint8Array(32).fill(20);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(152),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(162),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      onFileReceived: () => undefined,
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1000;
    let transferId: Uint8Array | undefined;
    const sending = a.sendFile(new Uint8Array(300 << 10), 'forwarded-cancel.bin', {
      timeoutMs: 3000,
      onFilePlanned: (plan) => {
        transferId = plan.transferId.slice();
      },
    });
    const deadline = Date.now() + 1000;
    while ((!transferId || !a.isSendingFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(transferId).toBeDefined();
    expect(a.applyFileCancel({ transferId: transferId!, reason: CancelReason.Rejected }, bId.deviceId)).toBe(true);
    let caught: unknown;
    try {
      await sending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DeviceSessionError);
    expect(caught).toMatchObject({ terminal: true, cancelReason: CancelReason.Rejected });
    await a.stop();
    await b.stop();
  });

  it('applies a forwarded FileCancel to an incoming direct transfer', async () => {
    const aId = generateIdentity(counterRandom(171));
    const bId = generateIdentity(counterRandom(181));
    const groupId = new Uint8Array(16).fill(0x2e);
    const key = new Uint8Array(32).fill(21);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(182),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(192),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      onFileReceived: () => undefined,
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1000;
    const sending = a.sendFile(new Uint8Array(300 << 10), 'forwarded-incoming-cancel.bin', {
      timeoutMs: 3000,
    });
    const incoming = (
      b as unknown as {
        incomingFiles: Map<string, { transferId: Uint8Array }>;
      }
    ).incomingFiles;
    const deadline = Date.now() + 1000;
    while (incoming.size === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const state = incoming.values().next().value;
    if (!state) throw new Error('receiver never accepted the file offer');
    expect(
      b.applyFileCancel(
        {
          transferId: state.transferId,
          reason: CancelReason.Cancelled,
        },
        aId.deviceId,
      ),
    ).toBe(true);
    expect(incoming.size).toBe(0);

    a.cancelFile(state.transferId);
    await sending.catch(() => undefined);
    await a.stop();
    await b.stop();
  });

  it('sends FileCancel on the owning session when decline is invoked from a sibling session', async () => {
    const aId = generateIdentity(counterRandom(201));
    const bId = generateIdentity(counterRandom(211));
    const cId = generateIdentity(counterRandom(221));
    const groupId = new Uint8Array(16).fill(0x2f);
    const key = new Uint8Array(32).fill(22);
    const shared = new DeviceFileTransferState();
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const a = await DeviceSession.connect({
      identity: aId,
      hub: { url: '', deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(bId)],
      transport: aTransport,
      directPeer: true,
      random: counterRandom(212),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(aId)],
      transport: bTransport,
      directPeer: true,
      random: counterRandom(222),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      onFileReceived: () => undefined,
      fileState: shared,
    });
    // Another DeviceSession for the same phone, like the UI enumerating all
    // sessions when it asks to decline.
    const other = await DeviceSession.connect({
      identity: bId,
      hub: { url: '', deviceId: cId.deviceId, ed25519Public: cId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }],
      peers: [peerRecord(cId)],
      transport: new MemoryTransport(cId.deviceId, cId.ed25519Public),
      directPeer: true,
      random: counterRandom(232),
      nowMs: () => 1_766_000_600_000,
      capabilities: 41,
      fileState: shared,
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1000;
    const sending = a.sendFile(new Uint8Array(300 << 10), 'decline-via-sibling.bin', {
      timeoutMs: 3000,
    });
    const deadline = Date.now() + 1000;
    while (shared.incomingFiles.size === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const incoming = shared.incomingFiles.values().next().value;
    if (!incoming) throw new Error('receiver never accepted the file offer');

    expect(await other.declineIncomingFile(incoming.transferId)).toBe(true);
    let caught: unknown;
    try {
      await sending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DeviceSessionError);
    expect(caught).toMatchObject({ terminal: true, cancelReason: CancelReason.Rejected });
    expect(shared.incomingFiles.size).toBe(0);

    await a.stop();
    await b.stop();
    await other.stop();
  });
});
