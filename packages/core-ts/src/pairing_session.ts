import { asMap, decodeCbor, encodeCbor, getText, getUint } from './cbor';
import { WssClient, type WssClientConfig } from './wss_client';
import { QuicClient, type QuicBridgePort } from './quic_client';
import { MessageTypes, SealedKind, bytesEqual, decodeControl, type SealedMessage } from './message';
import { PairingClient, PairingInviterMismatchError, type PairingResult } from './pairing_state';
import { PairingError, PairRejectReason, decodePairReject, encodePairReject, pairingSAS } from './pairing';
import { parsePairingURI, pairingURIExpired, webPortOrDefault, type PairingURI } from './pairing_uri';
import type { DeviceIdentity, RandomBytes } from './identity';

const PAIRING_PEER_CLOSE_WAIT_MS = 3_000;

/** Subset of WssClient needed by the pairing client flow (also usable in tests). */
export interface PairingTransport {
  readonly needsPairing: boolean;
  sendControl(type: number, msg: Map<number, any>): void;
  receiveMessage(): Promise<SealedMessage>;
  close(): void;
}

/** Display metadata about the inviter known when the SAS dialog opens. */
export interface PairingPeerInfo {
  deviceId: Uint8Array;
  name?: string;
  platform?: number;
}

export interface JoinPairingOptions {
  /**
   * Optional clock used by tests or callers that want a local early-expiry
   * check. Normal clients leave this unset and let the inviter decide: phone
   * and computer clocks can differ by more than an invitation's remaining
   * lifetime, and the inviter is the authority for a one-time code's expiry.
   */
  nowMs?: number | (() => number);
  timeoutMs?: number;
  confirmSAS?: (sas: string, peer: PairingPeerInfo) => boolean | Promise<boolean>;
  capabilities?: number | bigint;
  random?: RandomBytes;
  handshakeTimeoutMs?: number;
  hubUrl?: string;
  /** Optional display metadata this new device sends to its inviter. */
  deviceName?: string;
  platform?: number;
}

export interface PairingHubInfo {
  url: string;
  deviceId: Uint8Array;
  ed25519Public: Uint8Array;
  capabilities: number | bigint;
  sessionId: Uint8Array;
  keyEpoch: number;
}

export interface PairingJoinResult {
  uri: PairingURI;
  inviterDeviceId: Uint8Array;
  /** Ed25519 identity key of the inviter (needed to pin a LAN direct peer). */
  inviterEd25519Public: Uint8Array;
  /** Display metadata supplied by the inviter in PairAccept, when present. */
  inviterName?: string;
  inviterPlatform?: number;
  /** Capabilities advertised by the inviter in the authenticated LAN handshake. */
  inviterCapabilities?: number | bigint;
  groupId: Uint8Array;
  keyEpoch: number;
  keys: { epoch: number; key: Uint8Array }[];
  /** wrap_C ciphertext and inviter X25519 public key for persisting unlock state. */
  wrapC: Uint8Array;
  peerX25519Public: Uint8Array;
  issuedAtMs: number;
  transcript: Uint8Array;
  sas: string;
  hub: PairingHubInfo;
}

function controlBody(msg: Map<number, any>): Uint8Array {
  return encodeCbor(msg);
}

