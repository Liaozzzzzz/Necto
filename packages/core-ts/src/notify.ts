import {
  asMap,
  decodeCbor,
  encodeCbor,
  getBool,
  getBytes,
  getInt,
  getText,
  type CborMap,
  type CborValue,
} from './cbor';

export class NotifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotifyError';
  }
}

export const NOTIFY_ID_SIZE = 16;
export const MAX_NOTIFY_APP_NAME_BYTES = 200;
export const MAX_NOTIFY_PACKAGE_BYTES = 256;
export const MAX_NOTIFY_TITLE_BYTES = 512;
export const MAX_NOTIFY_TEXT_BYTES = 4096;
export const MAX_NOTIFY_REPLY_BYTES = 2048;

export interface NotifyPut {
  id: Uint8Array;
  appName: string;
  package: string;
  title?: string;
  text?: string;
  postedAtMs: number;
  replyable: boolean;
}

export interface NotifyReply {
  notificationId: Uint8Array;
  text: string;
  sentAtMs: number;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function validText(text: unknown, max: number, what: string): asserts text is string {
  if (typeof text !== 'string') throw new NotifyError(`notify: ${what} must be a string`);
  if (utf8Length(text) > max) throw new NotifyError(`notify: ${what} exceeds ${max} bytes`);
}

export function validateNotifyPut(n: NotifyPut): void {
  if (!(n.id instanceof Uint8Array) || n.id.length !== NOTIFY_ID_SIZE) {
    throw new NotifyError(`notify: notification_id must be ${NOTIFY_ID_SIZE} bytes`);
  }
  if (typeof n.appName !== 'string' || n.appName.length === 0) throw new NotifyError('notify: app_name is empty');
  validText(n.appName, MAX_NOTIFY_APP_NAME_BYTES, 'app_name');
  validText(n.package, MAX_NOTIFY_PACKAGE_BYTES, 'package');
  if (n.title !== undefined) validText(n.title, MAX_NOTIFY_TITLE_BYTES, 'title');
  if (n.text !== undefined) validText(n.text, MAX_NOTIFY_TEXT_BYTES, 'text');
  if (!n.title && !n.text) throw new NotifyError('notify: title and text are both empty');
  if (!Number.isSafeInteger(n.postedAtMs) || n.postedAtMs < 0) throw new NotifyError('notify: invalid posted_at_ms');
  if (typeof n.replyable !== 'boolean') throw new NotifyError('notify: replyable must be boolean');
}

export function encodeNotifyPut(n: NotifyPut): Uint8Array {
  validateNotifyPut(n);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, n.id],
      [2, n.appName],
      [3, n.package],
      [4, n.title ?? null],
      [5, n.text ?? null],
      [6, n.postedAtMs],
      [7, n.replyable],
    ]),
  );
}

function optionalText(map: CborMap, key: number): string | undefined {
  const value = map.get(key);
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new NotifyError(`notify: field ${key} must be text or null`);
  return value;
}

export function decodeNotifyPut(data: Uint8Array): NotifyPut {
  const m = asMap(decodeCbor(data));
  const n: NotifyPut = {
    id: getBytes(m, 1),
    appName: getText(m, 2),
    package: getText(m, 3),
    title: optionalText(m, 4),
    text: optionalText(m, 5),
    postedAtMs: getInt(m, 6),
    replyable: getBool(m, 7),
  };
  validateNotifyPut(n);
  return n;
}

export function validateNotifyReply(r: NotifyReply): void {
  if (!(r.notificationId instanceof Uint8Array) || r.notificationId.length !== NOTIFY_ID_SIZE) {
    throw new NotifyError(`notify: notification_id must be ${NOTIFY_ID_SIZE} bytes`);
  }
  if (typeof r.text !== 'string' || r.text.length === 0) throw new NotifyError('notify: reply text is empty');
  validText(r.text, MAX_NOTIFY_REPLY_BYTES, 'reply text');
  if (!Number.isSafeInteger(r.sentAtMs) || r.sentAtMs < 0) throw new NotifyError('notify: invalid sent_at_ms');
}

export function encodeNotifyReply(r: NotifyReply): Uint8Array {
  validateNotifyReply(r);
  return encodeCbor(
    new Map<number, CborValue>([
      [1, r.notificationId],
      [2, r.text],
      [3, r.sentAtMs],
    ]),
  );
}

export function decodeNotifyReply(data: Uint8Array): NotifyReply {
  const m = asMap(decodeCbor(data));
  const r: NotifyReply = { notificationId: getBytes(m, 1), text: getText(m, 2), sentAtMs: getInt(m, 3) };
  validateNotifyReply(r);
  return r;
}
