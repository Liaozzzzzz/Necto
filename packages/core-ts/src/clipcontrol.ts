import { asMap, decodeCbor, encodeCbor, getBool, getBytes, type CborMap } from './cbor';

export interface ClipPinMessage {
  eventId: Uint8Array;
  pinned: boolean;
}

function checkEventId(id: Uint8Array): void {
  if (id.length !== 16) throw new Error('clipboard: event id must be 16 bytes');
}

/** Canonical CBOR for the signed MsgClipPin body (0x0060). */
export function encodeClipPin(msg: ClipPinMessage): Uint8Array {
  checkEventId(msg.eventId);
  return encodeCbor(
    new Map<number, any>([
      [1, msg.eventId],
      [2, msg.pinned],
    ]) as CborMap,
  );
}

export function decodeClipPin(data: Uint8Array): ClipPinMessage {
  const map = asMap(decodeCbor(data));
  const eventId = getBytes(map, 1);
  checkEventId(eventId);
  return { eventId, pinned: getBool(map, 2) };
}

export interface ClipDeleteMessage {
  eventId: Uint8Array;
}

/** Canonical CBOR for the signed MsgClipDelete body (0x0061). */
export function encodeClipDelete(msg: ClipDeleteMessage): Uint8Array {
  checkEventId(msg.eventId);
  return encodeCbor(new Map<number, any>([[1, msg.eventId]]) as CborMap);
}

export function decodeClipDelete(data: Uint8Array): ClipDeleteMessage {
  const map = asMap(decodeCbor(data));
  const eventId = getBytes(map, 1);
  checkEventId(eventId);
  return { eventId };
}
