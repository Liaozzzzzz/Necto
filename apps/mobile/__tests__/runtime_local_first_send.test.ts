import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64, generateIdentity, type DeviceIdentity, type DeviceSessionState } from '@necto/core-ts';
import { MobileRuntime } from '@/services/runtime';
import { toHex } from '@/services/serialization';

function peerRecord(identity: DeviceIdentity) {
  return {
    deviceId: identity.deviceId,
    name: 'Peer',
    online: true,
    platform: 1,
    capabilities: 0x1f,
    idPub: identity.ed25519Public,
    xPub: identity.x25519Public,
  };
}

test('local-first composer send returns after local queueing without network waits', async () => {
  await AsyncStorage.clear();
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    groups: any[];
    primaryGroupId: string;
    pendingLocalText: any[];
    sendClipToPeer(...args: any[]): Promise<unknown>;
    flushPendingLocalText(): Promise<void>;
  };
  const identity = generateIdentity();
  const peerA = generateIdentity();
  const peerB = generateIdentity();
  const groupA = encodeBase64(new Uint8Array(16).fill(1));
  const groupB = encodeBase64(new Uint8Array(16).fill(2));
  const group = (groupId: string, peer: DeviceIdentity, kind: 'local' | 'shared'): any => ({
    id: groupId,
    kind,
    binding: {
      url: kind === 'local' ? 'ws://local-group.invalid:9/ws/v1' : 'wss://nas.example/ws/v1',
      deviceId: encodeBase64(peer.deviceId),
      ed25519Public: encodeBase64(peer.ed25519Public),
      groupId,
    },
    state: {
      nextSeq: 1,
      keys: [{ epoch: 1, key: new Uint8Array(32).fill(7) }],
      seenMessageIds: [],
      seenEventIds: [],
      peers: [peerRecord(peer)],
    } satisfies DeviceSessionState,
  });
  internal.identity = identity;
  internal.groups = [group(groupA, peerA, 'local'), group(groupB, peerB, 'shared')];
  internal.primaryGroupId = groupA;

  const flush = jest.spyOn(internal, 'flushPendingLocalText').mockResolvedValue(undefined);
  const sendToPeer = jest
    .spyOn(internal, 'sendClipToPeer')
    .mockRejectedValue(new Error('network should not run synchronously'));

  await expect(runtime.sendText('local-first message')).resolves.toBe('queued');

  const entry = runtime.getSnapshot().history.find((item) => item.text === 'local-first message') as any;
  expect(entry).toBeDefined();
  expect(entry.direction).toBe('out');
  expect(entry.deliveryState).toBe('pending');
  expect(entry.groupIds.sort()).toEqual([toHex(new Uint8Array(16).fill(1)), toHex(new Uint8Array(16).fill(2))].sort());
  expect(Object.keys(entry.deliveryPeers).sort()).toEqual([toHex(peerA.deviceId), toHex(peerB.deviceId)].sort());
  expect(entry.deliveryPeers[toHex(peerA.deviceId)].copies[toHex(new Uint8Array(16).fill(1))].state).toBe('pending');
  expect(entry.deliveryPeers[toHex(peerB.deviceId)].copies[toHex(new Uint8Array(16).fill(2))].state).toBe('pending');
  expect(internal.pendingLocalText).toHaveLength(2);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(sendToPeer).not.toHaveBeenCalled();

  flush.mockRestore();
  sendToPeer.mockRestore();
});
