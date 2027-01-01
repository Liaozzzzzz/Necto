import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeRelayOpen, decodeRelayOpened, encodeRelayOpen, encodeRelayOpened } from '../src';

describe('relay frame CBOR', () => {
  it('round-trips RELAY_OPEN', () => {
    const targetDevice = new Uint8Array(16).fill(0x5a);
    const frame = decodeRelayOpen(encodeRelayOpen({ targetDevice, streamId: 42 }));
    expect(frame.targetDevice).toEqual(targetDevice);
    expect(frame.streamId).toBe(42);
    expect(() => encodeRelayOpen({ targetDevice: new Uint8Array(15), streamId: 1 })).toThrow();
  });

  it('round-trips both accepted and rejected RELAY_OPENED', () => {
    expect(decodeRelayOpened(encodeRelayOpened({ streamId: 7, ok: true }))).toEqual({ streamId: 7, ok: true });
    expect(decodeRelayOpened(encodeRelayOpened({ streamId: 8, ok: false, reason: 'no such peer' }))).toEqual({
      streamId: 8,
      ok: false,
      reason: 'no such peer',
    });
  });

  it('requires a reason when rejecting a relay', () => {
    expect(() => encodeRelayOpened({ streamId: 9, ok: false })).toThrow();
  });
});

function fromHex(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hex(value: Uint8Array): string {
  return [...value].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('relay frame golden vectors', () => {
  it('decodes and re-encodes RELAY_OPEN', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/relay-open-01.json', import.meta.url)), 'utf8'),
    );
    const frame = decodeRelayOpen(fromHex(v.body_hex));
    expect(hex(frame.targetDevice)).toBe(v.target_device_hex);
    expect(frame.streamId).toBe(v.stream_id);
    expect(hex(encodeRelayOpen(frame))).toBe(v.body_hex);
  });

  it('decodes and re-encodes rejected RELAY_OPENED', () => {
    const v = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../tests/vectors/relay-opened-01.json', import.meta.url)), 'utf8'),
    );
    const frame = decodeRelayOpened(fromHex(v.body_hex));
    expect(frame).toEqual({ streamId: v.stream_id, ok: v.ok, reason: v.reason });
    expect(hex(encodeRelayOpened(frame))).toBe(v.body_hex);
  });
});