function joinNow(options: JoinPairingOptions): number {
  return typeof options.nowMs === 'function' ? options.nowMs() : (options.nowMs ?? Date.now());
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PairingError(message)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Drive PairHello -> PairAccept -> PairConfirm on an already-connected,
 * needs_pairing WSS transport. The SAS callback runs after confirm_T and
 * before confirm_C, matching Go service.Join.
 */
export async function performPairingOverTransport(
  transport: PairingTransport,
  uri: PairingURI,
  identity: DeviceIdentity,
  options: JoinPairingOptions = {},
): Promise<PairingResult> {
  const initialNow = joinNow(options);
  if (options.nowMs !== undefined && pairingURIExpired(uri, initialNow)) {
    throw new PairingError('pairing: invitation expired');
  }
  // If this clock sees a future invitation deadline, keep it as a local
  // guard for a user who leaves the SAS dialog open past that deadline. A
  // clock far ahead of the inviter sees a past deadline at the start; it is
  // deliberately left to the inviter's authority in that case.
  const localDeadline = uri.expiresAtMs > initialNow ? uri.expiresAtMs : null;
  if (!transport.needsPairing) throw new PairingError('pairing: hub did not mark this device needs_pairing');
  const pclient = new PairingClient({
    identity,
    groupId: uri.groupId,
    inviterDeviceId: uri.inviterDeviceId,
    joinToken: uri.token,
    name: options.deviceName,
    platform: options.platform,
    random: options.random,
  });
  const helloBody = pclient.hello();
  transport.sendControl(MessageTypes.PairHello, asMap(decodeCbor(helloBody)));
  const timeout = options.timeoutMs ?? 30_000;
  for (;;) {
    const message = await withTimeout(transport.receiveMessage(), timeout, 'pairing: timed out waiting for PairAccept');
    if (message.kind !== SealedKind.Control) continue;
    const c = decodeControl(message.payload);
    if (c.type === MessageTypes.Error) {
      const code = typeof c.msg.get(1) === 'number' ? getUint(c.msg, 1) : 0;
      let reason = '';
      try {
        reason = getText(c.msg, 2);
      } catch {
        /* optional */
      }
      throw new PairingError(`pairing: hub rejected pairing (0x${code.toString(16)}): ${reason}`);
    }
    if (c.type === MessageTypes.PairReject) {
      let reject;
      try {
        reject = decodePairReject(encodeCbor(c.msg));
      } catch {
        continue;
      }
      if (
        !bytesEqual(reject.candidateDeviceId, identity.deviceId) ||
        !bytesEqual(reject.inviterDeviceId, uri.inviterDeviceId)
      )
        continue;
      if (reject.reason === PairRejectReason.InvitationExpired) {
        throw new PairingError('pairing: invitation expired');
      }
      if (reject.reason === PairRejectReason.InvitationUsed) {
        throw new PairingError('pairing: invitation already used');
      }
      throw new PairingError('pairing: invitation canceled');
    }
    if (c.type !== MessageTypes.PairAccept) continue;
    let accepted;
    try {
      accepted = pclient.handleAccept(controlBody(c.msg));
    } catch (err) {
      if (err instanceof PairingInviterMismatchError) continue;
      throw err;
    }
    const sas = pairingSAS(accepted.result.transcript);
    if (options.confirmSAS) {
      let ok = false;
      try {
        ok = await options.confirmSAS(sas, {
          deviceId: accepted.result.peerDeviceId.slice(),
          name: accepted.result.peerName,
          platform: accepted.result.peerPlatform,
        });
      } catch (err) {
        sendPairCancel(transport, uri, identity);
        throw err;
      }
      if (!ok) {
        sendPairCancel(transport, uri, identity);
        throw new PairingError('pairing: aborted by SAS confirmation');
      }
    }
    if (localDeadline !== null && joinNow(options) >= localDeadline) {
      sendPairCancel(transport, uri, identity);
      throw new PairingError('pairing: invitation expired');
    }
    transport.sendControl(MessageTypes.PairConfirm, asMap(decodeCbor(accepted.confirm)));
    return accepted.result;
  }
}

/** Tell the inviter that the candidate abandoned this one-time pairing. */
function sendPairCancel(transport: PairingTransport, uri: PairingURI, identity: DeviceIdentity): void {
  try {
    const body = encodePairReject({
      candidateDeviceId: identity.deviceId,
      inviterDeviceId: uri.inviterDeviceId,
      reason: PairRejectReason.Canceled,
    });
    transport.sendControl(MessageTypes.PairReject, asMap(decodeCbor(body)));
  } catch {
    // The transport may already be gone; the local cancellation still wins.
  }
}

/**
 * Open an unpaired WSS connection for a necto://pair URI, complete Pair* and
 * return the established keys plus the hub identity the caller should persist.
 * The connection is closed at the end; callers reconnect as a normal member.
 */
export async function joinPairingViaWss(
  uriText: string,
  identity: DeviceIdentity,
  options: JoinPairingOptions = {},
): Promise<PairingJoinResult> {
  const uri = parsePairingURI(uriText);
  if (options.nowMs !== undefined && pairingURIExpired(uri, joinNow(options))) {
    throw new PairingError('pairing: invitation expired');
  }
  const hubUrl =
    options.hubUrl ??
    uri.hubUrl ??
    (uri.host !== undefined ? `ws://${uri.host}/ws/v1` : `ws://127.0.0.1:${webPortOrDefault(uri)}/ws/v1`);
  const config: WssClientConfig = {
    identity,
    peerLookup: () => undefined,
    allowUnpaired: true,
    capabilities: options.capabilities ?? 0,
    random: options.random,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
  };
  const client = await WssClient.connect(hubUrl, config);
  try {
    if (!client.needsPairing) throw new PairingError('pairing: hub did not mark this device needs_pairing');
    const hub: PairingHubInfo = {
      url: hubUrl,
      deviceId: client.result.peerDeviceId.slice(),
      ed25519Public: client.result.peerEd25519Public.slice(),
      capabilities: client.result.capabilities,
      sessionId: client.result.sessionId.slice(),
      keyEpoch: client.result.keyEpoch,
    };
    const result = await performPairingOverTransport(client, uri, identity, options);
    await waitForHubAdmission(hub, identity, options);
    return {
      uri,
      inviterDeviceId: result.peerDeviceId.slice(),
      inviterEd25519Public: result.peerEd25519Public.slice(),
      inviterName: result.peerName,
      inviterPlatform: result.peerPlatform,
      groupId: result.groupId.slice(),
      keyEpoch: result.keyEpoch,
      keys: result.keys,
      wrapC: result.wrapC.slice(),
      peerX25519Public: result.peerX25519Public.slice(),
      issuedAtMs: result.issuedAtMs,
      transcript: result.transcript.slice(),
      sas: pairingSAS(result.transcript),
      hub,
    };
  } finally {
    client.close();
  }
}

export interface JoinPairingLanOptions extends JoinPairingOptions {
  /** The platform QUIC bridge used for the direct inviter connection. */
  bridge: QuicBridgePort;
  /** Inviter QUIC address discovered over mDNS (host:port or quic://...). */
  endpoint: string;
}

/**
 * Pair with an already-trusted inviter on the same LAN. Pairing controls use
 * the same one-time invitation and SAS transcript as the hub path, carried by
 * a direct QUIC session instead of the NAS. The NAS may stay unreachable; the
 * invitation's hub coordinates are saved for a later member admission.
 */
export async function joinPairingViaLan(
  uriText: string,
  identity: DeviceIdentity,
  options: JoinPairingLanOptions,
): Promise<PairingJoinResult> {
  const uri = parsePairingURI(uriText);
  if (options.nowMs !== undefined && pairingURIExpired(uri, joinNow(options))) {
    throw new PairingError('pairing: invitation expired');
  }
  const hasHub = Boolean(uri.hubUrl && uri.hubDeviceId && uri.hubEd25519Public);
  if (!hasHub && (uri.hubUrl || uri.hubDeviceId || uri.hubEd25519Public)) {
    throw new PairingError('pairing: invitation has incomplete hub identity');
  }
  const client = await QuicClient.connect(options.bridge, options.endpoint, {
    identity,
    capabilities: options.capabilities ?? 0,
    peerLookup: () => undefined,
    allowUnpaired: true,
    expectedServerId: uri.inviterDeviceId.slice(),
    random: options.random,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    dialTimeoutMs: options.handshakeTimeoutMs,
  });
  try {
    if (!client.result.needsPairing) {
      throw new PairingError('pairing: the LAN inviter did not accept a new device');
    }
    const transport: PairingTransport = {
      needsPairing: client.result.needsPairing,
      sendControl: (type, msg) => client.sendControl(type, msg),
      receiveMessage: () => client.receiveMessage(),
      close: () => client.close(),
    };
    const result = await performPairingOverTransport(transport, uri, identity, options);
    // PairConfirm has no protocol-level ack. The inviter closes this QUIC
    // connection after it has processed the confirmation and persisted the
    // new peer. Wait briefly for that close before tearing the transport
    // down; otherwise closing immediately can discard the final confirm and
    // make the inviter report a failed pairing while this side succeeded.
    // This mirrors Go's service.JoinLAN waitForPairingPeerClose.
    await waitForPairingPeerClose(client, PAIRING_PEER_CLOSE_WAIT_MS);
    const hub: PairingHubInfo = {
      url: hasHub ? uri.hubUrl! : 'ws://local-group.invalid:9/ws/v1',
      deviceId: hasHub ? uri.hubDeviceId!.slice() : new Uint8Array(16),
      ed25519Public: hasHub ? uri.hubEd25519Public!.slice() : new Uint8Array(32),
      capabilities: client.result.capabilities,
      sessionId: client.result.sessionId.slice(),
      keyEpoch: result.keyEpoch,
    };
    return {
      uri,
      inviterDeviceId: result.peerDeviceId.slice(),
      inviterEd25519Public: result.peerEd25519Public.slice(),
      inviterName: result.peerName,
      inviterPlatform: result.peerPlatform,
      groupId: result.groupId.slice(),
      inviterCapabilities: client.result.capabilities,
      keyEpoch: result.keyEpoch,
      keys: result.keys,
      wrapC: result.wrapC.slice(),
      peerX25519Public: result.peerX25519Public.slice(),
      issuedAtMs: result.issuedAtMs,
      transcript: result.transcript.slice(),
      sas: pairingSAS(result.transcript),
      hub,
    };
  } finally {
    client.close();
  }
}

/**
 * Give a pairing peer a chance to receive its final control frame before this
 * QUIC connection is torn down. It returns true when the peer closed the
 * connection within the timeout. The timeout keeps a dead or non-closing peer
 * from blocking a local pairing forever.
 */
export async function waitForPairingPeerClose(client: QuicClient, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let peerClosed = false;
  try {
    await Promise.race([
      (async () => {
        for (;;) {
          try {
            await client.receiveMessage();
          } catch {
            peerClosed = true;
            return;
          }
        }
      })(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return peerClosed;
}

/**
 * MemberAdmit reaches the hub after PairConfirm, so the first member reconnect
 * can race it. Wait (best effort) until an authenticated handshake succeeds;
 * this matters especially when a just-revoked device pairs again and would
 * otherwise observe ERR_REVOKED on its first reconnect.
 */
async function waitForHubAdmission(
  hub: PairingHubInfo,
  identity: DeviceIdentity,
  options: JoinPairingOptions,
): Promise<void> {
  const deadline = Date.now() + Math.min(options.timeoutMs ?? 5000, 5000);
  for (;;) {
    try {
      const client = await WssClient.connect(hub.url, {
        identity,
        capabilities: options.capabilities ?? 0,
        peerLookup: (deviceId) => (bytesEqual(deviceId, hub.deviceId) ? hub.ed25519Public : undefined),
        expectedServerId: hub.deviceId,
        allowUnpaired: false,
        random: options.random,
        handshakeTimeoutMs: 1000,
      });
      const needsPairing = client.needsPairing;
      client.close();
      if (!needsPairing) return;
    } catch {
      // The hub member row may still be revoked or absent; keep polling briefly.
    }
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
