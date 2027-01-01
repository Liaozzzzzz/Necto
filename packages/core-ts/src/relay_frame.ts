import { asMap, decodeCbor, encodeCbor, getBool, getBytes, getUint, type CborMap, type CborValue } from './cbor';

export class RelayFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RelayFrameError';
  }
}

/** CBOR payload of RELAY_OPEN {1: target_device, 2: stream_id}. */
export interface RelayOpen {
  targetDevice: Uint8Array;
  streamId: number;
}

export function encodeRelayOpen(frame: RelayOpen): Uint8Array {
  if (frame.targetDevice.length !== 16) throw new RelayFrameError('relay: target_device must be 16 bytes');
  if (!Number.isSafeInteger(frame.streamId) || frame.streamId < 0) {
    throw new RelayFrameError('relay: stream_id must be a non-negative safe integer');
  }
  return encodeCbor(
    new Map<number, CborValue>([
      [1, frame.targetDevice],
      [2, frame.streamId],
    ]),
  );
}

export function decodeRelayOpen(data: Uint8Array): RelayOpen {
  let map: CborMap;
  try {
    map = asMap(decodeCbor(data));
  } catch (err) {
    throw new RelayFrameError(`relay: bad RELAY_OPEN CBOR: ${err instanceof Error ? err.message : String(err)}`);
  }
  const frame = { targetDevice: getBytes(map, 1), streamId: getUint(map, 2) };
  if (frame.targetDevice.length !== 16) throw new RelayFrameError('relay: target_device must be 16 bytes');
  return frame;
}

function optionalText(map: CborMap, key: number): string | undefined {
  const value = map.get(key);
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new RelayFrameError(`relay: field ${key} is not text`);
  return value;
}

/** CBOR payload of RELAY_OPENED {1: stream_id, 2: ok, 3: reason?}. */
export interface RelayOpened {
  streamId: number;
  ok: boolean;
  reason?: string;
}

export function encodeRelayOpened(frame: RelayOpened): Uint8Array {
  if (!Number.isSafeInteger(frame.streamId) || frame.streamId < 0) {
    throw new RelayFrameError('relay: stream_id must be a non-negative safe integer');
  }
  if (!frame.ok && !frame.reason) throw new RelayFrameError('relay: rejected RELAY_OPENED needs a reason');
  return encodeCbor(
    new Map<number, CborValue>([
      [1, frame.streamId],
      [2, frame.ok],
      [3, frame.reason ?? null],
    ]),
  );
}

export function decodeRelayOpened(data: Uint8Array): RelayOpened {
  let map: CborMap;
  try {
    map = asMap(decodeCbor(data));
  } catch (err) {
    throw new RelayFrameError(`relay: bad RELAY_OPENED CBOR: ${err instanceof Error ? err.message : String(err)}`);
  }
  const frame: RelayOpened = { streamId: getUint(map, 1), ok: getBool(map, 2), reason: optionalText(map, 3) };
  if (!frame.ok && !frame.reason) throw new RelayFrameError('relay: rejected RELAY_OPENED needs a reason');
  return frame;
}
