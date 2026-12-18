import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asMap, decodeCbor, encodeCbor } from "../src/cbor";
import { identityFromSecrets } from "../src/identity";
import { MessageTypes, SealedKind, encodeControl, type SealedMessage } from "../src/message";
import { createInvitation, PairingServer, type PairingResult } from "../src/pairing_state";
import { parsePairingURI } from "../src/pairing_uri";
import { performPairingOverTransport, type PairingTransport } from "../src/pairing_session";

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string { return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""); }

function control(type: number, body: Uint8Array): SealedMessage {
  return { kind: SealedKind.Control, payload: encodeControl({ type, msg: asMap(decodeCbor(body)) }) };
}

class FakeTransport implements PairingTransport {
  needsPairing = true;
  queue: SealedMessage[] = [];
  result?: PairingResult;
  constructor(private readonly server: PairingServer) {}
  sendControl(type: number, msg: Map<number, any>): void {
    const body = encodeCbor(msg);
    if (type === MessageTypes.PairHello) {
      this.queue.push(control(MessageTypes.PairAccept, this.server.handleHello(body)));
    } else if (type === MessageTypes.PairConfirm) {
      this.result = this.server.handleConfirm(body);
    }
  }
  async receiveMessage(): Promise<SealedMessage> {
    const m = this.queue.shift();
    if (!m) throw new Error("no queued message");
    return m;
  }
  close(): void {}
}

describe("performPairingOverTransport", () => {
  it("drives the pairing flow and honors the SAS callback", async () => {
    const v = JSON.parse(readFileSync(fileURLToPath(new URL("../../../tests/vectors/pairing-01.json", import.meta.url)), "utf8"));
    const w = JSON.parse(readFileSync(fileURLToPath(new URL("../../../tests/vectors/pairwrap-01.json", import.meta.url)), "utf8"));
    const cStream = fromHex(v.c_identity_seed_reader_hex), tStream = fromHex(v.t_identity_seed_reader_hex);
    const c = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
    const t = identityFromSecrets(tStream.slice(0, 32), tStream.slice(32, 64));
    const entries = w.entries.map((e: any) => ({ epoch: e.epoch, key: fromHex(e.key_hex) }));
    const { invitation, token } = createInvitation({
      identity: t, knotId: fromHex(v.knot_id_hex), keyEntries: entries, epoch: w.epoch,
      nowMs: 1_000_000, ttlMs: 300_000, random: () => fromHex(v.join_token_hex),
    });
    const uri = parsePairingURI(invitation.uri(token, { webPort: 8080 }));
    const server = new PairingServer({
      identity: t, invitation, peerEd25519Public: c.ed25519Public, nowMs: () => 1_000_001,
      random: (n) => { if (n === 32) return fromHex(v.nonce_s_hex); return new Uint8Array(n); },
    });
    const transport = new FakeTransport(server);
    let seenSAS = "";
    const result = await performPairingOverTransport(transport, uri, c, {
      nowMs: 1_000_001, timeoutMs: 1000, random: () => fromHex(v.nonce_c_hex),
      confirmSAS: (sas) => { seenSAS = sas; return true; },
    });
    expect(seenSAS).toBe(v.sas);
    expect(hex(result.transcript)).toBe(v.transcript_hex);
    expect(hex(result.peerDeviceId)).toBe(hex(t.deviceId));
    expect(result.keyEpoch).toBe(w.epoch);
    expect(transport.result?.transcript).toEqual(result.transcript);
  });
});
