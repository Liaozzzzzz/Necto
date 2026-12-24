import {bindingFromJoinResult, deserializeIdentity, deserializeSyncState, parseHistory, parseBinding, serializeIdentity, serializeSyncState, storedToHub, toHex} from '@/services/serialization';
import {
  encodeBase64, generateIdentity, type DeviceSessionState, type PairingJoinResult,
} from '@necto/core-ts';

describe('mobile state serialization', () => {
  it('round-trips identity secrets and rebinds their derived public keys', () => {
    const identity = generateIdentity();
    const restored = deserializeIdentity(serializeIdentity(identity));
    expect(restored.deviceId).toEqual(identity.deviceId);
    expect(restored.ed25519Public).toEqual(identity.ed25519Public);
    expect(restored.x25519Public).toEqual(identity.x25519Public);
    expect(restored.x25519Private).toEqual(identity.x25519Private);
  });

  it('round-trips durable sync state including bigint capabilities', () => {
    const state: DeviceSessionState = {
      nextSeq: 7,
      keys: [{epoch: 3, key: new Uint8Array(32).fill(4)}],
      seenMessageIds: ['aa'], seenEventIds: ['bb'],
      peers: [{
        deviceId: new Uint8Array(16).fill(1), name: '书房电脑', online: true, platform: 1,
        capabilities: BigInt('18446744073709551615') as any,
        idPub: new Uint8Array(32).fill(2), xPub: new Uint8Array(32).fill(3),
      }],
      revokedPeerIds: ['ab'.repeat(16)],
    };
    const restored = deserializeSyncState(serializeSyncState(state))!;
    expect(restored.nextSeq).toBe(7);
    expect(restored.keys[0].key).toEqual(state.keys[0].key);
    expect(restored.peers[0].name).toBe('书房电脑');
    expect(restored.peers[0].capabilities).toBe(BigInt('18446744073709551615'));
    expect(restored.peers[0].idPub).toEqual(state.peers[0].idPub);
    expect(restored.revokedPeerIds).toEqual(state.revokedPeerIds);
  });

  it('round-trips origin seqs, key receipt times and the pending outbox; old data still loads', () => {
    const state: DeviceSessionState = {
      nextSeq: 9,
      keys: [{epoch: 2, key: new Uint8Array(32).fill(5), receivedAtMs: 1_700_000_000_000}],
      seenMessageIds: [], seenEventIds: [], peers: [],
      originSeqs: {ab: 12, cd: 3},
      outbox: [{
        msgId: 'ff'.repeat(16), payload: encodeBase64(new Uint8Array([1, 2, 3])),
        createdAtMs: 1_700_000_000_001, attempts: 2, kind: 'clip',
      }],
    };
    const restored = deserializeSyncState(serializeSyncState(state))!;
    expect(restored.keys[0].receivedAtMs).toBe(1_700_000_000_000);
    expect(restored.originSeqs).toEqual({ab: 12, cd: 3});
    expect(restored.outbox).toEqual(state.outbox);

    // Records written before these fields existed have neither.
    const legacy = deserializeSyncState(JSON.stringify({
      nextSeq: 1, keys: [{epoch: 1, key: encodeBase64(new Uint8Array(32).fill(1))}],
      seenMessageIds: [], seenEventIds: [], peers: [],
    }))!;
    expect(legacy.originSeqs).toBeUndefined();
    expect(legacy.outbox).toBeUndefined();
    expect(legacy.keys[0].receivedAtMs).toBeUndefined();
    // Malformed outbox rows are dropped rather than failing the whole load.
    const partial = deserializeSyncState(JSON.stringify({
      nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [],
      outbox: [{msgId: 'x'}, {msgId: 'y', payload: 'AA==', createdAtMs: 1, attempts: 0, kind: 'notify'}],
    }))!;
    expect(partial.outbox).toHaveLength(1);
    expect(partial.outbox?.[0].kind).toBe('notify');
  });

  it('parses bindings and malformed history defensively', () => {
    const binding = parseBinding(JSON.stringify({
      url: 'ws://nas:8080/ws/v1', quicUrl: 'quic://nas:4433',
      deviceId: 'AQID', ed25519Public: 'AQID', groupId: 'AQID',
    }))!;
    expect(binding.url).toBe('ws://nas:8080/ws/v1');
    expect(storedToHub(binding).deviceId.length).toBe(3);
    expect(parseBinding('{')).toBeNull();
    expect(parseHistory('[{"id":"1","direction":"in","kind":"text","atMs":1,"text":"a"},{"bad":1}]'))
      .toHaveLength(1);
    expect(toHex(Uint8Array.from([0, 15, 255]))).toBe('000fff');
  });

  it('stores the hub identity from pairing in the base64 form storedToHub decodes', () => {
    const deviceId = Uint8Array.from({length: 16}, (_, i) => i + 1);
    const ed25519Public = Uint8Array.from({length: 32}, (_, i) => i + 33);
    const groupId = Uint8Array.from({length: 16}, (_, i) => i + 100);
    const result = {
      hub: {url: 'ws://nas.local:8080/ws/v1', deviceId, ed25519Public},
      groupId,
    } as PairingJoinResult;

    const binding = bindingFromJoinResult(result, 'quic://nas.local:4433');
    const hub = storedToHub(binding);

    expect(binding.deviceId).toBe(encodeBase64(deviceId));
    expect(binding.deviceId).not.toBe(toHex(deviceId));
    expect(hub.deviceId).toEqual(deviceId);
    expect(hub.ed25519Public).toEqual(ed25519Public);
    expect(hub.groupId).toEqual(groupId);
  });
});
