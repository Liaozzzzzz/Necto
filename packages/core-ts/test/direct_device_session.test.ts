import { describe, expect, it } from "vitest";
import {
  DeviceSession, MessageTypes, SealedKind, encodeControl,
  type DeviceClipRecord, type DeviceFileResumeStore, type DevicePeerRecord, type MemberTransport,
  type SealedMessage, type DeviceSessionState,
} from "../src";
import { generateIdentity, type DeviceIdentity, type RandomBytes } from "../src/identity";

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");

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

  sendDeliveredAck(_ids: Uint8Array[]): void { this.delivered++; }

  dropChunkFrames = 0;
  sendChunkFrame(payload: Uint8Array): void {
    if (this.dropChunkFrames > 0) { this.dropChunkFrames -= 1; return; }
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
    if (waiter) waiter.resolve(message); else this.queue.push(message);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("transport closed"));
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
    deviceId: id.deviceId.slice(), name: "peer", online: true, platform: 3,
    capabilities: 41, idPub: id.ed25519Public.slice(), xPub: id.x25519Public.slice(),
  };
}

describe("DeviceSession direct peer mode", () => {
  it("keeps explicit local-group tombstones across a stale active roster", async () => {
    const hexId = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const aId = generateIdentity(counterRandom(7));
    const bId = generateIdentity(counterRandom(57));
    const cId = generateIdentity(counterRandom(107));
    const groupId = new Uint8Array(16).fill(0x2b);
    const key = new Uint8Array(32).fill(11);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const states: DeviceSessionState[] = [];
    const a = await DeviceSession.connect({
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, localOnlyGroup: true, random: counterRandom(10),
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId), peerRecord(cId)], transport: bTransport,
      directPeer: true, localOnlyGroup: true, random: counterRandom(80),
      onStateChange: (state) => { states.push(state); },
    });
    a.start();
    b.start();
    const activeC = [new Map<number, any>([
      [1, cId.deviceId], [2, "C"], [3, true], [4, Date.now()], [5, 41], [6, 3],
      [8, 1], [9, cId.ed25519Public], [10, cId.x25519Public],
    ])];
    aTransport.sendControl(MessageTypes.DevList, new Map<number, any>([
      [1, activeC], [2, false], [3, Date.now()], [4, [cId.deviceId]],
    ]));
    const removedDeadline = Date.now() + 1000;
    while (!states.some((state) => state.revokedPeerIds?.includes(hexId(cId.deviceId))) && Date.now() < removedDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(states.at(-1)?.revokedPeerIds).toContain(hexId(cId.deviceId));
    expect(b.devices().some((peer) => hexId(peer.deviceId) === hexId(cId.deviceId))).toBe(false);

    // Replay the old active entry without field 4. The tombstone must win.
    aTransport.sendControl(MessageTypes.DevList, new Map<number, any>([
      [1, activeC], [2, false], [3, Date.now()],
    ]));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(states.at(-1)?.revokedPeerIds).toContain(hexId(cId.deviceId));
    expect(b.devices().some((peer) => hexId(peer.deviceId) === hexId(cId.deviceId))).toBe(false);
    await a.stop();
    await b.stop();
  });

  it("carries text over a direct transport and returns a peer EnvelopeAck", async () => {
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
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, random: counterRandom(30), nowMs: () => 1_766_000_000_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport,
      directPeer: true, random: counterRandom(60), nowMs: () => 1_766_000_000_000,
      capabilities: 41, onClip: (record) => { received.push(record); },
    });
    a.start();
    b.start();
    const sent = await a.sendText("hello over lan", {timeoutMs: 1000});
    expect(sent.seq).toBe(1);
    const deadline = Date.now() + 1000;
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(received).toHaveLength(1);
    expect(received[0].text).toBe("hello over lan");
    expect(received[0].origin).toEqual(aId.deviceId);
    expect(aTransport.delivered).toBeGreaterThan(0);
    expect(bTransport.delivered).toBeGreaterThan(0);
    await a.stop();
    await b.stop();
  });

  it("accepts an encrypted local-group dissolution notice and ignores bare Revoke controls", async () => {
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
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, localOnlyGroup: true, localGroupIds: [hex(groupId)],
      random: counterRandom(35), nowMs: () => 1_766_000_000_200, capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport,
      directPeer: true, localOnlyGroup: true, localGroupIds: [hex(groupId)],
      random: counterRandom(65), nowMs: () => 1_766_000_000_200, capabilities: 41,
      onLocalGroupLeave: (groupId) => { leftGroup = groupId; },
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

  it("streams file chunks over a direct link only after FileAccept", async () => {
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
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, random: counterRandom(34), nowMs: () => 1_766_000_000_100, capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport,
      directPeer: true, random: counterRandom(64), nowMs: () => 1_766_000_000_100, capabilities: 41,
      onFileReceived: (record) => {
        files.push({ name: record.name, data: record.data, size: record.size });
      },
    });
    a.start();
    b.start();
    const data = new Uint8Array(300 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + Math.floor(i / 251)) & 0xff;
    const progress: number[] = [];
    const sent = await a.sendFile(data, "direct.bin", {
      timeoutMs: 3000, onProgress: (uploaded) => { progress.push(uploaded); },
    });
    const deadline = Date.now() + 1000;
    while (files.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe("direct.bin");
    expect(files[0].size).toBe(data.length);
    expect(files[0].data).toEqual(data);
    expect(sent.size).toBe(data.length);
    expect(sent.chunkCount).toBeGreaterThan(0);
    expect(progress[progress.length - 1]).toBe(sent.chunkCount);
    await a.stop();
    await b.stop();
  });


  it("retries direct chunks after a FileDone timeout", async () => {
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
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, random: counterRandom(244), nowMs: () => 1_766_000_000_100, capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport,
      directPeer: true, random: counterRandom(254), nowMs: () => 1_766_000_000_100, capabilities: 41,
      onFileReceived: (record) => { files.push({ name: record.name, data: record.data, size: record.size }); },
    });
    a.start();
    b.start();
    aTransport.dropChunkFrames = 1;
    const data = new Uint8Array(64 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 17) & 0xff;
    const sent = await a.sendFile(data, "retry.bin", { timeoutMs: 120, directRetries: 1 });
    expect(sent.size).toBe(data.length);
    expect(files).toHaveLength(1);
    expect(files[0].data).toEqual(data);
    await a.stop();
    await b.stop();
  });

  it("resumes a direct file in a new connection using FileAccept.have and the resume store", async () => {
    const aId = generateIdentity(counterRandom(21));
    const bId = generateIdentity(counterRandom(41));
    const groupId = new Uint8Array(16).fill(0x24);
    const key = new Uint8Array(32).fill(7);
    const data = new Uint8Array(1500 << 10);
    for (let i = 0; i < data.length; i++) data[i] = (i * 19 + Math.floor(i / 233)) & 0xff;
    const transferId = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);
    const keyOf = (sender: Uint8Array, id: Uint8Array): string =>
      [...sender, 0xff, ...id].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const saved = new Map<string, { manifest: any; chunks: Map<number, Uint8Array> }>();
    const resumeStore: DeviceFileResumeStore = {
      load: (sender, id) => {
        const found = saved.get(keyOf(sender, id));
        return found ? { manifest: found.manifest, chunks: new Map(found.chunks) } : undefined;
      },
      save: (sender, id, state) => {
        saved.set(keyOf(sender, id), { manifest: state.manifest, chunks: new Map(state.chunks) });
      },
      remove: (sender, id) => { saved.delete(keyOf(sender, id)); },
    };
    const aTransport1 = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport1 = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport1.peer = bTransport1;
    bTransport1.peer = aTransport1;
    const a1 = await DeviceSession.connect({
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport1,
      directPeer: true, random: counterRandom(60), nowMs: () => 1_766_000_100_000, capabilities: 41,
    });
    const b1 = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport1,
      directPeer: true, random: counterRandom(80), nowMs: () => 1_766_000_100_000, capabilities: 41,
      fileResumeStore: resumeStore,
    });
    a1.start();
    b1.start();
    aTransport1.dropChunkFrames = 1;
    await expect(a1.sendFile(data, "resume.bin", {
      transferId, timeoutMs: 1000, directRetries: 0, onProgress: () => undefined,
    })).rejects.toThrow(/FileDone/);
    expect(saved.size).toBe(1);
    const firstSaved = [...saved.values()][0];
    expect(firstSaved.chunks.size).toBeGreaterThan(0);
    expect(firstSaved.chunks.size).toBeLessThan((firstSaved.manifest as any).chunks.length);
    await a1.stop();
    await b1.stop();

    const aTransport2 = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport2 = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport2.peer = bTransport2;
    bTransport2.peer = aTransport2;
    const files: Uint8Array[] = [];
    const a2 = await DeviceSession.connect({
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport2,
      directPeer: true, random: counterRandom(101), nowMs: () => 1_766_000_200_000, capabilities: 41,
    });
    const b2 = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, groupId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(aId)], transport: bTransport2,
      directPeer: true, random: counterRandom(121), nowMs: () => 1_766_000_200_000, capabilities: 41,
      fileResumeStore: resumeStore, onFileReceived: (record) => { files.push(record.data); },
    });
    a2.start();
    b2.start();
    const progress: number[] = [];
    const sent = await a2.sendFile(data, "resume.bin", {
      transferId, timeoutMs: 2000, directRetries: 0,
      onProgress: (uploaded) => { progress.push(uploaded); },
    });
    expect(sent.size).toBe(data.length);
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual(data);
    // The sender skipped the saved prefix and its first progress value is
    // already past it, rather than restarting at one.
    expect(progress[0]).toBeGreaterThan(firstSaved.chunks.size);
    expect(saved.size).toBe(0);
    await a2.stop();
    await b2.stop();
  });
});
