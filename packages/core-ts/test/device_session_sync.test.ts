import { describe, expect, it } from 'vitest';
import {
  ContentType,
  ClipAckResult,
  ClipKind,
  DeviceSession,
  MessageTypes,
  SealedKind,
  decodeEnvelope,
  encodeClipPut,
  encodeControl,
  encodeEnvelope,
  openClipAck,
  sealEnvelopeCBOR,
  uuidV7,
  contentId,
  type DeviceIdentity,
  type EnvelopeHeader,
  type MemberTransport,
  type SealedMessage,
} from '../src';
import { generateIdentity, type RandomBytes } from '../src/identity';

function control(type: number, msg: Map<number, any>): SealedMessage {
  return { kind: SealedKind.Control, payload: encodeControl({ type, msg }) };
}

/** Distinct msg/event ids for every call, like a real random source. */
function counterRandom(start: number): RandomBytes {
  let next = start;
  return (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = next++ & 0xff;
    return out;
  };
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
  /** When set, sendEnvelope throws this instead of writing. */
  writeError: Error | null = null;
  closed = false;
  autoAck = true;
  pings = 0;

  sendControl(): void {}
  sendEnvelope(bytes: Uint8Array): void {
    if (this.writeError) throw this.writeError;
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
  sendDeliveredAck(): void {}
  setChunkHandler(): void {}
  sendTransportPing(_payload: Uint8Array): void {
    this.pings += 1;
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

const hex = (bytes: Uint8Array) => bytes.reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
const hubId = new Uint8Array(16).fill(0xab);
const hubEd = generateIdentity().ed25519Public;
const groupId = new Uint8Array(16).fill(0x11);
const k1 = new Uint8Array(32).fill(1);
const NOW = 1_766_000_000_000;
/** The session clock; tests advance it to age outbox entries. */
let clock = NOW;

function connect(
  identity: DeviceIdentity,
  transport: FakeTransport,
  randomStart: number,
  extra: Partial<Parameters<typeof DeviceSession.connect>[0]> = {},
): Promise<DeviceSession> {
  return DeviceSession.connect({
    identity,
    hub: { url: 'ws://example/ws/v1', deviceId: hubId, ed25519Public: hubEd, groupId },
    keys: [{ epoch: 1, key: k1 }],
    transport,
    nowMs: () => clock,
    random: counterRandom(randomStart),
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
  randomStart: number,
  sensitive = false,
  tamperContentId = false,
): { env: ReturnType<typeof sealEnvelopeCBOR>; msgId: Uint8Array } {
  const random = counterRandom(randomStart);
  const eventId = uuidV7(NOW, random(10));
  const msgId = uuidV7(NOW, random(10));
  const inline = new TextEncoder().encode(text);
  const cid = contentId(ClipKind.Text, inline);
  let body = encodeClipPut({
    eventId,
    origin: sender.deviceId.slice(),
    originId: new Uint8Array(16).fill(0x5a),
    seq,
    createdAtMs: NOW,
    contentId: cid,
    kind: ClipKind.Text,
    payload: { inline, len: inline.length },
    sensitive,
    preview: text,
    mime: 'text/plain',
    pinned: false,
    ttlMs: 0,
    ts: NOW,
    schema: 1,
  });
  if (tamperContentId) {
    // encodeClipPut refuses a mismatching id, so swap the signed bytes afterwards.
    const at = indexOfBytes(body, cid);
    if (at < 0) throw new Error('content id not found in encoded ClipPut');
    body = body.slice();
    body.set(new Uint8Array(32).fill(0xee), at);
  }
  const header: EnvelopeHeader = {
    groupId,
    epoch: 1,
    sender: sender.deviceId.slice(),
    msgId,
    sentAtMs: NOW,
    ttlMs: 0,
    recipients: [],
    bodyType: MessageTypes.ClipPut,
  };
  return { env: sealEnvelopeCBOR(header, k1, sender.ed25519Seed, body), msgId };
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function lastAck(transport: FakeTransport, receiver: DeviceIdentity): ReturnType<typeof openClipAck> {
  const env = decodeEnvelope(transport.sentEnvelopes[transport.sentEnvelopes.length - 1]);
  return openClipAck(env, k1, receiver.ed25519Public);
}

function envelopeAckFor(bytes: Uint8Array): SealedMessage {
  return control(
    MessageTypes.EnvelopeAck,
    new Map<number, any>([
      [1, decodeEnvelope(bytes).msgId],
      [2, 1],
    ]),
  );
}

function envelopeRejectFor(bytes: Uint8Array, reason: string): SealedMessage {
  return control(
    MessageTypes.EnvelopeReject,
    new Map<number, any>([
      [1, decodeEnvelope(bytes).msgId],
      [2, 0x0105],
      [3, reason],
    ]),
  );
}

describe('DeviceSession seq allocator', () => {
  it('bumps nextSeq and keeps the options.seq override', async () => {
    const transport = new FakeTransport();
    const states: number[] = [];
    const session = await connect(generateIdentity(counterRandom(1)), transport, 100, {
      onStateChange: (state) => {
        states.push(state.nextSeq);
      },
    });
    session.start();
    expect(session.nextSequence).toBe(1);
    session.bumpNextSeq(5);
    expect(session.nextSequence).toBe(5);
    // A stale snapshot must never move the counter backwards.
    session.bumpNextSeq(3);
    expect(session.nextSequence).toBe(5);
    expect(states).toContain(5);

    const sent = await session.sendText('after bump');
    expect(sent.seq).toBe(5);
    expect(session.nextSequence).toBe(6);

    const overridden = await session.sendText('explicit', { seq: 100 });
    expect(overridden.seq).toBe(100);
    expect(session.nextSequence).toBe(101);
    await session.stop();
  });

  it("lets a second transport continue from the first transport's seq", async () => {
    const hub = await connect(generateIdentity(counterRandom(1)), new FakeTransport(), 100);
    hub.start();
    await hub.sendText('first');
    await hub.sendText('second');
    // The runtime merges the hub snapshot into the LAN session before it sends.
    const snapshot = hub.stateSnapshot();
    const lan = await connect(generateIdentity(counterRandom(200)), new FakeTransport(), 300);
    lan.start();
    lan.bumpNextSeq(snapshot.nextSeq);
    const sent = await lan.sendText('over lan');
    expect(sent.seq).toBe(3);
    // And back: the hub's own counter follows the LAN session.
    hub.bumpNextSeq(lan.stateSnapshot().nextSeq);
    const next = await hub.sendText('after lan');
    expect(next.seq).toBe(4);
    await hub.stop();
    await lan.stop();
  });
});

describe('DeviceSession ClipPut dedupe parity', () => {
  it('accepts new content after a sender restarts its sequence counter', async () => {
    const receiver = generateIdentity(counterRandom(1));
    const sender = generateIdentity(counterRandom(50));
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await connect(receiver, transport, 100, {
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');

    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'one', 7, 400).env) });
    await waitFor(() => records.length === 1, 'first clip');
    await waitFor(() => transport.sentEnvelopes.length === 1, 'first ClipAck');
    expect(lastAck(transport, receiver).result).toBe(ClipAckResult.Applied);
    expect(session.stateSnapshot().originSeqs).toEqual({ [hex(sender.deviceId)]: 7 });

    // Fresh msg/event/content ids but a seq the origin already used: a
    // restarted sender counter, not a replay.
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'replay', 7, 500).env) });
    await waitFor(() => transport.sentEnvelopes.length === 2, 'reused-seq ClipAck');
    expect(records).toHaveLength(2);
    expect(records[1].text).toBe('replay');
    expect(lastAck(transport, receiver).result).toBe(ClipAckResult.Applied);

    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'older', 3, 600).env) });
    await waitFor(() => transport.sentEnvelopes.length === 3, 'older-seq ClipAck');
    expect(records).toHaveLength(3);
    expect(records[2].text).toBe('older');
    expect(lastAck(transport, receiver).result).toBe(ClipAckResult.Applied);

    // Sensitive clips with a fresh event id are not dropped either.
    transport.push({
      kind: SealedKind.Envelope,
      payload: encodeEnvelope(clipEnvelope(sender, 'secret', 7, 700, true).env),
    });
    await waitFor(() => records.length === 4, 'sensitive clip');
    expect(records[3].text).toBe('secret');

    // A higher seq is accepted as usual.
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'two', 8, 800).env) });
    await waitFor(() => records.length === 5, 'newer clip');
    expect(session.stateSnapshot().originSeqs).toEqual({ [hex(sender.deviceId)]: 8 });
    await session.stop();
  });

  it("restores origin seqs from state and merges another transport's values", async () => {
    const receiver = generateIdentity(counterRandom(1));
    const sender = generateIdentity(counterRandom(50));
    const origin = hex(sender.deviceId);
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await connect(receiver, transport, 100, {
      onClip: (record) => {
        records.push(record);
      },
      originSeqs: { [origin]: 12 },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    expect(session.stateSnapshot().originSeqs).toEqual({ [origin]: 12 });

    // A persisted high-water mark must not hide new content after the
    // sender's counter restarted.
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'old', 12, 400).env) });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck');
    expect(records).toHaveLength(1);
    expect(lastAck(transport, receiver).result).toBe(ClipAckResult.Applied);

    session.mergeOriginSeqs({ [origin]: 20, other: 3 });
    expect(session.stateSnapshot().originSeqs).toEqual({ [origin]: 20, other: 3 });
    // The max is kept; a lower value never moves the counter back.
    session.mergeOriginSeqs({ [origin]: 2 });
    expect(session.stateSnapshot().originSeqs?.[origin]).toBe(20);
    await session.stop();
  });

  it('rejects a clip whose content_id does not match its payload', async () => {
    const receiver = generateIdentity(counterRandom(1));
    const sender = generateIdentity(counterRandom(50));
    const transport = new FakeTransport();
    const records: any[] = [];
    const session = await connect(receiver, transport, 100, {
      onClip: (record) => {
        records.push(record);
      },
    });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');

    transport.push({
      kind: SealedKind.Envelope,
      payload: encodeEnvelope(clipEnvelope(sender, 'tampered', 1, 400, false, true).env),
    });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck');
    expect(records).toHaveLength(0);
    expect(lastAck(transport, receiver).result).toBe(ClipAckResult.Rejected);
    expect(lastAck(transport, receiver).reason).toBe('content_id does not match payload');
    await session.stop();
  });
});

