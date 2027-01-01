import { describe, expect, it } from 'vitest';
import { encodeCbor, type CborMap, type CborValue } from '../src/cbor';
import {
  decodeControl,
  decodeSealedMessage,
  encodeControl,
  encodeSealedMessage,
  MessageTypes,
  SealedKind,
} from '../src/message';

describe('SEALED Message and Control wrappers', () => {
  it('round-trips Message and Control CBOR', () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const message = encodeSealedMessage({ kind: SealedKind.Envelope, payload });
    expect(decodeSealedMessage(message)).toEqual({ kind: SealedKind.Envelope, payload });

    const pingMsg: CborMap = new Map<number, CborValue>([
      [1, new Uint8Array(8)],
      [2, 123],
    ]);
    const control = encodeControl({ type: MessageTypes.Ping, msg: pingMsg });
    const decoded = decodeControl(control);
    expect(decoded.type).toBe(MessageTypes.Ping);
    expect(decoded.msg.get(1)).toBeInstanceOf(Uint8Array);
    expect(decoded.msg.get(2)).toBe(123);
  });

  it('rejects invalid kinds and malformed maps', () => {
    expect(() => encodeSealedMessage({ kind: 0, payload: new Uint8Array() })).toThrow();
    const invalid: CborMap = new Map<number, CborValue>([
      [1, 0],
      [2, new Uint8Array()],
    ]);
    expect(() => decodeSealedMessage(encodeCbor(invalid))).toThrow();
    expect(() => decodeControl(new Uint8Array([0xa0]))).toThrow();
  });
});
