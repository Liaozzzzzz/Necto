import {
  SealedKind,
  createInvitation,
  encodeBase64,
  encodeControl,
  generateIdentity,
  performPairingOverTransport,
  type DeviceIdentity,
  type DeviceSessionState,
  type PairingTransport,
  type SealedMessage,
} from '@necto/core-ts';
import {MobileRuntime} from '../src/runtime';
import {serializeSyncState, type StoredBinding} from '../src/serialization';

class Mailbox<T> {
  private items: T[] = [];
  private waiting: ((value: T) => void)[] = [];
  push(value: T): void {
    const next = this.waiting.shift();
    if (next) next(value);
    else this.items.push(value);
  }
  take(): Promise<T> {
    const value = this.items.shift();
    if (value !== undefined) return Promise.resolve(value);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

function control(type: number, msg: Map<number, any>): SealedMessage {
  return {kind: SealedKind.Control, payload: encodeControl({type, msg})};
}

describe('phone as LAN pairing inviter', () => {
  it('confirms a new computer, stores it as a peer, and queues its hub admit', async () => {
    const inviter = generateIdentity();
    const candidate = generateIdentity();
    const hub = generateIdentity();
    const knotId = new Uint8Array(16).fill(0x37);
    const keys = [{epoch: 1, key: new Uint8Array(32).fill(0x44)}];
    const {invitation, token} = createInvitation({
      identity: inviter, knotId, keyEntries: keys, epoch: 1,
      nowMs: Date.now() - 1000, ttlMs: 300_000,
    });
    const uri = invitation.uri(token, {
      hubUrl: 'ws://nas.local:8080/ws/v1', hubQuicUrl: 'quic://nas.local:4433',
      hubDeviceId: hub.deviceId, hubEd25519Public: hub.ed25519Public,
    });

    const runtime = new MobileRuntime();
    const binding: StoredBinding = {
      url: 'ws://nas.local:8080/ws/v1', quicUrl: 'quic://nas.local:4433',
      deviceId: encodeBase64(hub.deviceId), ed25519Public: encodeBase64(hub.ed25519Public),
      knotId: encodeBase64(knotId),
    };
    const state: DeviceSessionState = {
      nextSeq: 1, keys, seenMessageIds: [], seenEventIds: [], peers: [],
    };
    const internal = runtime as unknown as {
      identity: DeviceIdentity;
      binding: StoredBinding;
      state: DeviceSessionState;
      invitations: unknown[];
      pairingInviteExpiresAtMs: number | null;
      pendingAdmits: {deviceId: string}[];
      handlePairingTransport(transport: unknown): Promise<void>;
    };
    internal.identity = inviter;
    internal.binding = binding;
    internal.state = state;
    internal.invitations = [invitation];
    internal.pairingInviteExpiresAtMs = invitation.expiresAtMs;
    internal.pendingAdmits = [];

    const serverBox = new Mailbox<SealedMessage>();
    const clientBox = new Mailbox<SealedMessage>();
    const serverTransport = {
      result: {
        needsPairing: true, peerDeviceId: candidate.deviceId,
        peerEd25519Public: candidate.ed25519Public, capabilities: 0x1b,
      },
      sendControl: (type: number, msg: Map<number, any>) => clientBox.push(control(type, msg)),
      receiveMessage: () => serverBox.take(),
      close: () => undefined,
    };
    const clientTransport: PairingTransport = {
      needsPairing: true,
      sendControl: (type, msg) => serverBox.push(control(type, msg)),
      receiveMessage: () => clientBox.take(),
      close: () => undefined,
    };

    const handling = internal.handlePairingTransport(serverTransport);
    let seenSas = '';
    const joined = await performPairingOverTransport(clientTransport, {
      knotId, inviterDeviceId: inviter.deviceId, token, expiresAtMs: invitation.expiresAtMs,
      hubUrl: 'ws://nas.local:8080/ws/v1', hubDeviceId: hub.deviceId, hubEd25519Public: hub.ed25519Public,
    }, candidate, {
      nowMs: Date.now(), timeoutMs: 2000, deviceName: 'Test PC', platform: 0,
      confirmSAS: async (sas) => {
        seenSas = sas;
        await Promise.resolve();
        return runtime.getSnapshot().pairingSas === sas;
      },
    });
    await handling;

    expect(seenSas).toMatch(/^\d{6}$/);
    expect(runtime.getSnapshot().pairingSas).toBeNull();
    expect(runtime.getSnapshot().pairingCandidateId).toBeNull();
    expect(runtime.getSnapshot().pairingInviteExpiresAtMs).toBeNull();
    expect(runtime.getSnapshot().pairingOutcome?.tone).toBe('success');
    expect(runtime.getSnapshot().pairingOutcome?.message).toContain('新设备已加入并完成配对');
    expect(internal.invitations).toHaveLength(0);
    const peer = runtime.getSnapshot().devices.find((item) =>
      item.deviceId.length === candidate.deviceId.length &&
      item.deviceId.every((value, index) => value === candidate.deviceId[index]));
    expect(peer).toBeDefined();
    expect(peer?.name).toBe('Test PC');
    expect(peer?.platform).toBe(0);
    expect(peer?.idPub).toEqual(candidate.ed25519Public);
    expect(peer?.xPub).toEqual(candidate.x25519Public);
    expect(joined.peerName).toBe('Android');
    expect(internal.pendingAdmits).toHaveLength(1);
    expect(internal.pendingAdmits[0].deviceId).toBe(
      [...candidate.deviceId].map((byte) => byte.toString(16).padStart(2, '0')).join(''));
    expect(internal.state.peers).toHaveLength(1);
    // The peer is immediately usable for direct sends while the server is gone.
    expect(runtime.getSnapshot().devices).toMatchObject([{online: true}]);
    // Persisting the derived state is what survives an app restart.
    expect(JSON.parse(serializeSyncState(internal.state)).peers).toHaveLength(1);
    // A hub DevList that arrives before MemberAdmit is processed must not
    // drop the freshly paired peer (otherwise the LAN handshake would close
    // with UnknownPeer). The queued admit keeps the entry alive.
    const merged = runtime as unknown as {
      state: DeviceSessionState;
      applySessionState(state: DeviceSessionState, replacePeers: boolean): void;
    };
    merged.applySessionState({...merged.state, peers: []}, true);
    expect(merged.state.peers.some((item) =>
      item.deviceId.every((value, index) => value === candidate.deviceId[index]))).toBe(true);
  });

  it('closes the invitation and reports failure when the candidate rejects the SAS', async () => {
    const inviter = generateIdentity();
    const candidate = generateIdentity();
    const hub = generateIdentity();
    const knotId = new Uint8Array(16).fill(0x37);
    const keys = [{epoch: 1, key: new Uint8Array(32).fill(0x44)}];
    const {invitation, token} = createInvitation({
      identity: inviter, knotId, keyEntries: keys, epoch: 1,
      nowMs: Date.now() - 1000, ttlMs: 300_000,
    });

    const runtime = new MobileRuntime();
    const binding: StoredBinding = {
      url: 'ws://nas.local:8080/ws/v1', quicUrl: 'quic://nas.local:4433',
      deviceId: encodeBase64(hub.deviceId), ed25519Public: encodeBase64(hub.ed25519Public),
      knotId: encodeBase64(knotId),
    };
    const state: DeviceSessionState = {
      nextSeq: 1, keys, seenMessageIds: [], seenEventIds: [], peers: [],
    };
    const internal = runtime as unknown as {
      identity: DeviceIdentity;
      binding: StoredBinding;
      state: DeviceSessionState;
      invitations: unknown[];
      pairingInviteExpiresAtMs: number | null;
      pendingAdmits: {deviceId: string}[];
      handlePairingTransport(transport: unknown): Promise<void>;
    };
    internal.identity = inviter;
    internal.binding = binding;
    internal.state = state;
    internal.invitations = [invitation];
    internal.pairingInviteExpiresAtMs = invitation.expiresAtMs;
    internal.pendingAdmits = [];

    const serverBox = new Mailbox<SealedMessage>();
    const clientBox = new Mailbox<SealedMessage>();
    const serverTransport = {
      result: {
        needsPairing: true, peerDeviceId: candidate.deviceId,
        peerEd25519Public: candidate.ed25519Public, capabilities: 0x1b,
      },
      sendControl: (type: number, msg: Map<number, any>) => clientBox.push(control(type, msg)),
      receiveMessage: () => serverBox.take(),
      close: () => undefined,
    };
    const clientTransport: PairingTransport = {
      needsPairing: true,
      sendControl: (type, msg) => serverBox.push(control(type, msg)),
      receiveMessage: () => clientBox.take(),
      close: () => undefined,
    };

    const handling = internal.handlePairingTransport(serverTransport);
    await expect(performPairingOverTransport(clientTransport, {
      knotId, inviterDeviceId: inviter.deviceId, token, expiresAtMs: invitation.expiresAtMs,
      hubUrl: 'ws://nas.local:8080/ws/v1', hubDeviceId: hub.deviceId, hubEd25519Public: hub.ed25519Public,
    }, candidate, {
      nowMs: Date.now(), timeoutMs: 2000, deviceName: 'Test PC', platform: 0,
      confirmSAS: async () => false,
    })).rejects.toThrow('aborted by SAS confirmation');
    await handling;

    expect(runtime.getSnapshot().pairingSas).toBeNull();
    expect(runtime.getSnapshot().pairingCandidateId).toBeNull();
    expect(runtime.getSnapshot().pairingInviteExpiresAtMs).toBeNull();
    expect(runtime.getSnapshot().pairingOutcome?.tone).toBe('danger');
    expect(runtime.getSnapshot().pairingOutcome?.message).toContain('新设备未完成配对');
    expect(runtime.getSnapshot().devices).toHaveLength(0);
    expect(internal.invitations).toHaveLength(0);
  });

  it('ignores a PairHello when no invitation is live', async () => {
    const inviter = generateIdentity();
    const runtime = new MobileRuntime();
    const internal = runtime as unknown as {
      identity: DeviceIdentity;
      invitations: unknown[];
      handlePairingTransport(transport: unknown): Promise<void>;
    };
    internal.identity = inviter;
    internal.invitations = [];
    let closed = false;
    const serverTransport = {
      result: {needsPairing: true, peerDeviceId: new Uint8Array(16), peerEd25519Public: new Uint8Array(32)},
      sendControl: () => undefined,
      receiveMessage: () => Promise.resolve(control(0x0005, new Map())),
      close: () => { closed = true; },
    };
    await internal.handlePairingTransport(serverTransport);
    expect(closed).toBe(true);
    expect(runtime.getSnapshot().pairingSas).toBeNull();
  });
});
