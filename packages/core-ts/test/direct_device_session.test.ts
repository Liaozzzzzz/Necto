import { describe, expect, it } from "vitest";
import {
  DeviceSession, SealedKind, encodeControl,
  type DeviceClipRecord, type DevicePeerRecord, type MemberTransport, type SealedMessage,
} from "../src";
import { generateIdentity, type DeviceIdentity, type RandomBytes } from "../src/identity";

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
  it("carries text over a direct transport and returns a peer EnvelopeAck", async () => {
    const aId = generateIdentity(counterRandom(1));
    const bId = generateIdentity(counterRandom(90));
    const knotId = new Uint8Array(16).fill(0x22);
    const key = new Uint8Array(32).fill(5);
    const aTransport = new MemoryTransport(bId.deviceId, bId.ed25519Public);
    const bTransport = new MemoryTransport(aId.deviceId, aId.ed25519Public);
    aTransport.peer = bTransport;
    bTransport.peer = aTransport;
    const received: DeviceClipRecord[] = [];

    const a = await DeviceSession.connect({
      identity: aId, hub: { url: "", deviceId: bId.deviceId, ed25519Public: bId.ed25519Public, knotId },
      keys: [{ epoch: 1, key }], peers: [peerRecord(bId)], transport: aTransport,
      directPeer: true, random: counterRandom(30), nowMs: () => 1_766_000_000_000,
      capabilities: 41,
    });
    const b = await DeviceSession.connect({
      identity: bId, hub: { url: "", deviceId: aId.deviceId, ed25519Public: aId.ed25519Public, knotId },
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
    await expect(a.sendFile(new Uint8Array([1, 2, 3]), "x.bin")).rejects.toThrow(/direct file transfer/);
    await a.stop();
    await b.stop();
  });
});
