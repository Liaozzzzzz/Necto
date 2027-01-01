import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decodeNotifyPut,
  decodeNotifyReply,
  encodeNotifyPut,
  encodeNotifyReply,
  type NotifyPut,
  type NotifyReply,
} from '../src';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('notification mirror golden vector', () => {
  const v = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/notify-01.json', import.meta.url)), 'utf8'),
  );
  it('encodes and decodes NotifyPut byte-for-byte', () => {
    const put: NotifyPut = {
      id: fromHex(v.notification_id_hex),
      appName: v.put.app_name,
      package: v.put.package,
      title: v.put.title,
      text: v.put.text,
      postedAtMs: v.put.posted_at_ms,
      replyable: v.put.replyable,
    };
    expect(toHex(encodeNotifyPut(put))).toBe(v.put.cbor_hex);
    const decoded = decodeNotifyPut(fromHex(v.put.cbor_hex));
    expect(toHex(decoded.id)).toBe(v.notification_id_hex);
    expect(decoded.title).toBe(v.put.title);
    expect(decoded.text).toBe(v.put.text);
    expect(decoded.replyable).toBe(true);
  });

  it('encodes and decodes NotifyReply byte-for-byte', () => {
    const reply: NotifyReply = {
      notificationId: fromHex(v.notification_id_hex),
      text: v.reply.text,
      sentAtMs: v.reply.sent_at_ms,
    };
    expect(toHex(encodeNotifyReply(reply))).toBe(v.reply.cbor_hex);
    expect(decodeNotifyReply(fromHex(v.reply.cbor_hex))).toEqual(reply);
  });

  it('allows optional title/text and rejects empty or oversized notifications', () => {
    const minimal: NotifyPut = {
      id: new Uint8Array(16),
      appName: 'Notes',
      package: '',
      text: 'hello',
      postedAtMs: 1,
      replyable: false,
    };
    expect(decodeNotifyPut(encodeNotifyPut(minimal))).toEqual(minimal);
    expect(() => encodeNotifyPut({ ...minimal, text: undefined })).toThrow(/both empty/);
    expect(() => encodeNotifyPut({ ...minimal, appName: '' })).toThrow(/app_name/);
    expect(() => encodeNotifyPut({ ...minimal, text: 'x'.repeat(4097) })).toThrow(/exceeds/);
    expect(() => encodeNotifyReply({ notificationId: new Uint8Array(15), text: 'no', sentAtMs: 1 })).toThrow(
      /16 bytes/,
    );
    expect(() => encodeNotifyReply({ notificationId: new Uint8Array(16), text: '', sentAtMs: 1 })).toThrow(/empty/);
  });
});
