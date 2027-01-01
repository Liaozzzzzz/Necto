import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  confirmTranscript,
  decodePairConfirm,
  decodePairHello,
  encodePairConfirm,
  encodePairHello,
  joinTokenHash,
  pairingSAS,
  pairingTranscript,
  verifyPairConfirm,
  type PairHello,
} from '../src/pairing';
import { identityFromSecrets } from '../src/identity';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('pairing transcript and messages', () => {
  const v = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/pairing-01.json', import.meta.url)), 'utf8'),
  );
  it('matches pairing-01 hello, transcript, SAS and confirmations', () => {
    const cStream = fromHex(v.c_identity_seed_reader_hex);
    const tStream = fromHex(v.t_identity_seed_reader_hex);
    const c = identityFromSecrets(cStream.slice(0, 32), cStream.slice(32, 64));
    const t = identityFromSecrets(tStream.slice(0, 32), tStream.slice(32, 64));
    const hello: PairHello = {
      joinToken: fromHex(v.join_token_hex),
      deviceId: c.deviceId,
      idPub: c.ed25519Public,
      xPub: c.x25519Public,
      nonce: fromHex(v.nonce_c_hex),
    };
    expect(hex(encodePairHello(hello))).toBe(v.pair_hello_hex);
    expect(decodePairHello(fromHex(v.pair_hello_hex)).deviceId).toEqual(c.deviceId);
    expect(hex(joinTokenHash(hello.joinToken))).toBe(v.join_token_hash_hex);
    const transcript = pairingTranscript({
      groupId: fromHex(v.group_id_hex),
      cDeviceId: c.deviceId,
      cIdPub: c.ed25519Public,
      cXPub: c.x25519Public,
      tDeviceId: t.deviceId,
      tIdPub: t.ed25519Public,
      tXPub: t.x25519Public,
      nonceC: fromHex(v.nonce_c_hex),
      nonceS: fromHex(v.nonce_s_hex),
      joinTokenHash: joinTokenHash(hello.joinToken),
    });
    expect(hex(transcript)).toBe(v.transcript_hex);
    expect(pairingSAS(transcript)).toBe(v.sas);
    const ct = confirmTranscript(t, transcript),
      cc = confirmTranscript(c, transcript);
    expect(hex(ct)).toBe(v.confirm_t_hex);
    expect(hex(cc)).toBe(v.confirm_c_hex);
    expect(verifyPairConfirm(c.ed25519Public, transcript, cc)).toBe(true);
    const confirm = encodePairConfirm({ confirm: cc, ack: true });
    expect(hex(confirm)).toBe(v.pair_confirm_hex);
    expect(decodePairConfirm(confirm).confirm).toEqual(cc);
  });
});
