import {
  decodeBase64,
  encodeBase64,
  identityFromSecrets,
  type DeviceIdentity,
  type DevicePeerRecord,
  type DeviceSessionState,
  type HubBindingInfo,
  type PairingJoinResult,
  type PendingOutboxEntry,
} from '@necto/core-ts';

export interface StoredBinding {
  url: string;
  quicUrl?: string;
  deviceId: string;
  ed25519Public: string;
  groupId: string;
}

export interface HistoryEntry {
  id: string;
  direction: 'in' | 'out' | 'local';
  kind: 'text' | 'file';
  /** Item identity shared by every group's copy of this content. */
  originId?: string;
  /** Full origin device id (32 hex) for item-level state messages. */
  originDevice?: string;
  /** Highest ItemState lamport seen or sent for this item. */
  lamport?: number;
  /** Stable content hash carried by every group copy of this item. */
  contentId?: string;
  /** Winning pin/unpin tuple, used for ItemState LWW comparisons. */
  pinLamport?: number;
  pinActor?: string;
  pinAction?: string;
  /** Reserved ItemState read bit (no UI in this release). */
  read?: boolean;
  /** Group ids (hex) through which this item has been delivered or received. */
  groupIds?: string[];
  /** Clipboard representation for kind="text" rows: text/html/rtf/png. */
  clipKind?: 'text' | 'html' | 'rtf' | 'png';
  /** Rich payload (base64) kept so a history row can be copied back later. */
  payloadBase64?: string;
  text?: string;
  name?: string;
  /** Shared-file MIME type; images from the file channel use this to present as images. */
  mime?: string;
  size?: number;
  path?: string;
  atMs: number;
  from?: string;
  pinned?: boolean;
  sensitive?: boolean;
  sensitiveRule?: string;
  degradedFrom?: number;
  /** Latest application-level delivery feedback for an outgoing item. */
  deliveryState?: DeliveryOutcome;
  deliveryReason?: string;
  deliveryUpdatedAtMs?: number;
  /** Terminal result shown on the receiving side for a clipboard or file item. */
  receiveState?: TransferReceiveState;
  receiveReason?: string;
  /** Durable sender-side progress for a shared-group server upload. */
  serverUpload?: ServerUploadState;
  /** Per-recipient delivery results, aggregated across that device's group copies. */
  deliveryPeers?: Record<string, DeliveryPeerEntry>;
  /** Map a per-peer event id (LAN fan-out) back to its recipient device id. */
  deliveryEventPeers?: Record<string, string>;
}

export type DeliveryOutcome =
  | 'pending'
  | 'sending'
  | 'delivered'
  | 'rejected'
  | 'declined'
  | 'cancelled'
  | 'failed'
  | 'skipped'
  | 'expired'
  | 'partial_expired'
  | 'partial_delivered';

/** The single receiving-side terminal vocabulary shared by clips and files. */
export type TransferReceiveState = 'received' | 'declined' | 'cancelled' | 'failed';

export const TERMINAL_DELIVERY_STATES: ReadonlySet<DeliveryOutcome> = new Set([
  'delivered',
  'rejected',
  'declined',
  'cancelled',
  'failed',
  'skipped',
  'expired',
  'partial_expired',
  'partial_delivered',
]);

export function isTerminalDeliveryState(state: DeliveryOutcome | undefined): boolean {
  return state !== undefined && TERMINAL_DELIVERY_STATES.has(state);
}

/** Normalize the wire-protocol rejection reason into the shared UI state. */
export function deliveryStateFromReason(
  state: DeliveryOutcome | undefined,
  reason?: string,
): DeliveryOutcome | undefined {
  if (state === 'rejected') {
    if (reason === 'cancelled' || reason === 'recipient_cancelled') return 'cancelled';
    if (reason === 'recipient_declined') return 'declined';
    if (reason === 'checksum_mismatch' || reason === 'storage_full' || reason === 'timeout') {
      return 'failed';
    }
  }
  return state;
}

export interface DeliveryCopyState {
  state?: DeliveryOutcome;
  reason?: string;
  updatedAtMs?: number;
  retryCount?: number;
  bytesDone?: number;
}

export interface DeliveryPeerEntry extends DeliveryCopyState {
  /**
   * Delivery state per 16-byte group id (lowercase hex). The state on the
   * parent entry is the aggregate shown for the device.
   */
  copies?: Record<string, DeliveryCopyState>;
}

