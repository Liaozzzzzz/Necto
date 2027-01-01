import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BindingMethod,
  HandshakeClient,
  HandshakeKind,
  decodeHandshakeMessage,
  decodeHelloAckBody,
  decodeHelloBody,
  encodeHandshakeMessage,
  encodeHelloAckBody,
  encodeHelloBody,
  type Auth,
  type AuthOk,
  type HandshakeFailureBody,
  type Hello,
  type HelloAck,
} from '../src';
import { deriveSessionKeys } from '../src/handshake';
import { generateIdentity, identityFromSecrets, signEd25519, verifyEd25519 } from '../src/identity';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function loadVector(name: string): Record<string, any> {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../../../tests/vectors/${name}`, import.meta.url)), 'utf8'));
}

describe('handshake message codecs', () => {
  for (const name of ['handshake-01.json', 'handshake-firsttime-01.json']) {
    it(`round-trips known bodies from ${name}`, () => {
      const v = loadVector(name);
      const hello = decodeHelloBody(fromHex(v.hello_body_hex));
      expect(hex(encodeHelloBody(hello))).toBe(v.hello_body_hex);
      const ack = decodeHelloAckBody(fromHex(v.hello_ack_body_hex));
      expect(hex(encodeHelloAckBody(ack))).toBe(v.hello_ack_body_hex);
      const message = decodeHandshakeMessage(encodeHandshakeMessage(HandshakeKind.HelloAck, ack));
      expect(message.kind).toBe(HandshakeKind.HelloAck);
      expect(hex(message.bodyBytes)).toBe(v.hello_ack_body_hex);
    });
  }

  it('drives the first-time QUIC client handshake from its golden vector', () => {
    const v = loadVector('handshake-firsttime-01.json');
    const cStream = fromHex(v.c_seed_reader_hex);
    const sStream = fromHex(v.s_seed_reader_hex);
    const clientId = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
    const serverId = identityFromSecrets(sStream.slice(0, 32), sStream.slice(32, 64));
    const nonceC = fromHex(v.nonce_c_hex);
    const nonceS = fromHex(v.nonce_s_hex);

    const hello: Hello = {
      deviceId: clientId.deviceId,
      minVersion: 1,
      maxVersion: 1,
      capabilities: v.capabilities_c,
      nonce: nonceC,
      idPub: clientId.ed25519Public,
    };
    expect(hex(encodeHelloBody(hello))).toBe(v.hello_body_hex);
    const ack: HelloAck = {
      deviceId: serverId.deviceId,
      chosenVersion: 1,
      capabilities: v.capabilities_s,
      nonce: nonceS,
      serverTimeMs: v.server_time_ms,
      needsPairing: true,
      groupId: fromHex(v.group_id_hex),
      idPub: serverId.ed25519Public,
    };
    expect(hex(encodeHelloAckBody(ack))).toBe(v.hello_ack_body_hex);

    const client = new HandshakeClient({
      identity: clientId,
      binding: BindingMethod.QUIC,
      bindingData: fromHex(v.binding_data_hex),
      capabilities: v.capabilities_c,
      peerLookup: () => undefined,
      allowUnpaired: true,
      expectedServerId: serverId.deviceId,
      random: (n) => {
        expect(n).toBe(32);
        return nonceC;
      },
    });
    expect(client.helloBody).toEqual(fromHex(v.hello_body_hex));

    const authWire = client.handleHelloAck(encodeHandshakeMessage(HandshakeKind.HelloAck, ack));
    const authMessage = decodeHandshakeMessage(authWire);
    expect(authMessage.kind).toBe(HandshakeKind.Auth);
    const auth = authMessage.body as Auth;
    const transcript = fromHex(v.transcript_hex);
    expect(verifyEd25519(clientId.ed25519Public, transcript, auth.sig)).toBe(true);
    expect(auth.sigScheme).toBe(0);

    // The low-level vector derives its directional keys from a separate IKM.
    // The client state machine uses the QUIC binding data as IKM (state.go), so
    // its expected keys are derived from the same transcript with that IKM.
    const expectedKeys = deriveSessionKeys(fromHex(v.binding_data_hex), fromHex(v.transcript_hex), nonceC, nonceS);
    const ok: AuthOk = {
      sig: signEd25519(serverId, transcript),
      sessionId: fromHex('00112233445566778899aabbccddeeff'),
      keyEpoch: 1,
    };
    const result = client.handleAuthOk(encodeHandshakeMessage(HandshakeKind.AuthOk, ok));
    expect(hex(result.c2s)).toBe(hex(expectedKeys.c2s));
    expect(hex(result.s2c)).toBe(hex(expectedKeys.s2c));
    expect(result.needsPairing).toBe(true);
    expect(result.peerDeviceId).toEqual(serverId.deviceId);
    expect(result.sessionId).toEqual(ok.sessionId);
  });

  it('surfaces remote HandshakeError bodies with code and reason', () => {
    const body: HandshakeFailureBody = { code: 0x000c, reason: 'bad' };
    const m = decodeHandshakeMessage(encodeHandshakeMessage(HandshakeKind.Error, body));
    expect(m.kind).toBe(HandshakeKind.Error);
    expect(m.body).toEqual(body);
  });

  it('advertiseIdentity puts id_pub in Hello without accepting a pairing result', () => {
    const id = generateIdentity();
    const bindingData = new Uint8Array(32).fill(7);
    const plain = new HandshakeClient({
      identity: id,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 0x1b,
      peerLookup: () => undefined,
    });
    expect(plain.hello.idPub).toBeUndefined();
    const advertising = new HandshakeClient({
      identity: id,
      binding: BindingMethod.QUIC,
      bindingData,
      capabilities: 0x1b,
      peerLookup: () => undefined,
      advertiseIdentity: true,
    });
    expect(advertising.hello.idPub).toEqual(id.ed25519Public);
    // The wire Hello body carries the key so a server that dropped this
    // device can answer needs_pairing instead of killing the handshake.
    const decoded = decodeHelloBody(advertising.helloBody);
    expect(decoded.idPub).toEqual(id.ed25519Public);
  });
});
