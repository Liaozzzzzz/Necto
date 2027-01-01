import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { asMap, decodeCbor, encodeCbor } from '../src/cbor';
import { identityFromSecrets } from '../src/identity';
import { MessageTypes, SealedKind, encodeControl, type SealedMessage } from '../src/message';
import { PairRejectReason, decodePairReject, encodePairReject } from '../src/pairing';
import { createInvitation, PairingServer, type PairingResult } from '../src/pairing_state';
import { parsePairingURI } from '../src/pairing_uri';
import { performPairingOverTransport, type PairingTransport } from '../src/pairing_session';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function control(type: number, body: Uint8Array): SealedMessage {
  return { kind: SealedKind.Control, payload: encodeControl({ type, msg: asMap(decodeCbor(body)) }) };
}

class FakeTransport implements PairingTransport {
  needsPairing = true;
  queue: SealedMessage[] = [];
  result?: PairingResult;
  sent: { type: number; msg: Map<number, any> }[] = [];
  constructor(private readonly server: PairingServer) {}
  sendControl(type: number, msg: Map<number, any>): void {
    this.sent.push({ type, msg });
    const body = encodeCbor(msg);
    if (type === MessageTypes.PairHello) {
      this.queue.push(control(MessageTypes.PairAccept, this.server.handleHello(body)));
    } else if (type === MessageTypes.PairConfirm) {
      this.result = this.server.handleConfirm(body);
    }
  }
  async receiveMessage(): Promise<SealedMessage> {
    const m = this.queue.shift();
    if (!m) throw new Error('no queued message');
    return m;
  }
  close(): void {}
}

function makeFixture() {
  const v = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/pairing-01.json', import.meta.url)), 'utf8'),
  );
  const w = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/pairwrap-01.json', import.meta.url)), 'utf8'),
  );
  const cStream = fromHex(v.c_identity_seed_reader_hex),
    tStream = fromHex(v.t_identity_seed_reader_hex);
  const c = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
  const t = identityFromSecrets(tStream.slice(0, 32), tStream.slice(32, 64));
  const entries = w.entries.map((e: any) => ({ epoch: e.epoch, key: fromHex(e.key_hex) }));
  const { invitation, token } = createInvitation({
    identity: t,
    groupId: fromHex(v.group_id_hex),
    keyEntries: entries,
    epoch: w.epoch,
    nowMs: 1_000_000,
    ttlMs: 300_000,
    random: () => fromHex(v.join_token_hex),
  });
  const uri = parsePairingURI(invitation.uri(token, { webPort: 8080 }));
  const server = new PairingServer({
    identity: t,
    invitation,
    peerEd25519Public: c.ed25519Public,
    nowMs: () => 1_000_001,
    random: (n) => {
      if (n === 32) return fromHex(v.nonce_s_hex);
      return new Uint8Array(n);
    },
  });
  return { v, w, c, t, uri, server };
}

describe('performPairingOverTransport', () => {
  it('drives the pairing flow and honors the SAS callback', async () => {
    const { v, w, c, t, uri, server } = makeFixture();
    const transport = new FakeTransport(server);
    let seenSAS = '';
    let seenInviter = '';
    const result = await performPairingOverTransport(transport, uri, c, {
      nowMs: 1_000_001,
      timeoutMs: 1000,
      random: () => fromHex(v.nonce_c_hex),
      confirmSAS: (sas, peer) => {
        seenSAS = sas;
        seenInviter = hex(peer.deviceId);
        return true;
      },
    });
    expect(seenSAS).toBe(v.sas);
    expect(seenInviter).toBe(hex(t.deviceId));
    expect(hex(result.transcript)).toBe(v.transcript_hex);
    expect(hex(result.peerDeviceId)).toBe(hex(t.deviceId));
    expect(result.keyEpoch).toBe(w.epoch);
    expect(transport.result?.transcript).toEqual(result.transcript);
  });

  it("lets the inviter decide expiry when this device's clock is far ahead", async () => {
    const { v, c, uri, server } = makeFixture();
    const transport = new FakeTransport(server);
    // No local nowMs is supplied, so this device's real Date.now() (decades
    // past the fixture invitation's expiry) cannot reject a code that the
    // inviter's own clock still considers valid.
    const result = await performPairingOverTransport(transport, uri, c, {
      timeoutMs: 1000,
      random: () => fromHex(v.nonce_c_hex),
      confirmSAS: () => true,
    });
    expect(hex(result.transcript)).toBe(v.transcript_hex);
  });

  it('does not confirm a pairing whose invitation expired while the SAS dialog was open', async () => {
    const { v, c, uri, server } = makeFixture();
    const transport = new FakeTransport(server);
    let now = 1_000_002;
    await expect(
      performPairingOverTransport(transport, uri, c, {
        nowMs: () => now,
        timeoutMs: 1000,
        random: () => fromHex(v.nonce_c_hex),
        confirmSAS: () => {
          now = 1_300_001;
          return true;
        },
      }),
    ).rejects.toThrow('invitation expired');
    expect(transport.sent.some((item) => item.type === MessageTypes.PairConfirm)).toBe(false);
    expect(transport.sent.some((item) => item.type === MessageTypes.PairReject)).toBe(true);
  });

  it('tells the inviter when the SAS dialog is declined', async () => {
    const { c, uri, server } = makeFixture();
    const transport = new FakeTransport(server);
    await expect(
      performPairingOverTransport(transport, uri, c, {
        nowMs: 1_000_001,
        timeoutMs: 1000,
        random: () => fromHex('11'.repeat(32)),
        confirmSAS: () => false,
      }),
    ).rejects.toThrow('aborted by SAS confirmation');
    const sent = transport.sent.find((item) => item.type === MessageTypes.PairReject);
    expect(sent).toBeDefined();
    const reject = decodePairReject(encodeCbor(sent!.msg));
    expect(reject.candidateDeviceId).toEqual(c.deviceId);
    expect(reject.inviterDeviceId).toEqual(uri.inviterDeviceId);
    expect(reject.reason).toBe(PairRejectReason.Canceled);
  });

  it('fails immediately when the inviter says the invitation is already used', async () => {
    const { c, t, uri, server } = makeFixture();
    const transport = new FakeTransport(server);
    transport.queue.push(
      control(
        MessageTypes.PairReject,
        encodePairReject({
          candidateDeviceId: c.deviceId,
          inviterDeviceId: t.deviceId,
          reason: PairRejectReason.InvitationUsed,
        }),
      ),
    );
    await expect(
      performPairingOverTransport(transport, uri, c, {
        nowMs: 1_000_001,
        timeoutMs: 60_000,
        random: () => fromHex('22'.repeat(32)),
        confirmSAS: () => true,
      }),
    ).rejects.toThrow('invitation already used');
  });
});
