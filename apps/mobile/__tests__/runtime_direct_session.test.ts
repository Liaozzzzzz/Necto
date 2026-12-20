import {
  PeerClosedError,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
  type MemberTransport,
} from '@necto/core-ts';
import {MobileRuntime} from '../src/runtime';
import type {StoredBinding} from '../src/serialization';

function directTransport(
  peer: DeviceIdentity,
  failure: Error,
): MemberTransport & {close(): void} {
  return {
    result: {
      peerDeviceId: peer.deviceId,
      peerEd25519Public: peer.ed25519Public,
      capabilities: 0x1f,
    },
    sendControl: () => undefined,
    sendEnvelope: () => undefined,
    sendChunkFrame: () => undefined,
    sendDeliveredAck: () => undefined,
    receiveMessage: () => Promise.reject(failure),
    close: () => undefined,
    setChunkHandler: () => undefined,
  };
}

function runtimeWithDirectPeer(peer: DeviceIdentity): {
  runtime: MobileRuntime;
  attach: (transport: MemberTransport) => Promise<DeviceSession>;
} {
  const runtime = new MobileRuntime();
  const identity = generateIdentity();
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const binding: StoredBinding = {
    url: '',
    deviceId: encodeBase64(peer.deviceId),
    ed25519Public: encodeBase64(peer.ed25519Public),
    knotId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    attachDirectTransport(transport: MemberTransport): Promise<DeviceSession>;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = state;
  return {
    runtime,
    attach: transport => internal.attachDirectTransport(transport),
  };
}

test('a peer closing a direct session does not surface a connection error', async () => {
  const peer = generateIdentity();
  const {runtime, attach} = runtimeWithDirectPeer(peer);
  const session = await attach(
    directTransport(peer, new PeerClosedError('quic: peer closed the session')),
  );

  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBeNull();
  await session.stop();
});

test('an actual direct session failure still shows a readable error', async () => {
  const peer = generateIdentity();
  const {runtime, attach} = runtimeWithDirectPeer(peer);
  const session = await attach(
    directTransport(peer, new Error('quic: stream reset by transport')),
  );

  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runtime.getSnapshot().error).toBe('本地直连出错，请稍后重试。');
  await session.stop();
});