export interface ServerUploadState {
  groupId: string;
  epoch: number;
  transferId: string;
  createdAtMs: number;
  uploadedBytes: number;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('invalid hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function serializeIdentity(identity: DeviceIdentity): string {
  return JSON.stringify({
    ed25519Seed: encodeBase64(identity.ed25519Seed),
    x25519Private: encodeBase64(identity.x25519Private),
  });
}

export function deserializeIdentity(text: string): DeviceIdentity {
  const raw = JSON.parse(text) as { ed25519Seed?: unknown; x25519Private?: unknown };
  if (typeof raw.ed25519Seed !== 'string' || typeof raw.x25519Private !== 'string') {
    throw new Error('identity record is missing secrets');
  }
  return identityFromSecrets(decodeBase64(raw.ed25519Seed), decodeBase64(raw.x25519Private));
}

export function parseBinding(text: string | null): StoredBinding | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<StoredBinding>;
    if (
      typeof raw.url !== 'string' ||
      typeof raw.deviceId !== 'string' ||
      typeof raw.ed25519Public !== 'string' ||
      typeof raw.groupId !== 'string'
    ) {
      return null;
    }
    return {
      url: raw.url,
      quicUrl: typeof raw.quicUrl === 'string' ? raw.quicUrl : undefined,
      deviceId: raw.deviceId,
      ed25519Public: raw.ed25519Public,
      groupId: raw.groupId,
    };
  } catch {
    return null;
  }
}

export function storedToHub(binding: StoredBinding): HubBindingInfo {
  return {
    url: binding.url,
    deviceId: decodeBase64(binding.deviceId),
    ed25519Public: decodeBase64(binding.ed25519Public),
    groupId: decodeBase64(binding.groupId),
  };
}

/** Persist the hub identity returned by pairing in the same base64 form storedToHub decodes. */
export function bindingFromJoinResult(result: PairingJoinResult, quicUrl?: string): StoredBinding {
  return {
    url: result.hub.url,
    quicUrl,
    deviceId: encodeBase64(result.hub.deviceId),
    ed25519Public: encodeBase64(result.hub.ed25519Public),
    groupId: encodeBase64(result.groupId),
  };
}

function serializePeer(peer: DevicePeerRecord) {
  return {
    deviceId: encodeBase64(peer.deviceId),
    name: peer.name,
    online: peer.online,
    platform: peer.platform,
    capabilities: typeof peer.capabilities === 'bigint' ? `big:${peer.capabilities.toString()}` : peer.capabilities,
    idPub: peer.idPub ? encodeBase64(peer.idPub) : undefined,
    xPub: peer.xPub ? encodeBase64(peer.xPub) : undefined,
  };
}

function parseCapabilities(value: unknown): number | bigint {
  if (typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'string' && value.startsWith('big:')) {
    try {
      return BigInt(value.slice(4));
    } catch {
      return 0;
    }
  }
  return 0;
}

/** Serialize the durable DeviceSessionState to JSON-safe base64 strings. */
export function serializeSyncState(state: DeviceSessionState): string {
  const out = {
    nextSeq: state.nextSeq,
    keys: state.keys.map((entry) => ({
      epoch: entry.epoch,
      key: encodeBase64(entry.key),
      ...(entry.receivedAtMs !== undefined ? { receivedAtMs: entry.receivedAtMs } : {}),
    })),
    seenMessageIds: state.seenMessageIds,
    seenEventIds: state.seenEventIds,
    peers: state.peers.map(serializePeer),
  } as Record<string, unknown>;
  if (state.originSeqs && Object.keys(state.originSeqs).length > 0) out.originSeqs = state.originSeqs;
  if (state.outbox && state.outbox.length > 0) out.outbox = state.outbox;
  if (state.revokedPeerIds && state.revokedPeerIds.length > 0) out.revokedPeerIds = state.revokedPeerIds;
  return JSON.stringify(out);
}

