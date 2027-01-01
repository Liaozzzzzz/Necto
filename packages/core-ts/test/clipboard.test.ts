import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ClipAckResult, ClipKind, decodeClipAck, decodeClipPut, encodeClipAck, encodeClipPut } from '../src/clipboard';
import { contentId } from '../src/ids';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('ClipPut golden vector', () => {
  it('decodes and re-encodes cbor-01 byte-for-byte', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/cbor-01.json', import.meta.url)), 'utf8'),
    );
    const body = fromHex(v.body_hex);
    const c = decodeClipPut(body);
    expect(hex(c.contentId)).toBe(v.content_id_hex);
    expect(c.preview).toBe(v.preview);
    expect(c.mime).toBe(v.mime);
    expect(c.seq).toBe(v.seq);
    expect(c.kind).toBe(v.kind);
    expect(hex(c.payload.inline!)).toBe(v.content_hex);
    expect(hex(contentId(c.kind, c.payload.inline!))).toBe(v.content_id_hex);
    expect(hex(encodeClipPut(c))).toBe(v.body_hex);
  });
});

describe('ClipAck', () => {
  it('round-trips canonical CBOR fields', () => {
    const ack = {
      eventId: new Uint8Array(16).fill(0x11),
      origin: new Uint8Array(16).fill(0x22),
      seq: 7,
      result: ClipAckResult.Skipped,
      reason: 'sensitive',
      appliedAtMs: 1_766_000_000_123,
    };
    const decoded = decodeClipAck(encodeClipAck(ack));
    expect(decoded.eventId).toEqual(ack.eventId);
    expect(decoded.origin).toEqual(ack.origin);
    expect(decoded.seq).toBe(7);
    expect(decoded.result).toBe(ClipAckResult.Skipped);
    expect(decoded.reason).toBe('sensitive');
    expect(decoded.appliedAtMs).toBe(ack.appliedAtMs);
  });

  it('rejects bad ids and unknown result values', () => {
    const base = {
      eventId: new Uint8Array(16),
      origin: new Uint8Array(16),
      seq: 1,
      result: ClipAckResult.Applied,
      appliedAtMs: 1,
    };
    expect(() => encodeClipAck({ ...base, eventId: new Uint8Array(15) })).toThrow();
    expect(() => encodeClipAck({ ...base, origin: new Uint8Array(15) })).toThrow();
    expect(() => encodeClipAck({ ...base, result: 9 })).toThrow();
  });
});

describe('rich ClipPut golden vector', () => {
  it('decodes and re-encodes inline HTML byte-for-byte', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/clip-html-01.json', import.meta.url)), 'utf8'),
    );
    const body = fromHex(v.body_hex);
    const c = decodeClipPut(body);
    expect(c.kind).toBe(ClipKind.HTML);
    expect(hex(c.contentId)).toBe(v.content_id_hex);
    expect(hex(c.payload.inline!)).toBe(v.content_hex);
    expect(c.mime).toBe(v.mime);
    expect(c.preview).toBe(v.preview);
    expect(hex(contentId(c.kind, c.payload.inline!))).toBe(v.content_id_hex);
    expect(hex(encodeClipPut(c))).toBe(v.body_hex);
  });
});

describe('rich ClipPut golden vectors', () => {
  it.each([
    ['clip-png-01', 3],
    ['clip-rtf-01', 2],
  ])('decodes and re-encodes %s byte-for-byte', (name, kind) => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL(`../../../tests/vectors/${name}.json`, import.meta.url)), 'utf8'),
    );
    const body = fromHex(v.body_hex);
    const c = decodeClipPut(body);
    expect(c.kind).toBe(kind);
    expect(hex(c.payload.inline!)).toBe(v.content_hex);
    expect(hex(c.contentId)).toBe(v.content_id_hex);
    expect(c.mime).toBe(v.mime);
    expect(c.preview).toBe(v.preview);
    expect(hex(encodeClipPut(c))).toBe(v.body_hex);
  });
});

describe('ClipAck golden vector', () => {
  it('decodes and re-encodes the skipped acknowledgement byte-for-byte', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/clipack-01.json', import.meta.url)), 'utf8'),
    );
    const body = fromHex(v.body_hex);
    const ack = decodeClipAck(body);
    expect(hex(ack.eventId)).toBe(v.event_id_hex);
    expect(hex(ack.origin)).toBe(v.origin_hex);
    expect(ack.seq).toBe(v.seq);
    expect(ack.result).toBe(v.result);
    expect(ack.reason).toBe(v.reason);
    expect(ack.appliedAtMs).toBe(v.applied_at_ms);
    expect(hex(encodeClipAck(ack))).toBe(v.body_hex);
  });
});
