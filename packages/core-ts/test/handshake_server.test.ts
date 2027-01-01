import { describe, expect, it } from 'vitest';
import {
  BindingMethod,
  HandshakeClient,
  HandshakeServer,
  UnknownPeerError,
  decodeHandshakeMessage,
  encodeHandshakeMessage,
  type Auth,
} from '../src';
import { generateIdentity, type RandomBytes } from '../src/identity';

function counterRandom(start = 1): RandomBytes {
  let next = start;
  return (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = next++ & 0xff;
    return out;
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('HandshakeServer', () => {
  it('completes a trusted QUIC handshake with HandshakeClient', () => {
    const clientId = generateIdentity(counterRandom(1));
    const serverId = generateIdentity(counterRandom(80));
    const bindingData = counterRandom(200)(32);
    const server = new HandshakeServer({
      identity: serverId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 0x1b,
      groupId: new Uint8Array(16).fill(0x11),
      keyEpoch: 3,
      peerLookup: (id) => (bytesEqual(id, clientId.deviceId) ? clientId.ed25519Public : undefined),
      random: counterRandom(10),
      nowMs: () => 1_766_000_000_000,
    });
    const client = new HandshakeClient({
      identity: clientId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 0x1b,
      peerLookup: (id) => (bytesEqual(id, serverId.deviceId) ? serverId.ed25519Public : undefined),
      random: counterRandom(40),
    });
    const ackWire = server.handleHello(client.helloPayload());
    const authWire = client.handleHelloAck(ackWire);
    const { authOk, result: serverResult } = server.handleAuth(authWire);
    const clientResult = client.handleAuthOk(authOk);

    expect(bytesEqual(clientResult.peerDeviceId, serverId.deviceId)).toBe(true);
    expect(bytesEqual(serverResult.peerDeviceId, clientId.deviceId)).toBe(true);
    expect(bytesEqual(clientResult.peerEd25519Public, serverId.ed25519Public)).toBe(true);
    expect(bytesEqual(serverResult.peerEd25519Public, clientId.ed25519Public)).toBe(true);
    expect(clientResult.needsPairing).toBe(false);
    expect(serverResult.needsPairing).toBe(false);
    expect(clientResult.keyEpoch).toBe(3);
    expect(serverResult.keyEpoch).toBe(3);
    expect(clientResult.capabilities).toBe(0x1b);
    expect(serverResult.capabilities).toBe(0x1b);
    expect(bytesEqual(clientResult.c2s, serverResult.c2s)).toBe(true);
    expect(bytesEqual(clientResult.s2c, serverResult.s2c)).toBe(true);
    expect(bytesEqual(clientResult.transcript, serverResult.transcript)).toBe(true);
    expect(bytesEqual(clientResult.sessionId, serverResult.sessionId)).toBe(true);
  });

  it('accepts a first-time peer only when pairing is allowed and Hello carries id_pub', () => {
    const clientId = generateIdentity(counterRandom(1));
    const serverId = generateIdentity(counterRandom(90));
    const bindingData = counterRandom(170)(32);
    const server = new HandshakeServer({
      identity: serverId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 1,
      groupId: new Uint8Array(16).fill(0x12),
      keyEpoch: 1,
      peerLookup: () => undefined,
      allowPairing: true,
      random: counterRandom(70),
    });
    const client = new HandshakeClient({
      identity: clientId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 1,
      peerLookup: () => undefined,
      allowUnpaired: true,
      random: counterRandom(20),
    });
    const ackWire = server.handleHello(client.helloPayload());
    const authWire = client.handleHelloAck(ackWire);
    const { authOk, result: serverResult } = server.handleAuth(authWire);
    const clientResult = client.handleAuthOk(authOk);
    expect(clientResult.needsPairing).toBe(true);
    expect(serverResult.needsPairing).toBe(true);
    expect(bytesEqual(clientResult.peerDeviceId, serverId.deviceId)).toBe(true);
    expect(bytesEqual(serverResult.peerDeviceId, clientId.deviceId)).toBe(true);
    expect(bytesEqual(clientResult.c2s, serverResult.c2s)).toBe(true);
  });

  it('rejects an unknown peer without pairing and a tampered Auth signature', () => {
    const clientId = generateIdentity(counterRandom(1));
    const serverId = generateIdentity(counterRandom(90));
    const bindingData = counterRandom(170)(32);
    const server = new HandshakeServer({
      identity: serverId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 1,
      keyEpoch: 1,
      peerLookup: () => undefined,
      random: counterRandom(70),
    });
    const client = new HandshakeClient({
      identity: clientId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 1,
      peerLookup: () => serverId.ed25519Public,
      random: counterRandom(20),
    });
    expect(() => server.handleHello(client.helloPayload())).toThrow(UnknownPeerError);

    const trusted = new HandshakeServer({
      identity: serverId,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 1,
      keyEpoch: 1,
      peerLookup: () => clientId.ed25519Public,
      random: counterRandom(70),
    });
    const ack = trusted.handleHello(client.helloPayload());
    const authWire = client.handleHelloAck(ack);
    const message = decodeHandshakeMessage(authWire);
    const auth = message.body as Auth;
    const badSig = auth.sig.slice();
    badSig[0] ^= 0x01;
    const badAuth = encodeHandshakeMessage(message.kind, { ...auth, sig: badSig });
    expect(() => trusted.handleAuth(badAuth)).toThrow(/Auth signature/);
  });
});