/** Keep only well-formed outbox rows so one bad record cannot break loading. */
function parseOutbox(raw: unknown): PendingOutboxEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PendingOutboxEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.msgId !== 'string' ||
      typeof entry.payload !== 'string' ||
      typeof entry.createdAtMs !== 'number' ||
      typeof entry.attempts !== 'number' ||
      typeof entry.kind !== 'string'
    )
      continue;
    const contentType =
      typeof entry.contentType === 'number' && Number.isInteger(entry.contentType) ? entry.contentType : undefined;
    const recipients = Array.isArray(entry.recipients)
      ? entry.recipients.filter((id): id is string => typeof id === 'string')
      : undefined;
    const eventId = typeof entry.eventId === 'string' ? entry.eventId : undefined;
    out.push({
      msgId: entry.msgId,
      payload: entry.payload,
      createdAtMs: entry.createdAtMs,
      attempts: entry.attempts,
      kind: entry.kind as PendingOutboxEntry['kind'],
      ...(contentType === undefined ? {} : { contentType }),
      ...(recipients === undefined ? {} : { recipients }),
      ...(eventId === undefined ? {} : { eventId }),
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseOriginSeqs(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [origin, seq] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) out[origin] = seq;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function deserializeSyncState(text: string | null): DeviceSessionState | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as any;
    if (!raw || typeof raw.nextSeq !== 'number' || !Array.isArray(raw.keys)) return null;
    const peers: DevicePeerRecord[] = [];
    for (const p of Array.isArray(raw.peers) ? raw.peers : []) {
      if (!p || typeof p.deviceId !== 'string') continue;
      peers.push({
        deviceId: decodeBase64(p.deviceId),
        name: typeof p.name === 'string' ? p.name : undefined,
        online: Boolean(p.online),
        platform: typeof p.platform === 'number' ? p.platform : 0,
        capabilities: parseCapabilities(p.capabilities),
        idPub: typeof p.idPub === 'string' ? decodeBase64(p.idPub) : undefined,
        xPub: typeof p.xPub === 'string' ? decodeBase64(p.xPub) : undefined,
      });
    }
    return {
      nextSeq: raw.nextSeq,
      keys: raw.keys
        .filter((k: any) => k && typeof k.epoch === 'number' && typeof k.key === 'string')
        .map((k: any) => ({
          epoch: k.epoch,
          key: decodeBase64(k.key),
          ...(typeof k.receivedAtMs === 'number' ? { receivedAtMs: k.receivedAtMs } : {}),
        })),
      seenMessageIds: Array.isArray(raw.seenMessageIds) ? raw.seenMessageIds.filter(String) : [],
      seenEventIds: Array.isArray(raw.seenEventIds) ? raw.seenEventIds.filter(String) : [],
      peers,
      originSeqs: parseOriginSeqs(raw.originSeqs),
      outbox: parseOutbox(raw.outbox),
      ...(Array.isArray(raw.revokedPeerIds)
        ? {
            revokedPeerIds: raw.revokedPeerIds.filter(
              (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id),
            ),
          }
        : {}),
    };
  } catch {
    return null;
  }
}

export function parseHistory(text: string | null): HistoryEntry[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (entry: any) =>
          entry &&
          typeof entry.id === 'string' &&
          (entry.direction === 'in' || entry.direction === 'out' || entry.direction === 'local') &&
          (entry.kind === 'text' || entry.kind === 'file') &&
          typeof entry.atMs === 'number',
      )
      .slice(0, 50000);
  } catch {
    return [];
  }
}

/** One persisted mobile group: its binding plus per-group sync state. */
export interface StoredMobileGroup {
  kind: 'shared' | 'local';
  binding: StoredBinding;
  state: DeviceSessionState;
}

export function serializeStoredGroups(groups: StoredMobileGroup[]): string {
  return JSON.stringify(
    groups.map((group) => ({
      kind: group.kind,
      binding: group.binding,
      state: serializeSyncState(group.state),
    })),
  );
}

export function parseStoredGroups(text: string | null): StoredMobileGroup[] | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw)) return null;
    const groups: StoredMobileGroup[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const record = item as { kind?: unknown; binding?: unknown; state?: unknown };
      const binding = parseBinding(
        typeof record.binding === 'string' ? record.binding : JSON.stringify(record.binding ?? null),
      );
      if (!binding) continue;
      const state = deserializeSyncState(
        typeof record.state === 'string' ? record.state : JSON.stringify(record.state ?? null),
      );
      if (!state) continue;
      // The persisted kind is the source of truth. Only records written
      // before kinds were stored fall back to the local-group sentinel URL.
      const kind: 'shared' | 'local' =
        record.kind === 'shared' || record.kind === 'local'
          ? record.kind
          : binding.url === 'ws://local-group.invalid:9/ws/v1'
            ? 'local'
            : 'shared';
      groups.push({
        kind,
        binding,
        state,
      });
    }
    return groups.length > 0 ? groups : null;
  } catch {
    return null;
  }
}