describe('DeviceSession durable outbox', () => {
  it('keeps an unacknowledged clip and resends it until an EnvelopeAck arrives', async () => {
    const transport = new FakeTransport();
    transport.autoAck = false;
    const states: any[] = [];
    const session = await connect(generateIdentity(counterRandom(1)), transport, 100, {
      onStateChange: (state) => {
        states.push(state);
      },
    });
    session.start();
    await expect(session.sendText('queued', { timeoutMs: 30 })).rejects.toThrow(/timeout/);
    expect(transport.sentEnvelopes).toHaveLength(1);
    expect(session.outboxEntries()).toHaveLength(1);
    expect(session.outboxEntries()[0].kind).toBe('clip');
    expect(session.outboxEntries()[0].attempts).toBe(1);
    expect(session.stateSnapshot().outbox?.[0].msgId).toBe(session.outboxEntries()[0].msgId);
    expect(states.some((state) => state.outbox?.length === 1)).toBe(true);

    // A fresh, written entry is left alone by the retry timer.
    session.flushOutbox();
    expect(transport.sentEnvelopes).toHaveLength(1);
    // Once it has gone unacknowledged for the retry window it is sent again.
    clock = NOW + 31_000;
    session.flushOutbox();
    expect(transport.sentEnvelopes).toHaveLength(2);
    expect(session.outboxEntries()[0].attempts).toBe(2);

    transport.push(envelopeAckFor(transport.sentEnvelopes[0]));
    await waitFor(() => session.outboxEntries().length === 0, 'outbox drained');
    expect(session.stateSnapshot().outbox).toBeUndefined();
    clock = NOW;

    // Nothing else is re-sent afterwards.
    session.flushOutbox();
    expect(transport.sentEnvelopes).toHaveLength(2);
    await session.stop();
  });

  it('drops an envelope the hub rejects and keeps sending after a failed write', async () => {
    const transport = new FakeTransport();
    transport.autoAck = false;
    const session = await connect(generateIdentity(counterRandom(1)), transport, 100);
    session.start();

    transport.writeError = new Error('socket closed');
    await expect(session.sendText('offline', { timeoutMs: 20 })).rejects.toThrow(/timeout/);
    expect(session.outboxEntries()).toHaveLength(1);
    expect(session.outboxEntries()[0].attempts).toBe(1);
    expect(transport.sentEnvelopes).toHaveLength(0);

    // The failed write is retried on the next flush even though the entry is young.
    transport.writeError = null;
    session.flushOutbox();
    expect(transport.sentEnvelopes).toHaveLength(1);
    expect(session.outboxEntries()[0].attempts).toBe(2);

    const rejected = session.sendText('rejected', { timeoutMs: 500 });
    await waitFor(() => transport.sentEnvelopes.length === 2, 'second write');
    // The hub refuses the second envelope; its entry leaves the outbox while
    // the first one stays queued for its retry.
    transport.push(envelopeRejectFor(transport.sentEnvelopes[1], 'nope'));
    await expect(rejected).rejects.toThrow(/envelope rejected/);
    await waitFor(() => session.outboxEntries().length === 1, 'rejected entry dropped');
    expect(session.outboxEntries()[0].msgId).toBe(hex(decodeEnvelope(transport.sentEnvelopes[0]).msgId));
    await session.stop();
  });

  it('sends ClipAck through the outbox and caps restored entries', async () => {
    const receiver = generateIdentity(counterRandom(1));
    const sender = generateIdentity(counterRandom(50));
    const transport = new FakeTransport();
    transport.autoAck = false;
    const session = await connect(receiver, transport, 100, { onClip: () => undefined });
    session.start();
    transport.push(devList([sender]));
    await waitFor(() => session.devices().length === 1, 'DevList');
    transport.push({ kind: SealedKind.Envelope, payload: encodeEnvelope(clipEnvelope(sender, 'hi', 1, 400).env) });
    await waitFor(() => transport.sentEnvelopes.length === 1, 'ClipAck');
    const entries = session.outboxEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe('clip_ack');

    const filler = (kind: 'clip' | 'clip_ack', i: number) => ({
      msgId: i.toString(16).padStart(32, '0'),
      payload: entries[0].payload,
      createdAtMs: NOW,
      attempts: 0,
      kind,
    });
    const oldestAck = filler('clip_ack', 1);
    const oldestClip = filler('clip', 2);
    session.restoreOutbox([oldestAck, ...Array.from({ length: 2000 }, (_, i) => filler('clip', i + 2))]);
    const capped = session.outboxEntries();
    expect(capped).toHaveLength(2000);
    // Receiver acks are dropped before user content when the cap is hit.
    expect(capped.some((entry) => entry.kind === 'clip_ack')).toBe(false);
    expect(capped.some((entry) => entry.msgId === oldestClip.msgId)).toBe(true);
    await session.stop();
  });

  it('restores persisted entries on connect and flushes them once started', async () => {
    const first = new FakeTransport();
    first.autoAck = false;
    const original = await connect(generateIdentity(counterRandom(1)), first, 100);
    original.start();
    await expect(original.sendText('pending', { timeoutMs: 20 })).rejects.toThrow(/timeout/);
    const saved = original.stateSnapshot().outbox ?? [];
    await original.stop();
    expect(saved).toHaveLength(1);
    expect(saved[0].attempts).toBe(1);

    const second = new FakeTransport();
    second.autoAck = false;
    const restored = await connect(generateIdentity(counterRandom(1)), second, 100, { outbox: saved });
    expect(restored.outboxEntries()).toHaveLength(1);
    expect(second.sentEnvelopes).toHaveLength(0);
    restored.start();
    // A restored entry is written immediately on the new connection.
    expect(second.sentEnvelopes).toHaveLength(1);
    expect(restored.outboxEntries()[0].attempts).toBe(1);
    await restored.stop();
  });
});

describe('DeviceSession permission-aware outbox', () => {
  it('cancels queued clip entries when the precheck no longer allows them', async () => {
    const transport = new FakeTransport();
    transport.autoAck = false;
    const session = await connect(generateIdentity(counterRandom(1)), transport, 100);
    session.start();
    const recipient = generateIdentity(counterRandom(77));
    await expect(
      session.sendText('queued', {
        timeoutMs: 30,
        recipients: [recipient.deviceId],
      }),
    ).rejects.toThrow(/timeout/);
    expect(session.outboxEntries()).toHaveLength(1);
    expect(session.outboxEntries()[0].contentType).toBe(ContentType.Text);
    expect(session.outboxEntries()[0].recipients).toEqual([hex(recipient.deviceId)]);

    const removed = session.cancelOutboxEntries(() => false);
    expect(removed).toHaveLength(1);
    expect(session.outboxEntries()).toHaveLength(0);
    session.flushOutbox();
    expect(transport.sentEnvelopes).toHaveLength(1);
    await session.stop();
  });
});
