import AsyncStorage from '@react-native-async-storage/async-storage';
import {DeviceEventEmitter} from 'react-native';
import {
  ClipKind,
  INLINE_THRESHOLD,
  DeviceCapabilities,
  DeviceSession,
  QuicClient,
  QuicServer,
  RelayListener,
  RelayClient,
  WssClient,
  blobId,
  blake3Parts,
  decodeBase64,
  encodeBase64,
  generateIdentity,
  secureRandomBytes,
  isPeerClosedError,
  joinPairingViaWss,
  joinPairingViaLan,
  waitForPairingPeerClose,
  parsePairingURI,
  createInvitation,
  PairingServer,
  PairRejectReason,
  encodePairReject,
  decodePairReject,
  decodePairHello,
  encodeCbor,
  decodeCbor,
  asMap,
  getText,
  MessageTypes,
  ItemStateOp,
  SealedKind,
  decodeControl,
  type Invitation,
  type PairingPeerInfo,
  type PairingResult,
  type DeviceClipRecord,
  type DeviceClipAck,
  type ItemState,
  type DeviceFileRecord,
  type DeviceIdentity,
  type DeviceNotificationReply,
  type DevicePeerRecord,
  type DeviceSessionState,
  type MemberTransport,
  type PairingURI,
  type AddressOrigin,
  type DeviceFileResumeState,
  type DeviceFileResumeStore,
  type SendFileResult,
  type PeerPolicySnapshot,
  type PendingOutboxEntry,
  ContentType,
  contentTypeForClip,
  contentTypeName,
  detectSensitiveText,
  sealKeyGrant,
  encodeKeyGrant,
} from '@necto/core-ts';
import {ContentMaskAll} from '@necto/core-ts';
import {selectAddress} from '@necto/core-ts';
import {nectoNative, quicBridge, type ClipboardRead, type DiscoveredHub, type PendingShare} from '@/services/native';
import {chooseClipboardContent} from '@/services/clipboard-choice';
import {bindingFromJoinResult, parseBinding, parseStoredGroups, parseHistory, serializeIdentity, serializeSyncState, serializeStoredGroups, storedToHub, toHex, fromHex, deserializeIdentity, deserializeSyncState, type HistoryEntry, type StoredBinding, type StoredMobileGroup} from '@/services/serialization';

const IDENTITY_KEY = 'necto.identity.v1';
const BINDING_KEY = 'necto.groups.v1';
const LEGACY_BINDING_KEY = 'necto.binding.v1';
const SYNC_KEY = 'necto.sync.v1';
/** Epoch keys older than the previous epoch are kept for this long. */
const KEY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** LAN PairRequest limit: at most this many per device per minute. */
const PAIR_REQUEST_LIMIT = 5;
const PAIR_REQUEST_WINDOW_MS = 60_000;
const HISTORY_KEY = 'necto.history.v1';
const ITEM_STATE_KEY = 'necto.itemstate.v1';
/** ItemState copies use the same 7-day TTL as clip copies. */
const ITEM_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCAL_OUTBOX_KEY = 'necto.localoutbox.v1';
const SHARE_ORIGIN_KEY = 'necto.shareorigins.v1';
const SETTINGS_KEY = 'necto.settings.v1';
const ROUTE_MEMORY_KEY = 'necto.routes.v1';
const REVOKED_KEY = 'necto.revoked.v1';
const PENDING_ADMITS_KEY = 'necto.pendingAdmits.v1';
const PAIRING_INVITE_TTL_MS = 5 * 60 * 1000;
const LOCAL_GROUP_URL = 'ws://local-group.invalid:9/ws/v1';
const CLIPBOARD_CONTENT_MASK = ContentMaskAll & ~(1 << ContentType.File);
const FILE_CONTENT_MASK = 1 << ContentType.File;
const PAIRING_INVITE_SUCCESS = '新设备已加入并完成配对，现在可以给它发送剪贴板和文件。';
const PAIRING_INVITE_DECLINED = '新设备拒绝加入，这个配对码已失效。请重新生成配对码。';
const PAIRING_INVITE_FAILED = '新设备拒绝加入，这个配对码已失效。请重新生成配对码。';
const REVOKED_MESSAGE = '这台手机已从设备网络中移除，与服务器的连接已断开。请联系管理员重新获取配对码后再连接。';
const SHARE_FAILED_MESSAGE = '分享发送失败，请稍后重试。';
const SHARE_OFFLINE_MESSAGE =
  '服务器离线，且暂时无法通过局域网发送分享内容。请确认电脑端 Necto 已打开，并与手机连接到同一个 Wi-Fi。';
const SHARED_FILE_CHUNK_BYTES = 256 * 1024;
const SHARED_FILE_TIMEOUT_MS = 10 * 60_000;
const HISTORY_LIMIT = 2000;
const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 5 * 60_000;
// A LAN-only pair has no server presence list. Probe it periodically and keep
// the authenticated direct session alive; an application Ping/Pong on that
// session detects a vanished peer without waiting for the transport's much
// longer idle timeout.
const LOCAL_PRESENCE_INTERVAL_MS = 3_000;
const LOCAL_PRESENCE_PING_TIMEOUT_MS = 3_000;
// The native QUIC close aborts the connection, which can drop a frame that
// was only buffered. After writing a local-group leave notice, give the
// transport this long to actually put it on the wire before tearing down.
const LEAVE_NOTICE_FLUSH_MS = 300;

/**
 * Group ids are exchanged as raw 16-byte values but persisted in two forms:
 * bindings use Base64 while history/item-state rows use hex. Normalize every
 * set membership and lookup to lowercase hex so both paths address the same
 * group.
 */
function canonicalGroupKey(id: string): string {
  const value = id.trim();
  if (/^[0-9a-f]{32}$/i.test(value)) return value.toLowerCase();
  try {
    const raw = decodeBase64(value);
    if (raw.length === 16) return toHex(raw);
  } catch { /* keep the original key for non-group synthetic ids */ }
  return value.toLowerCase();
}

interface MobileItemState {
  originDevice: string;
  originId: string;
  contentId?: string;
  pinned: boolean;
  read: boolean;
  deleted: boolean;
  pinLamport: number;
  pinActor: string;
  pinAction: string;
  deleteLamport: number;
  deleteActor: string;
  deleteAction: string;
  maxLamport: number;
  actions: string[];
  groups: string[];
  pending?: Array<{
    groupId: string;
    sender: string;
    actionId: string;
    expiresAtMs: number;
    op: number;
    lamport: number;
    actor: string;
  }>;
  /** Durable per-group ItemState copies waiting for delivery/ack or TTL expiry. */
  outbox?: Array<{
    groupId: string;
    actionId: string;
    op: number;
    lamport: number;
    actor: string;
    expiresAtMs: number;
  }>;
}

interface PendingLocalText {
  id: string;
  groupId: string;
  eventId: string;
  originId: string;
  seq: number;
  text: string;
  /** Set for rich clipboard copies; plain text entries leave these unset. */
  kind?: number;
  payloadBase64?: string;
  mime?: string;
  preview?: string;
  createdAtMs: number;
  expiresAtMs: number;
}
const LAN_ADDRESS_TTL_MS = 60_000;
const CAPABILITIES = DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Relay |
  DeviceCapabilities.Manifest | DeviceCapabilities.Notify | DeviceCapabilities.ContentPolicy;
const ACCEPTED_CLIP_KINDS: number[] = [ClipKind.Text, ClipKind.HTML, ClipKind.RTF, ClipKind.ImagePNG];
const REMOTE_ERR_REVOKED = 0x0006;
const LAN_UNAVAILABLE_MESSAGE =
  '未连接到服务器，也没有找到已配对的局域网设备。请确认对方已配对并打开 Necto，并与手机连接同一个 Wi-Fi；可在“设备”页扫描局域网设备。';

/** Device-wide content-category permission bits shared by all paired peers. */
export interface SyncPermissions {
  sendMask: number;
  recvMask: number;
}

export const DEFAULT_SYNC_PERMISSIONS: SyncPermissions = {
  sendMask: ContentMaskAll,
  recvMask: ContentMaskAll,
};

/** Local-time yyyyMMdd-HHmmss used for the file name of oversized clipboard text. */
function formatFileStamp(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** History marks for text the sensitive heuristics flagged on this device. */
function sensitiveMark(detection: ReturnType<typeof detectSensitiveText>): Pick<HistoryEntry, 'sensitive' | 'sensitiveRule'> | undefined {
  return detection.sensitive ? {sensitive: true, sensitiveRule: detection.rule} : undefined;
}

export function normalizeSyncPermissions(
  value?: Partial<SyncPermissions> | null,
): SyncPermissions {
  const mask = (candidate: unknown): number =>
    typeof candidate === 'number' && Number.isInteger(candidate) &&
    candidate >= 0 && candidate <= ContentMaskAll ? candidate : ContentMaskAll;
  return {
    sendMask: mask(value?.sendMask),
    recvMask: mask(value?.recvMask),
  };
}

/**
 * Read either the current mask shape or the short-lived four-switch shape used
 * by the previous build, so an upgrade never silently grants more than before.
 */
function migrateSyncPermissions(raw: unknown): SyncPermissions | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<SyncPermissions> & {
    sendClipboard?: boolean;
    recvClipboard?: boolean;
    sendFiles?: boolean;
    recvFiles?: boolean;
  };
  if (typeof value.sendMask === 'number' || typeof value.recvMask === 'number') {
    return normalizeSyncPermissions(value);
  }
  if (
    typeof value.sendClipboard !== 'boolean' && typeof value.recvClipboard !== 'boolean' &&
    typeof value.sendFiles !== 'boolean' && typeof value.recvFiles !== 'boolean'
  ) return null;
  let sendMask = 0;
  let recvMask = 0;
  if (value.sendClipboard !== false) sendMask |= CLIPBOARD_CONTENT_MASK;
  if (value.sendFiles !== false) sendMask |= FILE_CONTENT_MASK;
  if (value.recvClipboard !== false) recvMask |= CLIPBOARD_CONTENT_MASK;
  if (value.recvFiles !== false) recvMask |= FILE_CONTENT_MASK;
  return {sendMask, recvMask};
}

function serverHTTPAndWS(raw: string): {httpBase: string; wsUrl: string; host: string; plain: boolean} {
  let text = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  // React Native ships URL/URLSearchParams stubs that throw on nearly every
  // getter ("URL.protocol is not implemented"), so server addresses cannot be
  // parsed with the WHATWG URL class here. Parse the small subset we accept
  // directly instead.
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)/i.exec(text);
  if (!match) throw new Error('服务器地址格式不正确');
  const scheme = match[1].toLowerCase();
  const secure = scheme === 'https' || scheme === 'wss';
  if (!['http', 'https', 'ws', 'wss'].includes(scheme)) {
    throw new Error('服务器地址应使用 http(s) 或 ws(s)');
  }
  const authority = match[2];
  const hostPort = /^(\[[0-9a-f:.]+\]|[^:\s/@]+)(?::(\d+))?$/i.exec(authority);
  if (!hostPort) throw new Error('服务器地址格式不正确');
  if (hostPort[2] !== undefined) {
    const port = Number(hostPort[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('服务器地址格式不正确');
    }
  }
  const path = match[3] && match[3] !== '/' && !match[3].startsWith('/api/')
    ? match[3] : '/ws/v1';
  return {
    httpBase: `${secure ? 'https' : 'http'}://${authority}`,
    wsUrl: `${secure ? 'wss' : 'ws'}://${authority}${path}`,
    host: hostPort[1].replace(/^\[|\]$/g, '').toLowerCase(),
    plain: !secure,
  };
}

function isLoopbackPairServer(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function isLocalOnlyBinding(binding: StoredBinding | null): boolean {
  return binding?.url === LOCAL_GROUP_URL;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

function portFromListenAddress(address: string): number {
  const match = /:(\d+)$/.exec(address);
  if (!match) return 0;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
}

export type RuntimePhase = 'loading' | 'unpaired' | 'connecting' | 'online' | 'offline' | 'paused' | 'error';
export type TransportKind = 'quic' | 'wss';

/** One-shot pairing result or transient share notice, for the UI toast. */
export interface PairingOutcome {
  id: number;
  tone: 'success' | 'danger';
  message: string;
}

export interface RuntimeSnapshot {
  phase: RuntimePhase;
  paired: boolean;
  revoked: boolean;
  transport: TransportKind | null;
  error: string | null;
  deviceId: string | null;
  model: string;
  deviceName: string;
  devices: DevicePeerRecord[];
  history: HistoryEntry[];
  batteryIgnored: boolean | null;
  notificationListenerEnabled: boolean | null;
  /** Expiry of the newest LAN pairing invitation, or null when none is live. */
  pairingInviteExpiresAtMs: number | null;
  /** SAS for a waiting LAN pairing candidate (computer screen shows it too). */
  pairingSas: string | null;
  /** Device id (hex) of the candidate currently checking its SAS. */
  pairingCandidateId: string | null;
  /** Display name the candidate announced in PairHello, when available. */
  pairingCandidateName?: string | null;
  /** True when the active SAS came from a discovery click, not an open invite card. */
  pairingFromDiscovery?: boolean;
  /** SAS a background LAN invite is waiting for the user to compare. */
  pendingJoinSas?: string | null;
  /** Display name of the inviter waiting for the background SAS answer. */
  pendingJoinInviterName?: string | null;
  /** Hex inviter device id, used as a fallback when the name is absent. */
  pendingJoinInviterId?: string | null;
  /** A LAN click-pairing request waiting for this phone's local approval. */
  lanPairRequest?: {
    deviceId: string;
    deviceName: string;
    requestedAtMs: number;
  } | null;
  /** Latest completed or abandoned invitation; UI consumes it by `id`. */
  pairingOutcome: PairingOutcome | null;
  /** Bounded live progress for a shared file; null when nothing is sending. */
  shareTransfer?: ShareTransferProgress | null;
  /** Max simultaneous incoming file downloads; 0 = unlimited. */
  maxConcurrentIncomingFiles?: number;
  /** Clips older than this are stored without writing the clipboard; 0 = always apply. */
  autoApplyMaxAgeMinutes?: number;
  /** Automatic server reconnect is suppressed until this timestamp. */
  reconnectPausedUntilMs?: number;
  catchUpEnabled?: boolean;
  peerPermissions?: Record<string, PeerPermissionState>;
  /** Device-wide send/receive permission switches shown in Settings. */
  syncPermissions?: SyncPermissions;
  /** Which independent connections this device has with each peer id. */
  deviceConnections?: Record<string, { shared: boolean; local: boolean }>;
  /** Live transports currently attached per peer id (server vs LAN direct). */
  deviceLinks?: Record<string, { server: boolean; local: boolean }>;
  lanEnabled?: boolean;
  /** null means the legacy "all active interfaces" default. */
  lanNetworks?: string[] | null;
  lanPort?: number;
  localOnly?: boolean;
}

export interface PeerPermissionState {
  sendMask: number;
  recvMask: number;
  remoteSendMask: number;
  remoteRecvMask: number;
  /** Per-device direction switches; global category masks still apply. */
  sendEnabled: boolean;
  recvEnabled: boolean;
  /** Per-category per-device overrides; absent means follow the global mask. */
  customSendMask?: number;
  customRecvMask?: number;
  revision: number;
  remoteRevision: number;
}

/** One `_necto._udp` node currently visible on the phone's Wi-Fi. */
export type LanDeviceInfo = DiscoveredHub;

export interface ShareTransferProgress {
  id: string;
  name: string;
  size: number;
  transferredBytes: number;
  /** All bytes reached the transport; now waiting for the receiver's FileDone. */
  awaitingConfirmation?: boolean;
  cancelling?: boolean;
}

interface PendingMemberAdmit {
  deviceId: string; // hex
  idPub: string; // base64
  xPub: string; // base64
  name: string;
  platform: number;
  capabilities: number;
  joinedAtMs: number;
}

interface Settings {
  deviceName: string;
  paused: boolean;
  maxConcurrentIncomingFiles: number;
  autoApplyMaxAgeMinutes: number;
  reconnectPausedUntilMs: number;
  catchUpEnabled: boolean;
  peerPermissions: Record<string, PeerPermissionState>;
  syncPermissions: SyncPermissions;
  lanEnabled: boolean;
  lanNetworks: string[] | null;
}

const DEFAULT_MAX_CONCURRENT_INCOMING = 3;
const DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES = 10;

/** A FileAccept accept=false is terminal; it must not be retried via hub. */
function isTerminalFileRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /file offer was rejected|receive_disabled|catch_up_disabled|recipient_removed/.test(message);
}

type DeliveryPeerMap = NonNullable<HistoryEntry['deliveryPeers']>;
type DeliveryPeerEntry = DeliveryPeerMap[string];
type DeliveryCopyState = NonNullable<DeliveryPeerEntry['copies']>[string];
type DeliveryOutcome = NonNullable<HistoryEntry['deliveryState']>;

function aggregateDeliveryStates(states: DeliveryCopyState[]): {
  state: DeliveryOutcome;
  reason?: string;
} {
  // A device is terminal only when every copy is terminal (appendix A.3).
  // One rejected copy must not hide another group copy that is still in
  // flight or waiting for its LAN grant.
  if (states.some(item => item.state === undefined || item.state === 'pending')) {
    return {state: 'pending'};
  }
  const expired = states.filter(item => item.state === 'expired');
  if (expired.length > 0 && expired.length < states.length) {
    return {state: 'partial_expired', reason: 'partial_expired'};
  }
  if (expired.length > 0 && expired.length === states.length) {
    return {state: 'expired', reason: 'delivery_expired'};
  }
  const failed = states.find(item => item.state === 'failed');
  if (failed) return {state: 'failed', reason: failed.reason};
  const rejected = states.find(item => item.state === 'rejected');
  if (rejected) return {state: 'rejected', reason: rejected.reason};
  if (states.every(item => item.state === 'skipped')) return {state: 'skipped'};
  if (states.some(item => item.state === 'delivered')) return {state: 'delivered'};
  return {state: 'skipped'};
}

function aggregateDelivery(peers: DeliveryPeerMap): {state: DeliveryOutcome; reason?: string} {
  return aggregateDeliveryStates(Object.values(peers).flatMap(peer =>
    peer.copies && Object.keys(peer.copies).length > 0 ? Object.values(peer.copies) : [peer]));
}

function pendingDeliveryPeers(peerIds: string[], groupKey?: string): DeliveryPeerMap {
  return Object.fromEntries(peerIds.map(peerId => [peerId, groupKey
    ? {state: 'pending' as const, copies: {[groupKey]: {state: 'pending' as const}}}
    : {state: 'pending' as const}]));
}

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** Turn transport-library errors into a message a phone user can act on. */
export function friendlyConnectionError(value: unknown): string {
  const raw = errorText(value).toLowerCase();
  if (/unknown server|expected server|bad signature|identity mismatch|peer identity/.test(raw)) {
    return '无法验证服务器身份。请确认连接的是已配对的服务器。';
  }
  if (/timeout|timed out|deadline exceeded/.test(raw)) {
    return '连接服务器超时。请确认服务器是否正常运行，并检查当前网络。Necto 会自动重试。';
  }
  if (/no such host|no route to host|network is unreachable/.test(raw)) {
    return '无法访问服务器。请检查服务器地址和当前网络连接。Necto 会自动重试。';
  }
  if (/connection refused|websocket transport error|websocket closed|dial tcp|connectex|peer closed|stream closed|session stopped|connection is closed/.test(raw)) {
    return '暂时无法连接服务器。请确认服务器已开机并正在运行 Necto 服务。Necto 会自动重试。';
  }
  return '服务器连接中断，Necto 会自动重试。已保存的历史仍在本机。';
}

function isRevokedError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as {code?: unknown; cause?: unknown};
  return candidate.code === REMOTE_ERR_REVOKED ||
    (candidate.cause !== undefined && isRevokedError(candidate.cause));
}

function parseSettings(text: string | null): Settings | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<Settings>;
    if (typeof raw.deviceName !== 'string' || typeof raw.paused !== 'boolean') return null;
    const maxConcurrent = typeof raw.maxConcurrentIncomingFiles === 'number' ? raw.maxConcurrentIncomingFiles : DEFAULT_MAX_CONCURRENT_INCOMING;
    const autoAge = typeof raw.autoApplyMaxAgeMinutes === 'number' ? raw.autoApplyMaxAgeMinutes : DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES;
    const peerPermissions: Record<string, PeerPermissionState> = {};
    if (raw.peerPermissions && typeof raw.peerPermissions === 'object') {
      for (const [id, value] of Object.entries(raw.peerPermissions)) {
        if (!/^[0-9a-f]{32}$/.test(id) || !value || typeof value !== 'object') continue;
        const item = value as Partial<PeerPermissionState>;
        const mask = (candidate: unknown): number =>
          typeof candidate === 'number' && Number.isInteger(candidate) &&
          candidate >= 0 && candidate <= ContentMaskAll ? candidate : ContentMaskAll;
        peerPermissions[id] = {
          sendMask: mask(item.sendMask), recvMask: mask(item.recvMask),
          remoteSendMask: mask(item.remoteSendMask), remoteRecvMask: mask(item.remoteRecvMask),
          sendEnabled: item.sendEnabled !== false,
          recvEnabled: item.recvEnabled !== false,
          revision: typeof item.revision === 'number' && item.revision >= 0 ? Math.floor(item.revision) : 0,
          remoteRevision: typeof item.remoteRevision === 'number' && item.remoteRevision >= 0
            ? Math.floor(item.remoteRevision) : 0,
        };
      }
    }
    let syncPermissions = migrateSyncPermissions(raw.syncPermissions);
    // A pre-global-settings install stored only per-peer masks. Preserve any
    // restriction by keeping their intersection as the global mask.
    if (!syncPermissions && Object.keys(peerPermissions).length > 0) {
      let sendMask = ContentMaskAll;
      let recvMask = ContentMaskAll;
      for (const item of Object.values(peerPermissions)) {
        sendMask &= item.sendMask;
        recvMask &= item.recvMask;
      }
      syncPermissions = {sendMask, recvMask};
    }
    syncPermissions ??= {...DEFAULT_SYNC_PERMISSIONS};
    return {
      deviceName: raw.deviceName, paused: raw.paused,
      maxConcurrentIncomingFiles: Math.max(0, Math.min(32, Math.floor(maxConcurrent) || 0)),
      autoApplyMaxAgeMinutes: Math.max(0, Math.min(10080, Math.floor(autoAge) || 0)),
      reconnectPausedUntilMs: typeof raw.reconnectPausedUntilMs === 'number' &&
        Number.isFinite(raw.reconnectPausedUntilMs) ? Math.max(0, raw.reconnectPausedUntilMs) : 0,
      catchUpEnabled: raw.catchUpEnabled !== false,
      peerPermissions,
      syncPermissions,
      lanEnabled: raw.lanEnabled !== false,
      lanNetworks: Array.isArray(raw.lanNetworks)
        ? raw.lanNetworks.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : null,
    };
  } catch {
    return null;
  }
}

function hostOnly(hostPort: string): string | null {
  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');
    return end > 1 ? hostPort.slice(1, end) : null;
  }
  const index = hostPort.lastIndexOf(':');
  if (index <= 0) return null;
  return hostPort.slice(0, index);
}

