import { describe, expect, it } from 'vitest';
import {
  QuicClient,
  QuicServer,
  MessageTypes,
  SealedKind,
  asMap,
  createInvitation,
  decodeCbor,
  decodeControl,
  decodePairHello,
  encodeCbor,
  encodePairingURI,
  generateIdentity,
  joinPairingViaLan,
  parsePairingURI,
  pairingSAS,
  PairingServer,
} from '../src';
import { FakeQuicBridge } from './fake_quic_bridge';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

describe('LAN pairing', () => {
  it('carries hub coordinates in the pairing URI', () => {
    const inviter = generateIdentity();
    const hub = generateIdentity();
    const groupId = new Uint8Array(16).fill(0x71);
    const { invitation, token } = createInvitation({
      identity: inviter,
      groupId,
      keyEntries: [{ epoch: 1, key: new Uint8Array(32).fill(9) }],
      epoch: 1,
      nowMs: 1000,
      ttlMs: 300_000,
    });
    const uri = parsePairingURI(
      invitation.uri(token, {
        hubUrl: 'wss://nas.example:8443/ws/v1',
        hubQuicUrl: 'quic://nas.example:4433',
        hubDeviceId: hub.deviceId,
        hubEd25519Public: hub.ed25519Public,
      }),
    );
    expect(uri.hubUrl).toBe('wss://nas.example:8443/ws/v1');
    expect(uri.hubQuicUrl).toBe('quic://nas.example:4433');
    expect(bytesEqual(uri.hubDeviceId!, hub.deviceId)).toBe(true);
    expect(bytesEqual(uri.hubEd25519Public!, hub.ed25519Public)).toBe(true);
    const bad = { ...uri, hubDeviceId: new Uint8Array(16).fill(0xff) };
    expect(() => encodePairingURI(bad)).toThrow(/derive/);
  });

  it('pairs a new device over a direct QUIC session without a hub', async () => {
    const bridge = new FakeQuicBridge();
    const inviter = generateIdentity();
    const candidate = generateIdentity();
    const groupId = new Uint8Array(16).fill(0x52);
    const keys = [{ epoch: 3, key: new Uint8Array(32).fill(0x33) }];
    const { invitation, token } = createInvitation({
      identity: inviter,
      groupId,
      keyEntries: keys,
      epoch: 3,
      nowMs: 10_000,
      ttlMs: 300_000,
    });
    const uriText = invitation.uri(token, {
      hubUrl: 'ws://nas.local:8080/ws/v1',
      hubQuicUrl: 'quic://nas.local:4433',
      hubDeviceId: inviter.deviceId,
      hubEd25519Public: inviter.ed25519Public,
    });

    const server = await QuicServer.listen(bridge, 'inviter.test:4444', {
      identity: inviter,
      capabilities: 0x1b,
      groupId,
      keyEpoch: 3,
      peerLookup: () => undefined,
      allowPairing: true,
    });
    let serverSession: PairingServer | null = null;
    let serverResult: ReturnType<PairingServer['handleConfirm']> | null = null;
    let seenSAS = '';
    let seenInviter = '';
    const acceptPromise = server.accept(1000);
    const joinPromise = joinPairingViaLan(uriText, candidate, {
      bridge,
      endpoint: server.address,
      nowMs: 10_001,
      timeoutMs: 2000,
      capabilities: 0x1b,
      deviceName: 'New PC',
      platform: 0,
      confirmSAS: (sas, peer) => {
        seenSAS = sas;
        seenInviter = peer.name ?? '';
        return true;
      },
    });
    const accepted = await acceptPromise;
    expect(accepted.result.needsPairing).toBe(true);
    const hello = await accepted.receiveMessage();
    expect(hello.kind).toBe(SealedKind.Control);
    const helloControl = decodeControl(hello.payload);
    expect(helloControl.type).toBe(MessageTypes.PairHello);
    const helloBody = decodePairHello(encodeCbor(helloControl.msg));
    expect(bytesEqual(helloBody.deviceId, candidate.deviceId)).toBe(true);
    expect(helloBody.name).toBe('New PC');
    expect(helloBody.platform).toBe(0);

    serverSession = new PairingServer({
      identity: inviter,
      invitation,
      peerEd25519Public: accepted.result.peerEd25519Public,
      name: 'Phone',
      platform: 3,
      nowMs: () => 10_000,
    });
    const accept = serverSession.handleHello(encodeCbor(helloControl.msg));
    accepted.sendControl(MessageTypes.PairAccept, asMap(decodeCbor(accept)));

    const confirm = await accepted.receiveMessage();
    const confirmControl = decodeControl(confirm.payload);
    expect(confirmControl.type).toBe(MessageTypes.PairConfirm);
    serverResult = serverSession.handleConfirm(encodeCbor(confirmControl.msg));
    // The inviter closes only after processing the confirmation; the
    // candidate waits for this so its final frame cannot be lost.
    accepted.close();

    const joined = await joinPromise;
    expect(seenSAS).toBe(pairingSAS(serverResult.transcript));
    expect(seenInviter).toBe('Phone');
    expect(joined.sas).toBe(seenSAS);
    expect(joined.inviterName).toBe('Phone');
    expect(joined.inviterPlatform).toBe(3);
    expect(joined.inviterCapabilities).toBe(0x1b);
    expect(serverResult.peerName).toBe('New PC');
    expect(serverResult.peerPlatform).toBe(0);
    expect(bytesEqual(joined.inviterDeviceId, inviter.deviceId)).toBe(true);
    expect(bytesEqual(joined.inviterEd25519Public, inviter.ed25519Public)).toBe(true);
    expect(bytesEqual(joined.groupId, groupId)).toBe(true);
    expect(joined.keys).toHaveLength(1);
    expect(bytesEqual(joined.keys[0].key, keys[0].key)).toBe(true);
    expect(joined.hub.url).toBe('ws://nas.local:8080/ws/v1');
    expect(bytesEqual(joined.hub.deviceId, inviter.deviceId)).toBe(true);
    expect(bytesEqual(joined.hub.ed25519Public, inviter.ed25519Public)).toBe(true);
    expect(bytesEqual(serverResult.peerDeviceId, candidate.deviceId)).toBe(true);

    await server.close();
  });

  it('accepts a known paired peer when allowPairing is enabled', async () => {
    const bridge = new FakeQuicBridge();
    const serverIdentity = generateIdentity();
    const clientIdentity = generateIdentity();
    const groupId = new Uint8Array(16).fill(0x53);
    const server = await QuicServer.listen(bridge, 'known.test:4444', {
      identity: serverIdentity,
      capabilities: 0x1b,
      groupId,
      keyEpoch: 3,
      peerLookup: (id) =>
        id.every((b, i) => b === clientIdentity.deviceId[i]) ? clientIdentity.ed25519Public : undefined,
      allowPairing: true,
    });
    const acceptPromise = server.accept(1000);
    const client = await QuicClient.connect(bridge, 'quic://known.test:4444', {
      identity: clientIdentity,
      capabilities: 0x1b,
      peerLookup: (id) =>
        id.every((b, i) => b === serverIdentity.deviceId[i]) ? serverIdentity.ed25519Public : undefined,
    });
    const accepted = await acceptPromise;
    expect(accepted.result.needsPairing).toBe(false);
    client.close();
    accepted.close();
    await server.close();
  });
});
