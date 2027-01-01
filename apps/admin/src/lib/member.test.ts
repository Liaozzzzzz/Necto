import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodePairWrap,
  encodePairWrap,
  generateIdentity,
  openPairWrap,
  sealPairWrap,
  type KeyEntry,
  type PairingJoinResult,
} from '@necto/core-ts';
import {
  clearMemberState,
  isStoredMemberState,
  loadMemberState,
  memberStateFromPairing,
  normalizeMemberState,
  saveMemberState,
  unlockStoredMemberKeys,
  type StoredMemberState,
} from '@/lib/member';

function joinResult(): { identity: ReturnType<typeof generateIdentity>; join: PairingJoinResult } {
  const identity = generateIdentity();
  const inviter = generateIdentity();
  const groupId = new Uint8Array(16).fill(4);
  const entries: KeyEntry[] = [{ epoch: 1, key: new Uint8Array(32).fill(5) }];
  const wrap = sealPairWrap({
    groupId,
    cDeviceId: identity.deviceId,
    tDeviceId: inviter.deviceId,
    cXPub: identity.x25519Public,
    tXPriv: inviter.x25519Private,
    epoch: 1,
    entries,
    issuedAtMs: 1_766_000_000_000,
    nonce: new Uint8Array(24),
  });
  const wrapC = encodePairWrap(wrap);
  const join = {
    uri: {} as PairingJoinResult['uri'],
    inviterDeviceId: inviter.deviceId,
    groupId,
    keyEpoch: 1,
    keys: entries,
    wrapC,
    peerX25519Public: inviter.x25519Public,
    issuedAtMs: 1_766_000_000_000,
    transcript: new Uint8Array(32),
    sas: '000000',
    hub: {
      url: 'wss://nas.example/ws/v1',
      deviceId: new Uint8Array(16).fill(2),
      ed25519Public: new Uint8Array(32).fill(3),
      capabilities: 15,
      sessionId: new Uint8Array(16),
      keyEpoch: 2,
    },
  } as PairingJoinResult;
  return { identity, join };
}

function stateNow(): { state: StoredMemberState; entries: KeyEntry[] } {
  const { identity, join } = joinResult();
  return { state: memberStateFromPairing(identity, join, 7), entries: join.keys };
}

afterEach(async () => {
  await clearMemberState();
});

describe('admin browser member state', () => {
  it('persists identity + encrypted wrap_C and decrypts keys after reload', async () => {
    expect(await loadMemberState()).toBeNull();
    const { state, entries } = stateNow();
    await saveMemberState(state);
    const loaded = await loadMemberState();
    expect(loaded).not.toBeNull();
    expect(loaded!.identity.deviceId).toEqual(state.identity.deviceId);
    expect(loaded!.identity.ed25519Seed).toEqual(state.identity.ed25519Seed);
    expect(loaded!.identity.x25519Private).toEqual(state.identity.x25519Private);
    expect(loaded!.keyWrap.wrapC).toEqual(state.keyWrap.wrapC);
    expect(loaded!.hub.url).toBe(state.hub.url);
    expect(loaded!.nextSeq).toBe(7);
    // The stored object has no plaintext keys field; keys come from wrapping.
    expect('keys' in (loaded as unknown as Record<string, unknown>)).toBe(false);
    const unlocked = unlockStoredMemberKeys(loaded!);
    expect(unlocked).toEqual(entries);
  });

  it('rejects malformed state, clears on request, and matches openPairWrap result', async () => {
    expect(isStoredMemberState({ version: 1 })).toBe(false);
    const { state } = stateNow();
    const wrap = decodePairWrap(state.keyWrap.wrapC);
    expect(
      openPairWrap(
        wrap,
        state.hub.groupId,
        state.identity.deviceId,
        state.keyWrap.peerDeviceId,
        state.identity.x25519Private,
        state.keyWrap.peerX25519Public,
      ),
    ).toEqual(unlockStoredMemberKeys(state));
    await saveMemberState(state);
    await clearMemberState();
    expect(await loadMemberState()).toBeNull();
    expect(normalizeMemberState({ ...state, nextSeq: -1 })).toBeNull();
  });
});
