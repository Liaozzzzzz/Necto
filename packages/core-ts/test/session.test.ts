import { describe, expect, it } from 'vitest';
import { Session, checkPairingPolicy } from '../src/session';
import { FrameType, encodeFrame, decodeFrame } from '../src/frame';
import { encodeControl, MessageTypes, SealedKind } from '../src/message';

function seq(start: number, n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
}

describe('session layer', () => {
  it("client and server seal/open each other's messages", () => {
    const c2s = seq(1, 32),
      s2c = seq(50, 32),
      nonce = seq(100, 24);
    const client = Session.client(c2s, s2c);
    const server = Session.server(c2s, s2c);
    const wire = client.sealMessage(
      {
        kind: SealedKind.Control,
        payload: encodeControl({ type: MessageTypes.Ping, msg: new Map([[1, new Uint8Array(8)]]) }),
      },
      0,
      nonce,
    );
    expect(wire.type).toBe(FrameType.Sealed);
    const opened = server.openMessage(decodeFrame(encodeFrame(wire)));
    expect(opened.kind).toBe(SealedKind.Control);
    expect(server.openControl(wire).type).toBe(MessageTypes.Ping);
    // Flipping direction/AAD or key must fail.
    const modified = { ...wire, payload: Uint8Array.from(wire.payload) };
    modified.payload[modified.payload.length - 1] ^= 1;
    expect(() => server.openMessage(modified)).toThrow();
  });

  it('rejects non-pairing messages in needs_pairing sessions', () => {
    const msg = { kind: SealedKind.Envelope, payload: new Uint8Array([1]) };
    expect(() => checkPairingPolicy(msg, true)).toThrow();
    const pairHello = {
      kind: SealedKind.Control,
      payload: encodeControl({ type: MessageTypes.PairHello, msg: new Map() }),
    };
    expect(() => checkPairingPolicy(pairHello, true)).not.toThrow();
    expect(() => checkPairingPolicy(pairHello, false)).not.toThrow();
    const pairReject = {
      kind: SealedKind.Control,
      payload: encodeControl({ type: MessageTypes.PairReject, msg: new Map() }),
    };
    expect(() => checkPairingPolicy(pairReject, true)).not.toThrow();
  });
});
