import { describe, expect, it } from "vitest";
import {
  MemberSession, MessageTypes, SealedKind, decodeEnvelope, encodeControl, encodeKeyGrant,
  keyGrantID, openClipPut, sealKeyGrant, type MemberTransport, type SealedMessage,
} from "../src";
import { getBytes, getUint, type CborMap } from "../src/cbor";
import { generateIdentity } from "../src/identity";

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
      this.queue.push(control(MessageTypes.Pong, new Map<number, any>([[1, getBytes(msg, 1)], [2, msg.get(2) ?? 0]])));
    }
  }
  sendEnvelope(bytes: Uint8Array): void {
    this.sentEnvelopes.push(bytes);
    const env = decodeEnvelope(bytes);
    this.queue.push(control(MessageTypes.EnvelopeAck, new Map<number, any>([[1, env.msgId], [2, 1]])));
  }
  sendDeliveredAck(ids: Uint8Array[]): void { this.delivered.push(ids); }
  async receiveMessage(): Promise<SealedMessage> {
    const m = this.queue.shift();
    if (!m) throw new Error("no queued test message");
    return m;
  }
  close(): void { this.closed = true; }
  setChunkHandler(_handler: ((payload: Uint8Array) => void | Promise<void>) | undefined): void {}
}

describe("MemberSession", () => {
  it("sends a signed ClipPut and waits for EnvelopeAck", async () => {
    const identity = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xab), hubEd = generateIdentity().ed25519Public;
    const k1 = new Uint8Array(32).fill(1);
    const transport = new FakeMemberTransport(hubId, hubEd);
    const session = await MemberSession.connect({
      identity, hub: { url: "ws://example/ws/v1", deviceId: hubId, ed25519Public: hubEd, knotId: new Uint8Array(16).fill(0x11) },
      keys: [{ epoch: 1, key: k1 }], nextSeq: 5, transport, nowMs: () => 1_766_000_000_000,
    });
    const res = await session.sendClipPut("hello");
    expect(res.seq).toBe(5);
    expect(res.epoch).toBe(1);
    expect(session.nextSequence).toBe(6);
    expect(transport.sentEnvelopes).toHaveLength(1);
    const env = decodeEnvelope(transport.sentEnvelopes[0]);
    expect(env.epoch).toBe(1);
    expect(env.bodyType).toBe(MessageTypes.ClipPut);
    expect(env.recipients).toEqual([]);
    const clip = openClipPut(env, k1, identity.ed25519Public);
    expect(new TextDecoder().decode(clip.payload.inline!)).toBe("hello");
    expect(clip.seq).toBe(5);
    expect(clip.origin).toEqual(identity.deviceId);
    expect(clip.preview).toBe("hello");
  });

  it("installs a sealed KeyGrant during sync and sends KeyAck", async () => {
    const identity = generateIdentity();
    const hubId = new Uint8Array(16).fill(0xab), hubEd = generateIdentity().ed25519Public;
    const k1 = new Uint8Array(32).fill(1), k2 = new Uint8Array(32).fill(2);
    const transport = new FakeMemberTransport(hubId, hubEd);
    const session = await MemberSession.connect({
      identity, hub: { url: "ws://example/ws/v1", deviceId: hubId, ed25519Public: hubEd, knotId: new Uint8Array(16).fill(0x11) },
      keys: [{ epoch: 1, key: k1 }], nextSeq: 1, transport, nowMs: () => 1_766_000_000_000,
    });
    const g = sealKeyGrant({
      knotId: new Uint8Array(16).fill(0x11), recipientDeviceId: identity.deviceId, recipientXPub: identity.x25519Public,
      epoch: 2, entries: [{ epoch: 2, key: k2 }], issuedAtMs: 1_766_000_000_000, random: (n) => new Uint8Array(n).fill(7),
    });
    transport.queue.push({ kind: SealedKind.KeyGrant, payload: encodeKeyGrant(g) });
    await session.sync();
    expect(session.currentEpoch()).toBe(2);
    const ack = transport.controls.find((c) => c.type === MessageTypes.KeyAck);
    expect(ack).toBeTruthy();
    expect(getUint(ack!.msg, 1)).toBe(2);
    expect(getBytes(ack!.msg, 2)).toEqual(keyGrantID(g));
    const res = await session.sendClipPut("after grant");
    expect(res.epoch).toBe(2);
    const env = decodeEnvelope(transport.sentEnvelopes[transport.sentEnvelopes.length - 1]);
    expect(openClipPut(env, k2, identity.ed25519Public).preview).toBe("after grant");
  });
});