function quicUrlFromURI(uri: PairingURI): string | undefined {
  if (!uri.quicPort || !uri.host) return undefined;
  const host = hostOnly(uri.host);
  if (!host) return undefined;
  const bracketed = host.includes(':') ? `[${host}]` : host;
  return `quic://${bracketed}:${uri.quicPort}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function hostPortFromURL(raw: string): {hostPort: string; port: number} | null {
  const match = /^(wss?|https?):\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(raw);
  if (!match) return null;
  const host = match[2];
  const explicit = match[3] ? Number(match[3]) : 0;
  const fallback = /^wss?$|^https$/i.test(match[1]) ? 443 : 80;
  const port = explicit > 0 && explicit <= 65535 ? explicit : fallback;
  return {hostPort: `${host}:${port}`, port};
}

function parsePendingAdmits(raw: string | null): PendingMemberAdmit[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PendingMemberAdmit =>
      item && typeof item.deviceId === 'string' && /^[0-9a-f]{32}$/i.test(item.deviceId) &&
      typeof item.idPub === 'string' && typeof item.xPub === 'string' &&
      typeof item.joinedAtMs === 'number');
  } catch {
    return [];
  }
}

/**
 * Owns the paired-device lifecycle for the Android app: Keystore-sealed
 * identity, persisted DeviceSessionState, QUIC-first/WSS-fallback transport,
 * reconnect backoff and the native share inbox hand-off.
 */
interface MobileRuntimeGroup {
  id: string;
  kind: 'shared' | 'local';
  binding: StoredBinding;
  state: DeviceSessionState;
  /** Invitation-only local group: not a live pair until the peer confirms. */
  pending?: boolean;
  pendingExpiresAtMs?: number;
}

export class MobileRuntime {
  private readonly listeners = new Set<(snapshot: RuntimeSnapshot) => void>();

  private identity: DeviceIdentity | null = null;
  private groups: MobileRuntimeGroup[] = [];
  private primaryGroupId: string | null = null;

  /** Primary group is the shared group when present, otherwise the first local group. */
  private primaryGroup(): MobileRuntimeGroup | null {
    if (this.primaryGroupId) {
      const found = this.groups.find(group => group.id === this.primaryGroupId);
      if (found) return found;
    }
    return this.groups[0] ?? null;
  }

  private groupById(id: string): MobileRuntimeGroup | null {
    return this.groups.find(group => group.id === id) ?? null;
  }

  /** Canonical hex form of a registered group's 16-byte id. */
  private groupHex(group: MobileRuntimeGroup): string {
    return canonicalGroupKey(group.binding?.groupId ?? group.id ?? '');
  }

  /** Find a group regardless of whether the caller has hex or Base64. */
  private groupByAnyId(id: string): MobileRuntimeGroup | null {
    const wanted = canonicalGroupKey(id);
    return this.groups.find(group => this.groupHex(group) === wanted) ?? null;
  }

  private groupForBinding(binding: StoredBinding | null): MobileRuntimeGroup | null {
    if (!binding) return null;
    return this.groupById(binding.groupId);
  }

  /**
   * Effective, paired groups only. A pending local group is just an invitation
   * target: it must not count as a pairing or take part in device lists, send
   * fan-out, group-key distribution or other normal business flows.
   */
  private activeGroups(): MobileRuntimeGroup[] {
    return this.groups.filter(group => !group.pending);
  }

  private hasActiveGroup(): boolean {
    return this.groups.some(group => !group.pending);
  }

  private get binding(): StoredBinding | null {
    return this.primaryGroup()?.binding ?? null;
  }

  /** Test/legacy compatibility: assigning a binding installs or updates its group. */
  private set binding(value: StoredBinding | null) {
    if (!value) {
      this.groups = [];
      this.primaryGroupId = null;
      return;
    }
    const existing = this.groups.find(group => group.id === value.groupId);
    if (existing) {
      existing.binding = value;
    } else {
      const kind: 'shared' | 'local' = value.url === LOCAL_GROUP_URL ? 'local' : 'shared';
      this.groups.push({
        id: value.groupId, kind, binding: value,
        state: {nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: []},
      });
    }
    this.selectPrimaryGroup();
    if (!this.primaryGroupId) this.primaryGroupId = value.groupId;
  }

  private get state(): DeviceSessionState | null {
    return this.primaryGroup()?.state ?? null;
  }

  private set state(value: DeviceSessionState | null) {
    const group = this.primaryGroup();
    if (group && value) {
      group.state = value;
      return;
    }
    if (!value) return;
    // Tests and a few early-boot paths populate state before a binding exists.
    // Keep that state addressable as a synthetic primary group until a real
    // group binding replaces it.
    const id = '0'.repeat(32);
    this.groups = [{
      id, kind: 'local',
      binding: {
        url: LOCAL_GROUP_URL,
        deviceId: this.identity ? encodeBase64(this.identity.deviceId) : '',
        ed25519Public: this.identity ? encodeBase64(this.identity.ed25519Public) : '',
        groupId: id,
      },
      state: value,
    }];
    this.primaryGroupId = id;
  }

  private setPrimaryBinding(value: StoredBinding): void {
    const group = this.primaryGroup();
    if (group) group.binding = value;
  }

  private selectPrimaryGroup(): void {
    const shared = this.groups.find(group => group.kind === 'shared');
    const liveLocal = this.groups.find(group => group.kind === 'local' && !group.pending);
    this.primaryGroupId = (shared ?? liveLocal ?? this.groups[0])?.id ?? null;
  }

  private installGroup(group: MobileRuntimeGroup): void {
    const index = this.groups.findIndex(existing => existing.id === group.id);
    if (index >= 0) this.groups[index] = group;
    else this.groups.push(group);
    if (group.kind === 'shared' || !this.primaryGroupId ||
        !this.groups.some(existing => existing.kind === 'shared')) {
      if (group.kind === 'shared') this.primaryGroupId = group.id;
      else if (!this.primaryGroupId) this.primaryGroupId = group.id;
    }
  }

  /** Remove one invitation-only local group if the peer never completed pairing. */
  private dropPendingLocalGroup(groupId?: string | null): boolean {
    if (!groupId) return false;
    const group = this.groupByAnyId(groupId);
    if (!group || group.kind !== 'local' || !group.pending || this.groupPeers(group).length > 0) {
      return false;
    }
    this.groups = this.groups.filter(candidate => candidate !== group);
    if (this.primaryGroupId === group.id) this.primaryGroupId = null;
    if (this.preferredInviteGroupId === group.id) this.preferredInviteGroupId = null;
    if (this.invitationGroupId === group.id) this.invitationGroupId = null;
    this.selectPrimaryGroup();
    void this.persistGroups();
    return true;
  }

  /** Return to the unpaired listener after the last pending invitation target is gone. */
  private restoreUnpairedListener(): void {
    if (!this.binding && !this.paused && this.settings.lanEnabled !== false) {
      void this.startUnpairedPairServer();
    }
  }

  /** Drop expired pending invitation targets that were never paired. */
  private prunePendingLocalGroups(nowMs = Date.now()): void {
    let changed = false;
    for (const group of [...this.groups]) {
      if (!group.pending) continue;
      if ((group.pendingExpiresAtMs ?? 0) > nowMs) continue;
      if (this.dropPendingLocalGroup(group.id)) changed = true;
    }
    if (changed) {
      this.emit();
      this.restoreUnpairedListener();
    }
  }

  /** Every group's keys, passed to one device-level session so any共同 group
   * envelope can be verified without opening a separate connection. */
  private groupKeySets(): {groupId: Uint8Array; keys: DeviceSessionState['keys']}[] {
    return this.activeGroups().map(group => ({
      groupId: decodeBase64(group.binding.groupId), keys: group.state.keys,
    }));
  }

  private findPeerEntry(deviceIdHex: string): {group: MobileRuntimeGroup; peer: DevicePeerRecord} | null {
    const id = deviceIdHex.toLowerCase();
    for (const group of this.activeGroups()) {
      const peer = group.state.peers.find(candidate => toHex(candidate.deviceId) === id);
      if (peer) return {group, peer};
    }
    return null;
  }

  private allPeers(): DevicePeerRecord[] {
    const merged = new Map<string, DevicePeerRecord>();
    for (const group of this.activeGroups()) {
      for (const peer of group.state.peers) {
        const id = toHex(peer.deviceId);
        if (this.removedPeerIds.has(id)) continue;
        const existing = merged.get(id);
        merged.set(id, {
          ...existing, ...peer,
          idPub: peer.idPub ?? existing?.idPub, xPub: peer.xPub ?? existing?.xPub,
          name: peer.name ?? existing?.name,
        });
      }
    }
    return [...merged.values()];
  }

  private groupPeers(group: MobileRuntimeGroup): DevicePeerRecord[] {
    const identity = this.identity;
    if (!identity) return [];
    return group.state.peers.filter(peer =>
      !sameBytes(peer.deviceId, identity.deviceId) && peer.idPub !== undefined);
  }

  private groupMemberSets(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const group of this.activeGroups()) {
      out[toHex(decodeBase64(group.id))] = [
        ...this.groupPeers(group).map(peer => toHex(peer.deviceId)),
        ...(this.identity ? [toHex(this.identity.deviceId)] : []),
      ];
    }
    return out;
  }

  private isGroupMemberInGroup(groupId: Uint8Array, sender: Uint8Array): boolean {
    const group = this.groupById(encodeBase64(groupId));
    if (!group || group.pending) return false;
    return this.groupPeers(group).some(peer => sameBytes(peer.deviceId, sender));
  }

  private pushGroupKeysToSessions(): void {
    for (const group of this.activeGroups()) {
      const groupId = decodeBase64(group.binding.groupId);
      for (const session of this.directSessions) session.mergeGroupKeySet(groupId, group.state.keys);
      this.session?.mergeGroupKeySet(groupId, group.state.keys);
    }
    const localGroupIds = this.activeGroups()
      .filter(group => group.kind === 'local')
      .map(group => this.groupHex(group));
    for (const session of this.directSessions) {
      session.mergeLocalGroupIds?.(localGroupIds);
    }
  }

  private async persistGroups(): Promise<void> {
    // A pending local group is only a prepared invitation target. It is not a
    // paired group, so it must not survive an app restart; keeping it out of
    // storage also means a killed app never resurrects abandoned invitations.
    const live = this.groups.filter(group => !group.pending);
    const groups: StoredMobileGroup[] = live.map(group => ({
      kind: group.kind, binding: group.binding, state: group.state,
    }));
    if (groups.length === 0) {
      await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY]).catch(() => undefined);
      return;
    }
    await AsyncStorage.multiSet([
      [BINDING_KEY, serializeStoredGroups(groups)],
      [SYNC_KEY, serializeSyncState(this.state ?? groups[0].state)],
    ]).catch(() => undefined);
  }
  private settings: Settings = {
    deviceName: 'Android', paused: false,
    maxConcurrentIncomingFiles: DEFAULT_MAX_CONCURRENT_INCOMING,
    autoApplyMaxAgeMinutes: DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES,
    reconnectPausedUntilMs: 0,
    catchUpEnabled: true,
    peerPermissions: {},
    syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
    lanEnabled: true,
    lanNetworks: null,
  };
  private history: HistoryEntry[] = [];
  /** Persistent merged item state, independent from the visible history row. */
  private itemStates: Record<string, MobileItemState> = {};
  /** Durable LAN-only copies that could not be sent before the peer went away. */
  private pendingLocalText: PendingLocalText[] = [];
  private flushingLocalText = false;
  private itemStateFlushPromise: Promise<boolean> | null = null;
  /** Stable item origin for a native pending share across retries/restarts. */
  private shareOrigins: Record<string, string> = {};

  private session: DeviceSession | null = null;
  private connecting = false;
  /** Bumped whenever a hub dial in flight must no longer attach its session. */
  private connectGeneration = 0;
  private paused = false;
  private phase: RuntimePhase = 'loading';
  private error: string | null = null;
  private transportKind: TransportKind | null = null;
  private model = 'Android';
  private batteryIgnored: boolean | null = null;
  private notificationListenerEnabled: boolean | null = null;
  private drainingNotifications = false;
  private directServer: QuicServer | null = null;
  private directStarting = false;
  private unpairedServer: QuicServer | null = null;
  private unpairedStarting = false;
  private unpairedGeneration = 0;
  private directGeneration = 0;
  private readonly directSessions = new Set<DeviceSession>();
  /** Route each live direct session was established through. */
  private readonly directSessionOrigins = new Map<DeviceSession, AddressOrigin>();
  private readonly directOnlineIds = new Set<string>();
  /**
   * Peers this device has removed (or that removed it). In-flight rosters,
   * pending MemberAdmits and session state can still name a removed member;
   * these tombstones stop any of those paths from resurrecting it in the
   * local device list. Cleared when the peer is legitimately paired again.
   */
  private readonly removedPeerIds = new Set<string>();
  private relayListener: RelayListener | null = null;
  private relayStarting = false;
  private relayGeneration = 0;
  private relayRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private relayBackoffMs = RECONNECT_MIN_MS;
  private routeMemory: Record<string, AddressOrigin> = {};
  private lanPort = 0;
  /** Device ids in the most recent successful Wi-Fi scan. */
  private readonly lanSeenIds = new Set<string>();
  /** Addresses learned from the devices-page Wi-Fi scan, reused for sends. */
  private readonly lanAddressCache = new Map<string, {address: string; seenAt: number}>();
  private readonly directFileResume = new Map<string, DeviceFileResumeState>();
  private readonly fileResumeStore: DeviceFileResumeStore = {
    load: (sender, transferId) => {
      const found = this.directFileResume.get(`${toHex(sender)}:${toHex(transferId)}`);
      return found ? {manifest: found.manifest, chunks: new Map(found.chunks)} : undefined;
    },
    save: (sender, transferId, state) => {
      this.directFileResume.set(`${toHex(sender)}:${toHex(transferId)}`, {
        manifest: state.manifest, chunks: new Map(state.chunks),
      });
    },
    remove: (sender, transferId) => {
      this.directFileResume.delete(`${toHex(sender)}:${toHex(transferId)}`);
    },
  };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private localPresenceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly localPresenceProbing = new Set<string>();
  private backoffMs = RECONNECT_MIN_MS;
  private initialized = false;
  private serviceEventsBound = false;
  private drainingShares = false;
  private shareRetryAt = 0;
  private shareTransfer: ShareTransferProgress | null = null;
  private shareProgressEmitAt = 0;
  private shareAbort: AbortController | null = null;
  private lastStatusLabel = '';
  private revoked = false;
  /** Live, in-memory one-time LAN pairing invitations (never persisted). */
  private invitations: Invitation[] = [];
  /** LAN PairRequest timestamps per remote device id, for the per-minute limit. */
  private readonly pairRequestTimes = new Map<string, number[]>();
  /** Group created most recently; the next pairing invitation uses it. */
  private preferredInviteGroupId: string | null = null;
  /** Group the currently shown pairing invitation belongs to. */
  private invitationGroupId: string | null = null;
  private readonly pairingServers = new Map<string, {
    server: PairingServer;
    sas: string;
    name?: string;
    close: () => void;
  }>();
  private pairingSas: string | null = null;
  private pairingInviteExpiresAtMs: number | null = null;
  private pairingCandidateId: string | null = null;
  private pairingCandidateName: string | null = null;
  private pairingFromDiscovery = false;
  private pendingJoinSasRequest: {
    sas: string;
    inviterName?: string;
    inviterId?: string;
    resolve: (ok: boolean) => void;
  } | null = null;
  /**
   * A remote LAN PairRequest must never receive an invitation on its own: the
   * invitation contains the current group key. Keep the connection waiting
   * until the local user explicitly accepts or rejects this exact device id.
   */
  private pendingLanPairRequest: {
    deviceId: string;
    deviceName: string;
    requestedAtMs: number;
    timer: ReturnType<typeof setTimeout>;
    resolve: (accepted: boolean) => void;
  } | null = null;
  private pairingOutcome: PairingOutcome | null = null;
  private pairingOutcomeSeq = 0;
  /** MemberAdmits for devices paired over LAN; retried until the hub lists them. */
  private pendingAdmits: PendingMemberAdmit[] = [];
  private current: RuntimeSnapshot = {
    phase: 'loading', paired: false, revoked: false, transport: null, error: null, deviceId: null,
    model: 'Android', deviceName: 'Android', devices: [], history: [], batteryIgnored: null,
    notificationListenerEnabled: null, pairingInviteExpiresAtMs: null, pairingSas: null,
      pairingCandidateId: null, pairingCandidateName: null, pairingOutcome: null, shareTransfer: null,
      reconnectPausedUntilMs: 0,
      catchUpEnabled: true,
      peerPermissions: {},
      syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
      deviceConnections: {},
      deviceLinks: {},
      lanEnabled: true,
      lanNetworks: null,
  };

  getSnapshot = (): RuntimeSnapshot => this.current;

  subscribe = (listener: (snapshot: RuntimeSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit(): void {
    this.current = {
      phase: this.phase,
      paired: this.hasActiveGroup(),
      revoked: this.revoked,
      transport: this.transportKind,
      error: this.error,
      deviceId: this.identity ? toHex(this.identity.deviceId) : null,
      model: this.model,
      deviceName: this.settings.deviceName,
      devices: this.snapshotDevices(),
      history: this.history,
      batteryIgnored: this.batteryIgnored,
      notificationListenerEnabled: this.notificationListenerEnabled,
      pairingInviteExpiresAtMs: this.pairingInviteExpiresAtMs,
      pairingSas: this.pairingSas,
      pairingCandidateId: this.pairingCandidateId,
      pairingCandidateName: this.pairingCandidateName,
      pairingFromDiscovery: this.pairingFromDiscovery,
      pendingJoinSas: this.pendingJoinSasRequest?.sas ?? null,
      pendingJoinInviterName: this.pendingJoinSasRequest?.inviterName ?? null,
      pendingJoinInviterId: this.pendingJoinSasRequest?.inviterId ?? null,
      lanPairRequest: this.pendingLanPairRequest
        ? {
            deviceId: this.pendingLanPairRequest.deviceId,
            deviceName: this.pendingLanPairRequest.deviceName,
            requestedAtMs: this.pendingLanPairRequest.requestedAtMs,
          }
        : null,
      pairingOutcome: this.pairingOutcome,
      shareTransfer: this.shareTransfer,
      reconnectPausedUntilMs: this.settings.reconnectPausedUntilMs,
      maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
      autoApplyMaxAgeMinutes: this.settings.autoApplyMaxAgeMinutes,
      catchUpEnabled: this.settings.catchUpEnabled,
      peerPermissions: {...this.settings.peerPermissions},
      syncPermissions: {...this.settings.syncPermissions},
      deviceConnections: this.deviceConnectionKinds(),
      deviceLinks: this.deviceLinkKinds(),
      lanEnabled: this.settings.lanEnabled,
      lanNetworks: this.settings.lanNetworks ? [...this.settings.lanNetworks] : null,
      lanPort: this.lanPort,
      localOnly: this.hasActiveGroup() && isLocalOnlyBinding(this.binding),
    };
    const label = this.statusLabel();
    if (nectoNative && typeof nectoNative.updateStatus === 'function' &&
        label !== this.lastStatusLabel) {
      this.lastStatusLabel = label;
      void nectoNative.updateStatus(label, this.phase === 'online').catch(() => undefined);
    }
    for (const listener of [...this.listeners]) listener(this.current);
  }

  private setPairingOutcome(tone: PairingOutcome['tone'], message: string): void {
    this.pairingOutcomeSeq += 1;
    this.pairingOutcome = {id: this.pairingOutcomeSeq, tone, message};
  }

  /** The newest pending candidate owns the prompt shown by the UI. */
  private syncPairingPrompt(): void {
    const last = [...this.pairingServers.entries()].at(-1);
    this.pairingSas = last?.[1].sas ?? null;
    this.pairingCandidateId = last?.[0] ?? null;
    this.pairingCandidateName = last?.[1].name?.trim() || null;
  }

  /**
   * Block one LAN PairRequest until the phone's user explicitly allows or
   * denies that exact authenticated device id. A request that arrives while
   * another one is pending fails closed.
   */
  private requestLanPairApproval(deviceIdHex: string, deviceName: string): Promise<boolean> {
    const id = deviceIdHex.toLowerCase();
    return new Promise(resolve => {
      if (this.pendingLanPairRequest) {
        resolve(false);
        return;
      }
      const pending = {
        deviceId: id,
        deviceName: deviceName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60),
        requestedAtMs: Date.now(),
        timer: setTimeout(() => {
          this.finishLanPairRequest(pending, false);
        }, 90_000),
        resolve,
      };
      this.pendingLanPairRequest = pending;
      this.emit();
    });
  }

  /** Resolve the visible LAN click-pairing approval prompt. */
  answerLanPairRequest(accept: boolean): void {
    const pending = this.pendingLanPairRequest;
    if (!pending) return;
    this.finishLanPairRequest(pending, accept);
  }

  private finishLanPairRequest(
    pending: {
      deviceId: string;
      deviceName: string;
      requestedAtMs: number;
      timer: ReturnType<typeof setTimeout>;
      resolve: (accepted: boolean) => void;
    },
    accepted: boolean,
  ): void {
    if (this.pendingLanPairRequest !== pending) return;
    clearTimeout(pending.timer);
    this.pendingLanPairRequest = null;
    this.emit();
    pending.resolve(accepted);
  }

  /**
   * The hub session's DevList is live, but it can lag behind a LAN pairing
   * (MemberAdmit still in flight). Merge both lists so a device just paired
   * over LAN is visible immediately; session fields win for presence.
   */
  private snapshotDevices(): DevicePeerRecord[] {
    // Presence must be derived from currently attached transports. The peer
    // table persisted in AsyncStorage keeps the last DevList's online bit, so
    // trusting `peer.online` here would leave devices "在线" after both the
    // server session and every LAN direct session are gone.
    const hubOnline = new Map<string, boolean>();
    for (const live of this.session?.devices() ?? []) {
      hubOnline.set(toHex(live.deviceId), live.online);
    }
    const merged = new Map<string, DevicePeerRecord>();
    for (const group of this.activeGroups()) {
      for (const peer of group.state.peers) {
        const id = toHex(peer.deviceId);
        if (this.removedPeerIds.has(id)) continue;
        const saved = merged.get(id);
        merged.set(id, {
          ...saved, ...peer,
          idPub: peer.idPub ?? saved?.idPub, xPub: peer.xPub ?? saved?.xPub,
          name: peer.name ?? saved?.name,
          online:
            hubOnline.get(id) === true ||
            this.directOnlineIds.has(id),
        });
      }
    }
    for (const live of this.session?.devices() ?? []) {
      const id = toHex(live.deviceId);
      if (this.removedPeerIds.has(id)) continue;
      const saved = merged.get(id);
      merged.set(id, {
        ...saved, ...live,
        idPub: live.idPub ?? saved?.idPub, xPub: live.xPub ?? saved?.xPub,
        online:
          live.online ||
          this.directOnlineIds.has(id),
      });
    }
    return [...merged.values()];
  }

  private deviceConnectionKinds(): Record<string, { shared: boolean; local: boolean }> {
    const out: Record<string, { shared: boolean; local: boolean }> = {};
    for (const group of this.activeGroups()) {
      for (const peer of this.groupPeers(group)) {
        const id = toHex(peer.deviceId);
        const current = out[id] ?? { shared: false, local: false };
        if (group.kind === 'shared') current.shared = true;
        else current.local = true;
        out[id] = current;
      }
    }
    return out;
  }

  /** Currently attached transport kinds per peer (not group membership). */
  private deviceLinkKinds(): Record<string, { server: boolean; local: boolean }> {
    const out: Record<string, { server: boolean; local: boolean }> = {};
    for (const live of this.session?.devices() ?? []) {
      if (!live.online) continue;
      out[toHex(live.deviceId)] = { server: true, local: false };
    }
    for (const session of this.directSessions) {
      if (!session.isRunning) continue;
      const id = toHex(session.hub.deviceId);
      const current = out[id] ?? { server: false, local: false };
      if (this.directSessionOrigins.get(session) === 'relay') current.server = true;
      else current.local = true;
      out[id] = current;
    }
    return out;
  }

  /** Recompute whether at least one live direct session remains for this peer. */
  private refreshDirectOnlineId(deviceIdHex: string): void {
    let online = false;
    for (const session of this.directSessions) {
      if (session.isRunning && toHex(session.hub.deviceId) === deviceIdHex) {
        online = true;
        break;
      }
    }
    if (online) this.directOnlineIds.add(deviceIdHex);
    else this.directOnlineIds.delete(deviceIdHex);
  }

  private statusLabel(): string {
    switch (this.phase) {
      case 'online':
        return '已连接';
      case 'connecting':
        return '正在连接…';
      case 'paused':
        return '已暂停';
      case 'unpaired':
        return '未配对';
      default:
        return '已离线';
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.bindServiceLifecycle();
    try {
      if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
      this.model = await nectoNative.getDeviceModel().catch(() => 'Android');
      this.settings = parseSettings(await AsyncStorage.getItem(SETTINGS_KEY)) ?? {
        deviceName: `Android · ${this.model}`, paused: false,
        maxConcurrentIncomingFiles: DEFAULT_MAX_CONCURRENT_INCOMING,
        autoApplyMaxAgeMinutes: DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES,
        reconnectPausedUntilMs: 0,
      catchUpEnabled: true,
      peerPermissions: {},
      syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
      lanEnabled: true,
        lanNetworks: null,
      };
      this.paused = this.settings.paused;

      const sealed = await AsyncStorage.getItem(IDENTITY_KEY);
      if (sealed) {
        this.identity = deserializeIdentity(await nectoNative.unsealSecret(sealed));
      } else {
        this.identity = generateIdentity();
        await AsyncStorage.setItem(
          IDENTITY_KEY, await nectoNative.sealSecret(serializeIdentity(this.identity)),
        );
      }

      // Decision #10: the old single-binding key is discarded, not migrated.
      await AsyncStorage.removeItem(LEGACY_BINDING_KEY).catch(() => undefined);
      const storedGroups = parseStoredGroups(await AsyncStorage.getItem(BINDING_KEY));
      if (storedGroups) {
        this.groups = storedGroups.map(group => ({
          id: group.binding.groupId, kind: group.kind,
          binding: group.binding, state: group.state,
        }));
      } else {
        // Compatibility with the interim build that wrote one binding object
        // under the groups key.
        const single = parseBinding(await AsyncStorage.getItem(BINDING_KEY));
        if (single) {
          const state = deserializeSyncState(await AsyncStorage.getItem(SYNC_KEY)) ?? {
            nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [],
          };
          this.groups = [{
            id: single.groupId, kind: isLocalOnlyBinding(single) ? 'local' : 'shared',
            binding: single, state,
          }];
        } else {
          this.groups = [];
        }
      }
      this.selectPrimaryGroup();
      this.revoked = this.groups.length === 0 && (await AsyncStorage.getItem(REVOKED_KEY)) === '1';
      if (this.revoked) this.error = REVOKED_MESSAGE;
      this.removedPeerIds.clear();
      for (const group of this.groups) {
        for (const id of group.state.revokedPeerIds ?? []) this.removedPeerIds.add(id);
      }
      this.history = parseHistory(await AsyncStorage.getItem(HISTORY_KEY));
      try {
        const storedItems = JSON.parse(await AsyncStorage.getItem(ITEM_STATE_KEY) ?? '{}') as Record<string, unknown>;
        this.itemStates = {};
        for (const [key, value] of Object.entries(storedItems)) {
          const state = value as Partial<MobileItemState>;
          if (!state || typeof state.originDevice !== 'string' || typeof state.originId !== 'string') continue;
          this.itemStates[key] = {
            originDevice: state.originDevice, originId: state.originId,
            contentId: typeof state.contentId === 'string' ? state.contentId : undefined,
            pinned: Boolean(state.pinned), read: Boolean(state.read), deleted: Boolean(state.deleted),
            pinLamport: Number.isSafeInteger(state.pinLamport) ? Number(state.pinLamport) : 0,
            pinActor: typeof state.pinActor === 'string' ? state.pinActor : '',
            pinAction: typeof state.pinAction === 'string' ? state.pinAction : '',
            deleteLamport: Number.isSafeInteger(state.deleteLamport) ? Number(state.deleteLamport) : 0,
            deleteActor: typeof state.deleteActor === 'string' ? state.deleteActor : '',
            deleteAction: typeof state.deleteAction === 'string' ? state.deleteAction : '',
            maxLamport: Number.isSafeInteger(state.maxLamport) ? Number(state.maxLamport) : 0,
            actions: Array.isArray(state.actions) ? state.actions.filter((id): id is string => typeof id === 'string') : [],
            groups: Array.isArray(state.groups) ? state.groups.filter((id): id is string => typeof id === 'string') : [],
            pending: Array.isArray(state.pending) ? state.pending.filter((p): p is NonNullable<MobileItemState['pending']>[number] =>
              Boolean(p) && typeof p.groupId === 'string' && typeof p.actionId === 'string' &&
              typeof p.sender === 'string' && typeof p.expiresAtMs === 'number' &&
              typeof p.op === 'number' && typeof p.lamport === 'number' && typeof p.actor === 'string') : [],
          };
        }
      } catch { this.itemStates = {}; }
      try {
        const storedOutbox = JSON.parse(await AsyncStorage.getItem(LOCAL_OUTBOX_KEY) ?? '[]') as unknown[];
        this.pendingLocalText = storedOutbox.filter((value): value is PendingLocalText => {
          if (!value || typeof value !== 'object') return false;
          const entry = value as Partial<PendingLocalText>;
          return typeof entry.id === 'string' && typeof entry.groupId === 'string' &&
            typeof entry.eventId === 'string' && typeof entry.originId === 'string' &&
            typeof entry.seq === 'number' && typeof entry.text === 'string' &&
            typeof entry.createdAtMs === 'number' && typeof entry.expiresAtMs === 'number';
        });
      } catch { this.pendingLocalText = []; }
      try {
        const origins = JSON.parse(await AsyncStorage.getItem(SHARE_ORIGIN_KEY) ?? '{}') as Record<string, unknown>;
        this.shareOrigins = {};
        for (const [key, value] of Object.entries(origins)) {
          if (typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value)) this.shareOrigins[key] = value;
        }
      } catch { this.shareOrigins = {}; }
      this.pendingAdmits = parsePendingAdmits(await AsyncStorage.getItem(PENDING_ADMITS_KEY));
      if (nectoNative?.historyLoad) {
        try {
          const stored = await nectoNative.historyLoad();
          // historyLoad returns one serialized HistoryEntry per row, not a
          // JSON array; wrapping each row keeps a malformed row from wiping
          // the rest of the restored history.
          const restored = stored.flatMap(row => parseHistory(`[${row}]`));
          if (restored.length > 0) {
            this.history = restored;
          } else if (this.history.length > 0 && nectoNative.historyReplaceAll) {
            await nectoNative.historyReplaceAll(JSON.stringify(this.history));
          }
        } catch {
          // Keep the AsyncStorage copy if the native history database is
          // temporarily unavailable (for example an older app build).
        }
      }
      // Older builds persisted Base64 group ids in item state/history while
      // wire-derived rows used hex. Canonicalize both on load so group
      // membership and state fan-out compare the same 16-byte identifiers.
      this.history = this.history.map(entry => entry.groupIds
        ? {...entry, groupIds: [...new Set(entry.groupIds.map(canonicalGroupKey))]}
        : entry);
      for (const state of Object.values(this.itemStates)) {
        state.groups = [...new Set(state.groups.map(canonicalGroupKey))];
        state.pending = (state.pending ?? []).map(pending => ({
          ...pending, groupId: canonicalGroupKey(pending.groupId),
        }));
      }
      this.expirePendingLocalOutbox(Date.now());
      try {
        const rawRoutes = JSON.parse(await AsyncStorage.getItem(ROUTE_MEMORY_KEY) ?? '{}') as Record<string, unknown>;
        this.routeMemory = {};
        for (const [id, origin] of Object.entries(rawRoutes)) {
          if (origin === 'lan' || origin === 'direct' || origin === 'relay') this.routeMemory[id] = origin;
        }
      } catch { this.routeMemory = {}; }
      this.batteryIgnored = await nectoNative.isIgnoringBatteryOptimizations().catch(() => null);
      this.notificationListenerEnabled = await nectoNative.isNotificationListenerEnabled().catch(() => null);

      if (!this.binding) {
        this.phase = 'unpaired';
        this.emit();
        void this.startUnpairedPairServer();
        return;
      }
      try { await nectoNative.startService(); } catch { /* service may be restricted in background */ }
      if (this.paused) {
        this.phase = 'paused';
        this.emit();
        return;
      }
      if (isLocalOnlyBinding(this.binding)) {
        void this.startDirectServer();
        this.phase = 'offline';
        this.error = null;
        this.emit();
        return;
      }
      void this.startDirectServer();
      void this.startRelayListener();
      if (this.settings.reconnectPausedUntilMs > Date.now()) {
        this.phase = 'offline';
        this.error = '已暂停自动重连，局域网直连仍可使用。';
        this.emit();
        this.scheduleReconnect();
        return;
      }
      this.phase = 'connecting';
      this.emit();
      void this.connect();
    } catch (error) {
      this.phase = 'error';
      this.error = errorText(error);
      this.emit();
    }
  }

  /**
   * Android's foreground service is the lifetime authority for the inbound QUIC
   * listener and mDNS advertisement. Native sends active=false in onDestroy,
   * releasing the UDP port; a later service (including a boot/headless start)
   * sends active=true so the listener and advertisement are recreated even
   * when no Activity is resumed.
   */
  private bindServiceLifecycle(): void {
    if (this.serviceEventsBound) return;
    this.serviceEventsBound = true;
    DeviceEventEmitter.addListener('NectoServiceState', (event: {active?: boolean} | undefined) => {
      if (event?.active) {
        if (!this.paused) {
          void this.startDirectServer();
          void this.startRelayListener();
        }
      } else {
        void this.stopDirectServer();
      }
    });
  }

  /** Pair by scanning/pasting a necto://pair URI. confirmSAS runs before confirm_C. */
  async pair(
    uriText: string,
    confirmSAS: (sas: string, peer: PairingPeerInfo) => boolean | Promise<boolean>,
    options?: {allowLocalGroup?: boolean},
  ): Promise<void> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!this.identity) throw new Error('设备尚未完成初始化，请稍后重试。');
    let localOnlyInvite = false;
    let parsedInvite = false;
    try {
      const parsed = parsePairingURI(uriText.trim());
      parsedInvite = true;
      localOnlyInvite = parsed.hubUrl === LOCAL_GROUP_URL ||
        (!parsed.hubUrl && !parsed.hubDeviceId && !parsed.hubEd25519Public);
    } catch {
      // parsePairingURI throws its own clearer error below.
    }
    // A local group is established only by scanning a nearby LAN device. Its
    // one-time invitation is passed internally over that authenticated LAN
    // session; pasting/scanning it as a pairing code is deliberately rejected.
    if (localOnlyInvite && !options?.allowLocalGroup) {
      throw new Error('局域网配对只能通过扫描附近设备发起，不能使用配对码加入。');
    }
    if (parsedInvite && this.groups.some(group => group.kind === 'shared') && !localOnlyInvite) {
      throw new Error('这台设备已加入服务器设备网络；请先退出当前服务器设备网络，再加入其他设备网络。');
    }
    this.connectGeneration += 1;
    this.connecting = false;
    if (this.session) await this.stopSession();
    await this.stopDirectServer();
    this.clearReconnectTimer();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    try {
      let result;
      try {
        // A local-only group's URI carries a reserved, non-dialable hub URL.
        // Do not spend the 60-second server handshake timeout on it: go
        // straight to the LAN fallback so an invitation from a local group
        // does not fail with "context deadline exceeded".
        if (localOnlyInvite) throw new Error('local-only invitation uses LAN');
        result = await joinPairingViaWss(uriText.trim(), this.identity, {
          confirmSAS, capabilities: CAPABILITIES, timeoutMs: 60_000,
          deviceName: this.settings.deviceName, platform: 3,
        });
      } catch (hubError) {
        // A semantic rejection (expired/used code, declined SAS) is final:
        // do not re-prompt through mDNS.
        if (/aborted by SAS|invitation (expired|already used|canceled|cancelled)|invalid confirm/i.test(errorText(hubError))) {
          throw hubError;
        }
        // The inviter may still be reachable directly on the LAN while the
        // server is offline. Its mDNS record is only an address hint; the
        // handshake still pins the inviter device id from the QR.
        if (!quicBridge || typeof nectoNative?.discoverHubQuic !== 'function') throw hubError;
        let parsed;
        try { parsed = parsePairingURI(uriText.trim()); } catch { throw hubError; }
        const found = await nectoNative.discoverHubQuic(toHex(parsed.inviterDeviceId), 2000).catch(() => null);
        if (!found) throw hubError;
        result = await joinPairingViaLan(uriText.trim(), this.identity, {
          bridge: quicBridge, endpoint: found.address, confirmSAS,
          capabilities: CAPABILITIES, timeoutMs: 60_000,
          deviceName: this.settings.deviceName, platform: 3,
        });
      }
      const joinedBinding = bindingFromJoinResult(result, result.uri.hubQuicUrl ?? quicUrlFromURI(result.uri));
      const localGroup = localOnlyInvite || joinedBinding.url === '' || joinedBinding.url === LOCAL_GROUP_URL;
      if (localGroup) {
        joinedBinding.url = LOCAL_GROUP_URL;
        joinedBinding.deviceId = encodeBase64(this.identity.deviceId);
        joinedBinding.ed25519Public = encodeBase64(this.identity.ed25519Public);
      }
      const joinedState: DeviceSessionState = {
        nextSeq: 1,
        keys: result.keys.map(entry => ({epoch: entry.epoch, key: entry.key.slice()})),
        seenMessageIds: [], seenEventIds: [],
        peers: [{
          deviceId: result.inviterDeviceId.slice(), name: result.inviterName || 'Inviter',
          online: true, platform: result.inviterPlatform ?? 0,
          capabilities: 0, idPub: result.inviterEd25519Public.slice(),
          xPub: result.peerX25519Public.slice(),
        }],
      };
      const hadGroups = this.groups.length > 0;
      if (!localGroup) {
        // At most one shared group per device. Joining a new shared group
        // drops the old shared group but keeps every local-pair group.
        this.groups = this.groups.filter(group => group.kind !== 'shared' || group.id === joinedBinding.groupId);
      }
      this.installGroup({
        id: joinedBinding.groupId, kind: localGroup ? 'local' : 'shared',
        binding: joinedBinding, state: joinedState,
      });
      if (localGroup && this.groups.some(group => group.kind === 'shared')) {
        this.primaryGroupId = this.groups.find(group => group.kind === 'shared')!.id;
      } else {
        this.primaryGroupId = joinedBinding.groupId;
      }
      this.transportKind = null;
      this.paused = false;
      this.revoked = false;
      this.settings.paused = false;
      this.settings.reconnectPausedUntilMs = 0;
      this.pushGroupKeysToSessions();
      if (!hadGroups) {
        this.history = [];
        this.pendingAdmits = [];
        this.removedPeerIds.clear();
        this.lanSeenIds.clear();
        this.lanAddressCache.clear();
      }
      await this.persistGroups();
      const pairWrites: [string, string][] = [
        [SETTINGS_KEY, JSON.stringify(this.settings)],
        [REVOKED_KEY, '0'],
      ];
      if (!hadGroups) {
        pairWrites.push([HISTORY_KEY, '[]'], [PENDING_ADMITS_KEY, '[]']);
        if (nectoNative?.historyReplaceAll) {
          void nectoNative.historyReplaceAll('[]').catch(() => undefined);
        }
      }
      await AsyncStorage.multiSet(pairWrites);
      try { await nectoNative.startService(); } catch { /* best effort */ }
      if (isLocalOnlyBinding(this.binding)) {
        this.setPairingOutcome('success', '配对成功。局域网设备网络已就绪。');
        void this.startDirectServer();
        this.phase = 'offline';
        this.error = null;
        this.emit();
        return;
      }
      void this.startDirectServer();
      void this.startRelayListener();
      this.setPairingOutcome('success', '配对成功。正在开始同步。');
      this.phase = 'connecting';
      this.emit();
      void this.connect();
    } catch (error) {
      this.error = errorText(error);
      this.phase = this.binding ? 'offline' : 'unpaired';
      this.emit();
      // pair() stops our reachable listener before dialing the inviter. If
      // joining fails (including the invitee cancelling the SAS prompt), bring
      // back the unpaired listener so this device remains discoverable over
      // the LAN for a fresh invitation. A previously paired device gets its
      // direct listener back instead.
      if (this.binding) {
        await this.startDirectServer();
        void this.startRelayListener();
      } else {
        await this.startUnpairedPairServer();
      }
      throw error;
    }
  }

  /**
   * Create an invitation-only local group for a LAN scan. It is not an active
   * pairing until the other device confirms the SAS and the peer is stored;
   * the invitation itself is delivered only through that LAN pairing session.
   */
  async createLocalGroup(): Promise<void> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!this.identity) throw new Error('设备尚未完成初始化，请稍后重试。');
    await this.stopUnpairedPairServer();
    // A pending group only exists to carry one invitation. Abandoning the old
    // invitation must not leave another local group behind; sharing the same
    // cleanup with cancelPairingInvitation also invalidates the old QR. Do not
    // restart the unpaired listener here: a fresh direct listener is started
    // below for the new pending group.
    this.cancelPairingInvitation(false);
    const nowMs = Date.now();
    const binding: StoredBinding = {
      url: LOCAL_GROUP_URL,
      deviceId: encodeBase64(this.identity.deviceId),
      ed25519Public: encodeBase64(this.identity.ed25519Public),
      groupId: encodeBase64(secureRandomBytes(16)),
    };
    const key = secureRandomBytes(32);
    const hadGroups = this.groups.length > 0;
    this.installGroup({
      id: binding.groupId, kind: 'local', binding,
      state: {nextSeq: 1, keys: [{epoch: 1, key}], seenMessageIds: [], seenEventIds: [], peers: []},
      pending: true, pendingExpiresAtMs: nowMs + 30 * 60 * 1000,
    });
    this.selectPrimaryGroup();
    this.paused = false;
    this.revoked = false;
    if (!hadGroups) {
      this.history = [];
      this.pendingAdmits = [];
      this.removedPeerIds.clear();
      this.routeMemory = {};
      this.lanSeenIds.clear();
      this.lanAddressCache.clear();
      this.settings = {
        ...this.settings, paused: false, reconnectPausedUntilMs: 0,
        peerPermissions: {}, syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
      };
    }
    await this.persistGroups();
    const writes: [string, string][] = [
      [SETTINGS_KEY, JSON.stringify(this.settings)],
      [REVOKED_KEY, '0'],
    ];
    if (!hadGroups) {
      writes.push([HISTORY_KEY, '[]'], [PENDING_ADMITS_KEY, '[]']);
      if (nectoNative?.historyReplaceAll) {
        void nectoNative.historyReplaceAll('[]').catch(() => undefined);
      }
    }
    await AsyncStorage.multiSet(writes);
    try { await nectoNative.startService(); } catch { /* best effort */ }
    this.phase = 'offline';
    this.error = null;
    // The group is still pending: it carries one invitation but is not a
    // pairing yet, so the snapshot stays unpaired and the home shell must not
    // mount until the candidate confirms the SAS. The success outcome is set
    // only by the PairConfirm path (handleLanPaired).
    this.preferredInviteGroupId = binding.groupId;
    await this.startDirectServer();
    this.emit();
  }

  /**
   * Start pairing from a discovered LAN device card. An unpaired clicker asks
   * the target for a one-time invitation over a NeedsPairing QUIC session and
   * then runs the ordinary SAS-confirmed pair() flow. The target is never
   * trusted just because mDNS advertised it: the invitation is validated
   * against the expected device id, and the normal pairing transcript is used.
   */
  async pairLanDiscovered(
    deviceIdHex: string,
    confirmSAS: (sas: string, peer: PairingPeerInfo) => boolean | Promise<boolean>,
  ): Promise<void> {
    if (!quicBridge || !this.identity) throw new Error('当前设备不支持局域网配对。');
    if (this.paused) throw new Error('同步已暂停，请恢复后再配对。');
    const idHex = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(idHex)) throw new Error('无效的设备 ID');
    const client = await this.connectUnpairedLanDevice(idHex);
    try {
      if (!client.needsPairing) throw new Error('对方已经加入设备网络，无需重新配对。');
      client.sendControl(MessageTypes.PairRequest, new Map([[1, this.settings.deviceName]]));
      // The target asks its local user before issuing an invitation, so the
      // clicker must allow for a real approval decision rather than 5 seconds.
      const deadline = Date.now() + 100_000;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('对方没有确认配对请求，请稍后重试。');
        const message = await withTimeout(
          client.receiveMessage(), remaining, '等待对方确认配对请求超时。',
        );
        if (message.kind !== SealedKind.Control) continue;
        const control = decodeControl(message.payload);
        if (control.type === MessageTypes.PairReject) throw new Error('对方拒绝了配对请求。');
        if (control.type !== MessageTypes.PairOffer) continue;
        const uri = getText(control.msg, 1);
        const parsed = parsePairingURI(uri);
        if (toHex(parsed.inviterDeviceId) !== idHex) throw new Error('对方返回的配对码无效。');
        client.close();
        await this.pair(uri, confirmSAS, {allowLocalGroup: true});
        return;
      }
    } finally {
      try { client.close(); } catch { /* best effort */ }
    }
  }

  /** Complete a background invite's SAS prompt started by a LAN click offer. */
  answerPendingJoinSas(accept: boolean): void {
    const pending = this.pendingJoinSasRequest;
    if (!pending) return;
    this.pendingJoinSasRequest = null;
    pending.resolve(accept);
    this.emit();
  }

  /**
   * A paired device scans an unpaired LAN device and starts a new local group
   * with it. The invitation is pushed over the authenticated LAN session; the
   * normal SAS-confirmed pairing transcript is still the security boundary.
   */
  async inviteLanDiscovered(deviceIdHex: string): Promise<void> {
    if (!quicBridge || !this.identity) throw new Error('当前设备不支持局域网配对。');
    if (!this.binding || !this.hasActiveGroup() || !this.state) throw new Error('请先完成配对，再邀请新设备。');
    if (this.paused) throw new Error('同步已暂停，请恢复后再邀请新设备。');
    const idHex = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(idHex)) throw new Error('无效的设备 ID');
    const client = await this.connectUnpairedLanDevice(idHex);
    try {
      if (!client.needsPairing) throw new Error('对方已经加入设备网络，无需重复邀请。');
      const invite = await this.createLocalPairingInvitation();
      this.pairingFromDiscovery = true;
      this.emit();
      client.sendControl(MessageTypes.PairOffer, new Map([[1, invite.uri]]));
      // Sending is asynchronous on the QUIC bridge. Keep the transport alive
      // until the target has read PairOffer and closes its side; otherwise
      // the final frame can be discarded and the UI says "invited" while the
      // other phone never shows the SAS prompt.
      await waitForPairingPeerClose(client, 3000);
    } finally {
      try { client.close(); } catch { /* best effort */ }
    }
  }

  /**
   * Open a NeedsPairing QUIC session to a discovered, unpaired device.
   * mDNS records only carry the listener address of the moment they were
   * published. If that port has since been replaced (the common case after the
   * target restarts its temporary listener), retry once with a freshly
   * discovered address instead of leaking the native `context deadline
   * exceeded` error to the user. Both "scan then pair" and "invite" paths share
   * this behaviour.
   */
  private async connectUnpairedLanDevice(deviceIdHex: string): Promise<QuicClient> {
    if (!quicBridge || !this.identity) throw new Error('当前设备不支持局域网配对。');
    const idHex = deviceIdHex.toLowerCase();
    const bridge = quicBridge;
    const ownerIdentity = this.identity;
    const targetId = fromHex(idHex);
    const connect = (endpoint: string) => QuicClient.connect(bridge, `quic://${endpoint}`, {
      identity: ownerIdentity, capabilities: CAPABILITIES, peerLookup: () => undefined,
      expectedServerId: targetId, allowUnpaired: true,
      handshakeTimeoutMs: 3000, dialTimeoutMs: 3000,
    });
    let address = this.cachedLanAddress(idHex);
    if (!address) address = await this.findLanPairingAddress(idHex);
    if (!address) throw new Error('本地网络中没有找到该设备。');
    try {
      return await connect(address);
    } catch (firstError) {
      // Do not keep retrying the same dead port on the next tap.
      this.lanAddressCache.delete(idHex);
      const refreshed = await this.findLanPairingAddress(idHex);
      if (!refreshed || refreshed === address) {
        console.warn('[necto] LAN pairing address refresh unchanged', firstError);
        throw new Error('连接对方设备超时。请确认对方已打开 Necto，并与本机在同一个局域网。');
      }
      try {
        return await connect(refreshed);
      } catch (retryError) {
        console.warn('[necto] LAN pairing retry failed', retryError);
        throw new Error('连接对方设备超时。请确认对方已打开 Necto，并与本机在同一个局域网。');
      }
    }
  }

  /** Ask mDNS for this target's latest address, then fall back to a full scan. */
  private async findLanPairingAddress(deviceIdHex: string): Promise<string | undefined> {
    if (nectoNative && typeof nectoNative.discoverHubQuic === 'function') {
      const found = await nectoNative.discoverHubQuic(deviceIdHex, 2000).catch(() => null);
      if (found?.address) {
        this.rememberLanAddress(deviceIdHex, found.address);
        return found.address;
      }
    }
    await this.scanLanDevices(1500).catch(() => []);
    return this.cachedLanAddress(deviceIdHex);
  }

  /**
   * Create a one-time pairing code for the shared (server) group only. Local
   * groups are created exclusively by scanning a nearby LAN device; they do
   * not expose a pairing-code entry.
   */
  async createPairingInvitation(): Promise<{uri: string; expiresAtMs: number}> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!this.identity) throw new Error('请先完成配对，再生成配对码。');
    this.prunePendingLocalGroups();
    const shared = this.groups.find(group => group.kind === 'shared' && !group.pending);
    if (!shared) {
      throw new Error('当前未连接服务器。要与附近设备配对，请使用扫描局域网设备。');
    }
    if (this.phase !== 'online') {
      throw new Error('当前未连接服务器，连接后才能生成邀请配对码。');
    }
    return this.issuePairingInvitation(shared);
  }

  /**
   * Start a fresh local group for a LAN scan and return its one-time
   * invitation. The invitation is sent only over the authenticated LAN
   * pairing session and is never shown as a copyable pairing code.
   */
  private async createLocalPairingInvitation(): Promise<{uri: string; expiresAtMs: number}> {
    await this.createLocalGroup();
    const group = this.groups.filter(candidate => candidate.kind === 'local' && candidate.pending).at(-1);
    if (!group) throw new Error('无法建立局域网配对，请确认本机已完成初始化。');
    return this.issuePairingInvitation(group);
  }

  private async issuePairingInvitation(inviteGroup: MobileRuntimeGroup): Promise<{uri: string; expiresAtMs: number}> {
    if (!this.identity) throw new Error('设备尚未完成初始化，请稍后重试。');
    if (this.paused) throw new Error('同步已暂停，请恢复后再生成配对码。');
    if (inviteGroup.kind === 'local' && this.groupPeers(inviteGroup).length >= 1) {
      throw new Error('这个局域网配对已经有两台设备，请扫描另一台局域网设备。');
    }
    const binding = inviteGroup.binding;
    const state = inviteGroup.state;
    let epoch = 0;
    for (const entry of state.keys) if (entry.epoch > epoch) epoch = entry.epoch;
    if (epoch === 0) throw new Error('本机还没有可用的设备网络密钥。');
    if (typeof nectoNative?.encodeQr !== 'function') {
      throw new Error('当前版本不支持显示二维码，请更新 Necto。');
    }
    this.pairingFromDiscovery = false;
    const now = Date.now();
    for (const pending of this.pairingServers.values()) pending.close();
    this.pairingServers.clear();
    this.invitations = [];
    const {invitation, token} = createInvitation({
      identity: this.identity,
      groupId: decodeBase64(binding.groupId),
      keyEntries: state.keys.map((entry) => ({epoch: entry.epoch, key: entry.key.slice()})),
      epoch, ttlMs: PAIRING_INVITE_TTL_MS, nowMs: now,
    });
    const parsed = hostPortFromURL(binding.url);
    const quicPortMatch = binding.quicUrl ? /:(\d+)(?:\/)?$/.exec(binding.quicUrl) : null;
    const quicPort = quicPortMatch ? Number(quicPortMatch[1]) : undefined;
    const fingerprint = blake3Parts(this.identity.ed25519Public).slice(0, 8);
    const localGroup = inviteGroup.kind === 'local';
    const uri = invitation.uri(token, {
      host: parsed?.hostPort,
      webPort: parsed?.port,
      quicPort: quicPort && quicPort > 0 && quicPort <= 65535 ? quicPort : undefined,
      fingerprint,
      ...(localGroup ? {
        // A local group has no server: omit every hub field entirely so
        // older and newer Go clients both classify the invite as LAN-only.
      } : {
        hubUrl: binding.url,
        hubQuicUrl: binding.quicUrl,
        hubDeviceId: decodeBase64(binding.deviceId),
        hubEd25519Public: decodeBase64(binding.ed25519Public),
      }),
    });
    this.invitationGroupId = inviteGroup.id;
    this.preferredInviteGroupId = null;
    this.invitations = [invitation];
    this.pairingInviteExpiresAtMs = invitation.expiresAtMs;
    if (inviteGroup.pending) inviteGroup.pendingExpiresAtMs = invitation.expiresAtMs + 60_000;
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingCandidateName = null;
    this.pairingOutcome = null;
    this.emit();
    void this.startDirectServer();
    return {uri, expiresAtMs: invitation.expiresAtMs};
  }

  /** Rate limit for LAN click-pairing: true while the device is under the per-minute cap. */
  private allowPairRequest(remoteId: string): boolean {
    const now = Date.now();
    const recent = (this.pairRequestTimes.get(remoteId) ?? []).filter(at => now - at < PAIR_REQUEST_WINDOW_MS);
    if (recent.length >= PAIR_REQUEST_LIMIT) {
      this.pairRequestTimes.set(remoteId, recent);
      return false;
    }
    recent.push(now);
    this.pairRequestTimes.set(remoteId, recent);
    return true;
  }

  cancelPairingInvitation(restartUnpaired = true): void {
    for (const pending of this.pairingServers.values()) pending.close();
    const pendingLocalId = this.invitationGroupId;
    this.invitations = [];
    this.pairingServers.clear();
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingCandidateName = null;
    this.pairingInviteExpiresAtMs = null;
    this.pairingOutcome = null;
    this.invitationGroupId = null;
    const droppedPending = this.dropPendingLocalGroup(pendingLocalId);
    this.emit();
    if (restartUnpaired && droppedPending) this.restoreUnpairedListener();
  }

  /**
   * Listen for desktop-initiated direct QUIC connections while paired. The
   * listener is independent of the hub connection: LAN sync can continue when
   * the server is offline. mDNS advertises only the bound port and identity hint;
   * every accepted connection is authenticated by HandshakeServer.
   */
  private async lanAllowedOnActiveNetwork(): Promise<boolean> {
    if (this.settings.lanEnabled === false) return false;
    const selected = this.settings.lanNetworks;
    // null keeps the legacy meaning: all active networks are allowed. An
    // explicit empty array (or turning LAN off) disables it.
    if (!Array.isArray(selected)) return true;
    if (selected.length === 0) return false;
    if (nectoNative && typeof nectoNative.listLanInterfaces === 'function') {
      try {
        const interfaces = await nectoNative.listLanInterfaces();
        const active = interfaces.filter(item => item.up && item.active);
        if (active.length > 0 && !active.some(item => selected.includes(item.id))) return false;
      } catch {
        // Older Android builds may not expose interface enumeration; keep
        // the legacy all-interfaces behaviour instead of disabling LAN.
      }
    }
    return true;
  }

  /**
   * Android can only bind the currently active network. Listen on that
   * interface's own address instead of 0.0.0.0: the wildcard socket would
   * accept VPN/cellular peers the user did not select. null keeps the legacy
   * wildcard fallback only when interface enumeration is unavailable.
   */
  private async activeLanBindAddress(): Promise<string | null> {
    if (nectoNative && typeof nectoNative.listLanInterfaces === 'function') {
      try {
        const interfaces = await nectoNative.listLanInterfaces();
        const active = interfaces.filter(item => item.up && item.active);
        const selected = this.settings.lanNetworks;
        const eligible = Array.isArray(selected)
          ? active.filter(item => selected.includes(item.id))
          : active;
        for (const iface of eligible) {
          const address = iface.addresses.find(item => !item.includes(':')) ?? iface.addresses[0];
          if (!address) continue;
          return address.includes(':') ? `[${address}]:0` : `${address}:0`;
        }
        return '';
      } catch {
        return null;
      }
    }
    return null;
  }

  private async startDirectServer(): Promise<void> {
    if (!quicBridge || !this.identity || !this.binding || !this.state) return;
    this.scheduleLocalPresenceProbe();
    if (this.paused || this.directServer || this.directStarting) return;
    if (!(await this.lanAllowedOnActiveNetwork())) return;
    if (typeof nectoNative?.advertiseQuic !== 'function') return;
    let keyEpoch = 0;
    for (const entry of this.state.keys) if (entry.epoch > keyEpoch) keyEpoch = entry.epoch;
    if (keyEpoch === 0) return;
    this.directStarting = true;
    const generation = ++this.directGeneration;
    const bindAddress = await this.activeLanBindAddress();
    if (bindAddress === '') {
      this.directStarting = false;
      return;
    }
    let server: QuicServer | null = null;
    try {
      server = await QuicServer.listen(quicBridge, bindAddress ?? '0.0.0.0:0', {
        identity: this.identity, capabilities: CAPABILITIES, keyEpoch,
        allowPairing: true,
        peerLookup: (id) => this.lanPeerKey(id),
        acceptTimeoutMs: 0, handshakeTimeoutMs: 3500,
      });
      if (generation !== this.directGeneration || this.paused) {
        await server.close().catch(() => undefined);
        return;
      }
      this.directServer = server;
      const port = portFromListenAddress(server.address);
      this.lanPort = port;
      this.emit();
      if (port > 0) {
        const fingerprint = toHex(blake3Parts(this.identity.ed25519Public).slice(0, 8));
        try {
          await nectoNative.advertiseQuic(
            toHex(this.identity.deviceId), port, fingerprint, this.settings.deviceName,
          );
        } catch (error) {
          this.error = '本地网络发现失败，请检查 Wi-Fi 后重试。';
          this.emit();
        }
      }
      void this.acceptDirectConnections(server);
    } catch (error) {
      this.error = '本地直连监听失败，请检查网络后重试。';
      this.emit();
    } finally {
      if (generation === this.directGeneration) this.directStarting = false;
      if (generation !== this.directGeneration && server && this.directServer !== server) {
        await server.close().catch(() => undefined);
      }
    }
  }

  /**
   * Ed25519 key for an inbound LAN peer. Normally the peer is in state.peers;
   * a freshly LAN-paired member is also searched in the durable admit queue,
   * because a hub DevList may replace state.peers while its MemberAdmit is
   * still in flight.
   */
  private lanPeerKey(id: Uint8Array): Uint8Array | undefined {
    for (const group of this.activeGroups()) {
      const peer = group.state.peers.find((item) => sameBytes(item.deviceId, id));
      if (peer?.idPub) return peer.idPub;
    }
    const pending = this.pendingAdmits.find((item) => sameBytes(fromHex(item.deviceId), id));
    return pending ? decodeBase64(pending.idPub) : undefined;
  }

  private clearLocalPresenceTimer(): void {
    if (this.localPresenceTimer !== null) {
      clearTimeout(this.localPresenceTimer);
      this.localPresenceTimer = null;
    }
  }

  private scheduleLocalPresenceProbe(delayMs = 0): void {
    if (this.localPresenceTimer !== null || this.paused || !this.hasActiveGroup() || !quicBridge) return;
    const timer = setTimeout(() => {
      this.localPresenceTimer = null;
      void this.probeLocalGroupPresence();
    }, delayMs);
    // Tests run under Node: do not keep the process alive solely for presence.
    (timer as unknown as {unref?: () => void}).unref?.();
    this.localPresenceTimer = timer;
  }

  /** Restart the countdown so a fresh LAN scan/resume probes immediately. */
  private kickLocalPresenceProbe(): void {
    if (this.paused || !this.hasActiveGroup() || !quicBridge) return;
    this.clearLocalPresenceTimer();
    this.scheduleLocalPresenceProbe(0);
  }

  /**
   * Keep an authenticated LAN session to every active local-group peer and
   * check each live direct session with an application Ping/Pong. The QUIC
   * idle timeout is much longer than the presence tick, so relying on it left
   * a vanished device looking online for tens of seconds. Failed pings drop
   * the session immediately; missing local links are re-established as before.
   */
  private async probeLocalGroupPresence(): Promise<void> {
    if (this.paused || !this.hasActiveGroup()) return;
    await Promise.all([...this.directSessions].map(async session => {
      if (!session.isRunning) {
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        this.refreshDirectOnlineId(toHex(session.hub.deviceId));
        return;
      }
      if (typeof session.ping !== 'function') return;
      try {
        await session.ping(LOCAL_PRESENCE_PING_TIMEOUT_MS);
      } catch {
        // A busy file upload can queue the Ping behind a chunk. If the peer
        // sent us anything recently it is still alive, so retry next tick
        // instead of tearing down a working session.
        const lastActivity = Number(session.lastPeerActivityMs ?? 0);
        if (lastActivity > 0 && Date.now() - lastActivity < LOCAL_PRESENCE_PING_TIMEOUT_MS) return;
        // The peer stopped answering. Do not wait for the OS/QUIC idle
        // timeout to notice that the socket is gone.
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        this.refreshDirectOnlineId(toHex(session.hub.deviceId));
        this.emit();
        await session.stop().catch(() => undefined);
      }
    }));
    const targets = new Set<string>();
    for (const group of this.activeGroups()) {
      if (group.kind !== 'local') continue;
      for (const peer of this.groupPeers(group)) {
        const id = toHex(peer.deviceId);
        // A relay session from a shared group must not hide a missing LAN
        // link for a local-paired peer.
        if (!this.liveDirectSession(peer.deviceId, false)) targets.add(id);
      }
    }
    await Promise.all([...targets].map(async id => {
      if (this.paused || this.localPresenceProbing.has(id)) return;
      this.localPresenceProbing.add(id);
      try {
        await this.connectPeer(id, undefined, false);
      } catch {
        // The peer is offline or no longer on this LAN. Retry next tick.
      } finally {
        this.localPresenceProbing.delete(id);
      }
    }));
    if (!this.paused && this.hasActiveGroup()) {
      this.scheduleLocalPresenceProbe(LOCAL_PRESENCE_INTERVAL_MS);
    }
  }

  private async stopDirectServer(): Promise<void> {
    this.clearLocalPresenceTimer();
    this.directGeneration++;
    this.directStarting = false;
    await this.stopUnpairedPairServer();
    this.stopRelayListener();
    // Invitations are in-memory capabilities tied to this listener. Stopping
    // the listener (pause, revoke, foreground-service stop) invalidates them.
    for (const pending of this.pairingServers.values()) pending.close();
    this.invitations = [];
    this.pairingServers.clear();
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingCandidateName = null;
    this.pairingInviteExpiresAtMs = null;
    this.pairingOutcome = null;
    const server = this.directServer;
    this.directServer = null;
    const sessions = [...this.directSessions];
    this.directSessions.clear();
    this.directSessionOrigins.clear();
    this.directOnlineIds.clear();
    await Promise.allSettled(sessions.map((session) => session.stop()));
    if (typeof nectoNative?.stopAdvertiseQuic === 'function') {
      try { await nectoNative.stopAdvertiseQuic(); } catch { /* best effort */ }
    }
    if (server) await server.close().catch(() => undefined);
    if (this.lanPort !== 0) {
      this.lanPort = 0;
      this.emit();
    }
  }

  /**
   * While unpaired, listen for a LAN click-pairing request. The handshake is
   * authenticated with this device's identity but marked NeedsPairing; a
   * MsgPairRequest asks us to create a local group and return a one-time
   * invitation. The normal PairHello/SAS/PairConfirm flow follows.
   */
  private async startUnpairedPairServer(): Promise<void> {
    if (!quicBridge || !this.identity || this.binding || this.paused) return;
    if (this.unpairedServer || this.unpairedStarting) return;
    if (typeof nectoNative?.advertiseQuic !== 'function') return;
    if (!(await this.lanAllowedOnActiveNetwork())) return;
    this.unpairedStarting = true;
    const generation = ++this.unpairedGeneration;
    const bindAddress = await this.activeLanBindAddress();
    if (bindAddress === '') {
      this.unpairedStarting = false;
      return;
    }
    let server: QuicServer | null = null;
    try {
      server = await QuicServer.listen(quicBridge, bindAddress ?? '0.0.0.0:0', {
        identity: this.identity, capabilities: CAPABILITIES,
        keyEpoch: 0, allowPairing: true,
        peerLookup: () => undefined, acceptTimeoutMs: 0, handshakeTimeoutMs: 3500,
      });
      if (generation !== this.unpairedGeneration || this.binding || this.paused) {
        await server.close().catch(() => undefined);
        return;
      }
      this.unpairedServer = server;
      const port = portFromListenAddress(server.address);
      if (port > 0) {
        const fingerprint = toHex(blake3Parts(this.identity.ed25519Public).slice(0, 8));
        try {
          await nectoNative.advertiseQuic(
            toHex(this.identity.deviceId), port, fingerprint, this.settings.deviceName,
          );
        } catch {
          // Discovery failure must not prevent the direct listener from
          // working when the address is known from another path.
        }
      }
      void this.acceptUnpairedPairConnections(server);
    } catch (error) {
      console.warn('[necto] unpaired LAN pairing listener unavailable', error);
    } finally {
      if (generation === this.unpairedGeneration) this.unpairedStarting = false;
      if (server && this.unpairedServer !== server) {
        await server.close().catch(() => undefined);
      }
    }
  }

  private async stopUnpairedPairServer(): Promise<void> {
    this.unpairedGeneration++;
    this.unpairedStarting = false;
    const server = this.unpairedServer;
    this.unpairedServer = null;
    if (typeof nectoNative?.stopAdvertiseQuic === 'function') {
      try { await nectoNative.stopAdvertiseQuic(); } catch { /* best effort */ }
    }
    if (server) await server.close().catch(() => undefined);
  }

  private async acceptUnpairedPairConnections(server: QuicServer): Promise<void> {
    while (this.unpairedServer === server) {
      let transport: QuicClient;
      try {
        transport = await server.accept();
      } catch {
        if (this.unpairedServer !== server) return;
        await new Promise(resolve => setTimeout(resolve, 250));
        continue;
      }
      if (this.unpairedServer !== server) {
        transport.close();
        return;
      }
      if (!transport.result.needsPairing) {
        transport.close();
        continue;
      }
      void this.handleUnpairedPairRequest(transport);
    }
  }

  private async handleUnpairedPairRequest(transport: QuicClient): Promise<void> {
    try {
      const message = await transport.receiveMessage();
      if (message.kind !== SealedKind.Control) return;
      const control = decodeControl(message.payload);
      if (control.type === MessageTypes.PairOffer) {
        if (this.binding) return;
        const uri = getText(control.msg, 1);
        const parsed = parsePairingURI(uri);
        if (toHex(parsed.inviterDeviceId) !== toHex(transport.result.peerDeviceId)) return;
        void (async () => {
          try {
            await this.pair(uri, (sas, peer) => new Promise<boolean>(resolve => {
              this.pendingJoinSasRequest = {
                sas,
                inviterName: peer?.name,
                inviterId: peer?.deviceId ? toHex(peer.deviceId) : undefined,
                resolve,
              };
              this.emit();
            }), {allowLocalGroup: true});
          } catch (error) {
            console.warn('[necto] invited LAN pairing failed', error);
          } finally {
            this.pendingJoinSasRequest = null;
            this.emit();
          }
        })();
        return;
      }
      if (control.type !== MessageTypes.PairRequest) return;
      const requesterId = toHex(transport.result.peerDeviceId);
      if (!this.allowPairRequest(requesterId)) {
        transport.sendControl(MessageTypes.PairReject, new Map());
        return;
      }
      const requesterName = getText(control.msg, 1) || '';
      if (!(await this.requestLanPairApproval(requesterId, requesterName))) {
        transport.sendControl(MessageTypes.PairReject, new Map());
        return;
      }
      await this.stopUnpairedPairServer();
      const invite = await this.createLocalPairingInvitation();
      this.pairingFromDiscovery = true;
      this.emit();
      transport.sendControl(MessageTypes.PairOffer, new Map([[1, invite.uri]]));
      await waitForPairingPeerClose(transport, 3000);
    } catch (error) {
      console.warn('[necto] unpaired click-pairing request failed', error);
    } finally {
      try { transport.close(); } catch { /* best effort */ }
    }
  }

  /**
   * Stay reachable through the server relay. Each listener accepts one circuit;
   * after accept the runtime immediately registers a fresh listener, so a
   * single lost/denied peer never disables the fallback path.
   */
  private async startRelayListener(): Promise<void> {
    if (!quicBridge || !this.identity || !this.binding || !this.state) return;
    if (this.paused || this.relayStarting || this.relayListener) return;
    if (!this.binding.quicUrl) return;
    let keyEpoch = 0;
    for (const entry of this.state.keys) if (entry.epoch > keyEpoch) keyEpoch = entry.epoch;
    if (keyEpoch === 0) return;
    this.relayStarting = true;
    const generation = ++this.relayGeneration;
    let listener: RelayListener | null = null;
    let accepted = false;
    try {
      const hub = storedToHub(this.binding);
      const binding = this.binding;
      if (!binding.quicUrl) return;
      listener = await RelayListener.connect(quicBridge, binding.quicUrl, {
        identity: this.identity, capabilities: CAPABILITIES,
        keyEpoch, serverDeviceId: hub.deviceId, serverPublicKey: hub.ed25519Public,
        peerLookup: (id) => {
          const peers = this.state?.peers ?? [];
          return peers.find((peer) => sameBytes(peer.deviceId, id))?.idPub;
        },
        handshakeTimeoutMs: 3500, dialTimeoutMs: 3500,
      });
      if (generation !== this.relayGeneration || this.paused) {
        listener.close();
        return;
      }
      this.relayListener = listener;
      const transport = await listener.accept();
      if (generation !== this.relayGeneration || this.paused) {
        transport.close();
        return;
      }
      this.relayListener = null;
      accepted = true;
      this.relayBackoffMs = RECONNECT_MIN_MS;
      void this.attachDirectTransport(transport).catch((error) => {
        console.warn('[necto] relay peer session failed', error);
        try { transport.close(); } catch { /* ignore */ }
      });
    } catch (error) {
      if (this.relayListener === listener) this.relayListener = null;
      if (generation === this.relayGeneration && !this.paused) {
        console.warn('[necto] relay listener unavailable', error);
        this.scheduleRelayRetry(generation);
      }
    } finally {
      if (generation === this.relayGeneration) this.relayStarting = false;
    }
    if (accepted && generation === this.relayGeneration && !this.paused) {
      void this.startRelayListener();
    }
  }

  private scheduleRelayRetry(generation: number): void {
    if (this.relayRetryTimer !== null || generation !== this.relayGeneration || this.paused) return;
    const delay = this.relayBackoffMs;
    this.relayBackoffMs = Math.min(this.relayBackoffMs * 2, RECONNECT_MAX_MS);
    this.relayRetryTimer = setTimeout(() => {
      this.relayRetryTimer = null;
      if (generation === this.relayGeneration && !this.paused) void this.startRelayListener();
    }, delay);
  }

  private stopRelayListener(): void {
    this.relayGeneration++;
    this.relayStarting = false;
    if (this.relayRetryTimer !== null) {
      clearTimeout(this.relayRetryTimer);
      this.relayRetryTimer = null;
    }
    const listener = this.relayListener;
    this.relayListener = null;
    if (listener) {
      try { listener.close(); } catch { /* best effort */ }
    }
  }

  private async acceptDirectConnections(server: QuicServer): Promise<void> {
    while (this.directServer === server) {
      let transport: QuicClient;
      try {
        transport = await server.accept();
      } catch (error) {
        if (this.directServer !== server) return;
        console.warn('[necto] local direct accept failed', error);
        this.error = '本地直连接入失败，请检查网络后重试。';
        this.emit();
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (this.directServer !== server) { transport.close(); return; }
      if (transport.result.needsPairing) {
        void this.handlePairingTransport(transport);
        continue;
      }
      void this.attachDirectTransport(transport).catch(() => {
        this.error = '本地直连会话失败，请稍后重试。';
        this.emit();
        transport.close();
      });
    }
  }

  /**
   * A LAN candidate completed the direct handshake with NeedsPairing set.
   * Only Pair* controls are accepted on this connection; the invitation token
   * and the six-digit SAS are the same as in the hub-relayed pairing flow.
   */
  private async handlePairingTransport(transport: QuicClient): Promise<void> {
    if (!this.identity) { transport.close(); return; }
    let server: PairingServer | null = null;
    let candidateId = '';
    // A candidate that never completes PairConfirm cannot hold this session
    // open forever. Before PairHello, allow the same 65 seconds as before;
    // once an invitation is claimed, let the SAS prompt stay open until that
    // invitation's own deadline (which can be up to five minutes).
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const armDeadline = (delayMs: number): void => {
      if (deadline !== null) clearTimeout(deadline);
      deadline = setTimeout(() => {
        try { transport.close(); } catch { /* best effort */ }
      }, Math.max(0, delayMs));
    };
    armDeadline(65_000);
    const now = Date.now();
    this.invitations = this.invitations.filter((item) => item.eligible(now) ||
      (item.expiresAtMs > now - 60_000));
    const reject = (candidate: Uint8Array, reason: PairRejectReason): void => {
      const body = encodePairReject({
        candidateDeviceId: candidate, inviterDeviceId: this.identity!.deviceId, reason,
      });
      transport.sendControl(MessageTypes.PairReject, asMap(decodeCbor(body)));
    };
    const fail = (message = PAIRING_INVITE_FAILED): void => {
      if (candidateId) this.pairingServers.delete(candidateId);
      this.syncPairingPrompt();
      // The invitation was claimed by this candidate; the code is spent even
      // though pairing did not finish, so close the card like the desktop.
      this.invitations = [];
      this.pairingInviteExpiresAtMs = null;
      const pendingLocalId = this.invitationGroupId;
      this.invitationGroupId = null;
      const droppedPending = this.dropPendingLocalGroup(pendingLocalId);
      this.setPairingOutcome('danger', message);
      this.emit();
      // The host is unpaired again: make it discoverable for a fresh request.
      if (droppedPending) this.restoreUnpairedListener();
    };
    try {
      for (;;) {
        const message = await transport.receiveMessage();
        if (message.kind !== SealedKind.Control) break;
        const control = decodeControl(message.payload);
        if (control.type === MessageTypes.PairRequest) {
          // A remote that keeps requesting codes cannot grow the invitation
          // list: at most PAIR_REQUEST_LIMIT per device per minute.
          const requesterId = toHex(transport.result.peerDeviceId);
          if (!this.allowPairRequest(requesterId)) continue;
          const requesterName = getText(control.msg, 1) || '';
          // An invitation contains the current group key. Never answer a
          // remote click-pairing request without the local user's explicit
          // approval bound to this authenticated device id.
          if (!(await this.requestLanPairApproval(requesterId, requesterName))) {
            transport.sendControl(MessageTypes.PairReject, new Map());
            continue;
          }
          try {
            const invite = await this.createLocalPairingInvitation();
            this.pairingFromDiscovery = true;
            this.emit();
            transport.sendControl(MessageTypes.PairOffer, new Map([[1, invite.uri]]));
          } catch (error) {
            console.warn('[necto] LAN click-pairing invitation failed', error);
          }
          continue;
        }
        if (control.type === MessageTypes.PairHello) {
          if (server) break;
          let hello: ReturnType<typeof decodePairHello>;
          try {
            hello = decodePairHello(encodeCbor(control.msg));
          } catch {
            break;
          }
          const invitation = this.invitations.find((item) => item.matchesToken(hello.joinToken));
          console.warn('[necto] LAN pairing hello', toHex(hello.deviceId), 'invitation=' + Boolean(invitation));
          if (!invitation) break;
          const helloCandidateId = toHex(hello.deviceId);
          const previous = this.pairingServers.get(helloCandidateId);
          let reopened = false;
          if (!invitation.eligible(Date.now())) {
            // The same authenticated candidate may retry after its first
            // connection dropped (for example after falling back from the
            // server relay to LAN). Its original pending session still owns
            // this invitation, so issue a fresh PairAccept/SAS for it.
            if (previous && previous.server.usesInvitation(invitation) &&
                invitation.reopenForRetry(hello.deviceId, Date.now())) {
              reopened = true;
            } else {
              console.warn('[necto] LAN pairing invitation not eligible');
              reject(hello.deviceId, Date.now() >= invitation.expiresAtMs
                ? PairRejectReason.InvitationExpired
                : PairRejectReason.InvitationUsed);
              break;
            }
          }
          let next: PairingServer;
          try {
            next = new PairingServer({
              identity: this.identity,
              invitation,
              peerEd25519Public: transport.result.peerEd25519Public,
              name: this.settings.deviceName, platform: 3,
              nowMs: () => Date.now(),
            });
            const accept = next.handleHello(encodeCbor(control.msg));
            transport.sendControl(MessageTypes.PairAccept, asMap(decodeCbor(accept)));
            console.warn('[necto] LAN pairing accept sent', toHex(hello.deviceId));
          } catch (error) {
            if (reopened) invitation.restoreClaim(hello.deviceId);
            console.warn('[necto] LAN pairing hello failed', error);
            break;
          }
          server = next;
          candidateId = helloCandidateId;
          this.pairingServers.set(candidateId, {
            server: next, sas: next.sas(), name: hello.name,
            close: () => { try { transport.close(); } catch { /* best effort */ } },
          });
          armDeadline(invitation.expiresAtMs - Date.now());
          // Stop the superseded session after replacing the map entry, so its
          // finally block cannot clear the freshly retried pairing.
          if (previous) previous.close();
          this.syncPairingPrompt();
          this.emit();
          continue;
        }
        if (control.type === MessageTypes.PairConfirm) {
          if (!server) break;
          // "关闭配对码" wins over a confirmation that arrives afterwards.
          if (this.pairingServers.get(candidateId)?.server !== server) break;
          let result: PairingResult;
          try {
            result = server.handleConfirm(encodeCbor(control.msg));
            console.warn('[necto] LAN pairing confirm received', toHex(result.peerDeviceId));
          } catch (error) {
            console.warn('[necto] LAN pairing confirm failed', error);
            break;
          }
          await this.handleLanPaired(result, transport.result.capabilities);
          console.warn('[necto] LAN pairing completed', candidateId, 'peers=' + (this.state?.peers.length ?? -1));
          this.pairingServers.delete(candidateId);
          this.syncPairingPrompt();
          // Keep the consumed invitation until its expiry so another phone
          // that scans the same (already used) code gets an explicit
          // "already used" rejection instead of a 60-second timeout. A later
          // createPairingInvitation() prunes it together with other old codes.
          this.pairingInviteExpiresAtMs = null;
          this.setPairingOutcome('success', PAIRING_INVITE_SUCCESS);
          this.emit();
          return;
        }
        if (control.type === MessageTypes.PairReject) {
          if (server && candidateId && this.pairingServers.get(candidateId)?.server === server) {
            let canceled = false;
            try {
              canceled = decodePairReject(encodeCbor(control.msg)).reason === PairRejectReason.Canceled;
            } catch {
              // Malformed reject: keep the generic "pairing did not finish" copy.
            }
            fail(canceled ? PAIRING_INVITE_DECLINED : PAIRING_INVITE_FAILED);
          }
          return;
        }
        break;
      }
    } catch (error) {
      console.warn('[necto] LAN pairing session ended', error);
      if (server && candidateId && this.pairingServers.get(candidateId)?.server === server) {
        fail();
      }
    } finally {
      if (deadline !== null) clearTimeout(deadline);
      if (server && candidateId && this.pairingServers.get(candidateId)?.server === server) {
        fail();
      }
      transport.close();
    }
  }

  /** Persist a member confirmed over LAN and queue its hub MemberAdmit. */
  private async handleLanPaired(result: PairingResult, capabilities: number | bigint): Promise<void> {
    if (!this.state || !this.identity) return;
    const deviceIdHex = toHex(result.peerDeviceId);
    const targetGroup = (this.invitationGroupId && this.groupById(this.invitationGroupId)) ||
      this.primaryGroup();
    if (!targetGroup) return;
    if (targetGroup.kind === 'local' &&
        this.groupPeers(targetGroup).some(peer => !sameBytes(peer.deviceId, result.peerDeviceId))) {
      throw new Error('局域网配对最多只能有两台设备');
    }
    // The second device is now persisted: an invitation-only group becomes a
    // real, durable local group.
    targetGroup.pending = false;
    targetGroup.pendingExpiresAtMs = undefined;
    this.removedPeerIds.delete(deviceIdHex);
    const peerName = result.peerName || 'Paired device';
    const peerPlatform = result.peerPlatform ?? 0;
    const peer: DevicePeerRecord = {
      deviceId: result.peerDeviceId.slice(),
      name: peerName,
      online: true,
      platform: peerPlatform,
      capabilities: typeof capabilities === 'bigint' ? Number(capabilities) : capabilities,
      idPub: result.peerEd25519Public.slice(),
      xPub: result.peerX25519Public.slice(),
    };
    targetGroup.state = {
      ...targetGroup.state,
      peers: [...targetGroup.state.peers.filter((entry) => !sameBytes(entry.deviceId, peer.deviceId)), peer],
      revokedPeerIds: [...this.removedPeerIds].sort(),
    };
    if (targetGroup.kind === 'shared') {
      const item: PendingMemberAdmit = {
        deviceId: deviceIdHex,
        idPub: encodeBase64(result.peerEd25519Public),
        xPub: encodeBase64(result.peerX25519Public),
        name: peerName, platform: peerPlatform,
        capabilities: typeof capabilities === 'bigint' ? Number(capabilities) : capabilities,
        joinedAtMs: Date.now(),
      };
      // Queue the admit BEFORE the first await. A hub state event arriving
      // during the storage write replaces the peer list; applySessionState
      // re-adds every queued member, so this ordering is what keeps the new
      // peer (and its idPub for the direct handshake) from being dropped.
      this.pendingAdmits = [
        ...this.pendingAdmits.filter((pending) => pending.deviceId !== deviceIdHex), item,
      ];
    }
    for (const session of this.directSessions) session.mergePeers(this.allPeers());
    // The target side created its pending local group before this confirmation;
    // sessions opened earlier (for example for an existing shared pairing)
    // must learn the now-active group's keys and dissolution-notice allowlist.
    this.pushGroupKeysToSessions();
    await this.persistGroups();
    if (targetGroup.kind === 'shared') {
      await AsyncStorage.setItem(PENDING_ADMITS_KEY, JSON.stringify(this.pendingAdmits));
    }
    this.emit();
    if (targetGroup.kind === 'shared') this.flushPendingAdmits();
    this.kickLocalPresenceProbe();
  }

  /** Send queued MemberAdmits over an active hub session (idempotent). */
  private flushPendingAdmits(): void {
    const session = this.session;
    if (!session || this.phase !== 'online' || this.pendingAdmits.length === 0) return;
    for (const item of this.pendingAdmits) {
      try {
        session.admitMember({
          deviceId: fromHex(item.deviceId), idPub: decodeBase64(item.idPub),
          xPub: decodeBase64(item.xPub), name: item.name, platform: item.platform,
          capabilities: item.capabilities, joinedAtMs: item.joinedAtMs,
        });
      } catch (error) {
        console.warn('[necto] send MemberAdmit failed', error);
      }
    }
  }

  /** A hub DevList is authoritative: stop retrying admits it already includes. */
  private handleDevicesFromHub(peers: DevicePeerRecord[]): void {
    const before = this.pendingAdmits.length;
    this.pendingAdmits = this.pendingAdmits.filter((pending) => {
      const id = fromHex(pending.deviceId);
      return !peers.some((peer) => sameBytes(peer.deviceId, id));
    });
    if (this.pendingAdmits.length !== before) {
      void AsyncStorage.setItem(PENDING_ADMITS_KEY, JSON.stringify(this.pendingAdmits)).catch(() => undefined);
      this.emit();
    }
  }

  private forgetPendingAdmit(deviceIdHex: string): void {
    const before = this.pendingAdmits.length;
    this.pendingAdmits = this.pendingAdmits.filter(item => item.deviceId.toLowerCase() !== deviceIdHex);
    if (this.pendingAdmits.length !== before) {
      void AsyncStorage.setItem(PENDING_ADMITS_KEY, JSON.stringify(this.pendingAdmits)).catch(() => undefined);
    }
  }

  /** Drop a just-removed peer from the local view even if a pending-admit
   * reapply briefly put it back while the hub's DevList was processed. */
  private dropRemovedPeerFromView(deviceIdHex: string): void {
    if (!this.state) return;
    const target = fromHex(deviceIdHex);
    this.state = {
      ...this.state,
      peers: this.state.peers.filter(peer => !sameBytes(peer.deviceId, target)),
      revokedPeerIds: [...new Set([...(this.state.revokedPeerIds ?? []), deviceIdHex])].sort(),
    };
    this.directOnlineIds.delete(deviceIdHex);
    for (const session of [...this.directSessions]) {
      session.markPeerRevoked(target);
      session.mergePeers(this.state.peers);
      if (sameBytes(session.hub.deviceId, target)) {
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        void session.stop().catch(() => undefined);
      }
    }
  }

  private async attachDirectTransport(transport: MemberTransport): Promise<DeviceSession> {
    if (!this.identity || !this.binding || !this.state) {
      transport.close();
      throw new Error('请先完成配对，或等待 Necto 完成初始化。');
    }
    let session: DeviceSession | null = null;
    const directPeerId = toHex(transport.result.peerDeviceId);
    session = await DeviceSession.connect({
      identity: this.identity,
      hub: {
        url: '', deviceId: transport.result.peerDeviceId,
        ed25519Public: transport.result.peerEd25519Public, groupId: decodeBase64(this.binding.groupId),
      },
      keys: this.state.keys, groupKeySets: this.groupKeySets(), groupMembers: this.groupMemberSets(),
      isGroupMember: (groupId, sender) => this.isGroupMemberInGroup(groupId, sender), nextSeq: this.state.nextSeq,
      originSeqs: this.state.originSeqs,
      seenMessageIds: this.state.seenMessageIds, seenEventIds: this.state.seenEventIds,
      peers: this.allPeers(), revokedPeerIds: [...this.removedPeerIds], capabilities: CAPABILITIES,
      deviceName: this.settings.deviceName, platform: 3, transport, directPeer: true,
      localGroupIds: this.activeGroups().filter(group => group.kind === 'local').map(group => toHex(decodeBase64(group.id))),
      acceptedClipKinds: ACCEPTED_CLIP_KINDS,
      maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
      autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
      ...this.policyReceiverOption(),
      fileResumeStore: this.fileResumeStore,
      onClip: (record) => this.handleIncomingClip(record),
      onItemState: (state, context) => this.handleRemoteItemState(state, context),
      onClipAck: (record) => this.handleRemoteClipAck(record),
      onFileReceived: (record) => this.handleIncomingFile(record),
      onNotificationReply: (record) => this.handleNotificationReply(record),
      onStateChange: (state) => this.handleDirectStateChange(state),
      onDevicesChanged: (peers, authoritative) => this.handleDirectDevicesChanged(peers, authoritative),
      onLocalGroupLeave: (groupId) => { void this.handleLocalGroupLeave(groupId); },
      onError: (error) => {
        if (session) {
          this.directSessions.delete(session);
          this.directSessionOrigins.delete(session);
        }
        this.refreshDirectOnlineId(directPeerId);
        if (session) void session.stop().catch(() => undefined);
        // A peer closing a direct session is routine: the desktop connection
        // probe, for example, closes right after its Ping/Pong check. The hub
        // session is unaffected, so only real direct-session errors belong in
        // the global error banner.
        if (!isPeerClosedError(error)) {
          this.error = '本地直连出错，请稍后重试。';
          this.emit();
        }
      },
      onStopped: () => {
        if (session) {
          this.directSessions.delete(session);
          this.directSessionOrigins.delete(session);
        }
        this.refreshDirectOnlineId(directPeerId);
        this.emit();
      },
    });
    this.directSessions.add(session);
    this.directOnlineIds.add(directPeerId);
    session.start();
    this.emit();
    this.announcePeerPolicyTo(session, transport.result.peerDeviceId);
    void this.flushPendingLocalText();
    void this.flushItemStateOutbox();
    return session;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.paused || !this.binding || this.reconnectTimer !== null) return;
    if (isLocalOnlyBinding(this.binding)) return;
    const pausedUntil = this.settings.reconnectPausedUntilMs;
    const waitForPause = pausedUntil - Date.now();
    if (waitForPause > 0) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.backoffMs = RECONNECT_MIN_MS;
        this.settings = {...this.settings, reconnectPausedUntilMs: 0};
        void AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
        this.emit();
        void this.connect();
      }, waitForPause);
      return;
    }
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private async openTransport(): Promise<{kind: TransportKind; client: MemberTransport}> {
    if (!this.identity || !this.binding) throw new Error('请先完成配对。');
    const hub = storedToHub(this.binding);
    const peerLookup = (id: Uint8Array) =>
      sameBytes(id, hub.deviceId) ? hub.ed25519Public : undefined;
    const diagnostics: string[] = [];

    if (this.binding.quicUrl && quicBridge) {
      try {
        const client = await QuicClient.connect(quicBridge, this.binding.quicUrl, {
          identity: this.identity, capabilities: CAPABILITIES, peerLookup,
          expectedServerId: hub.deviceId, allowUnpaired: false,
          handshakeTimeoutMs: 3500, dialTimeoutMs: 3500,
        });
        return {kind: 'quic', client};
      } catch (error) {
        if (isRevokedError(error)) throw error;
        // UDP blocked, stale port, or no QUIC listener: try mDNS, then WSS.
        diagnostics.push(`direct-quic: ${errorText(error)}`);
      }
    }
    if (quicBridge && nectoNative && typeof nectoNative.discoverHubQuic === 'function') {
      try {
        const found = await nectoNative.discoverHubQuic(toHex(storedToHub(this.binding).deviceId), 2000);
        if (found) {
          const endpoint = `quic://${found.address}`;
          try {
            const client = await QuicClient.connect(quicBridge, endpoint, {
              identity: this.identity, capabilities: CAPABILITIES, peerLookup,
              expectedServerId: hub.deviceId, allowUnpaired: false,
              handshakeTimeoutMs: 3500, dialTimeoutMs: 3500,
            });
            // The mDNS hit is only an address hint; the handshake above pinned
            // the expected server device_id. Save the working endpoint.
            this.binding.quicUrl = endpoint;
            void AsyncStorage.setItem(BINDING_KEY, JSON.stringify(this.binding)).catch(() => undefined);
            return {kind: 'quic', client};
          } catch (error) {
            if (isRevokedError(error)) throw error;
            diagnostics.push(`lan-quic: ${errorText(error)}`);
          }
        }
      } catch (error) {
        if (isRevokedError(error)) throw error;
        diagnostics.push(`lan-discovery: ${errorText(error)}`);
      }
    }
    if (diagnostics.length > 0) console.warn('[necto] QUIC unavailable; trying WSS fallback', diagnostics);
    try {
      const client = await WssClient.connect(this.binding.url, {
        identity: this.identity, capabilities: CAPABILITIES, peerLookup,
        expectedServerId: hub.deviceId, allowUnpaired: false,
      });
      return {kind: 'wss', client};
    } catch (error) {
      console.warn('[necto] WSS fallback failed', [...diagnostics, `wss: ${errorText(error)}`]);
      throw error;
    }
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.paused || !this.binding || !this.identity || !this.state) return;
    if (isLocalOnlyBinding(this.binding)) {
      this.phase = 'offline';
      this.error = null;
      this.emit();
      return;
    }
    this.connecting = true;
    this.clearReconnectTimer();
    if (this.phase === 'error') this.phase = 'connecting';
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    // pause()/stopSession()/pair() bump the counter; a dial that completes
    // afterwards must not attach a live session over the paused/stopped state.
    const generation = ++this.connectGeneration;
    const stale = (): boolean => generation !== this.connectGeneration || this.paused;

    let transport: MemberTransport | null = null;
    let attached: DeviceSession | null = null;
    try {
      const opened = await this.openTransport();
      transport = opened.client;
      if (stale()) {
        try { transport.close(); } catch { /* ignore */ }
        return;
      }
      const session = await DeviceSession.connect({
        identity: this.identity,
        hub: storedToHub(this.binding),
        keys: this.state.keys, groupKeySets: this.groupKeySets(), groupMembers: this.groupMemberSets(),
        isGroupMember: (groupId, sender) => this.isGroupMemberInGroup(groupId, sender),
        nextSeq: this.state.nextSeq,
        originSeqs: this.state.originSeqs,
        // Envelopes the previous connection queued without an EnvelopeAck.
        outbox: this.state.outbox,
        seenMessageIds: this.state.seenMessageIds,
        seenEventIds: this.state.seenEventIds,
        peers: this.allPeers(),
        revokedPeerIds: [...this.removedPeerIds],
        capabilities: CAPABILITIES,
        deviceName: this.settings.deviceName,
        platform: 3,
        transport: opened.client,
        acceptedClipKinds: ACCEPTED_CLIP_KINDS,
        maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
        autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
        ...this.policyReceiverOption(),
        onClip: (record: DeviceClipRecord) => this.handleIncomingClip(record),
        onItemState: (state, context) => this.handleRemoteItemState(state, context),
        onClipAck: (record: DeviceClipAck) => this.handleRemoteClipAck(record),
        onNotificationReply: (record: DeviceNotificationReply) => this.handleNotificationReply(record),
        onFileReceived: (record: DeviceFileRecord) => this.handleIncomingFile(record),
        onStateChange: (state: DeviceSessionState) => this.handleStateChange(state),
        onDevicesChanged: (peers) => this.handleDevicesFromHub(peers),
        onError: (error: Error) => this.handleSessionError(attached, error),
      });
      attached = session;
      if (stale()) {
        // The dial outlived a pause/stop; discard the session it produced.
        await session.stop().catch(() => undefined);
        return;
      }
      this.session = session;
      this.transportKind = opened.kind;
      this.phase = 'online';
      this.error = null;
      this.backoffMs = RECONNECT_MIN_MS;
      this.emit();
      session.start();
      void this.flushPendingLocalText();
      void this.flushItemStateOutbox();
      for (const peer of this.state.peers) {
        if (!sameBytes(peer.deviceId, this.identity.deviceId)) {
          this.announcePeerPolicyTo(session, peer.deviceId);
        }
      }
      this.flushPendingAdmits();
      void this.drainPendingShares();
      void this.drainPendingNotifications();
    } catch (error) {
      if (transport) {
        try { transport.close(); } catch { /* ignore */ }
      }
      if (stale()) return;
      if (isRevokedError(error)) {
        await this.handleRevoked(error);
        return;
      }
      console.warn('[necto] hub connection failed', error);
      this.error = friendlyConnectionError(error);
      this.phase = this.binding ? 'offline' : 'unpaired';
      this.emit();
      this.scheduleReconnect();
    } finally {
      if (generation === this.connectGeneration) this.connecting = false;
    }
  }

  /**
   * The hub rejected this device because its membership was revoked. Drop all
   * group-specific state and return to the pairing screen; the identity and
   * local history stay on the device for a future pairing.
   */
  private async handleRevoked(cause: unknown, groupId?: string): Promise<void> {
    this.connectGeneration += 1;
    this.clearReconnectTimer();
    await this.stopSession();
    await this.stopDirectServer();
    // Revocation is group-scoped: only the named group (or the shared group
    // when the hub revoked this device) is removed. Local-pair groups remain
    // usable and keep their history.
    let removedGroups: MobileRuntimeGroup[];
    if (groupId) {
      const removedKey = canonicalGroupKey(groupId);
      removedGroups = this.groups.filter(group => this.groupHex(group) === removedKey);
    } else if (this.groups.some(group => group.kind === 'shared')) {
      removedGroups = this.groups.filter(group => group.kind === 'shared');
    } else {
      removedGroups = [...this.groups];
    }
    const removedGroupIds = new Set(removedGroups.map(group => group.id));
    this.groups = this.groups.filter(group => !removedGroupIds.has(group.id));
    this.purgeGroupReferences(new Set(removedGroups.map(group => this.groupHex(group))));
    this.selectPrimaryGroup();
    if (this.groups.length > 0) {
      this.transportKind = null;
      this.revoked = false;
      this.phase = 'offline';
      this.error = null;
      await this.persistGroups();
      await AsyncStorage.multiSet([
        [SETTINGS_KEY, JSON.stringify(this.settings)],
        [REVOKED_KEY, '0'],
      ]).catch(() => undefined);
      try { await nectoNative?.startService(); } catch { /* best effort */ }
      await this.startDirectServer();
      if (this.primaryGroup()?.kind === 'shared') void this.connect();
      this.emit();
      return;
    }
    try { await nectoNative?.stopService(); } catch { /* best effort */ }
    this.history = [];
    this.settings = {
      ...this.settings,
      peerPermissions: {},
      syncPermissions: {...DEFAULT_SYNC_PERMISSIONS},
    };
    this.routeMemory = {};
    this.lanSeenIds.clear();
    this.lanAddressCache.clear();
    this.pendingAdmits = [];
    this.removedPeerIds.clear();
    this.transportKind = null;
    this.revoked = true;
    this.phase = 'unpaired';
    this.error = REVOKED_MESSAGE;
    await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY, ROUTE_MEMORY_KEY, PENDING_ADMITS_KEY]).catch(() => undefined);
    await AsyncStorage.multiSet([
      [HISTORY_KEY, '[]'],
      [SETTINGS_KEY, JSON.stringify(this.settings)],
      [REVOKED_KEY, '1'],
    ]).catch(() => undefined);
    if (nectoNative?.historyReplaceAll) {
      void nectoNative.historyReplaceAll('[]').catch(() => undefined);
    }
    console.warn('[necto] device membership was revoked', errorText(cause));
    this.emit();
  }

  private handleStateChange(state: DeviceSessionState): void {
    this.applySessionState(state, true);
  }

  private handleDirectStateChange(state: DeviceSessionState): void {
    // Direct sessions are still allowed to carry explicit removal tombstones,
    // but they may never expand a local pair beyond the two members persisted
    // at pairing time. Local-group membership is authoritative in the group
    // registry, not in a peer-supplied roster.
    for (const id of state.revokedPeerIds ?? []) this.removedPeerIds.add(id);
    this.applySessionState(state, false);
    void this.flushPendingLocalText();
  }

  /**
   * A local roster no longer becomes authoritative merely because a peer set
   * include_offline=true. Removed members arrive as explicit tombstones and
   * are merged by handleDirectStateChange before this callback runs. Treating
   * an omission as deletion here would let a stale/partial view evict a live
   * member again.
   */
  private handleDirectDevicesChanged(_peers: DevicePeerRecord[], _authoritative?: boolean): void {
    return;
  }

  /**
   * Hub and LAN sessions are separate DeviceSession instances. Merge their
   * seen ids/keys/seq counters so a message received over one path is still
   * deduplicated after reconnecting over the other, and so both transports
   * allocate clip seqs from one counter; a direct session must not replace
   * the hub's fresher DevList peer snapshot or its outbox.
   */
  private applySessionState(incoming: DeviceSessionState, replacePeers: boolean): void {
    const current = this.state;
    if (!current) {
      this.state = incoming;
    } else {
      const seenMessageIds = [...new Set([...current.seenMessageIds, ...incoming.seenMessageIds])].slice(-5000);
      const seenEventIds = [...new Set([...current.seenEventIds, ...incoming.seenEventIds])].slice(-5000);
      const keys = new Map<number, DeviceSessionState['keys'][number]>();
      for (const entry of current.keys) keys.set(entry.epoch, entry);
      for (const entry of incoming.keys) keys.set(entry.epoch, entry);
      const originSeqs: Record<string, number> = {...current.originSeqs};
      for (const [origin, seq] of Object.entries(incoming.originSeqs ?? {})) {
        if (typeof seq === 'number' && seq > (originSeqs[origin] ?? -1)) originSeqs[origin] = seq;
      }
      const readmitted = new Set<string>();
      if (replacePeers) {
        // A hub DevList is the authoritative server-side admission decision.
        // If it explicitly lists a previously removed member again, a fresh
        // pairing has re-admitted it: clear that member's tombstone. A direct
        // local roster uses replacePeers=false and can never do this.
        for (const peer of incoming.peers) {
          const id = toHex(peer.deviceId);
          readmitted.add(id);
          this.removedPeerIds.delete(id);
        }
      }
      let peers = replacePeers ? incoming.peers : current.peers;
      if (this.removedPeerIds.size > 0) {
        peers = peers.filter(peer => !this.removedPeerIds.has(toHex(peer.deviceId)));
      }
      if (replacePeers) {
        // A hub DevList may race the queued MemberAdmit after a LAN pairing.
        // Keep the locally paired peer visible until the hub confirms it.
        for (const pending of this.pendingAdmits) {
          const id = fromHex(pending.deviceId);
          if (this.removedPeerIds.has(pending.deviceId.toLowerCase())) continue;
          if (!peers.some((peer) => sameBytes(peer.deviceId, id))) {
            peers = [...peers, {
              deviceId: id, name: pending.name, online: true, platform: pending.platform,
              capabilities: pending.capabilities, idPub: decodeBase64(pending.idPub),
              xPub: decodeBase64(pending.xPub),
            }];
          }
        }
      }
    this.state = {
      nextSeq: Math.max(current.nextSeq, incoming.nextSeq),
      keys: this.pruneKeys([...keys.values()].sort((a, b) => a.epoch - b.epoch)),
      seenMessageIds, seenEventIds,
      peers,
      revokedPeerIds: [...new Set([
        ...(current.revokedPeerIds ?? []),
        ...(incoming.revokedPeerIds ?? []),
        ...this.removedPeerIds,
      ])].filter(id => !readmitted.has(id)).sort(),
      ...(Object.keys(originSeqs).length > 0 ? {originSeqs} : {}),
        // Only the hub session's outbox is durable; LAN sessions retry in memory.
        ...(replacePeers ? {outbox: incoming.outbox ?? []} : current.outbox !== undefined ? {outbox: current.outbox} : {}),
      };
    }
    void AsyncStorage.setItem(SYNC_KEY, serializeSyncState(this.state)).catch(() => undefined);
    this.session?.mergeSeenIds(this.state.seenMessageIds, this.state.seenEventIds);
    this.session?.bumpNextSeq(this.state.nextSeq);
    this.session?.mergeOriginSeqs(this.state.originSeqs);
    for (const direct of this.directSessions) {
      direct.mergeSeenIds(this.state.seenMessageIds, this.state.seenEventIds);
      // Both transports allocate (origin, seq) pairs; a LAN session that
      // advanced the counter must push the hub session past it as well.
      direct.bumpNextSeq(this.state.nextSeq);
      direct.mergeOriginSeqs(this.state.originSeqs);
      // Rotation/revocation state lives in the runtime snapshot. Existing
      // direct sessions must follow it or they keep both old keys and the
      // removed peer in their frozen construction-time maps.
      direct.mergeKeys(this.state.keys);
      direct.mergePeers(this.state.peers);
      const stillActive = this.state.peers.some(peer =>
        sameBytes(peer.deviceId, direct.hub.deviceId));
      if (!stillActive) {
        this.directSessions.delete(direct);
        this.directSessionOrigins.delete(direct);
        void direct.stop().catch(() => undefined);
      }
    }
    this.emit();
  }

  /**
   * Drop epoch keys that are both older than the previous epoch and were
   * received more than 30 days ago. Keys without a receipt time are kept.
   */
  private pruneKeys(keys: DeviceSessionState['keys']): DeviceSessionState['keys'] {
    let currentEpoch = 0;
    for (const entry of keys) if (entry.epoch > currentEpoch) currentEpoch = entry.epoch;
    const cutoff = Date.now() - KEY_MAX_AGE_MS;
    return keys.filter(entry =>
      entry.epoch >= currentEpoch - 1 ||
      entry.receivedAtMs === undefined ||
      entry.receivedAtMs > cutoff,
    );
  }

  private handleSessionError(session: DeviceSession | null, error: Error): void {
    if (this.session !== session) return;
    console.warn('[necto] hub session error', error);
    this.error = friendlyConnectionError(error);
    this.emit();
    setTimeout(() => {
      if (session && this.session === session && !session.isRunning && !this.paused) {
        void this.handleDisconnected(session);
      }
    }, 0);
  }

  private async handleDisconnected(session: DeviceSession): Promise<void> {
    if (this.session !== session) return;
    this.session = null;
    this.transportKind = null;
    this.phase = 'offline';
    this.emit();
    await session.stop().catch(() => undefined);
    this.scheduleReconnect();
  }

  private async stopSession(): Promise<void> {
    // Any hub dial still in flight belongs to the session being replaced.
    this.connectGeneration += 1;
    this.connecting = false;
    this.clearReconnectTimer();
    const session = this.session;
    this.session = null;
    this.transportKind = null;
    if (session) await session.stop().catch(() => undefined);
  }

  async reconnectNow(): Promise<void> {
    if (this.paused || !this.binding) return;
    this.clearReconnectTimer();
    if (this.settings.reconnectPausedUntilMs > 0) {
      this.settings = {...this.settings, reconnectPausedUntilMs: 0};
      await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    }
    if (this.session) await this.stopSession();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    void this.connect();
  }

  /** Suppress automatic server reconnects for a while; LAN peers stay reachable. */
  async pauseReconnect(minutes: number): Promise<void> {
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 7 * 24 * 60) {
      throw new Error('暂停自动重连时长必须在 1 分钟到 7 天之间。');
    }
    if (!this.binding) throw new Error('请先完成配对，再暂停自动重连。');
    const untilMs = Date.now() + minutes * 60_000;
    this.settings = {...this.settings, reconnectPausedUntilMs: untilMs};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
    if (!this.session && !this.connecting && !this.paused) this.scheduleReconnect();
    this.emit();
  }

  /** Resume automatic reconnects immediately. */
  async resumeReconnect(): Promise<void> {
    this.settings = {...this.settings, reconnectPausedUntilMs: 0};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
    if (!this.paused && this.binding && !this.session && !this.connecting) {
      this.backoffMs = RECONNECT_MIN_MS;
      this.phase = 'connecting';
      this.error = null;
      this.emit();
      void this.connect();
    } else {
      this.emit();
    }
  }

  /**
   * Browse `_necto._udp` nodes visible on the current Wi-Fi. These records are
   * visibility hints only; opening the devices page never starts a handshake.
   * Older native builds without the browse method simply return no entries.
   */
  async scanLanDevices(timeoutMs = 1800): Promise<LanDeviceInfo[]> {
    if (this.settings.lanEnabled === false ||
        (Array.isArray(this.settings.lanNetworks) && this.settings.lanNetworks.length === 0)) {
      this.lanSeenIds.clear();
      return [];
    }
    const native = nectoNative;
    if (!native || typeof native.discoverLanDevices !== 'function') return [];
    const timeout = Number.isFinite(timeoutMs)
      ? Math.max(300, Math.min(15_000, Math.floor(timeoutMs)))
      : 1800;
    const found = await native.discoverLanDevices(timeout);
    const selfId = this.identity ? toHex(this.identity.deviceId).toLowerCase() : '';
    const seen = new Set<string>();
    const out: LanDeviceInfo[] = [];
    for (const item of found ?? []) {
      const id = String(item.deviceId ?? '').toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(id) || id === selfId || seen.has(id)) continue;
      if (!item.address || !item.host || !Number.isFinite(item.port)) continue;
      const name = typeof item.name === 'string'
        ? item.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64)
        : '';
      seen.add(id);
      this.rememberLanAddress(id, item.address);
      out.push({...item, deviceId: id, ...(name ? {name} : {})});
    }
    // mDNS visibility is the current device's LAN presence signal. Replace
    // the previous result so a rescan can also take a device offline again.
    this.lanSeenIds.clear();
    for (const item of out) this.lanSeenIds.add(item.deviceId);
    // LAN visibility can change without a hub DevList change; let the device
    // pages update even when the server is disconnected.
    this.emit();
    this.kickLocalPresenceProbe();
    return out.sort((left, right) => left.deviceId.localeCompare(right.deviceId));
  }

  /** Persist and apply the simultaneous incoming file limit to live sessions. */
  async setMaxConcurrentIncomingFiles(limit: number): Promise<void> {
    const value = Math.max(0, Math.min(32, Math.floor(limit) || 0));
    this.settings = {...this.settings, maxConcurrentIncomingFiles: value};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setMaxConcurrentIncomingFiles(value);
    for (const direct of this.directSessions) direct.setMaxConcurrentIncomingFiles(value);
    this.emit();
  }

  /** Persist the stale-clipboard auto-apply threshold for future and live clips. */
  async setAutoApplyMaxAgeMinutes(minutes: number): Promise<void> {
    const value = Math.max(0, Math.min(10080, Math.floor(minutes) || 0));
    this.settings = {...this.settings, autoApplyMaxAgeMinutes: value};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setAutoApplyMaxAgeMs(value * 60_000);
    for (const direct of this.directSessions) direct.setAutoApplyMaxAgeMs(value * 60_000);
    this.emit();
  }

  /**
   * Persist reconnect catch-up and apply it to every live authenticated
   * session. Turning it off affects only not-yet-delivered backlog.
   */
  async setCatchUpEnabled(enabled: boolean): Promise<void> {
    this.settings = {...this.settings, catchUpEnabled: enabled};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setCatchUpEnabled(enabled);
    for (const direct of this.directSessions) direct.setCatchUpEnabled(enabled);
    this.emit();
  }

  /** Persist and immediately apply the manual LAN mode switch. */
  async setLanEnabled(enabled: boolean): Promise<void> {
    this.settings = {...this.settings, lanEnabled: enabled};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    if (!enabled) this.lanSeenIds.clear();
    this.emit();
    if (!this.binding) {
      if (!enabled) await this.stopUnpairedPairServer();
      else if (!this.paused) void this.startUnpairedPairServer();
      return;
    }
    if (!enabled) {
      await this.stopDirectServer();
      if (!this.paused && this.binding) void this.startRelayListener();
      return;
    }
    if (!this.paused && this.binding) {
      void this.startDirectServer();
      void this.startRelayListener();
    }
  }

  /** Persist the set of local interfaces allowed to use LAN mode. */
  async setLanNetworks(networkIds: string[] | null): Promise<void> {
    const next = networkIds === null
      ? null
      : [...new Set(networkIds.map(id => id.trim()).filter(Boolean))];
    this.settings = {...this.settings, lanNetworks: next};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    // Visibility belongs to the previous network selection until a fresh
    // scan reports what is on the newly selected interface(s).
    this.lanSeenIds.clear();
    this.emit();
    // The NDK listener binds the active default network. Restart it so a
    // newly allowed active network takes effect and a revoked one stops.
    await this.stopDirectServer();
    if (!this.binding) {
      if (!this.paused && this.settings.lanEnabled !== false) {
        void this.startUnpairedPairServer();
      }
      return;
    }
    if (!this.paused && this.binding && this.settings.lanEnabled !== false) {
      void this.startDirectServer();
      void this.startRelayListener();
    }
  }

  /**
   * Remove another member: rotate to a fresh epoch for everyone remaining,
   * announce the rotation/revocation to the server, and drop the peer locally.
   * Server-backed groups require the authenticated hub connection.
   */
  async revokeDevice(deviceIdHex: string): Promise<number> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('无效的设备 ID');
    if (this.identity && id === toHex(this.identity.deviceId)) {
      throw new Error('不能移除本机设备');
    }
    const hasShared = this.groups.some(group => group.kind === 'shared' &&
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    const hasLocal = this.groups.some(group => group.kind === 'local' &&
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    if (!hasShared && !hasLocal) throw new Error('该设备不在当前设备网络中。');
    if (hasShared) return this.removeServerAccess(id);
    return this.unpairLocalDevice(id);
  }

  /**
   * Leave the shared server group from this device: rotate the group key for
   * the remaining members, revoke our membership, and forget only the shared
   * group locally. Local-pair groups stay usable, and a new server group can
   * be joined after this completes.
   */
  async leaveSharedGroup(): Promise<number> {
    const shared = this.groups.find(group => group.kind === 'shared');
    if (!shared) throw new Error('当前不在服务器设备网络中。');
    if (!this.session || this.phase !== 'online') {
      throw new Error('需要连接服务器才能退出服务器设备网络，请检查连接后重试。');
    }
    const epoch = await this.session.leaveSharedGroup();
    const removedKey = this.groupHex(shared);
    const peerIds = this.groupPeers(shared).map(peer => toHex(peer.deviceId));
    this.groups = this.groups.filter(group => group !== shared);
    this.purgeGroupReferences(new Set([removedKey]));
    this.pendingAdmits = [];
    void AsyncStorage.removeItem(PENDING_ADMITS_KEY).catch(() => undefined);
    this.selectPrimaryGroup();
    await this.stopSession();
    if (this.groups.length === 0) {
      this.connectGeneration += 1;
      this.clearReconnectTimer();
      await this.stopDirectServer();
      await this.persistGroups();
      await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY]).catch(() => undefined);
      this.phase = 'unpaired';
      this.transportKind = null;
      this.revoked = false;
      this.error = null;
      this.emit();
      return epoch;
    }
    // The hub session is gone; only local groups (if any) remain. Stop direct
    // sessions for peers that were only present in the left shared group.
    for (const peerId of peerIds) {
      const stillAny = this.groups.some(group =>
        this.groupPeers(group).some(peer => toHex(peer.deviceId) === peerId));
      if (stillAny) continue;
      this.removedPeerIds.add(peerId);
      this.directOnlineIds.delete(peerId);
      for (const session of [...this.directSessions]) {
        if (toHex(session.hub.deviceId) !== peerId) continue;
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        void session.stop().catch(() => undefined);
      }
    }
    this.phase = 'offline';
    this.transportKind = null;
    this.revoked = false;
    this.error = null;
    await this.persistGroups();
    this.emit();
    return epoch;
  }

  /** Remove only this peer's shared-group access; local pairs stay usable. */
  async removeServerAccess(deviceIdHex: string): Promise<number> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('无效的设备 ID');
    const shared = this.groups.find(group => group.kind === 'shared' &&
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    if (!shared) throw new Error('该设备不在服务器设备网络中。');
    if (!this.session || this.phase !== 'online') {
      throw new Error('需要连接服务器才能移除服务器访问，请检查连接后重试。');
    }
    let epoch: number;
    try {
      epoch = await this.session.revokePeer(fromHex(id));
    } catch (err) {
      if (!errorText(err).includes('waiting for server confirmation timed out')) throw err;
      let previous = 0;
      for (const entry of shared.state.keys) previous = Math.max(previous, entry.epoch);
      epoch = previous + 1;
    }
    this.forgetPendingAdmit(id);
    const localStill = this.groups.some(group => group.kind === 'local' &&
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    // Filter the shared membership explicitly. This is what separates
    // "remove server access" from dissolving a local pair with the same peer.
    shared.state = {
      ...shared.state,
      peers: shared.state.peers.filter(peer => toHex(peer.deviceId) !== id),
    };
    if (!localStill) {
      this.removedPeerIds.add(id);
      this.dropRemovedPeerFromView(id);
      if (this.settings.peerPermissions[id]) {
        const next = {...this.settings.peerPermissions};
        delete next[id];
        this.settings = {...this.settings, peerPermissions: next};
        void AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
      }
    }
    await this.persistGroups();
    this.emit();
    return epoch;
  }

  /** Dissolve every local pair with the peer. Other groups are untouched. */
  async unpairLocalDevice(deviceIdHex: string): Promise<number> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('无效的设备 ID');
    const target = fromHex(id);
    const localGroups = this.activeGroups().filter(group => group.kind === 'local' &&
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    if (localGroups.length === 0) throw new Error('该设备不在局域网直连中。');
    // Best effort: the authenticated direct session carries a dissolution
    // notice naming each local group. There is no server authority to force it.
    let noticeSent = false;
    for (const group of localGroups) {
      for (const session of this.directSessions) {
        if (!sameBytes(session.hub.deviceId, target)) continue;
        // Local-pair traffic never goes through the server relay. Even though
        // the leave notice is sealed with the group key, it must not use a
        // relay-origin session: A.11 only allows already connected LAN sessions.
        if (this.directSessionOrigins.get(session) === 'relay') continue;
        try {
          noticeSent = session.sendLocalGroupLeave(target, decodeBase64(group.id)) || noticeSent;
        } catch { /* offline */ }
      }
    }
    if (noticeSent) {
      // The teardown below closes the QUIC connection with an error, which
      // can discard the buffered notice before it reaches the peer. Let the
      // native writer flush it first; the local removal itself is unaffected.
      await new Promise(resolve => setTimeout(resolve, LEAVE_NOTICE_FLUSH_MS));
    }
    const removedKeys = new Set(localGroups.map(group => this.groupHex(group)));
    for (const group of localGroups) {
      this.groups = this.groups.filter(candidate => candidate.id !== group.id);
    }
    this.purgeGroupReferences(removedKeys);
    const stillAny = this.groups.some(group =>
      this.groupPeers(group).some(peer => toHex(peer.deviceId) === id));
    if (stillAny) this.removedPeerIds.delete(id);
    else this.removedPeerIds.add(id);
    if (!stillAny) {
      for (const session of [...this.directSessions]) {
        if (!sameBytes(session.hub.deviceId, target)) continue;
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        void session.stop().catch(() => undefined);
      }
      this.directOnlineIds.delete(id);
    }
    this.selectPrimaryGroup();
    await this.persistGroups();
    if (this.groups.length === 0) {
      await this.stopSession();
      this.primaryGroupId = null;
      this.phase = 'unpaired';
      this.transportKind = null;
      this.revoked = false;
      await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY]).catch(() => undefined);
    }
    this.emit();
    return localGroups.length;
  }

  /** Remove every local reference to a dissolved group without touching others. */
  private purgeGroupReferences(removedKeys: ReadonlySet<string>): void {
    if (removedKeys.size === 0) return;
    for (const state of Object.values(this.itemStates)) {
      state.groups = state.groups.filter(id => !removedKeys.has(canonicalGroupKey(id)));
      state.pending = (state.pending ?? []).filter(
        pending => !removedKeys.has(canonicalGroupKey(pending.groupId)),
      );
    }
    this.pendingLocalText = this.pendingLocalText.filter(
      entry => !removedKeys.has(canonicalGroupKey(entry.groupId)),
    );
    let historyChanged = false;
    this.history = this.history.map(entry => {
      if (!entry.groupIds) return entry;
      const groupIds = entry.groupIds.filter(id => !removedKeys.has(canonicalGroupKey(id)));
      if (groupIds.length === entry.groupIds.length) return entry;
      historyChanged = true;
      return {...entry, groupIds: groupIds.length > 0 ? groupIds : undefined};
    });
    this.persistItemStates();
    void this.persistLocalOutbox();
    if (historyChanged) void this.persistHistory();
  }

  /**
   * Durable evidence that a LAN peer no longer lists this device: its pinned
   * handshake completed in needs-pairing mode. The encrypted leave notice was
   * lost or never sent, so dissolve every local pair with that peer here and
   * let both device lists converge.
   */
  private handlePeerDissolvedEvidence(deviceIdHex: string): void {
    const id = deviceIdHex.toLowerCase();
    for (const group of this.activeGroups()) {
      if (group.kind !== 'local') continue;
      if (!this.groupPeers(group).some(peer => toHex(peer.deviceId) === id)) continue;
      void this.handleLocalGroupLeave(fromHex(this.groupHex(group)));
    }
  }

  /** A peer sent an authenticated, encrypted A.11 dissolution notice. */
  private async handleLocalGroupLeave(groupId: Uint8Array): Promise<void> {
    const key = toHex(groupId);
    const group = this.groupByAnyId(key);
    if (!group || group.kind !== 'local' || group.pending) return;
    const peerIds = this.groupPeers(group).map(peer => toHex(peer.deviceId));
    const removedKey = this.groupHex(group);
    this.groups = this.groups.filter(candidate => candidate.id !== group.id);
    this.purgeGroupReferences(new Set([removedKey]));
    if (this.groups.length === 0) {
      this.connectGeneration += 1;
      this.clearReconnectTimer();
      await this.stopSession();
      await this.stopDirectServer();
      this.selectPrimaryGroup();
      await this.persistGroups();
      await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY]).catch(() => undefined);
      this.phase = 'unpaired';
      this.transportKind = null;
      this.revoked = false;
      this.error = null;
      this.emit();
      return;
    }
    this.selectPrimaryGroup();
    await this.persistGroups();
    for (const peerId of peerIds) {
      const stillAny = this.groups.some(candidate =>
        this.groupPeers(candidate).some(peer => toHex(peer.deviceId) === peerId));
      if (stillAny) continue;
      this.directOnlineIds.delete(peerId);
      for (const session of [...this.directSessions]) {
        if (toHex(session.hub.deviceId) !== peerId) continue;
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        void session.stop().catch(() => undefined);
      }
    }
    if (!this.paused && this.primaryGroup()?.kind === 'shared' && this.phase !== 'online') {
      void this.connect();
    }
    this.emit();
  }

  private permissionState(deviceIdHex: string): PeerPermissionState {
    const id = deviceIdHex.toLowerCase();
    const base = this.settings.peerPermissions[id] ?? {
      sendMask: 0, recvMask: 0,
      remoteSendMask: ContentMaskAll, remoteRecvMask: ContentMaskAll,
      sendEnabled: true, recvEnabled: true,
      revision: 0, remoteRevision: 0,
    };
    // Local consent is global per content category, then narrowed by the
    // per-device direction switches. Only the remote masks stay per peer.
    const global = normalizeSyncPermissions(this.settings.syncPermissions);
    return {
      ...base,
      sendMask: base.sendEnabled === false ? 0 : (base.customSendMask ?? global.sendMask),
      recvMask: base.recvEnabled === false ? 0 : (base.customRecvMask ?? global.recvMask),
    };
  }

  /**
   * Change the category send/receive masks for this device. They apply to
   * every paired peer (existing and future) and are announced using the same
   * signed PeerPolicy snapshots as the per-device masks.
   */
  async setSyncPermissions(patch: Partial<SyncPermissions>): Promise<void> {
    const current = normalizeSyncPermissions(this.settings.syncPermissions);
    const next = normalizeSyncPermissions({
      sendMask: patch.sendMask ?? current.sendMask,
      recvMask: patch.recvMask ?? current.recvMask,
    });
    if (next.sendMask === current.sendMask && next.recvMask === current.recvMask) return;
    const peerPermissions = {...this.settings.peerPermissions};
    const ids = new Set<string>([
      ...Object.keys(peerPermissions),
      ...(this.state?.peers ?? []).map(peer => toHex(peer.deviceId)),
    ]);
    if (this.identity) ids.delete(toHex(this.identity.deviceId));
    for (const id of ids) {
      const base = peerPermissions[id] ?? {
        sendMask: 0, recvMask: 0,
        remoteSendMask: ContentMaskAll, remoteRecvMask: ContentMaskAll,
        sendEnabled: true, recvEnabled: true,
        revision: 0, remoteRevision: 0,
      };
      peerPermissions[id] = {
        ...base,
        sendMask: base.sendEnabled === false ? 0 : next.sendMask,
        recvMask: base.recvEnabled === false ? 0 : next.recvMask,
        // A global change resets all per-device overrides to the new default.
        customSendMask: base.sendEnabled === false ? 0 : next.sendMask,
        customRecvMask: base.recvEnabled === false ? 0 : next.recvMask,
        revision: base.revision + 1,
      };
    }
    this.settings = {...this.settings, syncPermissions: next, peerPermissions};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    this.cancelDisallowedPendingOutbox();
    await this.announcePeerPolicies();
  }

  /**
   * Toggle synchronization with one specific device. Global category masks
   * still apply; these switches only further narrow this peer in each
   * direction.
   */
  async setPeerSyncControl(
    deviceIdHex: string,
    patch: {sendEnabled?: boolean; recvEnabled?: boolean},
  ): Promise<void> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('无效的设备 ID');
    const current = this.permissionState(id);
    const sendEnabled = patch.sendEnabled ?? current.sendEnabled !== false;
    const recvEnabled = patch.recvEnabled ?? current.recvEnabled !== false;
    if (sendEnabled === (current.sendEnabled !== false) &&
        recvEnabled === (current.recvEnabled !== false)) return;
    const global = normalizeSyncPermissions(this.settings.syncPermissions);
    const next: PeerPermissionState = {
      ...current, sendEnabled, recvEnabled,
      sendMask: sendEnabled ? global.sendMask : 0,
      recvMask: recvEnabled ? global.recvMask : 0,
      revision: current.revision + 1,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: {...this.settings.peerPermissions, [id]: next},
    };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    this.cancelDisallowedPendingOutbox();
    await this.announcePeerPolicies();
  }

  /**
   * Settle queued clips/files that no longer pass the local permission
   * precheck after a mask change. The durable outbox never re-checks
   * permissions itself; without this a user turning a category off would
   * still send already-queued content when connectivity returns.
   */
  private cancelDisallowedPendingOutbox(): void {
    if (!this.identity) return;
    const globalSend = normalizeSyncPermissions(this.settings.syncPermissions).sendMask;
    const allowed = (entry: PendingOutboxEntry): boolean => {
      if (entry.contentType === undefined) return true;
      const bit = 1 << entry.contentType;
      const recipients = entry.recipients ?? [];
      if (recipients.length === 0) return (globalSend & bit) !== 0;
      // A multi-recipient envelope cannot be narrowed after sealing. If any
      // addressed recipient is now disallowed, cancel the whole queue entry
      // instead of delivering to that recipient after consent was withdrawn.
      return recipients.every(id => this.peerAllowsSend(id, entry.contentType!));
    };
    const sessions: DeviceSession[] = [];
    if (this.session) sessions.push(this.session);
    for (const direct of this.directSessions) sessions.push(direct);
    for (const session of sessions) {
      for (const entry of session.cancelOutboxEntries(allowed)) {
        if (!entry.eventId) continue;
        this.setDeliveryState(
          entry.eventId, 'rejected',
          `send_disabled:${contentTypeName(entry.contentType ?? 0)}`,
        );
      }
    }
  }

  /**
   * Toggle one content class for one peer in one direction. This is the
   * per-device matrix equivalent of the desktop panel and is independent of
   * the global defaults and of the other direction.
   */
  async setPeerContentPermission(
    deviceIdHex: string,
    direction: 'send' | 'recv',
    contentType: number,
    allowed: boolean,
  ): Promise<void> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('无效的设备 ID');
    if (!Number.isInteger(contentType) || contentType < 0 || contentType >= 7) {
      throw new Error('未知的内容类别');
    }
    const current = this.permissionState(id);
    const bit = 1 << contentType;
    const currentMask = direction === 'send' ? current.sendMask : current.recvMask;
    const nextMask = allowed ? (currentMask | bit) : (currentMask & ~bit);
    if (nextMask === currentMask) return;
    const next: PeerPermissionState = {
      ...current,
      ...(direction === 'send'
        ? {sendEnabled: true, customSendMask: nextMask, sendMask: nextMask}
        : {recvEnabled: true, customRecvMask: nextMask, recvMask: nextMask}),
      revision: current.revision + 1,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: {...this.settings.peerPermissions, [id]: next},
    };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    if (direction === 'send') this.cancelDisallowedPendingOutbox();
    await this.announcePeerPolicies();
  }

  private policySnapshot(id: string): PeerPolicySnapshot {
    const state = this.permissionState(id);
    return {
      version: 1, revision: state.revision,
      sendMask: state.sendMask, recvMask: state.recvMask,
    };
  }

  private peerAllowsSend(id: string, contentType: number): boolean {
    const state = this.permissionState(id);
    return ((state.sendMask >>> contentType) & 1) === 1 &&
      ((state.remoteRecvMask >>> contentType) & 1) === 1;
  }

  private peerAllowsReceive(id: string, contentType: number): boolean {
    return ((this.permissionState(id).recvMask >>> contentType) & 1) === 1;
  }

  private handleRemotePeerPolicy(sender: Uint8Array, snapshot: PeerPolicySnapshot): void {
    const id = toHex(sender).toLowerCase();
    const current = this.permissionState(id);
    const sameMasks = snapshot.sendMask === current.remoteSendMask &&
      snapshot.recvMask === current.remoteRecvMask;
    if (snapshot.revision < current.remoteRevision ||
        (snapshot.revision === current.remoteRevision && sameMasks)) return;
    const next: PeerPermissionState = {
      ...current, remoteSendMask: snapshot.sendMask, remoteRecvMask: snapshot.recvMask,
      remoteRevision: snapshot.revision,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: {...this.settings.peerPermissions, [id]: next},
    };
    void AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    this.cancelDisallowedPendingOutbox();
  }

  private announcePeerPolicyTo(session: DeviceSession, recipient: Uint8Array): void {
    try { session.sendPeerPolicy(recipient, this.policySnapshot(toHex(recipient))); }
    catch (error) { console.warn('[necto] send peer policy failed', error); }
  }

  private async announcePeerPolicies(): Promise<void> {
    const session = this.session;
    if (session) {
      for (const peer of this.state?.peers ?? []) {
        if (!sameBytes(peer.deviceId, this.identity!.deviceId)) {
          this.announcePeerPolicyTo(session, peer.deviceId);
        }
      }
    }
    for (const direct of this.directSessions) {
      // Direct sessions are constructed with the peer's device id as their
      // hub identity. Send the changed snapshot on that link too, otherwise
      // a LAN-only group keeps the old signed mask until a reconnect.
      this.announcePeerPolicyTo(direct, direct.hub.deviceId);
    }
  }

  private policyReceiverOption() {
    return {
      onPeerPolicy: (sender: Uint8Array, snapshot: PeerPolicySnapshot) =>
        this.handleRemotePeerPolicy(sender, snapshot),
      receiveAllowed: (senderHex: string, contentType: number) =>
        this.peerAllowsReceive(senderHex, contentType),
      catchUpEnabled: this.settings.catchUpEnabled,
    };
  }

  async pause(): Promise<void> {
    if (this.paused) return;
    this.paused = true;
    this.connectGeneration += 1;
    this.connecting = false;
    this.settings = {...this.settings, paused: true};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
    this.clearLocalPresenceTimer();
    await this.stopSession();
    await this.stopDirectServer();
    this.phase = 'paused';
    this.error = null;
    this.emit();
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    this.settings = {...this.settings, paused: false, reconnectPausedUntilMs: 0};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    if (!this.binding) {
      this.phase = 'unpaired';
      this.emit();
      return;
    }
    try { await nectoNative?.startService(); } catch { /* best effort */ }
    void this.startDirectServer();
    void this.startRelayListener();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    void this.connect();
  }

  private itemStateKey(originDevice: string, originId: string): string {
    return `${originDevice}:${originId}`;
  }

  private ensureItemState(originDevice: string, originId: string, contentId?: string, groupId?: string): MobileItemState {
    const key = this.itemStateKey(originDevice, originId);
    let state = this.itemStates[key];
    if (!state) {
      state = {
        originDevice, originId, contentId, pinned: false, read: false, deleted: false,
        pinLamport: 0, pinActor: '', pinAction: '', deleteLamport: 0, deleteActor: '',
        deleteAction: '', maxLamport: 0, actions: [], groups: [], pending: [],
      };
      this.itemStates[key] = state;
    }
    if (contentId && !state.contentId) state.contentId = contentId;
    const groupKey = groupId ? canonicalGroupKey(groupId) : '';
    if (groupKey && !state.groups.includes(groupKey)) state.groups.push(groupKey);
    return state;
  }

  private persistItemStates(): void {
    void AsyncStorage.setItem(ITEM_STATE_KEY, JSON.stringify(this.itemStates)).catch(() => undefined);
  }

  private compareItemStateTuple(lamport: number, actor: string, action: string, otherLamport: number, otherActor: string, otherAction: string): number {
    if (lamport !== otherLamport) return lamport > otherLamport ? 1 : -1;
    if (actor !== otherActor) return actor > otherActor ? 1 : -1;
    if (action !== otherAction) return action > otherAction ? 1 : -1;
    return 0;
  }

  private historyForItem(state: MobileItemState): HistoryEntry | undefined {
    return this.history.find(entry => {
      const originId = entry.originId ?? entry.id;
      const originDevice = entry.originDevice ??
        (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '');
      return originId === state.originId && originDevice === state.originDevice;
    });
  }

  /** Merge one action using the design's tuple/dedupe rules. */
  private applyItemStateAction(state: MobileItemState, action: {
    op: number; lamport: number; actor: string; actionId: string;
  }): boolean {
    if (state.actions.includes(action.actionId)) return false;
    state.actions.push(action.actionId);
    if (state.actions.length > 5000) state.actions.splice(0, state.actions.length - 5000);
    state.maxLamport = Math.max(state.maxLamport, action.lamport);
    let changed = false;
    if (action.op === 3) {
      if (this.compareItemStateTuple(action.lamport, action.actor, action.actionId,
        state.deleteLamport, state.deleteActor, state.deleteAction) >= 0) {
        state.deleted = true;
        state.deleteLamport = action.lamport;
        state.deleteActor = action.actor;
        state.deleteAction = action.actionId;
        changed = true;
      }
    } else if (action.op === 0 || action.op === 1) {
      if (!state.deleted && this.compareItemStateTuple(action.lamport, action.actor, action.actionId,
        state.pinLamport, state.pinActor, state.pinAction) > 0) {
        state.pinned = action.op === 0;
        state.pinLamport = action.lamport;
        state.pinActor = action.actor;
        state.pinAction = action.actionId;
        changed = true;
      }
    } else if (action.op === 2 && !state.deleted) {
      state.read = true;
      changed = true;
    }
    if (!changed) {
      this.persistItemStates();
      return false;
    }
    const entry = this.historyForItem(state);
    if (state.deleted) {
      this.history = this.history.filter(candidate => candidate !== entry);
    } else if (entry) {
      this.history = this.history.map(candidate => candidate !== entry ? candidate : {
        ...candidate, pinned: state.pinned, lamport: state.maxLamport,
        pinLamport: state.pinLamport, pinActor: state.pinActor, pinAction: state.pinAction,
        read: state.read,
      });
    }
    this.persistItemStates();
    void this.persistHistory();
    this.emit();
    return true;
  }

  private applyPendingItemStates(state: MobileItemState, groupId: string): void {
    const now = Date.now();
    const pending = state.pending ?? [];
    const applicable = pending.filter(p => p.groupId === groupId && p.expiresAtMs > now);
    state.pending = pending.filter(p => !applicable.includes(p));
    for (const p of applicable) {
      this.applyItemStateAction(state, {op: p.op, lamport: p.lamport, actor: p.actor, actionId: p.actionId});
    }
  }

  private async handleRemoteItemState(state: ItemState, context?: {groupId: Uint8Array; sender: Uint8Array}): Promise<void> {
    const originDeviceBytes = state.originDevice && state.originDevice.length === 16
      ? state.originDevice : context?.sender;
    if (!originDeviceBytes) return;
    const originDevice = toHex(originDeviceBytes);
    const originId = toHex(state.originId);
    const actionId = toHex(state.actionId);
    const groupId = context ? toHex(context.groupId) : '';
    const itemState = this.ensureItemState(originDevice, originId);
    if (groupId && !itemState.groups.includes(groupId)) {
      if (!itemState.pending) itemState.pending = [];
      if (!itemState.pending.some(p => p.actionId === actionId && p.groupId === groupId)) {
        itemState.pending.push({
          groupId, sender: context ? toHex(context.sender) : '', actionId,
          expiresAtMs: Date.now() + 7 * 24 * 60 * 60 * 1000,
          op: state.op, lamport: Number(state.lamport), actor: toHex(state.actor),
        });
      }
      this.persistItemStates();
      return;
    }
    this.applyItemStateAction(itemState, {
      op: state.op, lamport: Number(state.lamport), actor: toHex(state.actor), actionId,
    });
  }

  /** Apply the receiver's application-level result to the matching sent item. */
  private handleRemoteClipAck(record: DeviceClipAck): void {
    const id = toHex(record.eventId);
    const sender = toHex(record.sender);
    const groupKey = record.groupId && record.groupId.length === 16
      ? canonicalGroupKey(toHex(record.groupId)) : '';
    let changed = false;
    const deliveryState: HistoryEntry['deliveryState'] =
      record.result === 4 ? 'rejected'
        : record.result === 0 || record.result === 3 ? 'delivered'
          : record.result === 1 ? 'skipped' : 'failed';
    this.history = this.history.map(entry => {
      if (entry.direction !== 'out') return entry;
      const mappedPeer = entry.deliveryEventPeers?.[id];
      const isPrimary = entry.id === id;
      if (!isPrimary && !mappedPeer) return entry;
      if (entry.deliveryPeers) {
        const peerKey = mappedPeer ?? sender;
        // Only a peer this event was actually sent to may settle the row.
        if (mappedPeer && mappedPeer !== sender) return entry;
        if (!Object.prototype.hasOwnProperty.call(entry.deliveryPeers, peerKey)) return entry;
        const current = entry.deliveryPeers[peerKey];
        let peerState: DeliveryPeerEntry;
        if (current.copies && Object.keys(current.copies).length > 0) {
          const copyKey = groupKey || (Object.keys(current.copies).length === 1
            ? Object.keys(current.copies)[0] : '__unscoped__');
          const copies = {
            ...current.copies,
            [copyKey]: {state: deliveryState, reason: record.reason, updatedAtMs: Date.now()},
          };
          peerState = {...current, ...aggregateDeliveryStates(Object.values(copies)), copies};
        } else {
          peerState = {...current, state: deliveryState, reason: record.reason, updatedAtMs: Date.now()};
        }
        const peers: DeliveryPeerMap = {
          ...entry.deliveryPeers,
          [peerKey]: peerState,
        };
        const aggregate = aggregateDelivery(peers);
        changed = true;
        return {
          ...entry, deliveryPeers: peers, deliveryState: aggregate.state,
          deliveryReason: aggregate.reason, deliveryUpdatedAtMs: Date.now(),
        };
      }
      if (!isPrimary) return entry;
      changed = true;
      return {
        ...entry, deliveryState, deliveryReason: record.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  private async handleIncomingClip(record: DeviceClipRecord): Promise<void> {
    const id = toHex(record.eventId);
    const originDevice = toHex(record.origin);
    const originId = record.originId ? toHex(record.originId) : id;
    const contentId = toHex(record.contentId);
    const groupId = record.groupId ? toHex(record.groupId) : undefined;
    const existing = this.history.find(entry => entry.id === id ||
      ((entry.originId ?? entry.id) === originId &&
       (entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')) === originDevice));
    const priorItemState = this.itemStates[this.itemStateKey(originDevice, originId)];
    const groupWasKnown = Boolean(groupId && priorItemState?.groups.includes(groupId));
    const itemState = this.ensureItemState(originDevice, originId, contentId, groupId);
    if (itemState.contentId && contentId && itemState.contentId !== contentId) {
      throw new Error('item content_id mismatch');
    }
    if (!itemState.contentId) itemState.contentId = contentId;
    if (groupId) this.applyPendingItemStates(itemState, groupId);
    this.persistItemStates();
    if (itemState.deleted) {
      if (existing) {
        this.history = this.history.filter(entry => entry !== existing);
        await this.persistHistory();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.emit();
      return;
    }
    if (existing) {
      const currentExisting = this.history.find(entry => entry.id === id ||
        ((entry.originId ?? entry.id) === originId &&
         (entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')) === originDevice)) ?? existing;
      if (groupId) {
        const groupIds = [...new Set([...(currentExisting.groupIds ?? []), groupId])];
        this.history = this.history.map(entry => entry === currentExisting ? {
          ...entry, groupIds, contentId: entry.contentId ?? contentId,
          pinned: itemState.pinned, lamport: itemState.maxLamport,
          pinLamport: itemState.pinLamport, pinActor: itemState.pinActor,
          pinAction: itemState.pinAction, read: itemState.read,
        } : entry);
        await this.persistHistory();
        this.emit();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      return;
    }
    const maxAgeMs = this.settings.autoApplyMaxAgeMinutes * 60_000;
    const stale = maxAgeMs > 0 && record.createdAtMs > 0 && Date.now() - record.createdAtMs > maxAgeMs;
    let historyText = record.text;
    let clipKind: HistoryEntry['clipKind'] = 'text';
    let payloadBase64: string | undefined;
    if (record.kind === ClipKind.HTML || record.kind === ClipKind.RTF || record.kind === ClipKind.ImagePNG) {
      if (!record.inline || record.inline.length === 0) throw new Error('剪贴板内容为空。');
      const kind = record.kind === ClipKind.HTML ? 'html' : record.kind === ClipKind.RTF ? 'rtf' : 'png';
      historyText = record.preview ?? (kind === 'html' ? 'HTML 剪贴板' : kind === 'rtf' ? 'RTF 剪贴板' : 'PNG 图片');
      clipKind = kind;
      payloadBase64 = encodeBase64(record.inline);
      if (!record.sensitive && !stale) {
        if (!nectoNative || typeof nectoNative.writeClipboardRich !== 'function') {
          this.error = '当前版本不支持带格式的剪贴板内容，请更新 Necto。';
        } else {
          try {
            const written = await nectoNative.writeClipboardRich(
              kind, payloadBase64, record.preview ?? null,
            );
            if (!written) throw new Error('写入剪贴板失败。');
          } catch {
            // The authenticated event has already arrived and is worth saving
            // even when Android refuses the background clipboard write. Keep
            // it in history so the user can copy it manually, just like the
            // text path below.
            this.error = '写入系统剪贴板失败，请稍后重试。';
          }
        }
      }
    } else if (!record.sensitive && !stale) {
      try {
        await nectoNative?.writeClipboard(record.text);
      } catch (error) {
        this.error = '写入系统剪贴板失败，请稍后重试。';
      }
    }
    this.appendHistory({
      id, direction: 'in', kind: 'text', clipKind, payloadBase64, text: historyText,
      originId: record.originId ? toHex(record.originId) : undefined,
      originDevice: toHex(record.origin),
      contentId: record.contentId ? toHex(record.contentId) : undefined,
      lamport: itemState.maxLamport,
      pinLamport: itemState.pinLamport, pinActor: itemState.pinActor, pinAction: itemState.pinAction,
      read: itemState.read,
      groupIds: groupId ? [groupId] : undefined,
      atMs: Date.now(), from: toHex(record.origin).slice(0, 8),
      pinned: itemState.pinned || record.pinned || undefined, sensitive: record.sensitive || undefined,
      sensitiveRule: record.sensitive ? 'peer' : undefined,
    });
    if (!groupWasKnown && groupId) {
      await this.resendCurrentItemStateToGroup(itemState, groupId);
    }
  }

  private async handleIncomingFile(record: DeviceFileRecord): Promise<void> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    const originDevice = toHex(record.sender);
    const originId = toHex(record.originId ?? record.transferId);
    const contentId = toHex(record.contentId ?? record.blobId);
    const groupId = record.groupId ? toHex(record.groupId) : undefined;
    const priorItemState = this.itemStates[this.itemStateKey(originDevice, originId)];
    const groupWasKnown = Boolean(groupId && priorItemState?.groups.includes(groupId));
    const itemState = this.ensureItemState(originDevice, originId, contentId, groupId);
    if (itemState.contentId && itemState.contentId !== contentId) {
      throw new Error('文件 item 的 content_id 不一致。');
    }
    if (groupId) this.applyPendingItemStates(itemState, groupId);
    const existing = this.history.find(entry =>
      (entry.originId ?? entry.id) === originId && entry.originDevice === originDevice);
    if (itemState.deleted) {
      if (existing) {
        this.history = this.history.filter(entry => entry !== existing);
        await this.persistHistory();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.persistItemStates();
      this.emit();
      return;
    }
    if (existing) {
      if (groupId) {
        const groupIds = [...new Set([...(existing.groupIds ?? []), groupId])];
        this.history = this.history.map(entry => entry === existing ? {...entry, groupIds} : entry);
        await this.persistHistory();
        this.emit();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.persistItemStates();
      return;
    }
    const path = await nectoNative.saveReceivedFile(
      record.name, encodeBase64(record.data), record.mime ?? null,
    );
    this.appendHistory({
      id: toHex(record.transferId), direction: 'in', kind: 'file', name: record.name,
      originId, originDevice, contentId, groupIds: groupId ? [groupId] : undefined,
      size: record.size, path, atMs: Date.now(), from: originDevice.slice(0, 8),
    });
    if (!groupWasKnown && groupId) {
      await this.resendCurrentItemStateToGroup(itemState, groupId);
    }
    this.persistItemStates();
  }

  private persistHistory(): Promise<void> {
    const json = JSON.stringify(this.history);
    const writes: Promise<unknown>[] = [AsyncStorage.setItem(HISTORY_KEY, json).catch(() => undefined)];
    if (nectoNative?.historyReplaceAll) {
      writes.push(nectoNative.historyReplaceAll(json).catch(() => undefined));
    }
    return Promise.all(writes).then(() => undefined);
  }

  private appendHistory(entry: HistoryEntry): void {
    const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
    const existingIndex = this.history.findIndex(item => item.id === entry.id);
    if (existingIndex >= 0) {
      // The same item can arrive/send through several groups; keep one history
      // row and union its group ids/delivery state instead of duplicating it.
      this.history = this.history.map((item, index) => {
        if (index !== existingIndex) return item;
        const groupIds = [...new Set([...(item.groupIds ?? []), ...(entry.groupIds ?? [])])];
        const deliveryPeers = entry.deliveryPeers ?? item.deliveryPeers;
        return {
          ...item, ...entry,
          pinned: entry.pinned ?? item.pinned,
          groupIds: groupIds.length > 0 ? groupIds : undefined,
          deliveryPeers,
          deliveryEventPeers: entry.deliveryEventPeers ?? item.deliveryEventPeers,
        };
      });
      void this.persistHistory();
      this.emit();
      return;
    }
    this.history = [{...entry}, ...this.history]
      .filter(item => item.kind === 'file' || item.pinned || item.atMs >= cutoff)
      .slice(0, HISTORY_LIMIT);
    void this.persistHistory();
    this.emit();
  }

  /**
   * New text is one item fanned out to every active group. The primary group
   * keeps the existing LAN-first/hub-fallback path; remaining groups receive
   * the same event_id/origin_id through their own peers so receivers dedupe.
   */
  private persistShareOrigins(): Promise<void> {
    return AsyncStorage.setItem(SHARE_ORIGIN_KEY, JSON.stringify(this.shareOrigins)).catch(() => undefined);
  }

  private shareOriginFor(id: string): Uint8Array {
    const cached = this.shareOrigins[id];
    if (cached && /^[0-9a-f]{32}$/i.test(cached)) return fromHex(cached);
    const origin = secureRandomBytes(16);
    this.shareOrigins[id] = toHex(origin);
    void this.persistShareOrigins();
    return origin;
  }

  private forgetShareOrigin(id: string): void {
    if (!(id in this.shareOrigins)) return;
    delete this.shareOrigins[id];
    void this.persistShareOrigins();
  }

  private persistLocalOutbox(): Promise<void> {
    return AsyncStorage.setItem(LOCAL_OUTBOX_KEY, JSON.stringify(this.pendingLocalText)).catch(() => undefined);
  }

  private async queueLocalText(
    group: MobileRuntimeGroup, text: string, eventId: string, originId: string, seq: number,
    peers?: DevicePeerRecord[],
  ): Promise<void> {
    if (this.pendingLocalText.some(entry => entry.groupId === group.id &&
        entry.eventId === eventId && entry.seq === seq)) return;
    const now = Date.now();
    this.pendingLocalText.push({
      id: toHex(secureRandomBytes(16)), groupId: group.id, eventId, originId, seq, text,
      createdAtMs: now, expiresAtMs: now + 7 * 24 * 60 * 60 * 1000,
    });
    this.ensurePendingLocalGroupDelivery(group, eventId, peers);
    await this.persistLocalOutbox();
  }

  private async queueLocalClip(
    group: MobileRuntimeGroup, kind: number, payload: Uint8Array, mime: string | undefined,
    preview: string | undefined, eventId: string, originId: string, seq: number,
    peers?: DevicePeerRecord[],
  ): Promise<void> {
    if (this.pendingLocalText.some(entry => entry.groupId === group.id &&
        entry.eventId === eventId && entry.seq === seq)) return;
    const now = Date.now();
    this.pendingLocalText.push({
      id: toHex(secureRandomBytes(16)), groupId: group.id, eventId, originId, seq,
      text: preview ?? '', kind, payloadBase64: encodeBase64(payload), mime, preview,
      createdAtMs: now, expiresAtMs: now + 7 * 24 * 60 * 60 * 1000,
    });
    this.ensurePendingLocalGroupDelivery(group, eventId, peers);
    await this.persistLocalOutbox();
  }

  /** Retry durable LAN-only text copies when a direct peer becomes reachable. */
  private async flushPendingLocalText(): Promise<void> {
    if (this.flushingLocalText || this.pendingLocalText.length === 0) return;
    this.flushingLocalText = true;
    let changed = false;
    try {
      const now = Date.now();
      const before = this.pendingLocalText.length;
      this.expirePendingLocalOutbox(now);
      if (this.pendingLocalText.length !== before) changed = true;
      for (const entry of [...this.pendingLocalText]) {
        if (entry.expiresAtMs <= now) {
          this.markLocalDeliveryExpired(entry);
          this.pendingLocalText = this.pendingLocalText.filter(candidate => candidate !== entry);
          changed = true;
          continue;
        }
        const group = this.groupByAnyId(entry.groupId);
        if (!group) {
          this.pendingLocalText = this.pendingLocalText.filter(candidate => candidate !== entry);
          changed = true;
          continue;
        }
        const clipKind = entry.kind ?? ClipKind.Text;
        const clipPayload = entry.payloadBase64
          ? decodeBase64(entry.payloadBase64)
          : new TextEncoder().encode(entry.text);
        if (group.kind === 'shared') {
          if (!(this.session && this.phase === 'online')) continue;
          try {
            const action = {
              groupId: decodeBase64(group.binding.groupId), eventId: fromHex(entry.eventId),
              originId: fromHex(entry.originId), seq: entry.seq,
            };
            if (!entry.kind && !entry.payloadBase64) {
              await this.sendTextThroughHub(entry.text, undefined, false, action);
            } else {
              await this.session.sendClip(clipKind, clipPayload, {
                mime: entry.mime, preview: entry.preview, timeoutMs: 15_000, ...action,
              });
            }
            this.pendingLocalText = this.pendingLocalText.filter(candidate => candidate !== entry);
            changed = true;
          } catch {
            // Keep the shared-group copy for the next reconnect.
          }
          continue;
        }
        const contentType = contentTypeForClip(clipKind, clipPayload);
        const peers = this.groupPeers(group).filter(peer =>
          this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (peers.length === 0) continue;
        try {
          const sent = entry.payloadBase64
            ? await this.sendClipToLANPeers(clipKind, clipPayload, {
                mime: entry.mime, preview: entry.preview, peers,
                groupId: decodeBase64(entry.groupId), eventId: fromHex(entry.eventId),
                originId: fromHex(entry.originId), seq: entry.seq,
              })
            : await this.sendTextToLANPeers(entry.text, peers, {
                groupId: decodeBase64(entry.groupId), eventId: fromHex(entry.eventId),
                originId: fromHex(entry.originId), seq: entry.seq,
              });
          if (sent && sent.failed.length === 0) {
            this.pendingLocalText = this.pendingLocalText.filter(candidate => candidate !== entry);
            changed = true;
          }
        } catch {
          // Keep the copy for the next reconnect; TTL is enforced above.
        }
      }
      if (changed) await this.persistLocalOutbox();
    } finally {
      this.flushingLocalText = false;
    }
  }

  async sendText(text: string): Promise<AddressOrigin | 'hub' | 'queued'> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    const payload = new TextEncoder().encode(text);
    if (payload.length > INLINE_THRESHOLD) return this.sendTextPrimary(text);
    const originalPrimary = this.primaryGroupId;
    const canSend = (group: MobileRuntimeGroup): boolean =>
      this.groupPeers(group).length > 0 ||
      (group.kind === 'shared' && Boolean(this.session && this.phase === 'online'));
    let chosen: MobileRuntimeGroup | null = this.primaryGroup();
    if (chosen?.kind === 'shared' && this.phase !== 'online') {
      const local = this.groups.find(group =>
        group.kind === 'local' && this.groupPeers(group).length > 0);
      if (local) {
        this.primaryGroupId = local.id;
        chosen = local;
      }
    }
    if (!chosen || !canSend(chosen)) {
      const alternative = this.groups.find(canSend);
      if (alternative) {
        this.primaryGroupId = alternative.id;
        chosen = alternative;
      }
    }
    const beforeIds = new Set(this.history.map(entry => entry.id));
    let result: AddressOrigin | 'hub';
    try {
      result = await this.sendTextPrimary(text);
    } catch (error) {
      const failedEntry = this.history.find(item =>
        !beforeIds.has(item.id) && item.direction === 'out' && item.kind === 'text' && item.text === text);
      if (chosen?.kind === 'local' && error instanceof Error &&
          error.message.startsWith('未连接到服务器，也没有找到已配对的局域网设备')) {
        let entry = failedEntry;
        if (!entry) {
          const eventId = toHex(secureRandomBytes(16));
          this.appendHistory({
            id: eventId, direction: 'out', kind: 'text', text, originId: eventId,
            originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
            atMs: Date.now(), deliveryState: 'pending',
          });
          entry = this.history.find(item => item.id === eventId);
        }
        if (entry) {
          const seq = chosen.state.nextSeq;
          chosen.state.nextSeq = Math.max(chosen.state.nextSeq, seq + 1);
          const allowedPeers = this.groupPeers(chosen).filter(peer =>
            this.peerAllowsSend(toHex(peer.deviceId), ContentType.Text));
          await this.queueLocalText(chosen, text, entry.id, entry.originId ?? entry.id, seq, allowedPeers);
          entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen)])];
          this.ensureItemState(toHex(this.identity!.deviceId), entry.originId ?? entry.id, entry.contentId, this.groupHex(chosen));
          this.primaryGroupId = originalPrimary;
          await this.persistGroups();
          await this.persistHistory();
          this.emit();
          return 'queued';
        }
      }
      this.primaryGroupId = originalPrimary;
      throw error;
    }
    const entry = this.history.find(item =>
      !beforeIds.has(item.id) && item.direction === 'out' && item.kind === 'text' && item.text === text);
    const eventIdHex = entry?.id;
    const chosenId = chosen?.id;
    if (entry && chosenId) {
      entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen!)])];
      this.ensureItemState(toHex(this.identity!.deviceId), entry.originId ?? entry.id, entry.contentId, this.groupHex(chosen!));
      void this.persistHistory();
    }
    if (eventIdHex) {
      const eventId = fromHex(eventIdHex);
      const originId = eventId.slice();
      const contentType = contentTypeForClip(ClipKind.Text, payload);
      for (const group of [...this.activeGroups()]) {
        if (group.id === chosenId) continue;
        const allowed = this.groupPeers(group).filter(peer =>
          this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (allowed.length === 0) continue;
        const seq = group.state.nextSeq;
        group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
        let deliveredAll = false;
        try {
          const sent = await this.sendTextToLANPeers(text, allowed, {
            groupId: decodeBase64(group.binding.groupId), eventId, originId, seq,
          });
          if (sent) {
            deliveredAll = sent.failed.length === 0;
          }
        } catch (error) {
          console.warn('[necto] extra group text fan-out failed', error);
        }
        if (!deliveredAll) {
          await this.queueLocalText(group, text, eventIdHex, toHex(originId), seq, allowed);
        }
        const row = this.history.find(item => item.id === eventIdHex);
        if (row) {
          row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
          this.ensureItemState(toHex(this.identity!.deviceId), row.originId ?? row.id, row.contentId, this.groupHex(group));
        }
      }
    }
    this.primaryGroupId = originalPrimary;
    await this.persistGroups();
    if (eventIdHex) await this.persistHistory();
    this.emit();
    return result;
  }

  private async sendTextPrimary(text: string): Promise<AddressOrigin | 'hub'> {
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    // Try paired peers directly even while our own hub session is healthy.
    // The other device may be offline from the server (for example while its
    // auto-reconnect is paused) and can still be reached over the LAN.
    const hubOnline = Boolean(this.session && this.phase === 'online');
    const peers = this.directSendPeers();
    const payload = new TextEncoder().encode(text);
    if (payload.length > INLINE_THRESHOLD) {
      return this.sendOversizeText(payload, peers, hubOnline);
    }
    const contentType = contentTypeForClip(ClipKind.Text, payload);
    const allowed = peers.filter(peer => this.peerAllowsSend(toHex(peer.deviceId), contentType));
    if (peers.length > 0 && allowed.length === 0) {
      throw new Error('没有设备允许接收这类内容。请在设置的“同步权限”中开启发送和接收。');
    }
    // LAN is the fast path whenever there is a Lan-enabled paired peer, even
    // when the hub is online and the group has several members. Only failed
    // direct deliveries fall back to the server (for the recipients that were
    // actually missed).
    if (allowed.length > 0) {
      const direct = await this.sendTextToLANPeers(text, allowed);
      if (direct) {
        if (direct.failed.length > 0 && hubOnline) {
          try {
            await this.sendTextThroughHub(
              text, direct.failed.map(peer => peer.deviceId.slice()), false,
            );
          } catch (error) {
            console.warn('[necto] hub fallback for missed LAN peers failed', error);
          }
        }
        return direct.origin;
      }
    }
    if (hubOnline) {
      return this.sendTextThroughHub(
        text, peers.length === 0 ? undefined : allowed.map(peer => peer.deviceId.slice()),
      );
    }
    throw new Error(LAN_UNAVAILABLE_MESSAGE);
  }

  /**
    * Text above the inline limit cannot travel as a ClipPut; send it as a
    * text file over the same LAN-first, hub-fallback routes as text.
    */
  private async sendOversizeText(
    payload: Uint8Array, _peers: DevicePeerRecord[], _hubOnline: boolean,
  ): Promise<AddressOrigin | 'hub'> {
    const name = `clipboard-${formatFileStamp(Date.now())}.txt`;
    return this.sendGeneratedFileToAllGroups(payload, name, 'text/plain');
  }

  /**
   * Oversize clipboard text has no native share id. Send one independently
   * keyed file copy to every active group and reuse origin/content ids so the
   * receivers merge the copies into one item.
   */
  private async sendGeneratedFileToAllGroups(
    data: Uint8Array, name: string, mime: string,
    _peers?: DevicePeerRecord[], _hubOnline?: boolean,
  ): Promise<AddressOrigin | 'hub'> {
    const originId = secureRandomBytes(16);
    const contentId = blobId(data);
    const originHex = toHex(originId);
    let firstOrigin: AddressOrigin | 'hub' | null = null;
    let lastError: unknown;
    let recorded = false;
    for (const group of this.activeGroups()) {
      const peers = this.groupPeers(group).filter(peer =>
        this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
      if (peers.length === 0) continue;
      const groupId = decodeBase64(group.id);
      try {
        if (group.kind === 'shared' && this.session && this.phase === 'online') {
          const result = await this.session.sendFile(data, name, {
            mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, groupId, originId, contentId,
            recipients: peers.map(peer => peer.deviceId.slice()),
          });
          if (!recorded) {
            this.appendHistory({
              id: toHex(result.msgId), direction: 'out', kind: 'file',
              originId: originHex, originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
              contentId: toHex(contentId), groupIds: [this.groupHex(group)],
              name, size: data.length, atMs: Date.now(),
            });
            recorded = true;
          }
          const row = this.history.find(entry => entry.originId === originHex);
          if (row) {
            row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
            row.contentId = toHex(contentId);
          }
          firstOrigin ??= 'hub';
          continue;
        }
        const sent = await this.sendFileToLANPeers(
          data, name, mime, undefined, undefined, {
            peers, groupId, originId, contentId, recordHistory: !recorded,
          },
        );
        const row = this.history.find(entry => entry.originId === originHex);
        if (row) {
          row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
          row.contentId = toHex(contentId);
        }
        firstOrigin ??= sent.origin;
        recorded = true;
      } catch (error) {
        lastError = error;
        if (isTerminalFileRejection(error)) throw error;
      }
    }
    if (firstOrigin !== null) return firstOrigin;
    throw lastError ?? new Error('文本超过 256 KiB，只能作为文件发送，但当前没有可用的发送通道。');
  }

  private directSendPeers(): DevicePeerRecord[] {
    const identity = this.identity;
    const state = this.state;
    if (!identity || !state) return [];
    return state.peers.filter(
      peer => !sameBytes(peer.deviceId, identity.deviceId) && peer.idPub !== undefined,
    );
  }

  private async sendTextThroughHub(
    text: string,
    recipients?: Uint8Array[],
    recordHistory = true,
    action?: {groupId?: Uint8Array; eventId?: Uint8Array; originId?: Uint8Array; seq?: number},
  ): Promise<'hub'> {
    const session = this.session;
    if (!session || this.phase !== 'online') throw new Error(LAN_UNAVAILABLE_MESSAGE);
    const sensitive = detectSensitiveText(text);
    const primary = this.primaryGroup();
    const groupKey = action?.groupId ? toHex(action.groupId) : primary ? this.groupHex(primary) : undefined;
    const deliveryPeers: DeliveryPeerMap | undefined = recipients && recipients.length > 0
      ? pendingDeliveryPeers(recipients.map(toHex), groupKey)
      : undefined;
    return this.sendThroughHub(
      session,
      {
        direction: 'out', kind: 'text', text,
        ...(sensitive.sensitive ? {sensitive: true, sensitiveRule: sensitive.rule} : {}),
        ...(deliveryPeers ? {deliveryPeers} : {}),
      },
      onQueued => session.sendText(text, {
        timeoutMs: 15_000, ...(recipients ? {recipients} : {}),
        ...(sensitive.sensitive ? {sensitive: true} : {}),
        ...(action ?? {}),
        // recordHistory=false passes no hook; keep the option absent then.
        ...(onQueued ? {onQueued} : {}),
      }),
      recordHistory,
    );
  }

  /**
   * One hub send with a visible delivery status. The history row appears as
   * "pending" as soon as the envelope is queued (with its real event id), stays
   * pending while the outbox keeps retrying after an EnvelopeAck timeout, and
   * records any other failure. The receiver's ClipAck later replaces it.
   */
  private async sendThroughHub(
    session: DeviceSession,
    row: Omit<HistoryEntry, 'id' | 'atMs'>,
    send: (onQueued?: (sent: {eventId: Uint8Array}) => void) => Promise<unknown>,
    recordHistory: boolean,
  ): Promise<'hub'> {
    if (!recordHistory) {
      await send();
      return 'hub';
    }
    let queuedId: string | null = null;
    try {
      const result = await send(sent => {
        queuedId = toHex(sent.eventId);
        this.appendHistory({...row, id: queuedId, atMs: Date.now(), deliveryState: 'pending'});
      });
      const sentOriginId = (result as {originId?: Uint8Array} | null)?.originId;
      if (sentOriginId && queuedId !== null) {
        const originId = toHex(sentOriginId);
        this.history = this.history.map(entry => entry.id === queuedId ? {...entry, originId} : entry);
        void this.persistHistory();
      }
      if (queuedId === null) {
        // The session did not report the queued id (no onQueued support);
        // record the row from the send result instead.
        const eventId = (result as {eventId?: Uint8Array} | null)?.eventId;
        if (eventId) this.appendHistory({...row, id: toHex(eventId), atMs: Date.now(), deliveryState: 'pending'});
      }
    } catch (error) {
      if (queuedId !== null) {
        // An EnvelopeAck timeout leaves the envelope in the outbox, so it is
        // still on its way; anything else is a final failure for this attempt.
        const retrying = error instanceof Error && /timeout waiting for EnvelopeAck/.test(error.message);
        this.setDeliveryState(queuedId, retrying ? 'pending' : 'failed', errorText(error));
      }
      throw error;
    }
    return 'hub';
  }

  /** Update the delivery feedback of one outgoing history row. */
  private setDeliveryState(
    id: string, deliveryState: HistoryEntry['deliveryState'], deliveryReason?: string,
  ): void {
    let changed = false;
    this.history = this.history.map(entry => {
      if (entry.id !== id || entry.direction !== 'out') return entry;
      changed = true;
      return {...entry, deliveryState, deliveryReason, deliveryUpdatedAtMs: Date.now()};
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  /** Register the peers of a locally queued copy before its ACK can arrive. */
  private ensurePendingLocalGroupDelivery(
    group: MobileRuntimeGroup, eventId: string, peers?: DevicePeerRecord[],
  ): void {
    const deliveries = (peers ?? this.groupPeers(group)).map(peer => ({
      eventId, peerId: toHex(peer.deviceId), groupId: this.groupHex(group),
    }));
    if (deliveries.length > 0) this.initOutgoingDelivery(eventId, deliveries);
  }

  /** Mark the group copy of one expired local-outbox entry as expired. */
  private markLocalDeliveryExpired(pending: PendingLocalText): boolean {
    const groupKey = canonicalGroupKey(pending.groupId);
    const now = Date.now();
    let changed = false;
    this.history = this.history.map(entry => {
      if (entry.direction !== 'out') return entry;
      if (entry.id !== pending.eventId && (!pending.originId || entry.originId !== pending.originId)) {
        return entry;
      }
      if (!entry.deliveryPeers) {
        if (entry.deliveryState !== 'pending') return entry;
        changed = true;
        return {
          ...entry, deliveryState: 'expired' as const, deliveryReason: 'delivery_expired',
          deliveryUpdatedAtMs: now,
        };
      }
      let entryChanged = false;
      const peers: DeliveryPeerMap = {...entry.deliveryPeers};
      for (const [peerId, peer] of Object.entries(peers)) {
        if (!peer.copies) continue;
        const copy = peer.copies[groupKey];
        if (!copy || (copy.state !== undefined && copy.state !== 'pending')) continue;
        const copies = {
          ...peer.copies,
          [groupKey]: {state: 'expired' as const, reason: 'delivery_expired', updatedAtMs: now},
        };
        peers[peerId] = {...peer, ...aggregateDeliveryStates(Object.values(copies)), copies};
        entryChanged = true;
      }
      if (!entryChanged) return entry;
      changed = true;
      const aggregate = aggregateDelivery(peers);
      return {
        ...entry, deliveryPeers: peers, deliveryState: aggregate.state,
        deliveryReason: aggregate.reason, deliveryUpdatedAtMs: now,
      };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
    return changed;
  }

  /** Drop expired local copies and expose their per-group delivery expiry. */
  private expirePendingLocalOutbox(now: number): void {
    const expired = this.pendingLocalText.filter(entry => entry.expiresAtMs <= now);
    if (expired.length === 0) return;
    this.pendingLocalText = this.pendingLocalText.filter(entry => entry.expiresAtMs > now);
    for (const entry of expired) this.markLocalDeliveryExpired(entry);
    void this.persistLocalOutbox();
  }

  /**
   * Register every recipient of an outgoing clip so ack results are tracked
   * per peer instead of one shared deliveryState being overwritten by the
   * last receiver to answer.
   */
  private initOutgoingDelivery(
    historyId: string,
    deliveries: {eventId: string; peerId: string; groupId?: string}[],
  ): void {
    if (deliveries.length === 0) return;
    let changed = false;
    this.history = this.history.map(entry => {
      if (entry.id !== historyId || entry.direction !== 'out') return entry;
      const peers: DeliveryPeerMap = {...(entry.deliveryPeers ?? {})};
      const eventPeers: Record<string, string> = {...(entry.deliveryEventPeers ?? {})};
      for (const delivery of deliveries) {
        const current = peers[delivery.peerId] ?? {state: 'pending' as const};
        const groupKey = delivery.groupId ? canonicalGroupKey(delivery.groupId) : '';
        if (groupKey) {
          const copies = {
            ...(current.copies ?? {}),
            [groupKey]: (current.copies?.[groupKey]) ?? {state: 'pending' as const},
          };
          peers[delivery.peerId] = {
            ...current, ...aggregateDeliveryStates(Object.values(copies)), copies,
          };
        } else {
          peers[delivery.peerId] = current;
        }
        if (delivery.eventId !== entry.id) eventPeers[delivery.eventId] = delivery.peerId;
      }
      const aggregate = aggregateDelivery(peers);
      changed = true;
      return {
        ...entry, deliveryPeers: peers,
        ...(Object.keys(eventPeers).length > 0 ? {deliveryEventPeers: eventPeers} : {}),
        deliveryState: aggregate.state, deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  private async sendTextToLANPeers(
    text: string,
    peers?: DevicePeerRecord[],
    action?: {groupId?: Uint8Array; eventId?: Uint8Array; originId?: Uint8Array; seq?: number},
  ): Promise<{origin: AddressOrigin; eventId: string; failed: DevicePeerRecord[]} | null> {
    peers ??= this.directSendPeers();
    if (peers.length === 0) return null;
    let delivered: {origin: AddressOrigin; eventId: string} | null = null;
    const failed: DevicePeerRecord[] = [];
    const deliveries: {eventId: string; peerId: string; groupId?: string}[] = [];
    const primary = this.primaryGroup();
    const groupKey = action?.groupId ? toHex(action.groupId) : primary ? this.groupHex(primary) : undefined;
    let lastError: unknown;
    const payload = new TextEncoder().encode(text);
    const detection = detectSensitiveText(text);
    for (const peer of peers) {
      try {
        const sent = await this.sendClipToPeer(toHex(peer.deviceId), ClipKind.Text, payload, {
          mime: 'text/plain',
          preview: [...text].slice(0, 200).join(''),
          sensitive: detection.sensitive,
          ...action,
        });
        if (!delivered) delivered = sent;
        deliveries.push({
          eventId: sent.eventId, peerId: toHex(peer.deviceId),
          ...(groupKey ? {groupId: groupKey} : {}),
        });
      } catch (error) {
        lastError = error;
        failed.push(peer);
      }
    }
    if (delivered) {
      this.appendSentClip(delivered.eventId, ClipKind.Text, payload, text, sensitiveMark(detection));
      this.initOutgoingDelivery(delivered.eventId, deliveries);
      return {...delivered, failed};
    }
    console.warn('[necto] no LAN peer accepted the text', lastError);
    return null;
  }

  /**
   * Send one clipboard event directly to a device. Tries LAN (mDNS), the
   * optional direct (user-overlay) address, then server relay, with the last
   * successful origin remembered per device. The hub session remains the
   * fallback when no direct path is reachable.
   */
  async sendTextToPeer(deviceIdHex: string, text: string, directEndpoint?: string): Promise<AddressOrigin | 'hub'> {
    const payload = new TextEncoder().encode(text);
    const contentType = contentTypeForClip(ClipKind.Text, payload);
    if (!this.peerAllowsSend(deviceIdHex, contentType)) {
      throw new Error('该设备不允许接收这类内容，或本机已在“同步权限”中关闭发送。');
    }
    if (payload.length > INLINE_THRESHOLD) {
      return this.sendOversizeTextToPeer(deviceIdHex, payload, directEndpoint);
    }
    try {
      const sent = await this.sendClipToPeer(
        deviceIdHex,
        ClipKind.Text,
        payload,
        {
          mime: 'text/plain',
          preview: [...text].slice(0, 200).join(''),
          sensitive: detectSensitiveText(text).sensitive,
        },
        directEndpoint,
      );
      this.appendSentClip(
        sent.eventId, ClipKind.Text, payload, text,
        sensitiveMark(detectSensitiveText(text)),
      );
      return sent.origin;
    } catch (error) {
      // Last-resort path: the authenticated server session already provides
      // store-and-forward even when LAN/direct/relay are all unreachable.
      if (this.session && this.phase === 'online') {
        return this.sendTextThroughHub(text);
      }
      throw error;
    }
  }

  /** Oversized text to one peer: a text file over LAN/direct, then the hub. */
  private async sendOversizeTextToPeer(
    deviceIdHex: string, payload: Uint8Array, directEndpoint?: string,
  ): Promise<AddressOrigin | 'hub'> {
    if (!this.peerAllowsSend(deviceIdHex, ContentType.File)) {
      throw new Error('该设备不允许接收文件；超长文本只能作为文件发送。');
    }
    const name = `clipboard-${formatFileStamp(Date.now())}.txt`;
    if (this.peerAllowsSend(deviceIdHex, ContentType.File)) {
      try {
        const {session, origin} = await this.connectPeer(deviceIdHex, directEndpoint);
        const result = await session.sendFile(payload, name, {mime: 'text/plain', timeoutMs: SHARED_FILE_TIMEOUT_MS});
        this.appendHistory({
          id: toHex(result.msgId), direction: 'out', kind: 'file', name, size: payload.length, atMs: Date.now(),
        });
        return origin;
      } catch (error) {
        if (!(this.session && this.phase === 'online')) throw error;
        console.warn('[necto] oversized text fell back to the hub', error);
      }
    }
    const session = this.session;
    if (session && this.phase === 'online') {
      const result = await session.sendFile(payload, name, {
        mime: 'text/plain', timeoutMs: SHARED_FILE_TIMEOUT_MS,
        recipients: [fromHex(deviceIdHex)],
      });
      this.appendHistory({
        id: toHex(result.msgId), direction: 'out', kind: 'file', name, size: payload.length, atMs: Date.now(),
      });
      return 'hub';
    }
    throw new Error('文本超过 256 KiB，只能作为文件发送，但当前没有可用的发送通道。');
  }

  private rememberLanAddress(deviceIdHex: string, address: string): void {
    const id = deviceIdHex.toLowerCase();
    if (!address) return;
    this.lanAddressCache.set(id, {address, seenAt: Date.now()});
  }

  private cachedLanAddress(deviceIdHex: string): string | undefined {
    const id = deviceIdHex.toLowerCase();
    const cached = this.lanAddressCache.get(id);
    if (!cached) return undefined;
    if (Date.now() - cached.seenAt > LAN_ADDRESS_TTL_MS) {
      this.lanAddressCache.delete(id);
      return undefined;
    }
    return cached.address;
  }

  private async connectPeer(
    deviceIdHex: string,
    directEndpoint?: string,
    allowRelay = true,
  ): Promise<{session: DeviceSession; origin: AddressOrigin}> {
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    const foundPeer = this.findPeerEntry(deviceIdHex);
    const peer = foundPeer?.peer;
    if (!peer || !peer.idPub) throw new Error('设备信息尚未同步完成，请稍后重试。');
    const live = this.liveDirectSession(peer.deviceId, allowRelay);
    if (live) {
      // Sending several texts must not pay for a fresh mDNS scan, QUIC
      // handshake and full DeviceSession setup on every message. Reuse the
      // already authenticated direct link to this exact peer and keep the
      // presence set consistent with it.
      this.directOnlineIds.add(deviceIdHex);
      return live;
    }
    if (!quicBridge || !nectoNative) throw new Error('当前设备不支持此连接方式，请更新 Necto。');
    const bridge = quicBridge;
    const native = nectoNative;
    // Reuse the same full Wi-Fi scan as the devices page instead of relying on
    // a second, target-specific mDNS lookup. Without this, a send started from
    // the send tab can report "no LAN device" until the devices page happened
    // to be opened first.
    if (!this.cachedLanAddress(deviceIdHex) && typeof native.discoverLanDevices === 'function') {
      try {
        await this.scanLanDevices(1500);
      } catch (error) {
        console.warn('[necto] pre-send LAN scan failed', error);
      }
    }
    const binding = this.binding;
    const hub = storedToHub(binding);
    const peerLookup = (id: Uint8Array) => sameBytes(id, peer.deviceId) ? peer.idPub : undefined;
    const candidates: {origin: AddressOrigin; endpoint: string}[] = [];
    const cachedAddress = this.cachedLanAddress(deviceIdHex);
    const lanEnabled = this.settings.lanEnabled !== false;
    if (lanEnabled) {
      if (cachedAddress) candidates.push({origin: 'lan', endpoint: `cached:${cachedAddress}`});
      candidates.push({origin: 'lan', endpoint: 'mdns'});
    }
    if (allowRelay) candidates.push({origin: 'relay', endpoint: binding.quicUrl ?? ''});
    if (directEndpoint && lanEnabled) candidates.push({origin: 'direct', endpoint: directEndpoint});
    const selected = await selectAddress<MemberTransport>(candidates, {
      preferred: this.routeMemory[deviceIdHex],
      timeoutMs: 2000,
      tryCandidate: async (candidate) => {
        if (candidate.origin === 'lan') {
          const fromCache = candidate.endpoint.startsWith('cached:');
          let address = fromCache ? candidate.endpoint.slice('cached:'.length) : '';
          if (!address) {
            const found = await native.discoverHubQuic(deviceIdHex, 2000);
            if (!found) throw new Error('本地网络中没有找到该设备。');
            address = found.address;
          }
          try {
            const client = await QuicClient.connect(bridge, `quic://${address}`, {
              identity: this.identity!, capabilities: CAPABILITIES, peerLookup,
              expectedServerId: peer.deviceId, allowUnpaired: false,
              advertiseIdentity: true,
              handshakeTimeoutMs: 2000, dialTimeoutMs: 2000,
            });
            if (client.needsPairing) {
              // The pinned handshake completed in pairing mode: the peer no
              // longer lists this device, so the local pair is gone there.
              client.close();
              this.handlePeerDissolvedEvidence(deviceIdHex);
              throw new Error('对方已解除与本机的局域网配对。');
            }
            this.rememberLanAddress(deviceIdHex, address);
            return client;
          } catch (error) {
            if (fromCache) this.lanAddressCache.delete(deviceIdHex.toLowerCase());
            throw error;
          }
        }
        if (candidate.origin === 'direct') {
          const client = await QuicClient.connect(bridge, `quic://${candidate.endpoint}`, {
            identity: this.identity!, capabilities: CAPABILITIES, peerLookup,
            expectedServerId: peer.deviceId, allowUnpaired: false,
            advertiseIdentity: true,
            handshakeTimeoutMs: 2000, dialTimeoutMs: 2000,
          });
          if (client.needsPairing) {
            client.close();
            this.handlePeerDissolvedEvidence(deviceIdHex);
            throw new Error('对方已解除与本机的局域网配对。');
          }
          return client;
        }
        if (!binding.quicUrl) throw new Error('未配置服务器的本地直连地址。');
        return RelayClient.connect(bridge, binding.quicUrl, {
          identity: this.identity!, capabilities: CAPABILITIES, peerLookup,
          serverDeviceId: hub.deviceId, serverPublicKey: hub.ed25519Public,
          targetDeviceId: peer.deviceId, handshakeTimeoutMs: 2000, dialTimeoutMs: 2000,
        });
      },
      onSelected: (candidate) => {
        this.routeMemory[deviceIdHex] = candidate.origin;
        void AsyncStorage.setItem(ROUTE_MEMORY_KEY, JSON.stringify(this.routeMemory)).catch(() => undefined);
      },
      onAttemptFailed: (attempt) => {
        console.warn('[necto] peer route failed', attempt);
      },
    });
    const session = await this.attachDirectTransport(selected.value);
    this.directSessionOrigins.set(session, selected.origin);
    return {session, origin: selected.origin};
  }

  /** An already authenticated, still-running session to this direct peer. */
  private liveDirectSession(
    peerDeviceId: Uint8Array,
    allowRelay = true,
  ): {session: DeviceSession; origin: AddressOrigin} | null {
    for (const session of this.directSessions) {
      if (!session.isRunning || !sameBytes(session.hub.deviceId, peerDeviceId)) continue;
      const origin =
        this.directSessionOrigins.get(session) ??
        this.routeMemory[toHex(peerDeviceId)] ??
        'lan';
      if (!allowRelay && origin === 'relay') continue;
      return {session, origin};
    }
    return null;
  }

  private async sendClipToPeer(
    deviceIdHex: string,
    kind: number,
    payload: Uint8Array,
    options: {
      mime?: string; preview?: string; timeoutMs?: number; sensitive?: boolean;
      groupId?: Uint8Array; eventId?: Uint8Array; originId?: Uint8Array; seq?: number;
    },
    directEndpoint?: string,
  ): Promise<{origin: AddressOrigin; eventId: string}> {
    const contentType = contentTypeForClip(kind, payload);
    if (!this.peerAllowsSend(deviceIdHex, contentType)) {
      throw new Error('该设备不允许接收这类内容，或本机已在“同步权限”中关闭发送。');
    }
    const defaultGroupId = this.binding ? decodeBase64(this.binding.groupId) : undefined;
    const groupHex = options.groupId ?? defaultGroupId;
    const sendGroup = groupHex ? this.groupByAnyId(toHex(groupHex)) : this.primaryGroup();
    const allowRelay = !sendGroup || sendGroup.kind === 'shared';
    const {session, origin} = await this.connectPeer(deviceIdHex, directEndpoint, allowRelay);
    const result = await session.sendClip(kind, payload, {
      mime: options.mime, preview: options.preview,
      timeoutMs: options.timeoutMs ?? 15_000,
      sensitive: options.sensitive,
      ...(options.groupId ?? defaultGroupId ? {groupId: options.groupId ?? defaultGroupId} : {}),
      ...(options.eventId ? {eventId: options.eventId} : {}),
      ...(options.originId ? {originId: options.originId} : {}),
      ...(options.seq === undefined ? {} : {seq: options.seq}),
    });
    return {origin, eventId: toHex(result.eventId)};
  }

  private appendSentClip(
    eventId: string, kind: number, payload: Uint8Array, text: string,
    extra?: Pick<HistoryEntry, 'sensitive' | 'sensitiveRule' | 'groupIds'> & {originId?: string},
  ): void {
    const history: HistoryEntry = {
      id: eventId, direction: 'out', kind: 'text', text, atMs: Date.now(),
      ...extra,
    };
    if (kind !== ClipKind.Text) {
      history.clipKind =
        kind === ClipKind.HTML ? 'html' : kind === ClipKind.RTF ? 'rtf' : kind === ClipKind.ImagePNG ? 'png' : 'text';
      history.payloadBase64 = encodeBase64(payload);
    }
    this.appendHistory(history);
  }

  private async sendClipToLANPeers(
    kind: number,
    payload: Uint8Array,
    options: {
      mime?: string; preview?: string; groupId?: Uint8Array;
      eventId?: Uint8Array; originId?: Uint8Array; seq?: number;
      peers?: DevicePeerRecord[];
    },
  ): Promise<{
    origin: AddressOrigin; eventId: string; failed: DevicePeerRecord[];
    deliveries: {eventId: string; peerId: string; groupId?: string}[];
  } | null> {
    const contentType = contentTypeForClip(kind, payload);
    const peers = (options.peers ?? this.directSendPeers()).filter(peer =>
      this.peerAllowsSend(toHex(peer.deviceId), contentType));
    if (peers.length === 0) return null;
    let delivered: {origin: AddressOrigin; eventId: string} | null = null;
    let lastError: unknown;
    const failed: DevicePeerRecord[] = [];
    const deliveries: {eventId: string; peerId: string; groupId?: string}[] = [];
    const primary = this.primaryGroup();
    const groupKey = options.groupId ? toHex(options.groupId) : primary ? this.groupHex(primary) : undefined;
    for (const peer of peers) {
      try {
        const sent = await this.sendClipToPeer(
          toHex(peer.deviceId), kind, payload, options,
        );
        if (!delivered) delivered = sent;
        deliveries.push({
          eventId: sent.eventId, peerId: toHex(peer.deviceId),
          ...(groupKey ? {groupId: groupKey} : {}),
        });
      } catch (error) {
        lastError = error;
        failed.push(peer);
      }
    }
    if (!delivered) console.warn('[necto] no LAN peer accepted the clipboard', lastError);
    return delivered ? {...delivered, failed, deliveries} : null;
  }

  private async sendFileToLANPeers(
    data: Uint8Array,
    name: string,
    mime?: string,
    onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
    options?: {
      peers?: DevicePeerRecord[];
      groupId?: Uint8Array;
      originId?: Uint8Array;
      contentId?: Uint8Array;
      recordHistory?: boolean;
    },
  ): Promise<{origin: AddressOrigin; failed: DevicePeerRecord[]; rejected: DevicePeerRecord[]}> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    const peers = (options?.peers ?? this.directSendPeers()).filter(peer =>
      this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
    if (peers.length === 0) throw new Error(LAN_UNAVAILABLE_MESSAGE);
    let delivered: AddressOrigin | null = null;
    let deliveredId: string | null = null;
    let lastError: unknown;
    const failed: DevicePeerRecord[] = [];
    const rejected: DevicePeerRecord[] = [];
    let terminalError: unknown;
    for (const peer of peers) {
      if (signal?.aborted) break;
      try {
        const sendGroup = options?.groupId ? this.groupById(encodeBase64(options.groupId)) : this.primaryGroup();
        const allowRelay = !sendGroup || sendGroup.kind === 'shared';
        const {session, origin} = await this.connectPeer(toHex(peer.deviceId), undefined, allowRelay);
        const result = await session.sendFile(data, name, {
          mime, timeoutMs: SHARED_FILE_TIMEOUT_MS,
          ...(onBytesProgress ? {onBytesProgress} : {}),
          ...(signal ? {signal} : {}),
          ...(options?.groupId ? {groupId: options.groupId} : {}),
          ...(options?.originId ? {originId: options.originId} : {}),
          ...(options?.contentId ? {contentId: options.contentId} : {}),
        });
        delivered = origin;
        if (!deliveredId) deliveredId = toHex(result.msgId);
      } catch (error) {
        lastError = error;
        if (isTerminalFileRejection(error)) {
          rejected.push(peer);
          terminalError = error;
        } else {
          failed.push(peer);
        }
        if (signal?.aborted) break;
      }
    }
    if (delivered) {
      if (options?.recordHistory !== false) {
        const originHex = options?.originId ? toHex(options.originId) : undefined;
        const groupKey = options?.groupId ? toHex(options.groupId) : undefined;
        if (!originHex || !this.history.some(entry => entry.originId === originHex)) {
          this.appendHistory({
            id: deliveredId ?? '', direction: 'out', kind: 'file', name, size: data.length,
            originId: originHex, originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
            ...(options?.contentId ? {contentId: toHex(options.contentId)} : {}),
            ...(groupKey ? {groupIds: [groupKey]} : {}),
            atMs: Date.now(),
          });
        }
      }
      return {origin: delivered, failed, rejected};
    }
    if (terminalError !== undefined) {
      const terminal = new Error(terminalError instanceof Error ? terminalError.message : String(terminalError));
      (terminal as Error & {terminal?: boolean}).terminal = true;
      throw terminal;
    }
    console.warn('[necto] no LAN peer accepted the file', lastError);
    throw new Error(LAN_UNAVAILABLE_MESSAGE);
  }

  /** Send the current clipboard in its richest inline form (falls back to text). */
  async sendClipboardRich(): Promise<void> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    const clip = await nectoNative.readClipboard();
    if (!clip) throw new Error('剪贴板为空。');
    await this.sendClipboardSnapshot(clip);
  }

  /**
   * Send a clipboard snapshot the user confirmed. The foreground prompt uses
   * this so the exact previewed payload is sent even if the clipboard changes
   * while the dialog is open.
   */
  async sendClipboardSnapshot(clip: ClipboardRead): Promise<void> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) throw new Error('请先完成配对。');
    if (clip.sensitive) throw new Error('系统将这条剪贴板内容标记为敏感，已跳过。');
    const choice = chooseClipboardContent(clip);
    if (!choice) throw new Error('剪贴板中没有可发送的内容。');
    if (choice.kind === ClipKind.Text) {
      await this.sendText(clip.text ?? '');
      return;
    }
    const originalPrimary = this.primaryGroupId;
    const canSend = (group: MobileRuntimeGroup): boolean =>
      this.groupPeers(group).filter(peer =>
        this.peerAllowsSend(toHex(peer.deviceId), contentTypeForClip(choice.kind, choice.payload))).length > 0 ||
      (group.kind === 'shared' && Boolean(this.session && this.phase === 'online'));
    let chosen: MobileRuntimeGroup | null = this.primaryGroup();
    if (chosen?.kind === 'shared' && this.phase !== 'online') {
      const local = this.groups.find(group =>
        group.kind === 'local' && this.groupPeers(group).length > 0);
      if (local) {
        this.primaryGroupId = local.id;
        chosen = local;
      }
    }
    if (!chosen || !canSend(chosen)) {
      const alternative = this.groups.find(canSend);
      if (alternative) {
        this.primaryGroupId = alternative.id;
        chosen = alternative;
      }
    }
    const beforeIds = new Set(this.history.map(entry => entry.id));
    try {
      await this.sendClipboardSnapshotPrimary(clip, choice);
    } catch (error) {
      const failedEntry = this.history.find(item => !beforeIds.has(item.id) && item.direction === 'out');
      if (chosen?.kind === 'local' && error instanceof Error &&
          error.message.startsWith('未连接到服务器，也没有找到已配对的局域网设备')) {
        let eventIdHex = failedEntry?.id;
        let entry = failedEntry;
        if (!entry) {
          eventIdHex = toHex(secureRandomBytes(16));
          this.appendSentClip(eventIdHex, choice.kind, choice.payload, choice.historyText);
          entry = this.history.find(item => item.id === eventIdHex);
        }
        if (entry) {
          const seq = chosen.state.nextSeq;
          chosen.state.nextSeq = Math.max(chosen.state.nextSeq, seq + 1);
          const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
          const allowedPeers = this.groupPeers(chosen).filter(peer =>
            this.peerAllowsSend(toHex(peer.deviceId), contentTypeForClip(choice.kind, choice.payload)));
          await this.queueLocalClip(chosen, choice.kind, choice.payload, choice.mime, preview,
            entry.id, entry.originId ?? entry.id, seq, allowedPeers);
          entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen)])];
          entry.originDevice = this.identity ? toHex(this.identity.deviceId) : undefined;
          entry.deliveryState = 'pending';
          this.ensureItemState(toHex(this.identity!.deviceId), entry.originId ?? entry.id, entry.contentId, this.groupHex(chosen));
          this.primaryGroupId = originalPrimary;
          await this.persistGroups();
          await this.persistHistory();
          this.emit();
          return;
        }
      }
      this.primaryGroupId = originalPrimary;
      throw error;
    }
    const entry = this.history.find(item => !beforeIds.has(item.id) && item.direction === 'out');
    const eventIdHex = entry?.id;
    const chosenId = chosen?.id;
    if (entry && chosenId) {
      entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen!)])];
      void this.persistHistory();
    }
    if (eventIdHex) {
      const eventId = fromHex(eventIdHex);
      const originId = eventId.slice();
      const contentType = contentTypeForClip(choice.kind, choice.payload);
      const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
      for (const group of [...this.activeGroups()]) {
        if (group.id === chosenId) continue;
        const allowed = this.groupPeers(group).filter(peer =>
          this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (allowed.length === 0) continue;
        const seq = group.state.nextSeq;
        group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
        let deliveredAll = false;
        try {
          const sent = await this.sendClipToLANPeers(choice.kind, choice.payload, {
            mime: choice.mime, preview,
            groupId: decodeBase64(group.binding.groupId), eventId, originId, seq, peers: allowed,
          });
          if (sent) {
            deliveredAll = sent.failed.length === 0;
            this.appendSentClip(eventIdHex, choice.kind, choice.payload, choice.historyText);
            this.initOutgoingDelivery(eventIdHex, sent.deliveries);
          }
        } catch (error) {
          console.warn('[necto] extra group rich clip fan-out failed', error);
        }
        if (!deliveredAll) {
          await this.queueLocalClip(group, choice.kind, choice.payload, choice.mime, preview,
            eventIdHex, toHex(originId), seq, allowed);
        }
        const row = this.history.find(item => item.id === eventIdHex);
        if (row) {
          row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
          this.ensureItemState(toHex(this.identity!.deviceId), row.originId ?? row.id, row.contentId, this.groupHex(group));
        }
      }
    }
    this.primaryGroupId = originalPrimary;
    await this.persistGroups();
    if (eventIdHex) await this.persistHistory();
    this.emit();
  }

  private async sendClipboardSnapshotPrimary(
    clip: ClipboardRead, choice: NonNullable<ReturnType<typeof chooseClipboardContent>>,
  ): Promise<void> {
    const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
    const hubOnline = Boolean(this.session && this.phase === 'online');
    const peers = this.directSendPeers();
    const contentType = contentTypeForClip(choice.kind, choice.payload);
    const allowed = peers.filter(peer => this.peerAllowsSend(toHex(peer.deviceId), contentType));
    if (peers.length > 0 && allowed.length === 0) {
      throw new Error('没有设备允许接收这类内容。请在设置的“同步权限”中开启发送和接收。');
    }
    const primary = this.primaryGroup();
    const groupKey = primary ? this.groupHex(primary) : undefined;
    const direct = allowed.length > 0
      ? await this.sendClipToLANPeers(choice.kind, choice.payload, {
          mime: choice.mime, preview,
        })
      : null;
    const hubSession = this.session;
    if (direct) {
      this.appendSentClip(direct.eventId, choice.kind, choice.payload, choice.historyText);
      this.initOutgoingDelivery(direct.eventId, direct.deliveries);
      // LAN succeeded for some recipients but not all. Offer only the missed
      // recipients to the hub instead of forcing the whole content through
      // the server (or dropping the failed recipients).
      if (direct.failed.length > 0 && hubOnline && hubSession) {
        const failed = direct.failed.map(peer => peer.deviceId.slice());
        const kind = choice.kind;
        const payload = choice.payload;
        try {
          await this.sendThroughHub(
            hubSession,
            {direction: 'out', kind: 'text', text: choice.historyText},
            onQueued => hubSession.sendClip(kind, payload, {
              mime: choice.mime, preview, timeoutMs: 15_000,
              recipients: failed, onQueued,
            }),
            false,
          );
        } catch (error) {
          console.warn('[necto] rich clip hub fallback for missed LAN peers failed', error);
        }
      }
      return;
    }
    if (hubOnline && hubSession) {
      const kind = choice.kind;
      const payload = choice.payload;
      await this.sendThroughHub(
        hubSession,
        {
          direction: 'out', kind: 'text', text: choice.historyText,
          ...(allowed.length > 0 ? {
            deliveryPeers: pendingDeliveryPeers(allowed.map(peer => toHex(peer.deviceId)), groupKey),
          } : {}),
          ...(kind !== ClipKind.Text ? {
            clipKind: kind === ClipKind.HTML ? 'html' : kind === ClipKind.RTF ? 'rtf' : kind === ClipKind.ImagePNG ? 'png' : 'text',
            payloadBase64: encodeBase64(payload),
          } : {}),
        },
        onQueued => hubSession.sendClip(kind, payload, {
          mime: choice.mime, preview, timeoutMs: 15_000,
          ...(peers.length > 0 ? {recipients: allowed.map(peer => peer.deviceId.slice())} : {}),
          onQueued,
        }),
        true,
      );
      return;
    }
    throw new Error(LAN_UNAVAILABLE_MESSAGE);
  }

  /** Put a locally stored history entry back on the system clipboard. */
  async copyToClipboard(text: string): Promise<void> {
    if (!text) throw new Error('没有可复制的文本。');
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    const written = await nectoNative.writeClipboard(text);
    if (!written) throw new Error('写入系统剪贴板失败，请稍后重试。');
  }

  /** Copy a rich history row back to the OS clipboard using its saved payload. */
  async copyHistoryEntry(entry: HistoryEntry): Promise<void> {
    if (entry.kind === 'file') throw new Error('文件记录请在文件历史页查看。');
    if (entry.clipKind && entry.clipKind !== 'text' && entry.payloadBase64) {
      if (!nectoNative || typeof nectoNative.writeClipboardRich !== 'function') {
        throw new Error('当前版本不支持带格式的剪贴板内容，请更新 Necto。');
      }
      const written = await nectoNative.writeClipboardRich(entry.clipKind, entry.payloadBase64, entry.text ?? null);
      if (!written) throw new Error('写入系统剪贴板失败，请稍后重试。');
      return;
    }
    await this.copyToClipboard(entry.text ?? '');
  }

  /**
   * Broadcast one local item-state action to every authenticated session.
   * Each envelope carries the same action_id so receivers apply it once even
   * when the item is present in several groups.
   */
  private async sendItemStateToGroup(
    group: MobileRuntimeGroup, message: ItemState,
  ): Promise<boolean> {
    const groupId = decodeBase64(group.binding.groupId);
    const sessions = new Set<DeviceSession>();
    const members = new Set(this.groupPeers(group).map(peer => toHex(peer.deviceId)));
    if (group.kind === 'shared' && this.session) sessions.add(this.session);
    for (const session of this.directSessions) {
      if (!members.has(toHex(session.hub.deviceId))) continue;
      if (group.kind === 'local' && this.directSessionOrigins.get(session) === 'relay') continue;
      sessions.add(session);
    }
    let delivered = false;
    await Promise.all([...sessions].map(async session => {
      try {
        await session.sendItemState(message, {timeoutMs: 15_000, groupId});
        delivered = true;
      } catch {
        // Retried by the next local action/reconnect; state is also persisted.
      }
    }));
    return delivered;
  }

  /** Queue one ItemState copy for a group in the item's durable outbox. */
  private queueItemStateCopy(state: MobileItemState, groupId: string, message: ItemState): void {
    const groupKey = canonicalGroupKey(groupId);
    const actionId = toHex(message.actionId);
    if (!state.outbox) state.outbox = [];
    if (state.outbox.some(entry => entry.groupId === groupKey && entry.actionId === actionId)) return;
    state.outbox.push({
      groupId: groupKey, actionId, op: message.op, lamport: Number(message.lamport),
      actor: toHex(message.actor), expiresAtMs: Date.now() + ITEM_STATE_TTL_MS,
    });
  }

  /** Replay the current winning state after an item first appears in a group. */
  private async resendCurrentItemStateToGroup(state: MobileItemState, groupId: string): Promise<void> {
    if (!this.groupByAnyId(groupId)) return;
    const originId = fromHex(state.originId);
    const originDevice = fromHex(state.originDevice);
    if (state.pinLamport > 0 && state.pinAction) {
      this.queueItemStateCopy(state, groupId, {
        originId, originDevice, op: state.pinned ? ItemStateOp.Pin : ItemStateOp.Unpin,
        lamport: state.pinLamport, actor: fromHex(state.pinActor), actionId: fromHex(state.pinAction),
      });
    }
    if (state.deleted && state.deleteAction) {
      this.queueItemStateCopy(state, groupId, {
        originId, originDevice, op: ItemStateOp.Delete, lamport: state.deleteLamport,
        actor: fromHex(state.deleteActor), actionId: fromHex(state.deleteAction),
      });
    }
    this.persistItemStates();
    await this.flushItemStateOutbox();
  }

  /**
   * Flush durable per-item/per-group ItemState copies. Each copy has the same
   * 7-day TTL as a content copy, counted from creation, and is retried until
   * an authenticated session accepts it or the TTL elapses. Successful sends
   * leave the outbox; failed ones stay for the next reconnect/action.
   */
  private flushItemStateOutbox(): Promise<boolean> {
    if (this.itemStateFlushPromise) return this.itemStateFlushPromise;
    this.itemStateFlushPromise = (async () => {
      let delivered = false;
      let changed = false;
      const now = Date.now();
      for (const state of Object.values(this.itemStates)) {
        const copies = state.outbox;
        if (!copies || copies.length === 0) continue;
        const originId = fromHex(state.originId);
        const originDevice = fromHex(state.originDevice);
        const processed = new Set<(typeof copies)[number]>();
        for (const copy of copies) {
          if (copy.expiresAtMs <= now) {
            processed.add(copy);
            changed = true;
            continue;
          }
          const group = this.groupByAnyId(copy.groupId);
          if (!group) {
            processed.add(copy);
            changed = true;
            continue;
          }
          try {
            const sent = await this.sendItemStateToGroup(group, {
              originId, originDevice, op: copy.op, lamport: copy.lamport,
              actor: fromHex(copy.actor), actionId: fromHex(copy.actionId),
            });
            if (sent) {
              processed.add(copy);
              delivered = true;
              changed = true;
            }
          } catch {
            // Keep the copy queued for the next reconnect or local action.
          }
        }
        if (processed.size > 0) {
          state.outbox = state.outbox?.filter(entry => !processed.has(entry));
        }
      }
      if (changed) this.persistItemStates();
      return delivered;
    })().finally(() => { this.itemStateFlushPromise = null; });
    return this.itemStateFlushPromise;
  }

  private async broadcastItemState(entry: HistoryEntry, op: number): Promise<boolean> {
    if (!this.identity) return false;
    const originId = fromHex(entry.originId ?? entry.id);
    let originDevice: Uint8Array | null = null;
    if (entry.direction === 'out') {
      originDevice = this.identity.deviceId.slice();
    } else if (entry.originDevice && /^[0-9a-f]{32}$/i.test(entry.originDevice)) {
      originDevice = fromHex(entry.originDevice);
    }
    if (!originDevice || originId.length !== 16) return false;
    const itemState = this.ensureItemState(toHex(originDevice), toHex(originId), entry.contentId);
    for (const groupId of entry.groupIds ?? []) {
      const groupKey = canonicalGroupKey(groupId);
      if (!itemState.groups.includes(groupKey)) itemState.groups.push(groupKey);
    }
    if (op !== ItemStateOp.Delete && itemState.deleted) return false;
    const lamport = itemState.maxLamport + 1;
    const state: ItemState = {
      originId, originDevice, op, lamport,
      actor: this.identity.deviceId.slice(), actionId: secureRandomBytes(16),
    };
    this.applyItemStateAction(itemState, {
      op, lamport, actor: toHex(state.actor), actionId: toHex(state.actionId),
    });
    // State never widens item.groups. If an old row has no recorded group,
    // keep the change local instead of backfilling every group.
    const targetGroups = this.activeGroups().filter(group => itemState.groups.includes(this.groupHex(group)));
    if (targetGroups.length === 0) {
      this.persistItemStates();
      await this.persistHistory();
      this.emit();
      return false;
    }
    for (const group of targetGroups) this.queueItemStateCopy(itemState, group.id, state);
    this.persistItemStates();
    const delivered = await this.flushItemStateOutbox();
    await this.persistHistory();
    this.emit();
    return delivered;
  }

  /** Toggle the local pinned flag; pinned rows are excluded from retention. */
  async toggleHistoryPin(id: string): Promise<void> {
    const entry = this.history.find(item => item.id === id);
    if (!entry) return;
    const pinned = !entry.pinned;
    this.history = this.history.map(item =>
      item.id === id ? {...item, pinned} : item,
    );
    await this.persistHistory();
    this.emit();
    try {
      const synced = await this.broadcastItemState(entry, pinned ? ItemStateOp.Pin : ItemStateOp.Unpin);
      if (!synced) throw new Error('no session');
    } catch {
      this.error = pinned
        ? '置顶已保存在本机，但未能同步到其他设备。'
        : '取消置顶已保存在本机，但未能同步到其他设备。';
      this.emit();
    }
  }

  /** Delete one local history row; this does not affect messages already delivered. */
  async removeHistoryEntry(id: string): Promise<void> {
    const entry = this.history.find(item => item.id === id);
    if (!entry) return;
    const next = this.history.filter(item => item.id !== id);
    this.history = next;
    await this.persistHistory();
    this.emit();
    try {
      const synced = await this.broadcastItemState(entry, ItemStateOp.Delete);
      if (!synced) throw new Error('no session');
    } catch {
      this.error = '已在本机删除，但未能通知其他设备。';
      this.emit();
    }
  }

  /** Clear unpinned clipboard history while keeping file records and pins. */
  async clearTextHistory(): Promise<number> {
    const removed = this.history.filter(entry => entry.kind === 'text' && !entry.pinned).length;
    if (removed === 0) return 0;
    this.history = this.history.filter(entry => entry.kind === 'file' || entry.pinned);
    await this.persistHistory();
    this.emit();
    return removed;
  }

  private beginShareTransfer(item: PendingShare): void {
    this.shareTransfer = {
      id: item.id,
      name: item.name || 'shared-file',
      size: item.size,
      transferredBytes: 0,
    };
    this.shareProgressEmitAt = Date.now();
    this.emit();
  }

  private updateShareTransfer(itemID: string, uploadedBytes: number, force = false): void {
    const current = this.shareTransfer;
    if (!current || current.id !== itemID) return;
    const bounded = Math.max(current.transferredBytes, Math.min(current.size, uploadedBytes));
    const uploaded = current.size > 0 && bounded >= current.size;
    const becameAwaiting = uploaded && !current.awaitingConfirmation;
    this.shareTransfer = {
      ...current,
      transferredBytes: bounded,
      ...(uploaded ? {awaitingConfirmation: true} : {}),
    };
    const now = Date.now();
    // The last poll often lands just under the throttle window. Always publish
    // the transition to "uploaded, waiting for the peer" so the progress bar
    // cannot stay stuck at an older percentage while FileOffer/FileDone run.
    if (!force && !becameAwaiting && now - this.shareProgressEmitAt < 500) return;
    this.shareProgressEmitAt = now;
    this.emit();
  }

  private clearShareTransfer(itemID?: string): void {
    if (!this.shareTransfer || (itemID && this.shareTransfer.id !== itemID)) return;
    this.shareTransfer = null;
    this.emit();
  }

  /** Ask the active shared-file upload to stop. The queued item is discarded. */
  cancelShareTransfer(): void {
    if (!this.shareAbort || !this.shareTransfer) return;
    this.shareAbort.abort();
    this.shareTransfer = {...this.shareTransfer, cancelling: true};
    this.emit();
  }

  /**
   * Read a queued share in bounded slices. The native module copies the URI
   * into its inbox first; videos are far too large to pass through the bridge
   * as one base64 value.
   */
  private async readSharedFileBytes(item: PendingShare): Promise<Uint8Array> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (nectoNative.readSharedFileChunk && Number.isSafeInteger(item.size) && item.size > 0) {
      const bytes = new Uint8Array(item.size);
      let offset = 0;
      while (offset < item.size) {
        const length = Math.min(SHARED_FILE_CHUNK_BYTES, item.size - offset);
        const base64 = await nectoNative.readSharedFileChunk(item.id, offset, length);
        if (!base64) break;
        const chunk = decodeBase64(base64);
        if (chunk.length === 0) break;
        if (offset + chunk.length > item.size) throw new Error('分享的文件内容已变化，请重新分享。');
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== item.size) throw new Error('无法读取完整的分享文件，请重新分享。');
      return bytes;
    }
    return decodeBase64(await nectoNative.readSharedFile(item.id));
  }

  private async *readSharedFileChunks(item: PendingShare): AsyncGenerator<Uint8Array> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!nectoNative.readSharedFileChunk || !Number.isSafeInteger(item.size) || item.size <= 0) {
      yield await this.readSharedFileBytes(item);
      return;
    }
    let offset = 0;
    while (offset < item.size) {
      const length = Math.min(SHARED_FILE_CHUNK_BYTES, item.size - offset);
      const base64 = await nectoNative.readSharedFileChunk(item.id, offset, length);
      if (!base64) break;
      const chunk = decodeBase64(base64);
      if (chunk.length === 0) break;
      if (offset + chunk.length > item.size) throw new Error('分享的文件内容已变化，请重新分享。');
      yield chunk;
      offset += chunk.length;
    }
    if (offset !== item.size) throw new Error('无法读取完整的分享文件，请重新分享。');
  }

  private nativeFileEncoderAvailable(): boolean {
    return Boolean(
      nectoNative?.prepareSharedFile &&
        nectoNative.nextPreparedFileFrame &&
        nectoNative.finishPreparedFile &&
        nectoNative.closePreparedFile,
    );
  }

  private sendSharedFileNatively(
    session: DeviceSession,
    item: PendingShare,
    name: string,
    onBytesProgress: (uploadedBytes: number, totalBytes: number) => void,
    signal: AbortSignal,
    recipients?: Uint8Array[],
    options?: { originId?: Uint8Array; contentId?: Uint8Array; groupId?: Uint8Array },
  ): Promise<SendFileResult> {
    const native = nectoNative;
    if (!native?.prepareSharedFile || !native.nextPreparedFileFrame ||
        !native.finishPreparedFile || !native.closePreparedFile) {
      return Promise.reject(new Error('当前版本不支持原生分享编码，请更新 Necto。'));
    }
    return session.sendPreparedFile(async ({transferId, epoch: _epoch, groupKey}) => {
      const prepared = await native.prepareSharedFile!(
        item.id, encodeBase64(groupKey), encodeBase64(transferId),
      );
      return {
        size: prepared.size,
        async nextFrame() {
          const raw = await native.nextPreparedFileFrame!(prepared.handle);
          if (!raw) return null;
          let parsed: {frame?: unknown; plainLen?: unknown};
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw new Error('无法读取原生分享分块。');
          }
          if (typeof parsed.frame !== 'string' || typeof parsed.plainLen !== 'number') {
            throw new Error('无法读取原生分享分块。');
          }
          return {frame: decodeBase64(parsed.frame), plainLen: parsed.plainLen};
        },
        async finish(meta) {
          const raw = await native.finishPreparedFile!(
            prepared.handle, meta.name, meta.mime ?? '', meta.epoch, meta.createdAtMs,
          );
          let parsed: {manifest?: unknown; chunkCount?: unknown; size?: unknown};
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw new Error('无法生成原生分享文件描述。');
          }
          if (typeof parsed.manifest !== 'string' ||
              typeof parsed.chunkCount !== 'number' ||
              typeof parsed.size !== 'number') {
            throw new Error('无法生成原生分享文件描述。');
          }
          return {
            manifest: decodeBase64(parsed.manifest),
            chunkCount: parsed.chunkCount,
            size: parsed.size,
          };
        },
        async uploadDirect(transport, ctx) {
          const upload = transport.uploadPreparedFile;
          if (typeof upload !== 'function') return null;
          let timer: ReturnType<typeof setInterval> | null = null;
          const readProgress = nectoNative?.preparedFileUploadProgress;
          if (readProgress) {
            timer = setInterval(() => {
              void readProgress.call(nectoNative, prepared.handle).then((progress) => {
                ctx.onBytesProgress?.(progress.uploadedBytes, prepared.size);
              }).catch(() => undefined);
            }, 500);
          }
          try {
            return await upload.call(transport, prepared.handle, {signal: ctx.signal});
          } finally {
            if (timer !== null) clearInterval(timer);
          }
        },
        close: () => native.closePreparedFile!(prepared.handle).catch(() => undefined),
      };
    }, name, {
      mime: item.mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, onBytesProgress, signal,
      ...(recipients ? {recipients} : {}),
      ...(options?.originId ? {originId: options.originId} : {}),
      ...(options?.contentId ? {contentId: options.contentId} : {}),
      ...(options?.groupId ? {groupId: options.groupId} : {}),
    });
  }

  /** Push pending ACTION_SEND / quick-tile items via server or the LAN fallback. */
  async drainPendingShares(): Promise<void> {
    if (this.drainingShares || !nectoNative || !this.binding || !this.hasActiveGroup() || this.paused) return;
    const online = Boolean(this.session && this.phase === 'online');
    if (!online && Date.now() < this.shareRetryAt) return;
    this.drainingShares = true;
    try {
      for (;;) {
        const item = await nectoNative.takePendingShare();
        if (!item) break;
        let shareController: AbortController | null = null;
        try {
          if (item.kind === 'text' && item.text) {
            await this.sendText(item.text);
          } else if (item.kind === 'file') {
            const name = item.name || 'shared-file';
            const controller = new AbortController();
            shareController = controller;
            this.shareAbort = controller;
            this.beginShareTransfer(item);
            const fileOriginId = this.shareOriginFor(item.id);
            let fileBytes: Uint8Array | null = null;
            let primaryContentId: Uint8Array | null = null;
            let primaryGroupId: string | undefined;
            let filePartialFailure = false;
            try {
              const onBytesProgress = (uploadedBytes: number) =>
                this.updateShareTransfer(item.id, uploadedBytes);
              if (this.session && this.phase === 'online') {
                const allPeers = this.directSendPeers();
                const primaryGroup = this.primaryGroup();
                primaryGroupId = primaryGroup?.id;
                const allAllowedFilePeers = allPeers.filter(peer =>
                  this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
                const allowedPeers = (primaryGroup ? this.groupPeers(primaryGroup) : allPeers)
                  .filter(peer => this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
                if (allAllowedFilePeers.length === 0 && allPeers.length > 0) {
                  throw new Error('没有设备允许接收文件。请在同步权限中允许文件。');
                }
                let failedPeers: DevicePeerRecord[] | null;
                if (allowedPeers.length > 0 && this.settings.lanEnabled !== false) {
                  try {
                    fileBytes = await this.readSharedFileBytes(item);
                    primaryContentId = blobId(fileBytes);
                    const direct = await this.sendFileToLANPeers(
                      fileBytes, name, item.mime,
                      onBytesProgress, controller.signal, {peers: allowedPeers, originId: fileOriginId},
                    );
                    failedPeers = direct.failed;
                  } catch (error) {
                    if (controller.signal.aborted) throw error;
                    if (isTerminalFileRejection(error)) throw error;
                    // No LAN recipient accepted: retry all allowed peers via
                    // the hub. A receiver's structured FileAccept rejection
                    // must not be retried, so only transient errors belong
                    // here (the direct helper throws the generic LAN error
                    // for a terminal rejection today; see below).
                    failedPeers = allowedPeers;
                  }
                } else if (allowedPeers.length > 0) {
                  failedPeers = allowedPeers;
                } else if (allAllowedFilePeers.length > 0) {
                  // This device has file recipients only in other groups; do
                  // not broadcast the shared copy to peers that disallow it.
                  failedPeers = [];
                } else {
                  // No paired peer metadata yet: preserve the old hub
                  // broadcast behaviour.
                  failedPeers = null;
                }
                if (failedPeers === null || failedPeers.length > 0) {
                  const session = this.session;
                  const recipients = failedPeers === null
                    ? undefined
                    : failedPeers.map(peer => peer.deviceId.slice());
                  const result = this.nativeFileEncoderAvailable()
                    ? await this.sendSharedFileNatively(
                        session, item, name, onBytesProgress, controller.signal, recipients, {originId: fileOriginId},
                      )
                    : nectoNative.readSharedFileChunk && item.size > 0
                    ? await session.sendFileStream(this.readSharedFileChunks(item), item.size, name, {
                        mime: item.mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, onBytesProgress,
                        signal: controller.signal, originId: fileOriginId, ...(recipients ? {recipients} : {}),
                      })
                    : await session.sendFile(await this.readSharedFileBytes(item), name, {
                        mime: item.mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, onBytesProgress,
                        signal: controller.signal, originId: fileOriginId, ...(recipients ? {recipients} : {}),
                      });
                  if (controller.signal.aborted) throw new Error('device: file transfer cancelled');
                  primaryContentId = result.blobId;
                  const originHex = toHex(fileOriginId);
                  if (!this.history.some(entry => entry.originId === originHex)) {
                    this.appendHistory({
                      id: toHex(result.msgId), direction: 'out', kind: 'file',
                      originId: originHex, originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
                      name: item.name, size: item.size, atMs: Date.now(),
                    });
                  }
                }
                if (primaryGroupId) {
                  const row = this.history.find(entry => entry.originId === toHex(fileOriginId));
                  const group = this.groupByAnyId(primaryGroupId);
                  if (row && group) {
                    row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                    if (primaryContentId) row.contentId = toHex(primaryContentId);
                  }
                }
                // Shared delivery succeeded; every other active group gets
                // its own key/transfer copy with the same item origin id.
                if (primaryGroupId) {
                  const extraGroups = this.activeGroups().filter(group => group.id !== primaryGroupId &&
                    this.groupPeers(group).some(peer =>
                      this.peerAllowsSend(toHex(peer.deviceId), ContentType.File)));
                  if (extraGroups.length > 0 && !fileBytes) fileBytes = await this.readSharedFileBytes(item);
                  const contentId = primaryContentId ?? (fileBytes ? blobId(fileBytes) : null);
                  for (const group of contentId ? extraGroups : []) {
                    const peers = this.groupPeers(group).filter(peer =>
                      this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
                    if (peers.length === 0) continue;
                    try {
                      const copy = await this.sendFileToLANPeers(
                        fileBytes!, name, item.mime, onBytesProgress, controller.signal, {
                          peers, groupId: decodeBase64(group.id), originId: fileOriginId,
                          contentId: contentId!, recordHistory: false,
                        },
                      );
                      if (copy.failed.length === 0) {
                        const row = this.history.find(entry => entry.originId === toHex(fileOriginId));
                        if (row) row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                      }
                    } catch (copyError) {
                      if (controller.signal.aborted) throw copyError;
                      filePartialFailure = true;
                      console.warn('[necto] extra group file fan-out failed', copyError);
                    }
                  }
                }
                if (filePartialFailure) {
                  throw new Error('部分设备的文件副本暂未送达，稍后重试。');
                }
              } else {
                const bytes = await this.readSharedFileBytes(item);
                const contentId = blobId(bytes);
                let recorded = false;
                let failedGroups = 0;
                for (const group of this.activeGroups()) {
                  const peers = this.groupPeers(group).filter(peer =>
                    this.peerAllowsSend(toHex(peer.deviceId), ContentType.File));
                  if (peers.length === 0) continue;
                  try {
                    const sent = await this.sendFileToLANPeers(
                      bytes, name, item.mime, onBytesProgress, controller.signal, {
                        peers, groupId: decodeBase64(group.id), originId: fileOriginId,
                        contentId, recordHistory: !recorded,
                      },
                    );
                    recorded = true;
                    const originHex = toHex(fileOriginId);
                    const row = this.history.find(entry => entry.originId === originHex);
                    if (row) {
                      row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                    }
                    if (typeof sent === 'object' && sent !== null && sent.failed.length === 0) {
                      primaryGroupId = group.id;
                    }
                  } catch (copyError) {
                    if (controller.signal.aborted) throw copyError;
                    failedGroups += 1;
                    console.warn('[necto] local file fan-out failed', copyError);
                  }
                }
                if (!recorded) throw new Error(LAN_UNAVAILABLE_MESSAGE);
                if (failedGroups > 0) {
                  throw new Error('部分设备暂不可达，文件已保留；稍后会自动重试其余设备。');
                }
              }
            } finally {
              if (this.shareAbort === controller) this.shareAbort = null;
              this.clearShareTransfer(item.id);
            }
          }
          this.shareRetryAt = 0;
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
          this.forgetShareOrigin(item.id);
        } catch (error) {
          if (shareController?.signal.aborted) {
            this.shareRetryAt = 0;
            await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
            this.forgetShareOrigin(item.id);
            this.setPairingOutcome('success', '已取消分享。');
            this.emit();
            break;
          }
          const offlineNow = !(this.session && this.phase === 'online');
          const retryFile = item.kind === 'file' && !isTerminalFileRejection(error);
          if ((offlineNow || retryFile) && nectoNative.requeuePendingShare) {
            await nectoNative.requeuePendingShare(item).catch(() => undefined);
            this.shareRetryAt = Date.now() + 30_000;
            this.setPairingOutcome('danger', retryFile && !offlineNow
              ? '部分设备暂时不可达，文件已保留；稍后会自动重试其余设备。'
              : SHARE_OFFLINE_MESSAGE);
            this.emit();
            break;
          }
          this.setPairingOutcome('danger', SHARE_FAILED_MESSAGE);
          this.emit();
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
          this.forgetShareOrigin(item.id);
        }
      }
    } catch (error) {
      console.warn('[necto] share send failed', error);
      this.setPairingOutcome('danger', SHARE_FAILED_MESSAGE);
      this.emit();
    } finally {
      this.clearShareTransfer();
      this.drainingShares = false;
    }
  }

  private async handleNotificationReply(record: DeviceNotificationReply): Promise<void> {
    try {
      const delivered = await nectoNative?.replyNotification(toHex(record.notificationId), record.text);
      if (delivered === false) {
        this.error = '无法回复此通知：原通知已消失，或不支持直接回复。';
        this.emit();
      }
    } catch (error) {
      this.error = '无法发送通知回复，请稍后重试。';
      this.emit();
    }
  }

  /** Poll the Android NotificationListener queue while the app is online. */
  async drainPendingNotifications(): Promise<void> {
    if (this.drainingNotifications || !nectoNative || !this.session || this.phase !== 'online') return;
    this.drainingNotifications = true;
    try {
      for (;;) {
        const item = await nectoNative.takePendingNotification();
        if (!item) break;
        const id = fromHex(item.id);
        if (id.length !== 16) continue;
        try {
          await this.session.sendNotification({
            id, appName: item.appName || item.package || 'Android',
            package: item.package || '', title: item.title, text: item.text,
            postedAtMs: Math.max(0, Math.round(item.postedAtMs)), replyable: item.replyable,
          }, {timeoutMs: 15_000});
        } catch (error) {
          this.error = '通知同步失败，请稍后重试。';
          this.emit();
        }
      }
    } catch (error) {
      this.error = errorText(error);
      this.emit();
    } finally {
      this.drainingNotifications = false;
    }
  }

  async refreshNotificationSetting(): Promise<void> {
    if (!nectoNative) return;
    this.notificationListenerEnabled = await nectoNative.isNotificationListenerEnabled().catch(() => null);
    this.emit();
  }

  async openNotificationListenerSettings(): Promise<void> {
    await nectoNative?.openNotificationListenerSettings();
  }

  async refreshBatteryStatus(): Promise<void> {
    if (!nectoNative) return;
    this.batteryIgnored = await nectoNative.isIgnoringBatteryOptimizations().catch(() => null);
    this.emit();
  }

  async openBatterySettings(): Promise<void> {
    await nectoNative?.openBatteryOptimizationSettings();
  }

  onAppBecameActive(): void {
    void this.refreshBatteryStatus();
    void this.refreshNotificationSetting();
    this.expirePendingLocalOutbox(Date.now());
    this.prunePendingLocalGroups();
    this.kickLocalPresenceProbe();
    if (this.hasActiveGroup() && !this.paused) {
      void this.drainPendingShares();
      void this.flushPendingLocalText();
    }
    if (this.phase === 'online') {
      void this.drainPendingNotifications();
    } else if (this.hasActiveGroup() && !this.paused && !this.connecting && this.session === null && this.reconnectTimer === null) {
      void this.connect();
    }
  }
}
