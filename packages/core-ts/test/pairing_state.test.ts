import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createInvitation, PairingClient, PairingServer } from '../src/pairing_state';
import { identityFromSecrets } from '../src/identity';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function vec(name: string): any {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../../../tests/vectors/${name}`, import.meta.url)), 'utf8'));
}

describe('pairing state machines', () => {
  it('runs QR invite -> PairHello -> PairAccept -> PairConfirm with pairing-01', () => {
    const v = vec('pairing-01.json');
    const wrapV = vec('pairwrap-01.json');
    const cStream = fromHex(v.c_identity_seed_reader_hex),
      tStream = fromHex(v.t_identity_seed_reader_hex);
    const c = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
    const t = identityFromSecrets(tStream.slice(0, 32), tStream.slice(32, 64));
    const keyEntries = wrapV.entries.map((e: any) => ({ epoch: e.epoch, key: fromHex(e.key_hex) }));
    const { invitation, token } = createInvitation({
      identity: t,
      groupId: fromHex(v.group_id_hex),
      keyEntries,
      epoch: wrapV.epoch,
      nowMs: 1_000_000,
      ttlMs: 300_000,
      random: (n) => {
        expect(n).toBe(32);
        return fromHex(v.join_token_hex);
      },
    });
    expect(hex(token)).toBe(v.join_token_hex);
    const client = new PairingClient({
      identity: c,
      groupId: fromHex(v.group_id_hex),
      inviterDeviceId: t.deviceId,
      joinToken: fromHex(v.join_token_hex),
      random: () => fromHex(v.nonce_c_hex),
    });
    expect(hex(client.hello())).toBe(v.pair_hello_hex);
    let calls = 0;
    const server = new PairingServer({
      identity: t,
      invitation,
      peerEd25519Public: c.ed25519Public,
      nowMs: () => 1_000_001,
      random: (n) => {
        calls++;
        if (n === 32) return fromHex(v.nonce_s_hex);
        expect(n).toBe(24);
        return new Uint8Array(24);
      },
    });
    const acceptBody = server.handleHello(client.hello());
    expect(server.sas()).toBe(v.sas);
    const { confirm, result: clientResult } = client.handleAccept(acceptBody);
    expect(hex(confirm)).toBe(v.pair_confirm_hex);
    const serverResult = server.handleConfirm(confirm);
    expect(serverResult.keyEpoch).toBe(wrapV.epoch);
    expect(serverResult.keys.map((e) => hex(e.key))).toEqual(keyEntries.map((e: any) => hex(e.key)));
    expect(serverResult.transcript).toEqual(clientResult.transcript);
    expect(hex(clientResult.transcript)).toBe(v.transcript_hex);
    expect(calls).toBe(2);
  });

  it('only lets the claiming candidate reopen an invitation for a retry', () => {
    const c = identityFromSecrets(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
    const other = identityFromSecrets(new Uint8Array(32).fill(9), new Uint8Array(32).fill(10));
    const t = identityFromSecrets(new Uint8Array(32).fill(3), new Uint8Array(32).fill(4));
    const groupId = new Uint8Array(16).fill(5);
    const { invitation, token } = createInvitation({
      identity: t,
      groupId,
      keyEntries: [{ epoch: 1, key: new Uint8Array(32).fill(6) }],
      epoch: 1,
      nowMs: 1_000_000,
      ttlMs: 300_000,
      random: () => new Uint8Array(32).fill(7),
    });
    const first = new PairingClient({
      identity: c,
      groupId,
      inviterDeviceId: t.deviceId,
      joinToken: token,
      random: () => new Uint8Array(32).fill(8),
    });
    const firstServer = new PairingServer({
      identity: t,
      invitation,
      peerEd25519Public: c.ed25519Public,
      nowMs: () => 1_000_001,
    });
    firstServer.handleHello(first.hello());
    expect(invitation.reopenForRetry(other.deviceId, 1_000_002)).toBe(false);
    expect(invitation.reopenForRetry(c.deviceId, 1_000_002)).toBe(true);

    const retry = new PairingClient({
      identity: c,
      groupId,
      inviterDeviceId: t.deviceId,
      joinToken: token,
      random: () => new Uint8Array(32).fill(11),
    });
    const retryServer = new PairingServer({
      identity: t,
      invitation,
      peerEd25519Public: c.ed25519Public,
      nowMs: () => 1_000_002,
    });
    expect(retryServer.usesInvitation(invitation)).toBe(true);
    expect(() => retryServer.handleHello(retry.hello())).not.toThrow();
    expect(invitation.eligible(1_000_003)).toBe(false);
  });
});

describe('invitation URI state', () => {
  it('creates the pairing-uri-01 invitation and derives its QR URI', () => {
    const v = vec('pairing-uri-01.json');
    const stream = fromHex(v.inviter_identity_seed_reader_hex);
    const inviter = identityFromSecrets(stream.slice(0, 32), stream.slice(32, 64));
    const entries = v.key_entries.map((e: any) => ({ epoch: e.epoch, key: fromHex(e.key_hex) }));
    const { invitation, token } = createInvitation({
      identity: inviter,
      groupId: fromHex(v.group_id_hex),
      keyEntries: entries,
      epoch: v.current_epoch,
      ttlMs: v.ttl_ms,
      nowMs: v.now_ms,
      random: () => fromHex(v.invitation_rand_reader_hex),
    });
    expect(hex(token)).toBe(v.token_hex);
    expect(invitation.expiresAtMs).toBe(v.expires_at_ms);
    expect(
      invitation.uri(token, {
        host: v.uri_options.host,
        webPort: v.uri_options.web_port,
        quicPort: v.uri_options.quic_port,
        fingerprint: fromHex(v.uri_options.fingerprint_hex),
      }),
    ).toBe(v.uri);
    expect(invitation.eligible(v.now_ms)).toBe(true);
    expect(invitation.eligible(v.expires_at_ms)).toBe(false);
  });
});
