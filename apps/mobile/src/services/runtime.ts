/* eslint-disable no-control-regex -- scanning protocol text may intentionally match control characters. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, DeviceEventEmitter } from 'react-native';
import {
  CancelReason,
  ClipKind,
  INLINE_THRESHOLD,
  DeviceCapabilities,
  DeviceSession,
  DeviceSessionError,
  DeviceFileTransferState,
  NativeTransferBridge,
  MemoryTransferLedger,
  applyTargetEvent,
  aggregateProjectedFileDeliveryTargets,
  defaultTargetPolicy,
  nextRetryDelayMs,
  projectFileTransfers,
  QuicClient,
  QuicServer,
  RelayListener,
  RelayClient,
  WssClient,
  blobId,
  blobIdHasher,
  blake3Parts,
  decodeBase64,
  encodeBase64,
  encodeFileOffer,
  decodeFileOffer,
  encodeManifest,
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
  type DeviceFileProgress,
  type DeviceIdentity,
  type DeviceNotificationReply,
  type DevicePeerRecord,
  type DeviceSessionState,
  type MemberTransport,
  type PairingURI,
  type AddressOrigin,
  type SpoolReportRow,
  type ProjectedFileTransfer,
  type TargetLedgerRow,
  type TransferLedgerRow,
  type TargetState,
  type FilePlannedEvent,
  type FileFinishedEvent,
  type DeviceIncomingChunkSpool,
  type IncomingFilePlannedEvent,
  type FileTargetDeliveredEvent,
  type FileTransferProgressEvent,
  type SendFileResult,
  type PeerPolicySnapshot,
  type PendingOutboxEntry,
  ContentType,
  IncomingFileLimiter,
  contentTypeForClip,
  contentTypeName,
  detectSensitiveText,
} from '@necto/core-ts';
import { ContentMaskAll } from '@necto/core-ts';
import { selectAddress } from '@necto/core-ts';
import { nectoNative, quicBridge, type ClipboardRead, type DiscoveredHub, type PendingShare } from '@/services/native';
import { chooseClipboardContent, detectClipboardSensitivity } from '@/services/clipboard-choice';
import {
  bindingFromJoinResult,
  parseBinding,
  parseStoredGroups,
  parseHistory,
  serializeIdentity,
  serializeSyncState,
  serializeStoredGroups,
  storedToHub,
  toHex,
  fromHex,
  deserializeIdentity,
  deserializeSyncState,
  isTerminalDeliveryState,
  deliveryStateFromReason,
  type HistoryEntry,
  type StoredBinding,
  type StoredMobileGroup,
} from '@/services/serialization';
import { contentTypeLabelKey } from '@/utils/content';
import { peerDisplayName } from '@/utils/device-names';
import { t } from '@/i18n';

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
const DEFERRED_CLIP_ACKS_KEY = 'necto.deferredacks.v1';
/** ItemState copies use the same 7-day TTL as clip copies. */
const ITEM_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCAL_OUTBOX_KEY = 'necto.localoutbox.v1';
const SHARE_ORIGIN_KEY = 'necto.shareorigins.v1';
const SETTINGS_KEY = 'necto.settings.v1';
const DECLINED_FILE_TRANSFERS_KEY = 'necto.declinedFileTransfers.v1';
const LEGACY_DECLINED_FILE_CONTENTS_KEY = 'necto.declinedFileContents.v1';
const ROUTE_MEMORY_KEY = 'necto.routes.v1';
const REVOKED_KEY = 'necto.revoked.v1';
const PENDING_ADMITS_KEY = 'necto.pendingAdmits.v1';
const PAIRING_INVITE_TTL_MS = 5 * 60 * 1000;
const LOCAL_GROUP_URL = 'ws://local-group.invalid:9/ws/v1';
const CLIPBOARD_CONTENT_MASK = ContentMaskAll & ~(1 << ContentType.File);
const FILE_CONTENT_MASK = 1 << ContentType.File;
const PAIRING_INVITE_SUCCESS = 'services:runtime.the-new-device-joined-and-is-now-paired-you-can-send-it-clipboar';
const PAIRING_INVITE_DECLINED = 'services:runtime.the-new-device-declined-to-join-this-pairing-code-is-no-longer-v';
const PAIRING_INVITE_FAILED = 'services:runtime.the-new-device-declined-to-join-this-pairing-code-is-no-longer-v';
const REVOKED_MESSAGE = 'common:this-phone-was-removed-from-the-device-network-and-its-server-co';
const SHARE_FAILED_MESSAGE = 'services:runtime.share-send-failed-try-again-later';
const SHARE_OFFLINE_MESSAGE = 'services:runtime.the-server-is-offline-and-shared-content-cant-be-sent-over-lan-r';
const SHARED_FILE_CHUNK_BYTES = 256 * 1024;

/** True for an invitation that establishes only a local (LAN) pairing. */
export function isLocalOnlyPairingURI(uriText: string): boolean {
  try {
    const parsed = parsePairingURI(uriText.trim());
    return parsed.hubUrl === LOCAL_GROUP_URL || (!parsed.hubUrl && !parsed.hubDeviceId && !parsed.hubEd25519Public);
  } catch {
    return false;
  }
}
const SHARED_FILE_TIMEOUT_MS = 10 * 60_000;
// A direct upload that reports no new bytes for this long is torn down so the
// per-device retry can redial; see uploadDirect in sendSharedFileNatively.
// Matches the desktop "started streaming, no progress for 15s" LAN timeout.
const DIRECT_UPLOAD_STALL_MS = 15_000;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_RETENTION_ITEMS = 5000;
const MAX_RETENTION_ITEMS = 50000;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 5 * 60_000;
// A LAN-only pair has no server presence list. Keep one authenticated direct
// session instead of repeatedly handshaking; QUIC/DeviceSession keepalive
// handles liveness. Failed dials use exponential backoff and an idle sweep
// simply notices that a configured peer is missing.
const LOCAL_PRESENCE_IDLE_MS = 60_000;
const LOCAL_CONNECT_BACKOFF_BASE_MS = 2_000;
const LOCAL_CONNECT_BACKOFF_MAX_MS = 60_000;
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
  } catch {
    /* keep the original key for non-group synthetic ids */
  }
  return value.toLowerCase();
}

interface MobileItemState {
  originDevice: string;
  originId: string;
  contentId?: string;
  pinned: boolean;
  read: boolean;
  deleted: boolean;
  /**
   * Locally cleared history: unlike `deleted`, this never leaves the device.
   * The durable transfer ledger must still hide the item so a projection
   * refresh cannot resurrect a record removed by "Clear content history".
   */
  locallyHidden: boolean;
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
const CAPABILITIES =
  DeviceCapabilities.Text |
  DeviceCapabilities.FileDrop |
  DeviceCapabilities.Relay |
  DeviceCapabilities.Manifest |
  DeviceCapabilities.Notify |
  DeviceCapabilities.ContentPolicy;
const ACCEPTED_CLIP_KINDS: number[] = [ClipKind.Text, ClipKind.HTML, ClipKind.RTF, ClipKind.ImagePNG];
const REMOTE_ERR_REVOKED = 0x0006;
const LAN_UNAVAILABLE_MESSAGE = 'services:runtime.not-connected-to-the-server-and-no-paired-lan-devices-were-found';
const LAN_UNAVAILABLE_PREFIX = 'services:runtime.not-connected-to-a-server-and-no-paired-lan-devices-were-found';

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
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** History marks for text the sensitive heuristics flagged on this device. */
function sensitiveMark(
  detection: ReturnType<typeof detectSensitiveText>,
): Pick<HistoryEntry, 'sensitive' | 'sensitiveRule'> | undefined {
  return detection.sensitive ? { sensitive: true, sensitiveRule: detection.rule } : undefined;
}

export function normalizeSyncPermissions(value?: Partial<SyncPermissions> | null): SyncPermissions {
  const mask = (candidate: unknown): number =>
    typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate <= ContentMaskAll
      ? candidate
      : ContentMaskAll;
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
    typeof value.sendClipboard !== 'boolean' &&
    typeof value.recvClipboard !== 'boolean' &&
    typeof value.sendFiles !== 'boolean' &&
    typeof value.recvFiles !== 'boolean'
  )
    return null;
  let sendMask = 0;
  let recvMask = 0;
  if (value.sendClipboard !== false) sendMask |= CLIPBOARD_CONTENT_MASK;
  if (value.sendFiles !== false) sendMask |= FILE_CONTENT_MASK;
  if (value.recvClipboard !== false) recvMask |= CLIPBOARD_CONTENT_MASK;
  if (value.recvFiles !== false) recvMask |= FILE_CONTENT_MASK;
  return { sendMask, recvMask };
}

function isLocalOnlyBinding(binding: StoredBinding | null): boolean {
  return binding?.url === LOCAL_GROUP_URL;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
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
  /** Local identity, settings and history loaded; no access group is required. */
  localReady?: boolean;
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
  /**
   * PC-shaped file transfer projection derived exclusively from the durable
   * transfer ledger (transfers + file_targets). The UI reads the same targets
   * and delivery vocabulary as desktop instead of an in-memory share overlay.
   */
  fileTransfers?: ProjectedFileTransfer[];
  /** Live incoming file transfers on this device. */
  incomingTransfers?: IncomingTransferProgress[];
  /** Max simultaneous incoming file downloads; 0 = unlimited. */
  maxConcurrentIncomingFiles?: number;
  maxConcurrentOutgoingFiles?: number;
  uploadPolicy?: 'eager' | 'lazy';
  autoAcceptFiles?: boolean;
  maxFileBytes?: number;
  /** Maximum automatic retries for a failed outgoing file share. */
  fileRetryCount?: number;
  /** Local transfer-owned chunk spool policy (bytes and whole hours). */
  spoolMaxBytes?: number;
  spoolTtlHours?: number;
  spoolUsedBytes?: number;
  spoolReclaimableBytes?: number;
  spoolLastCleanupMs?: number;
  spoolOverLimit?: boolean;
  /** Timed pause expiry in epoch ms; 0 while paused means manual resume. */
  pausedUntilMs?: number;
  /** Clipboard retention policy: 0 means unlimited. */
  retentionDays?: number;
  retentionItems?: number;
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
  /** Per-device direction state, derived from whether any category is on. */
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

/** Live receiver-side file state, shown while chunks are arriving. */
export interface IncomingTransferProgress {
  id: string;
  senderId: string;
  senderName: string;
  name: string;
  mime?: string;
  size: number;
  receivedBytes: number;
  receivedChunks: number;
  chunkCount: number;
  phase: 'receiving' | 'saving';
  source: 'lan' | 'server';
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
  /** 0 means paused until the user resumes manually. */
  pausedUntilMs: number;
  retentionDays: number;
  retentionItems: number;
  maxConcurrentIncomingFiles: number;
  maxConcurrentOutgoingFiles: number;
  uploadPolicy: 'eager' | 'lazy';
  autoAcceptFiles: boolean;
  maxFileBytes: number;
  fileRetryCount: number;
  spoolMaxBytes: number;
  spoolTtlHours: number;
  autoApplyMaxAgeMinutes: number;
  reconnectPausedUntilMs: number;
  catchUpEnabled: boolean;
  peerPermissions: Record<string, PeerPermissionState>;
  syncPermissions: SyncPermissions;
  lanEnabled: boolean;
  lanNetworks: string[] | null;
}

const DEFAULT_MAX_CONCURRENT_INCOMING = 3;
const DEFAULT_MAX_CONCURRENT_OUTGOING = 3;
const DEFAULT_MAX_FILE_BYTES = 128 * 1024 * 1024;
const DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES = 10;
const DEFAULT_FILE_RETRY_COUNT = 5;
const MAX_FILE_RETRY_COUNT = 20;
const DEFAULT_SPOOL_MAX_BYTES = 1024 * 1024 * 1024;
const DEFAULT_SPOOL_TTL_HOURS = 24;

export class OutgoingFileLimiter {
  private active = 0;
  private waiters: Array<() => void> = [];
  private limit: number;

  constructor(limit: number) {
    this.limit = Math.max(0, Math.floor(limit) || 0);
  }

  setLimit(limit: number): void {
    this.limit = Math.max(0, Math.floor(limit) || 0);
    this.drain();
  }

  async acquire(): Promise<void> {
    if (this.limit === 0 || this.active < this.limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  release(): void {
    if (this.active > 0) this.active -= 1;
    this.drain();
  }

  private drain(): void {
    while (this.waiters.length > 0 && (this.limit === 0 || this.active < this.limit)) {
      this.active += 1;
      const next = this.waiters.shift()!;
      next();
    }
  }
}
/** Same 2/4/8/16/30s target backoff as the PC target state machine. */
export function fileRetryDelayMs(retryIndex: number): number {
  return nextRetryDelayMs(defaultTargetPolicy(), Math.max(1, Math.min(5, retryIndex + 1)));
}

/**
 * Apply the local clipboard retention policy. File transfer records and
 * pinned entries are kept independently, matching desktop's file history and
 * pinned-row rules. A zero day/item limit means unlimited for that dimension.
 */
export function pruneHistoryEntries(
  history: HistoryEntry[],
  days: number,
  items: number,
  nowMs = Date.now(),
): HistoryEntry[] {
  const cutoff = days > 0 ? nowMs - days * 24 * 60 * 60 * 1000 : 0;
  let keptUnpinnedText = 0;
  const out: HistoryEntry[] = [];
  for (const entry of history) {
    if (entry.kind === 'file' || entry.pinned) {
      out.push(entry);
      continue;
    }
    if (cutoff > 0 && entry.atMs < cutoff) continue;
    if (items > 0 && keptUnpinnedText >= items) continue;
    keptUnpinnedText += 1;
    out.push(entry);
  }
  return out;
}
const FALLBACK_DEVICE_NAME = 'services:runtime.necto-phone';

/** The OS family is not a device name. Use the model as the generated name. */
function defaultDeviceName(model: string): string {
  const name = model.trim();
  return name && name.toLowerCase() !== 'android' ? name : t(FALLBACK_DEVICE_NAME);
}

/**
 * Older mobile builds generated "Android" / "Android · <model>" names and
 * stored them in settings. Mobile has no device-name editor, so those values
 * cannot be intentional user names and can be upgraded in place.
 */
function migrateGeneratedDeviceName(name: string, model: string): string {
  const trimmed = name.trim();
  if (trimmed === 'Android' || trimmed.startsWith('Android · ')) {
    return defaultDeviceName(model);
  }
  return trimmed;
}

/** File-share failures that cannot become deliverable by retrying the same share. */
function isTerminalFileRejection(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { terminal?: unknown }).terminal === true) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /file offer (?:was )?rejected|receive_disabled|catch_up_disabled|recipient_removed/.test(message);
}

/**
 * The receiver already has this logical file (for example the earlier copy in
 * another group completed). Its FileAccept decline carries a structured
 * reason, which means the sender should count this recipient as delivered.
 */
function isAlreadyReceivedByPeer(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate item; group recorded/i.test(message);
}

function shareTargetCancelledError(): Error & { shareTargetCancelled: true } {
  const error = new Error('device: file transfer cancelled') as Error & {
    shareTargetCancelled: true;
  };
  error.shareTargetCancelled = true;
  return error;
}

function isShareTargetCancelled(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { shareTargetCancelled?: unknown }).shareTargetCancelled === true,
  );
}

/** Structured reason carried by a peer's FileCancel control. */
function fileCancelReasonOf(error: unknown): CancelReason | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const reason = (error as { cancelReason?: unknown }).cancelReason;
  return typeof reason === 'number' ? (reason as CancelReason) : undefined;
}

function sharedFileFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cancelReason = fileCancelReasonOf(error);
  if (cancelReason === CancelReason.Rejected) {
    return t('services:runtime.the-recipient-declined-the-file');
  }
  if (cancelReason !== undefined) {
    return t('services:runtime.the-recipient-cancelled-the-file');
  }
  if (/recipient_declined/i.test(message)) {
    return t('services:runtime.the-recipient-declined-the-file');
  }
  if (/too large/i.test(message)) {
    return t('services:runtime.the-file-is-too-large-for-the-receiving-device');
  }
  if (/unsupported|invalid manifest|epoch mismatch/i.test(message)) {
    return t('services:runtime.the-receiving-device-doesnt-support-this-file');
  }
  if (/FILE_DROP/i.test(message)) {
    return t('services:runtime.the-receiving-device-cant-receive-files');
  }
  if (/file offer (?:was )?rejected/i.test(message)) {
    return t('services:runtime.the-receiving-device-didnt-accept-the-file');
  }
  return message || t(SHARE_FAILED_MESSAGE);
}

function sharedFileRejectionReason(error: unknown): string | undefined {
  const cancelReason = fileCancelReasonOf(error);
  if (cancelReason === CancelReason.Cancelled) return 'recipient_cancelled';
  if (cancelReason === CancelReason.Rejected) return 'recipient_declined';
  if (cancelReason === CancelReason.ChecksumMismatch) return 'checksum_mismatch';
  if (cancelReason === CancelReason.StorageFull) return 'storage_full';
  if (cancelReason === CancelReason.Timeout) return 'timeout';
  if (cancelReason !== undefined) return 'recipient_cancelled';
  const message = error instanceof Error ? error.message : String(error);
  if (/recipient_declined/i.test(message)) return 'recipient_declined';
  if (/too large/i.test(message)) return 'file_too_large';
  if (/epoch mismatch/i.test(message)) return 'epoch_rotated';
  if (/unsupported|invalid manifest/i.test(message)) {
    return 'file_unsupported';
  }
  if (/FILE_DROP/i.test(message)) return 'file_not_supported';
  if (/receive_disabled/i.test(message)) return 'receive_disabled';
  if (/catch_up_disabled/i.test(message)) return 'catch_up_disabled';
  if (/recipient_removed/i.test(message)) return 'recipient_removed';
  if (/file offer (?:was )?rejected/i.test(message)) return 'rejected';
  return undefined;
}

type DeliveryPeerMap = NonNullable<HistoryEntry['deliveryPeers']>;
type DeliveryPeerEntry = DeliveryPeerMap[string];
type DeliveryCopyState = NonNullable<DeliveryPeerEntry['copies']>[string];
type DeliveryOutcome = NonNullable<HistoryEntry['deliveryState']>;

function aggregateDeliveryStates(states: DeliveryCopyState[]): {
  state: DeliveryOutcome;
  reason?: string;
} {
  // Copies for one logical recipient are redundant routes. A successful copy
  // wins, otherwise active work (sending, then pending) wins over terminal
  // siblings, so one fallback failure cannot hide delivery to that device.
  let pending = false,
    sending = false,
    delivered = false;
  const expired = states.filter((item) => item.state === 'expired');
  for (const item of states) {
    if (item.state === undefined || item.state === 'pending') pending = true;
    else if (item.state === 'sending') sending = true;
    else if (item.state === 'delivered' || item.state === 'partial_delivered') delivered = true;
  }
  if (delivered) return { state: 'delivered' };
  if (sending) return { state: 'sending' };
  if (pending) return { state: 'pending' };
  if (expired.length > 0 && expired.length < states.length) {
    return { state: 'partial_expired', reason: 'partial_expired' };
  }
  if (expired.length > 0 && expired.length === states.length) {
    return { state: 'expired', reason: 'delivery_expired' };
  }
  const failed = states.find((item) => item.state === 'failed');
  if (failed) return { state: 'failed', reason: failed.reason };
  const declined = states.find((item) => item.state === 'declined');
  if (declined) return { state: 'declined', reason: declined.reason };
  const cancelled = states.find((item) => item.state === 'cancelled');
  if (cancelled) return { state: 'cancelled', reason: cancelled.reason };
  const rejected = states.find((item) => item.state === 'rejected');
  if (rejected) return { state: 'rejected', reason: rejected.reason };
  if (states.every((item) => item.state === 'skipped')) return { state: 'skipped' };
  return { state: 'skipped' };
}

function aggregateDelivery(peers: DeliveryPeerMap) {
  return aggregateProjectedFileDeliveryTargets(
    Object.values(peers).map((peer) => {
      const copies = peer.copies ? Object.values(peer.copies) : [];
      const state: DeliveryOutcome =
        peer.state ?? (copies.length > 0 ? aggregateDeliveryStates(copies).state : 'pending');
      return { state, ...(peer.reason ? { reason: peer.reason } : {}) };
    }),
  );
}

function pendingDeliveryPeers(peerIds: string[], groupKey?: string): DeliveryPeerMap {
  return Object.fromEntries(
    peerIds.map((peerId) => [
      peerId,
      groupKey
        ? { state: 'pending' as const, copies: { [groupKey]: { state: 'pending' as const } } }
        : { state: 'pending' as const },
    ]),
  );
}

type DeferredClipAckJSON = {
  sender: string;
  eventId: string;
  groupId?: string;
  seq: string;
  result: number;
  reason?: string;
  appliedAtMs: number;
};

function deferredClipAckKey(record: DeviceClipAck): string {
  return [
    toHex(record.eventId),
    toHex(record.sender),
    record.groupId ? toHex(record.groupId) : '',
    String(record.seq),
    String(record.result),
    record.reason ?? '',
  ].join(':');
}

function deferredClipAckToJSON(record: DeviceClipAck): DeferredClipAckJSON {
  return {
    sender: toHex(record.sender),
    eventId: toHex(record.eventId),
    ...(record.groupId && record.groupId.length > 0 ? { groupId: toHex(record.groupId) } : {}),
    seq: String(record.seq),
    result: record.result,
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
    appliedAtMs: record.appliedAtMs,
  };
}

function deferredClipAckFromJSON(value: unknown): DeviceClipAck | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const hexBytes = (input: unknown): Uint8Array | null =>
    typeof input === 'string' && /^[0-9a-f]{32}$/i.test(input) ? fromHex(input) : null;
  const sender = hexBytes(raw.sender);
  const eventId = hexBytes(raw.eventId);
  if (!sender || !eventId || typeof raw.result !== 'number' || typeof raw.appliedAtMs !== 'number') return null;
  let seq: number | bigint;
  if (typeof raw.seq === 'string' && /^\d+$/.test(raw.seq)) {
    const parsed = Number(raw.seq);
    seq = Number.isSafeInteger(parsed) ? parsed : BigInt(raw.seq);
  } else if (typeof raw.seq === 'number' && Number.isSafeInteger(raw.seq)) {
    seq = raw.seq;
  } else {
    return null;
  }
  const groupId = hexBytes(raw.groupId);
  return {
    sender,
    eventId,
    seq,
    result: raw.result,
    ...(groupId ? { groupId } : {}),
    ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    appliedAtMs: raw.appliedAtMs,
  };
}

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** Turn transport-library errors into a message a phone user can act on. */
export function friendlyConnectionError(value: unknown): string {
  const raw = errorText(value).toLowerCase();
  if (/unknown server|expected server|bad signature|identity mismatch|peer identity/.test(raw)) {
    return t('services:runtime.couldnt-verify-the-servers-identity-make-sure-youre-connecting-t');
  }
  if (/timeout|timed out|deadline exceeded/.test(raw)) {
    return t('services:runtime.timed-out-connecting-to-the-server-make-sure-the-server-is-runni');
  }
  if (/no such host|no route to host|network is unreachable/.test(raw)) {
    return t('services:runtime.cant-reach-the-server-check-the-server-address-and-your-network');
  }
  if (
    /connection refused|websocket transport error|websocket closed|dial tcp|connectex|peer closed|stream closed|session stopped|connection is closed/.test(
      raw,
    )
  ) {
    return t('services:runtime.cant-connect-to-the-server-right-now-make-sure-the-server-is-on');
  }
  return t('services:runtime.server-connection-lost-necto-will-retry-automatically-saved-hist');
}

function isRevokedError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { code?: unknown; cause?: unknown };
  return candidate.code === REMOTE_ERR_REVOKED || (candidate.cause !== undefined && isRevokedError(candidate.cause));
}

function parseSettings(text: string | null): Settings | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<Settings>;
    if (typeof raw.deviceName !== 'string' || typeof raw.paused !== 'boolean') return null;
    const maxConcurrent =
      typeof raw.maxConcurrentIncomingFiles === 'number'
        ? raw.maxConcurrentIncomingFiles
        : DEFAULT_MAX_CONCURRENT_INCOMING;
    const maxOutgoing =
      typeof raw.maxConcurrentOutgoingFiles === 'number'
        ? raw.maxConcurrentOutgoingFiles
        : DEFAULT_MAX_CONCURRENT_OUTGOING;
    const maxFileBytes = typeof raw.maxFileBytes === 'number' ? raw.maxFileBytes : DEFAULT_MAX_FILE_BYTES;
    const fileRetryCount = typeof raw.fileRetryCount === 'number' ? raw.fileRetryCount : DEFAULT_FILE_RETRY_COUNT;
    const spoolMaxBytes = typeof raw.spoolMaxBytes === 'number' ? raw.spoolMaxBytes : DEFAULT_SPOOL_MAX_BYTES;
    const spoolTtlHours = typeof raw.spoolTtlHours === 'number' ? raw.spoolTtlHours : DEFAULT_SPOOL_TTL_HOURS;
    const autoAge =
      typeof raw.autoApplyMaxAgeMinutes === 'number' ? raw.autoApplyMaxAgeMinutes : DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES;
    const retentionDays = typeof raw.retentionDays === 'number' ? raw.retentionDays : DEFAULT_RETENTION_DAYS;
    const retentionItems = typeof raw.retentionItems === 'number' ? raw.retentionItems : DEFAULT_RETENTION_ITEMS;
    const pausedUntilMs =
      typeof raw.pausedUntilMs === 'number' && Number.isFinite(raw.pausedUntilMs) ? Math.max(0, raw.pausedUntilMs) : 0;
    const peerPermissions: Record<string, PeerPermissionState> = {};
    if (raw.peerPermissions && typeof raw.peerPermissions === 'object') {
      for (const [id, value] of Object.entries(raw.peerPermissions)) {
        if (!/^[0-9a-f]{32}$/.test(id) || !value || typeof value !== 'object') continue;
        const item = value as Partial<PeerPermissionState>;
        const mask = (candidate: unknown): number =>
          typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate <= ContentMaskAll
            ? candidate
            : ContentMaskAll;
        const customMask = (candidate: unknown): number | undefined =>
          typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate <= ContentMaskAll
            ? candidate
            : undefined;
        const customSendMask = customMask(item.customSendMask);
        const customRecvMask = customMask(item.customRecvMask);
        peerPermissions[id] = {
          sendMask: mask(item.sendMask),
          recvMask: mask(item.recvMask),
          remoteSendMask: mask(item.remoteSendMask),
          remoteRecvMask: mask(item.remoteRecvMask),
          sendEnabled: item.sendEnabled !== false,
          recvEnabled: item.recvEnabled !== false,
          ...(customSendMask === undefined ? {} : { customSendMask }),
          ...(customRecvMask === undefined ? {} : { customRecvMask }),
          revision: typeof item.revision === 'number' && item.revision >= 0 ? Math.floor(item.revision) : 0,
          remoteRevision:
            typeof item.remoteRevision === 'number' && item.remoteRevision >= 0 ? Math.floor(item.remoteRevision) : 0,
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
      syncPermissions = { sendMask, recvMask };
    }
    syncPermissions ??= { ...DEFAULT_SYNC_PERMISSIONS };
    return {
      deviceName: raw.deviceName,
      paused: raw.paused,
      pausedUntilMs,
      retentionDays: Math.max(0, Math.min(3650, Math.floor(retentionDays) || 0)),
      retentionItems: Math.max(0, Math.min(MAX_RETENTION_ITEMS, Math.floor(retentionItems) || 0)),
      maxConcurrentIncomingFiles: Math.max(0, Math.min(32, Math.floor(maxConcurrent) || 0)),
      maxConcurrentOutgoingFiles: Math.max(0, Math.min(32, Math.floor(maxOutgoing) || 0)),
      uploadPolicy: raw.uploadPolicy === 'lazy' ? 'lazy' : 'eager',
      autoAcceptFiles: raw.autoAcceptFiles !== false,
      maxFileBytes: Math.max(0, Math.floor(maxFileBytes) || 0),
      fileRetryCount: Math.max(0, Math.min(MAX_FILE_RETRY_COUNT, Math.floor(fileRetryCount) || 0)),
      spoolMaxBytes: Math.max(
        64 * 1024 * 1024,
        Math.min(8192 * 1024 * 1024, Math.round(spoolMaxBytes / (64 * 1024 * 1024)) * (64 * 1024 * 1024)),
      ),
      spoolTtlHours: Math.max(1, Math.min(720, Math.floor(spoolTtlHours) || 1)),
      autoApplyMaxAgeMinutes: Math.max(0, Math.min(10080, Math.floor(autoAge) || 0)),
      reconnectPausedUntilMs:
        typeof raw.reconnectPausedUntilMs === 'number' && Number.isFinite(raw.reconnectPausedUntilMs)
          ? Math.max(0, raw.reconnectPausedUntilMs)
          : 0,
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

function hostPortFromURL(raw: string): { hostPort: string; port: number } | null {
  const match = /^(wss?|https?):\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(raw);
  if (!match) return null;
  const host = match[2];
  const explicit = match[3] ? Number(match[3]) : 0;
  const fallback = /^wss?$|^https$/i.test(match[1]) ? 443 : 80;
  const port = explicit > 0 && explicit <= 65535 ? explicit : fallback;
  return { hostPort: `${host}:${port}`, port };
}

function parsePendingAdmits(raw: string | null): PendingMemberAdmit[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PendingMemberAdmit =>
        item &&
        typeof item.deviceId === 'string' &&
        /^[0-9a-f]{32}$/i.test(item.deviceId) &&
        typeof item.idPub === 'string' &&
        typeof item.xPub === 'string' &&
        typeof item.joinedAtMs === 'number',
    );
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
      const found = this.groups.find((group) => group.id === this.primaryGroupId);
      if (found) return found;
    }
    return this.groups[0] ?? null;
  }

  private groupById(id: string): MobileRuntimeGroup | null {
    return this.groups.find((group) => group.id === id) ?? null;
  }

  /** Canonical hex form of a registered group's 16-byte id. */
  private groupHex(group: MobileRuntimeGroup): string {
    return canonicalGroupKey(group.binding?.groupId ?? group.id ?? '');
  }

  /** Find a group regardless of whether the caller has hex or Base64. */
  private groupByAnyId(id: string): MobileRuntimeGroup | null {
    const wanted = canonicalGroupKey(id);
    return this.groups.find((group) => this.groupHex(group) === wanted) ?? null;
  }

  private groupForBinding(binding: StoredBinding | null): MobileRuntimeGroup | null {
    if (!binding) return null;
    return this.groupById(binding.groupId);
  }

  /**
   * Commit one recoverable failure through the shared target reducer and the
   * durable retry fields. LAN failures consume one retry unit and a shared
   * group falls back to hub with a new route epoch; local groups stay LAN.
   */
  private async recordLedgerTargetFailure(
    row: TransferLedgerRow,
    target: TargetLedgerRow,
    error: unknown,
  ): Promise<{ retryCount: number; exhausted: boolean; waiting?: boolean }> {
    const ledger = this.transferLedger!;
    const now = Date.now();
    const reason = errorText(error).trim() || 'retry_failed';
    const shared = this.ledgerRowSharedGroup(row);
    const budget = this.settings.fileRetryCount;
    const policy = { ...defaultTargetPolicy(), retryBudget: budget };
    const current = {
      state: target.state,
      retryCount: target.retryCount,
      retryBudget: budget,
      route: target.route,
      routeEpoch: target.routeEpoch,
      nextTryMs: target.nextTryMs,
      ...(target.reason ? { reason: target.reason } : {}),
      ...(target.lastError ? { lastError: target.lastError } : {}),
      ...(target.lastProgressAtMs ? { lastProgressAtMs: target.lastProgressAtMs } : {}),
    };
    let reduced = applyTargetEvent(
      current,
      {
        type: 'lan_recoverable_failure',
        sharedGroup: shared,
        nowMs: now,
        reason,
      },
      policy,
    );
    if (reduced.changed) {
      const result = await ledger
        .recordRetry(row.transferId, target.peerId, budget, reduced.target.nextTryMs, reason, now)
        .catch(() => ({ retryCount: 0, exhausted: false }));
      if (result.retryCount > 0 && !result.exhausted) {
        await ledger
          .setTargetRoute({
            ...target,
            route: reduced.target.route,
            routeEpoch: reduced.target.routeEpoch,
            nextTryMs: reduced.target.nextTryMs,
            lastError: reason,
            updatedAtMs: now,
          })
          .catch(() => false);
      }
      return result;
    }
    // A hub-route target whose hub transport is absent is in the desktop
    // hub_offline wait state: only the fixed reconnect tick is scheduled and
    // no retry budget is consumed. Only a hub attempt that actually ran and
    // failed is a retryable attempt.
    if (target.route === 'hub' && !(this.session && this.phase === 'online')) {
      const waited = applyTargetEvent(
        current,
        {
          type: 'hub_offline',
          sharedGroup: shared,
          nowMs: now,
          reason: 'hub_offline',
        },
        policy,
      );
      if (waited.changed) {
        await ledger
          .setTargetRoute({
            ...target,
            route: waited.target.route || 'hub',
            routeEpoch: target.routeEpoch + 1,
            nextTryMs: waited.target.nextTryMs,
            lastError: waited.target.lastError ?? 'hub_offline',
            updatedAtMs: now,
          })
          .catch(() => false);
      }
      return { retryCount: target.retryCount, exhausted: false, waiting: true };
    }
    // Hub-route recoverable failures stay on hub, count one attempt and keep
    // the normal backoff schedule.
    const nextTry = now + nextRetryDelayMs(defaultTargetPolicy(), Math.max(1, target.retryCount + 1));
    const result = await ledger
      .recordRetry(row.transferId, target.peerId, budget, nextTry, reason, now)
      .catch(() => ({ retryCount: 0, exhausted: false }));
    if (result.retryCount > 0 && !result.exhausted) {
      await ledger
        .setTargetRoute({
          ...target,
          route: target.route || 'hub',
          routeEpoch: target.routeEpoch + 1,
          nextTryMs: nextTry,
          lastError: reason,
          updatedAtMs: now,
        })
        .catch(() => false);
    }
    return result;
  }

  private ledgerRowSharedGroup(row: TransferLedgerRow): boolean {
    const group = row.groupId ? this.groupByAnyId(toHex(decodeBase64(row.groupId))) : this.primaryGroup();
    return !group || group.kind === 'shared';
  }

  /** Put every pending target of this origin on the durable ledger retry schedule. */
  private async scheduleLedgerFileRetry(originHex: string, error: unknown): Promise<boolean> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return false;
    const rows = await ledger.listTransfers(true, 100);
    let scheduled = 0;
    let exhausted = false;
    for (const row of rows) {
      if (row.direction !== 'out' || !row.originId || toHex(decodeBase64(row.originId)) !== originHex) continue;
      for (const target of await ledger.listTargets(row.transferId)) {
        if (['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state)) continue;
        const result = await this.recordLedgerTargetFailure(row, target, error);
        if (result?.waiting) scheduled += 1;
        else if (result?.retryCount && !result.exhausted) scheduled += 1;
        if (result?.exhausted) exhausted = true;
      }
    }
    if (exhausted) await this.settleTerminalLedgerTransfers();
    await this.refreshFileTransfers().catch(() => undefined);
    return scheduled > 0;
  }

  /**
   * Effective, paired groups only. A pending local group is just an invitation
   * target: it must not count as a pairing or take part in device lists, send
   * fan-out, group-key distribution or other normal business flows.
   */
  private activeGroups(): MobileRuntimeGroup[] {
    return this.groups.filter((group) => !group.pending);
  }

  private hasActiveGroup(): boolean {
    return this.groups.some((group) => !group.pending);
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
    const existing = this.groups.find((group) => group.id === value.groupId);
    if (existing) {
      existing.binding = value;
    } else {
      const kind: 'shared' | 'local' = value.url === LOCAL_GROUP_URL ? 'local' : 'shared';
      this.groups.push({
        id: value.groupId,
        kind,
        binding: value,
        state: { nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [] },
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
    this.groups = [
      {
        id,
        kind: 'local',
        binding: {
          url: LOCAL_GROUP_URL,
          deviceId: this.identity ? encodeBase64(this.identity.deviceId) : '',
          ed25519Public: this.identity ? encodeBase64(this.identity.ed25519Public) : '',
          groupId: id,
        },
        state: value,
      },
    ];
    this.primaryGroupId = id;
  }

  private setPrimaryBinding(value: StoredBinding): void {
    const group = this.primaryGroup();
    if (group) group.binding = value;
  }

  private selectPrimaryGroup(): void {
    const shared = this.groups.find((group) => group.kind === 'shared');
    const liveLocal = this.groups.find((group) => group.kind === 'local' && !group.pending);
    this.primaryGroupId = (shared ?? liveLocal ?? this.groups[0])?.id ?? null;
  }

  private installGroup(group: MobileRuntimeGroup): void {
    const index = this.groups.findIndex((existing) => existing.id === group.id);
    if (index >= 0) this.groups[index] = group;
    else this.groups.push(group);
    if (
      group.kind === 'shared' ||
      !this.primaryGroupId ||
      !this.groups.some((existing) => existing.kind === 'shared')
    ) {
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
    this.groups = this.groups.filter((candidate) => candidate !== group);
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
  private groupKeySets(): { groupId: Uint8Array; keys: DeviceSessionState['keys'] }[] {
    return this.activeGroups().map((group) => ({
      groupId: decodeBase64(group.binding.groupId),
      keys: group.state.keys,
    }));
  }

  private findPeerEntry(deviceIdHex: string): { group: MobileRuntimeGroup; peer: DevicePeerRecord } | null {
    const id = deviceIdHex.toLowerCase();
    for (const group of this.activeGroups()) {
      const peer = group.state.peers.find((candidate) => toHex(candidate.deviceId) === id);
      if (peer) return { group, peer };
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
          ...existing,
          ...peer,
          idPub: peer.idPub ?? existing?.idPub,
          xPub: peer.xPub ?? existing?.xPub,
          name: peer.name ?? existing?.name,
        });
      }
    }
    return [...merged.values()];
  }

  private groupPeers(group: MobileRuntimeGroup): DevicePeerRecord[] {
    const identity = this.identity;
    if (!identity) return [];
    return group.state.peers.filter((peer) => !sameBytes(peer.deviceId, identity.deviceId) && peer.idPub !== undefined);
  }

  private groupMemberSets(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const group of this.activeGroups()) {
      out[toHex(decodeBase64(group.id))] = [
        ...this.groupPeers(group).map((peer) => toHex(peer.deviceId)),
        ...(this.identity ? [toHex(this.identity.deviceId)] : []),
      ];
    }
    return out;
  }

  private isGroupMemberInGroup(groupId: Uint8Array, sender: Uint8Array): boolean {
    const group = this.groupById(encodeBase64(groupId));
    if (!group || group.pending) return false;
    return this.groupPeers(group).some((peer) => sameBytes(peer.deviceId, sender));
  }

  private pushGroupKeysToSessions(): void {
    for (const group of this.activeGroups()) {
      const groupId = decodeBase64(group.binding.groupId);
      for (const session of this.directSessions) session.mergeGroupKeySet(groupId, group.state.keys);
      this.session?.mergeGroupKeySet(groupId, group.state.keys);
    }
    const localGroupIds = this.activeGroups()
      .filter((group) => group.kind === 'local')
      .map((group) => this.groupHex(group));
    for (const session of this.directSessions) {
      session.mergeLocalGroupIds?.(localGroupIds);
    }
  }

  private async persistGroups(): Promise<void> {
    // A pending local group is only a prepared invitation target. It is not a
    // paired group, so it must not survive an app restart; keeping it out of
    // storage also means a killed app never resurrects abandoned invitations.
    const live = this.groups.filter((group) => !group.pending);
    const groups: StoredMobileGroup[] = live.map((group) => ({
      kind: group.kind,
      binding: group.binding,
      state: group.state,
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
  private transferLedger: NativeTransferBridge | MemoryTransferLedger | null = new MemoryTransferLedger();
  private spoolReport: SpoolReportRow | null = null;
  private spoolMaintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private ledgerRetryTimer: ReturnType<typeof setInterval> | null = null;
  private declinedFileTransferIds = new Set<string>();
  private readonly incomingFileLimiter = new IncomingFileLimiter(DEFAULT_MAX_CONCURRENT_INCOMING);
  private readonly outgoingFileLimiter = new OutgoingFileLimiter(DEFAULT_MAX_CONCURRENT_OUTGOING);
  private pendingLedgerTargets = new Map<string, Set<string>>();
  private memoryFileKeys = new Map<string, Uint8Array>();
  private readonly onFilePlanned = (plan: FilePlannedEvent): Promise<void> => this.persistFilePlan(plan);
  private readonly onFileFinished = (outcome: FileFinishedEvent): Promise<void> => this.finalizeFilePlan(outcome);
  private readonly onIncomingFilePlanned = (event: IncomingFilePlannedEvent): Promise<void> =>
    this.persistIncomingFilePlan(event);
  private readonly onFileTargetDelivered = (event: FileTargetDeliveredEvent): Promise<void> =>
    this.recordFileTargetDelivered(event);
  /**
   * One service-wide active file state for every hub/direct DeviceSession,
   * matching the desktop Service's outgoingFiles/incomingFiles maps. File
   * control replies are therefore valid regardless of which authenticated
   * connection delivered them.
   */
  private readonly fileState = new DeviceFileTransferState();
  private readonly spoolCanAdmit = async (required: number): Promise<boolean> => {
    const report = await this.maintainTransferSpool();
    return !report || report.used_bytes + required <= report.max_bytes;
  };
  private readonly onFileProgress = async (event: FileTransferProgressEvent): Promise<void> => {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const transferId = encodeBase64(event.transferId);
    const now = Date.now();
    const changed = await ledger.updateTransferProgress(transferId, event.bytesDone, now);
    // Only a real progress write refreshes the sliding-TTL anchors, matching
    // the desktop setOutgoingProgress. Duplicate/late progress is a no-op.
    if (changed) await ledger.touchTransferProgress(transferId, now);
  };
  private resumeLedgerInFlight = false;
  private readonly incomingChunkSpool: DeviceIncomingChunkSpool = {
    read: async (chunkId) => {
      const ledger = this.transferLedger;
      if (!ledger?.available) return null;
      return await ledger.spoolGet(encodeBase64(chunkId));
    },
    write: async (transferId, chunkId, ciphertext) => {
      const ledger = this.transferLedger;
      if (!ledger?.available) return;
      const transfer = encodeBase64(transferId);
      const chunk = encodeBase64(chunkId);
      await ledger.spoolPut(chunk, ciphertext);
      await ledger.addChunkRefs([
        {
          transferId: transfer,
          chunkId: chunk,
          sizeBytes: ciphertext.length,
          createdAtMs: Date.now(),
          lastProgressAtMs: Date.now(),
        },
      ]);
    },
  };

  private settings: Settings = {
    deviceName: t(FALLBACK_DEVICE_NAME),
    paused: false,
    pausedUntilMs: 0,
    retentionDays: DEFAULT_RETENTION_DAYS,
    retentionItems: DEFAULT_RETENTION_ITEMS,
    maxConcurrentIncomingFiles: DEFAULT_MAX_CONCURRENT_INCOMING,
    maxConcurrentOutgoingFiles: DEFAULT_MAX_CONCURRENT_OUTGOING,
    uploadPolicy: 'eager',
    autoAcceptFiles: true,
    maxFileBytes: DEFAULT_MAX_FILE_BYTES,
    fileRetryCount: DEFAULT_FILE_RETRY_COUNT,
    spoolMaxBytes: DEFAULT_SPOOL_MAX_BYTES,
    spoolTtlHours: DEFAULT_SPOOL_TTL_HOURS,
    autoApplyMaxAgeMinutes: DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES,
    reconnectPausedUntilMs: 0,
    catchUpEnabled: true,
    peerPermissions: {},
    syncPermissions: { ...DEFAULT_SYNC_PERMISSIONS },
    lanEnabled: true,
    lanNetworks: null,
  };
  private history: HistoryEntry[] = [];
  /** Local identity/history/settings are ready; access groups are optional. */
  private localReady = false;
  /** Persistent merged item state, independent from the visible history row. */
  private itemStates: Record<string, MobileItemState> = {};
  /** Durable LAN-only copies that could not be sent before the peer went away. */
  private pendingLocalText: PendingLocalText[] = [];
  /**
   * Application ACKs can arrive before the direct send registers its history
   * row (the receiver sends ClipAck before the transport EnvelopeAck). Keep
   * those early results until initOutgoingDelivery attaches the peer map.
   */
  private deferredClipAcks: DeviceClipAck[] = [];
  private flushingLocalText = false;
  private localTextFlushQueued = false;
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
  /** The one shared LAN discovery task; concurrent callers await the same run. */
  private lanScanPromise: Promise<LanDeviceInfo[]> | null = null;
  /** Addresses learned from the devices-page Wi-Fi scan, reused for sends. */
  private readonly lanAddressCache = new Map<string, { address: string; seenAt: number }>();
  private readonly directFileUploadIds = new Map<string, { transferId: Uint8Array; createdAtMs: number }>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private localPresenceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly localPresenceProbing = new Set<string>();
  private readonly localConnectAttempts = new Map<string, number>();
  private readonly localConnectNextTry = new Map<string, number>();
  private backoffMs = RECONNECT_MIN_MS;
  private initialized = false;
  private serviceEventsBound = false;
  private drainingShares = false;
  /** Native share ids whose history row was deleted while a retry was queued. */
  private readonly suppressedShareIds = new Set<string>();
  private fileTransfers: ProjectedFileTransfer[] = [];
  private readonly incomingTransfers = new Map<string, IncomingTransferProgress>();
  private incomingProgressEmitAt = 0;
  private shareAbort: AbortController | null = null;
  private activeShareOriginHex: string | null = null;
  private readonly sharePeerAborts = new Map<string, AbortController>();
  private lastStatusLabel = '';
  private lastShareAvailable: boolean | null = null;
  private revoked = false;
  /** Live, in-memory one-time LAN pairing invitations (never persisted). */
  private invitations: Invitation[] = [];
  /** LAN PairRequest timestamps per remote device id, for the per-minute limit. */
  private readonly pairRequestTimes = new Map<string, number[]>();
  /** Group created most recently; the next pairing invitation uses it. */
  private preferredInviteGroupId: string | null = null;
  /** Group the currently shown pairing invitation belongs to. */
  private invitationGroupId: string | null = null;
  private readonly pairingServers = new Map<
    string,
    {
      server: PairingServer;
      sas: string;
      name?: string;
      close: () => void;
    }
  >();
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
    phase: 'loading',
    paired: false,
    revoked: false,
    transport: null,
    error: null,
    deviceId: null,
    localReady: false,
    model: 'Android',
    deviceName: t(FALLBACK_DEVICE_NAME),
    devices: [],
    history: [],
    batteryIgnored: null,
    notificationListenerEnabled: null,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingCandidateName: null,
    pairingOutcome: null,
    fileTransfers: [],
    incomingTransfers: [],
    reconnectPausedUntilMs: 0,
    catchUpEnabled: true,
    peerPermissions: {},
    syncPermissions: { ...DEFAULT_SYNC_PERMISSIONS },
    deviceConnections: {},
    deviceLinks: {},
    lanEnabled: true,
    lanNetworks: null,
  };

  getSnapshot = (): RuntimeSnapshot => this.current;

  subscribe = (listener: (snapshot: RuntimeSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    this.current = {
      phase: this.phase,
      paired: this.hasActiveGroup(),
      localReady: this.localReady,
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
      fileTransfers: this.fileTransfers,
      incomingTransfers: [...this.incomingTransfers.values()],
      reconnectPausedUntilMs: this.settings.reconnectPausedUntilMs,
      maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
      maxConcurrentOutgoingFiles: this.settings.maxConcurrentOutgoingFiles,
      uploadPolicy: this.settings.uploadPolicy,
      autoAcceptFiles: this.settings.autoAcceptFiles,
      maxFileBytes: this.settings.maxFileBytes,
      fileRetryCount: this.settings.fileRetryCount,
      spoolMaxBytes: this.settings.spoolMaxBytes,
      spoolTtlHours: this.settings.spoolTtlHours,
      ...(this.spoolReport
        ? {
            spoolUsedBytes: this.spoolReport.used_bytes,
            spoolReclaimableBytes: this.spoolReport.reclaimable_bytes,
            spoolLastCleanupMs: this.spoolReport.last_cleanup_ms,
            spoolOverLimit: this.spoolReport.over_limit,
          }
        : {}),
      pausedUntilMs: this.settings.pausedUntilMs,
      retentionDays: this.settings.retentionDays,
      retentionItems: this.settings.retentionItems,
      autoApplyMaxAgeMinutes: this.settings.autoApplyMaxAgeMinutes,
      catchUpEnabled: this.settings.catchUpEnabled,
      peerPermissions: { ...this.settings.peerPermissions },
      syncPermissions: { ...this.settings.syncPermissions },
      deviceConnections: this.deviceConnectionKinds(),
      deviceLinks: this.deviceLinkKinds(),
      lanEnabled: this.settings.lanEnabled,
      lanNetworks: this.settings.lanNetworks ? [...this.settings.lanNetworks] : null,
      lanPort: this.lanPort,
      localOnly: this.hasActiveGroup() && isLocalOnlyBinding(this.binding),
    };
    const label = this.statusLabel();
    if (nectoNative && typeof nectoNative.updateStatus === 'function' && label !== this.lastStatusLabel) {
      this.lastStatusLabel = label;
      void nectoNative.updateStatus(label, this.phase === 'online').catch(() => undefined);
    }
    const shareAvailable = this.hasActiveGroup();
    if (this.localReady && shareAvailable !== this.lastShareAvailable) {
      this.lastShareAvailable = shareAvailable;
      void nectoNative?.setShareAvailable?.(shareAvailable).catch(() => undefined);
    }
    for (const listener of [...this.listeners]) listener(this.current);
  }

  private fileProjectionRefresh: Promise<void> = Promise.resolve();

  /**
   * Rebuild the UI projection from the durable transfer/target ledger. Every
   * ledger transition funnels through here so no UI state exists outside the
   * PC model (transfers + file_targets). Calls are serialized so an older
   * snapshot can never overwrite a newer terminal transition.
   */
  private refreshFileTransfers(): Promise<void> {
    const run = async () => {
      const ledger = this.transferLedger;
      if (!ledger?.available) return;
      const rows = await ledger.listTransfers(false, 500);
      const targets = new Map<string, TargetLedgerRow[]>();
      await Promise.all(
        rows.map(async (row) => {
          targets.set(row.transferId, await ledger.listTargets(row.transferId));
        }),
      );
      const names: Record<string, string> = {};
      for (const device of this.snapshotDevices()) {
        names[toHex(device.deviceId)] = peerDisplayName(device);
      }
      this.fileTransfers = projectFileTransfers(rows, targets, names);
      this.syncHistoryFromFileTransfers();
      this.emit();
    };
    const next = this.fileProjectionRefresh.then(run, run);
    this.fileProjectionRefresh = next.catch(() => undefined);
    return next;
  }

  /** Find every durable transfer id behind one logical item/peer pair. */
  private ledgerTransferIdsFor(originHex: string, peerId: string): string[] {
    const ids = new Set<string>(this.pendingLedgerTargets.get(`${originHex}:${peerId}`) ?? []);
    for (const item of this.fileTransfers) {
      if (item.originId !== originHex) continue;
      const target = item.targets.find((candidate) => candidate.peerId === peerId);
      for (const id of target?.transferIds ?? []) ids.add(encodeBase64(fromHex(id)));
    }
    return [...ids];
  }

  private targetStateFromDelivery(state: string, reason?: string): { state: TargetState; reason: string } | null {
    switch (state) {
      case 'pending':
        return { state: 'pending', reason: reason ?? '' };
      case 'sending':
        return { state: 'sending', reason: '' };
      case 'delivered':
        return { state: 'delivered', reason: '' };
      case 'rejected':
        return { state: 'rejected', reason: reason ?? '' };
      case 'declined':
        return { state: 'rejected', reason: reason ?? 'recipient_declined' };
      case 'failed':
        return { state: 'failed', reason: reason ?? 'permanent_error' };
      case 'cancelled':
        return { state: 'cancelled', reason: reason ?? 'cancelled' };
      case 'expired':
        return { state: 'failed', reason: 'expired' };
      case 'partial_expired':
        return { state: 'failed', reason: 'partial_expired' };
      default:
        return null;
    }
  }

  private async reduceLedgerTargetState(
    ledger: NativeTransferBridge | MemoryTransferLedger,
    transferId: string,
    peerId: string,
    mapped: { state: TargetState; reason: string },
    now: number,
  ): Promise<boolean> {
    const rows = await ledger.listTargets(transferId).catch(() => []);
    const current = rows.find((row) => row.peerId === peerId);
    if (!current) return false;
    const policy = { ...defaultTargetPolicy(), retryBudget: current.retryBudget };
    const eventType = (
      mapped.state === 'delivered'
        ? 'delivered'
        : mapped.state === 'rejected'
          ? 'file_reject'
          : mapped.state === 'failed'
            ? mapped.reason === 'expired'
              ? 'sliding_ttl_expired'
              : 'permanent_error'
            : mapped.state === 'cancelled'
              ? 'cancel'
              : mapped.state === 'sending'
                ? 'file_accept'
                : 'offer_queued'
    ) as
      | 'delivered'
      | 'file_reject'
      | 'sliding_ttl_expired'
      | 'permanent_error'
      | 'cancel'
      | 'file_accept'
      | 'offer_queued';
    let reduced = applyTargetEvent(
      {
        state: current.state,
        retryCount: current.retryCount,
        retryBudget: current.retryBudget,
        route: current.route,
        routeEpoch: current.routeEpoch,
        nextTryMs: current.nextTryMs,
        ...(current.lastError ? { lastError: current.lastError } : {}),
        ...(current.reason ? { reason: current.reason } : {}),
        ...(current.lastProgressAtMs ? { lastProgressAtMs: current.lastProgressAtMs } : {}),
      },
      { type: eventType, nowMs: now, reason: mapped.reason, route: current.route },
      policy,
    );
    // A recovered FileDone can race the durable accept write. Bootstrap the
    // reducer through offer_queued instead of bypassing it for delivered.
    if (!reduced.changed && mapped.state === 'delivered' && current.state === 'pending') {
      const offered = applyTargetEvent(
        {
          state: current.state,
          retryCount: current.retryCount,
          retryBudget: current.retryBudget,
          route: current.route,
          routeEpoch: current.routeEpoch,
          nextTryMs: current.nextTryMs,
        },
        { type: 'offer_queued', route: current.route, nowMs: now },
        policy,
      );
      if (offered.changed) {
        await ledger.setTargetRoute({
          ...current,
          route: offered.target.route,
          routeEpoch: offered.target.routeEpoch,
          nextTryMs: offered.target.nextTryMs,
          lastError: offered.target.lastError ?? '',
          updatedAtMs: now,
        });
        reduced = applyTargetEvent(offered.target, { type: eventType, nowMs: now, reason: mapped.reason }, policy);
      }
    }
    if (!reduced.changed) return false;
    const next = reduced.target;
    await ledger.setTargetRoute({
      ...current,
      route: next.route,
      routeEpoch: next.routeEpoch,
      nextTryMs: next.nextTryMs,
      lastError: next.lastError ?? '',
      updatedAtMs: now,
    });
    return await ledger.setTargetState(transferId, peerId, next.state, next.reason ?? mapped.reason, now);
  }

  /** Commit one per-peer delivery transition through the shared target ledger. */
  private async recordLedgerTargetState(
    originHex: string,
    peerId: string,
    state: string,
    reason?: string,
  ): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const mapped = this.targetStateFromDelivery(state, reason);
    if (!mapped) return;
    const ids = this.ledgerTransferIdsFor(originHex, peerId);
    if (ids.length === 0) {
      const rows = await ledger.listTransfers(false, 500).catch(() => []);
      for (const row of rows) {
        if (row.direction !== 'out' || !row.originId) continue;
        if (toHex(decodeBase64(row.originId)) !== originHex) continue;
        ids.push(row.transferId);
      }
    }
    const peer = encodeBase64(fromHex(peerId));
    const now = Date.now();
    for (const transferId of ids) {
      await this.reduceLedgerTargetState(ledger, transferId, peer, mapped, now).catch(() => false);
    }
    await this.refreshFileTransfers();
  }

  /** Settle every still-active recipient of one item, matching PC's all-target update. */
  private async recordLedgerOriginState(originHex: string, state: string, reason?: string): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const rows = await ledger.listTransfers(false, 500).catch(() => []);
    const now = Date.now();
    for (const row of rows) {
      if (row.direction !== 'out' || !row.originId) continue;
      if (toHex(decodeBase64(row.originId)) !== originHex) continue;
      for (const target of await ledger.listTargets(row.transferId).catch(() => [])) {
        if (['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state)) continue;
        const mapped = this.targetStateFromDelivery(state, reason);
        if (!mapped) continue;
        await this.reduceLedgerTargetState(ledger, row.transferId, target.peerId, mapped, now).catch(() => false);
      }
    }
    await this.refreshFileTransfers();
  }

  /** Mirror the ledger projection onto the legacy history row shape used by content details. */
  private syncHistoryFromFileTransfers(): void {
    const byOrigin = new Map<string, ProjectedFileTransfer>();
    const byTransfer = new Map<string, ProjectedFileTransfer>();
    for (const item of this.fileTransfers) {
      if (item.originId) byOrigin.set(item.originId, item);
      for (const id of item.transferIds) byTransfer.set(id, item);
    }
    let changed = false;
    const seen = new Set<string>();
    const nextHistory: HistoryEntry[] = [];
    for (const entry of this.history) {
      if (this.isHistoryEntryHidden(entry)) {
        changed = true;
        continue;
      }
      if (entry.kind !== 'file') {
        nextHistory.push(entry);
        continue;
      }
      const item =
        (entry.originId && byOrigin.get(entry.originId.toLowerCase())) ?? byTransfer.get(entry.id.toLowerCase());
      if (!item) {
        nextHistory.push(entry);
        continue;
      }
      seen.add(item.transferId);
      if (item.direction === 'out') {
        const peers = item.deliveryPeers as unknown as DeliveryPeerMap;
        const next: HistoryEntry = {
          ...entry,
          deliveryPeers: peers,
          ...(item.deliveryState ? { deliveryState: item.deliveryState } : { deliveryState: undefined }),
          ...(item.deliveryReason ? { deliveryReason: item.deliveryReason } : { deliveryReason: undefined }),
          deliveryUpdatedAtMs: item.updatedAtMs,
          ...(item.originId ? { originId: item.originId } : {}),
          ...(item.originDevice ? { originDevice: item.originDevice } : {}),
        };
        if (next.deliveryReason === undefined) delete next.deliveryReason;
        if (next.deliveryState === undefined) delete next.deliveryState;
        const before = JSON.stringify([
          entry.deliveryState,
          entry.deliveryReason,
          entry.deliveryUpdatedAtMs,
          entry.deliveryPeers,
        ]);
        const after = JSON.stringify([
          next.deliveryState,
          next.deliveryReason,
          next.deliveryUpdatedAtMs,
          next.deliveryPeers,
        ]);
        if (before !== after) changed = true;
        nextHistory.push(next);
        continue;
      }
      const hasTerminalReceive = item.receiveState !== undefined;
      const next: HistoryEntry = {
        ...entry,
        ...(hasTerminalReceive ? { receiveState: item.receiveState } : {}),
        ...(item.receiveReason ? { receiveReason: item.receiveReason } : {}),
      };
      if (next.receiveReason === undefined) delete next.receiveReason;
      if (entry.receiveState !== next.receiveState || entry.receiveReason !== next.receiveReason) {
        changed = true;
      }
      nextHistory.push(next);
    }
    this.history = nextHistory;
    for (const item of this.fileTransfers) {
      if (seen.has(item.transferId)) continue;
      if (this.isFileTransferHidden(item)) {
        // Deleted items stay tombstoned in the ledger projection instead of
        // being recreated as fresh content rows on every projection refresh.
        continue;
      }
      const existing = this.history.some(
        (entry) =>
          entry.kind === 'file' &&
          ((item.originId && entry.originId?.toLowerCase() === item.originId) ||
            item.transferIds.includes(entry.id.toLowerCase())),
      );
      if (existing) continue;
      const id = item.originId ?? item.transferId;
      const entry: HistoryEntry = {
        id,
        direction: item.direction,
        kind: 'file',
        name: item.name,
        ...(item.mime ? { mime: item.mime } : {}),
        size: item.size,
        atMs: item.createdAtMs || item.updatedAtMs,
        ...(item.originId ? { originId: item.originId } : {}),
        ...(item.originDevice ? { originDevice: item.originDevice } : {}),
        ...(item.groupId ? { groupIds: [item.groupId] } : {}),
        ...(item.direction === 'in' && item.sender ? { from: item.sender } : {}),
      };
      if (item.direction === 'out') {
        entry.deliveryPeers = item.deliveryPeers as unknown as DeliveryPeerMap;
        if (item.deliveryState) entry.deliveryState = item.deliveryState;
        if (item.deliveryReason) entry.deliveryReason = item.deliveryReason;
        entry.deliveryUpdatedAtMs = item.updatedAtMs;
      } else {
        if (item.receiveState) entry.receiveState = item.receiveState;
        if (item.receiveReason) entry.receiveReason = item.receiveReason;
      }
      this.history = [...this.history, entry];
      changed = true;
    }
    if (changed) void this.persistHistory();
  }

  private setPairingOutcome(tone: PairingOutcome['tone'], message: string): void {
    this.pairingOutcomeSeq += 1;
    this.pairingOutcome = { id: this.pairingOutcomeSeq, tone, message };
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
    return new Promise((resolve) => {
      if (this.pendingLanPairRequest) {
        resolve(false);
        return;
      }
      const pending = {
        deviceId: id,
        deviceName: deviceName
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .trim()
          .slice(0, 60),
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
          ...saved,
          ...peer,
          idPub: peer.idPub ?? saved?.idPub,
          xPub: peer.xPub ?? saved?.xPub,
          name: peer.name ?? saved?.name,
          online: hubOnline.get(id) === true || this.directOnlineIds.has(id),
        });
      }
    }
    for (const live of this.session?.devices() ?? []) {
      const id = toHex(live.deviceId);
      if (this.removedPeerIds.has(id)) continue;
      const saved = merged.get(id);
      merged.set(id, {
        ...saved,
        ...live,
        idPub: live.idPub ?? saved?.idPub,
        xPub: live.xPub ?? saved?.xPub,
        online: live.online || this.directOnlineIds.has(id),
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
        return t('common:connected');
      case 'connecting':
        return t('services:runtime.connecting');
      case 'paused':
        return t('common:paused');
      case 'unpaired':
        return t('services:runtime.not-paired');
      default:
        return t('services:runtime.offline');
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.bindServiceLifecycle();
    try {
      if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
      this.model = await nectoNative.getDeviceModel().catch(() => 'Android');
      const storedSettings = parseSettings(await AsyncStorage.getItem(SETTINGS_KEY));
      // The old cache keyed by content_id blocked every later send of the
      // same file, even after the user explicitly selected it again.
      await AsyncStorage.removeItem(LEGACY_DECLINED_FILE_CONTENTS_KEY).catch(() => undefined);
      try {
        const storedDeclinedTransfers = JSON.parse((await AsyncStorage.getItem(DECLINED_FILE_TRANSFERS_KEY)) ?? '[]');
        if (Array.isArray(storedDeclinedTransfers)) {
          this.declinedFileTransferIds = new Set(
            storedDeclinedTransfers
              .filter((value): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value))
              .map((value) => value.toLowerCase()),
          );
        }
      } catch {
        this.declinedFileTransferIds = new Set();
      }
      if (storedSettings) {
        const deviceName = migrateGeneratedDeviceName(storedSettings.deviceName, this.model);
        this.settings = { ...storedSettings, deviceName };
        if (deviceName !== storedSettings.deviceName) {
          await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
        }
      } else {
        this.settings = {
          deviceName: defaultDeviceName(this.model),
          paused: false,
          pausedUntilMs: 0,
          retentionDays: DEFAULT_RETENTION_DAYS,
          retentionItems: DEFAULT_RETENTION_ITEMS,
          maxConcurrentIncomingFiles: DEFAULT_MAX_CONCURRENT_INCOMING,
          maxConcurrentOutgoingFiles: DEFAULT_MAX_CONCURRENT_OUTGOING,
          uploadPolicy: 'eager',
          autoAcceptFiles: true,
          maxFileBytes: DEFAULT_MAX_FILE_BYTES,
          fileRetryCount: DEFAULT_FILE_RETRY_COUNT,
          spoolMaxBytes: DEFAULT_SPOOL_MAX_BYTES,
          spoolTtlHours: DEFAULT_SPOOL_TTL_HOURS,
          autoApplyMaxAgeMinutes: DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES,
          reconnectPausedUntilMs: 0,
          catchUpEnabled: true,
          peerPermissions: {},
          syncPermissions: { ...DEFAULT_SYNC_PERMISSIONS },
          lanEnabled: true,
          lanNetworks: null,
        };
      }
      this.incomingFileLimiter.setLimit(this.settings.maxConcurrentIncomingFiles);
      this.outgoingFileLimiter.setLimit(this.settings.maxConcurrentOutgoingFiles);
      this.paused = this.settings.paused;
      if (this.paused && this.settings.pausedUntilMs > 0 && this.settings.pausedUntilMs <= Date.now()) {
        this.paused = false;
        this.settings = { ...this.settings, paused: false, pausedUntilMs: 0 };
        await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
      }

      if (quicBridge?.transferRequest) {
        this.transferLedger = new NativeTransferBridge(quicBridge);
        try {
          await this.transferLedger.openAppPrivate();
          await this.maintainTransferSpool();
          if (this.spoolMaintenanceTimer === null) {
            this.spoolMaintenanceTimer = setInterval(
              () => {
                void this.maintainTransferSpool().catch(() => undefined);
              },
              60 * 60 * 1000,
            );
            AppState.addEventListener('change', (state) => {
              if (state === 'active') void this.maintainTransferSpool().catch(() => undefined);
            });
          }
          if (this.ledgerRetryTimer === null) {
            this.ledgerRetryTimer = setInterval(() => {
              if (!this.paused) {
                void this.resumeLedgerOutgoingTransfers(this.session, true).catch(() => undefined);
              }
            }, 2000);
          }
        } catch (error) {
          console.warn('[necto] transfer ledger unavailable; using in-memory PC model', error);
          this.transferLedger = new MemoryTransferLedger();
        }
      } else {
        // iOS / unit-test hosts without quicbridge still use the exact same
        // reducer and ledger contract, but explicitly without persistence.
        this.transferLedger = new MemoryTransferLedger();
      }
      const sealed = await AsyncStorage.getItem(IDENTITY_KEY);
      if (sealed) {
        this.identity = deserializeIdentity(await nectoNative.unsealSecret(sealed));
      } else {
        this.identity = generateIdentity();
        await AsyncStorage.setItem(IDENTITY_KEY, await nectoNative.sealSecret(serializeIdentity(this.identity)));
      }

      // Decision #10: the old single-binding key is discarded, not migrated.
      await AsyncStorage.removeItem(LEGACY_BINDING_KEY).catch(() => undefined);
      const storedGroups = parseStoredGroups(await AsyncStorage.getItem(BINDING_KEY));
      if (storedGroups) {
        this.groups = storedGroups.map((group) => ({
          id: group.binding.groupId,
          kind: group.kind,
          binding: group.binding,
          state: group.state,
        }));
      } else {
        // Compatibility with the interim build that wrote one binding object
        // under the groups key.
        const single = parseBinding(await AsyncStorage.getItem(BINDING_KEY));
        if (single) {
          const state = deserializeSyncState(await AsyncStorage.getItem(SYNC_KEY)) ?? {
            nextSeq: 1,
            keys: [],
            seenMessageIds: [],
            seenEventIds: [],
            peers: [],
          };
          this.groups = [
            {
              id: single.groupId,
              kind: isLocalOnlyBinding(single) ? 'local' : 'shared',
              binding: single,
              state,
            },
          ];
        } else {
          this.groups = [];
        }
      }
      this.selectPrimaryGroup();
      this.revoked = this.groups.length === 0 && (await AsyncStorage.getItem(REVOKED_KEY)) === '1';
      if (this.revoked) this.error = t(REVOKED_MESSAGE);
      this.removedPeerIds.clear();
      for (const group of this.groups) {
        for (const id of group.state.revokedPeerIds ?? []) this.removedPeerIds.add(id);
      }
      this.history = parseHistory(await AsyncStorage.getItem(HISTORY_KEY));
      try {
        const storedItems = JSON.parse((await AsyncStorage.getItem(ITEM_STATE_KEY)) ?? '{}') as Record<string, unknown>;
        this.itemStates = {};
        for (const [key, value] of Object.entries(storedItems)) {
          const state = value as Partial<MobileItemState>;
          if (!state || typeof state.originDevice !== 'string' || typeof state.originId !== 'string') continue;
          this.itemStates[key] = {
            originDevice: state.originDevice,
            originId: state.originId,
            contentId: typeof state.contentId === 'string' ? state.contentId : undefined,
            pinned: Boolean(state.pinned),
            read: Boolean(state.read),
            deleted: Boolean(state.deleted),
            locallyHidden: Boolean(state.locallyHidden),
            pinLamport: Number.isSafeInteger(state.pinLamport) ? Number(state.pinLamport) : 0,
            pinActor: typeof state.pinActor === 'string' ? state.pinActor : '',
            pinAction: typeof state.pinAction === 'string' ? state.pinAction : '',
            deleteLamport: Number.isSafeInteger(state.deleteLamport) ? Number(state.deleteLamport) : 0,
            deleteActor: typeof state.deleteActor === 'string' ? state.deleteActor : '',
            deleteAction: typeof state.deleteAction === 'string' ? state.deleteAction : '',
            maxLamport: Number.isSafeInteger(state.maxLamport) ? Number(state.maxLamport) : 0,
            actions: Array.isArray(state.actions)
              ? state.actions.filter((id): id is string => typeof id === 'string')
              : [],
            groups: Array.isArray(state.groups)
              ? state.groups.filter((id): id is string => typeof id === 'string')
              : [],
            pending: Array.isArray(state.pending)
              ? state.pending.filter(
                  (p): p is NonNullable<MobileItemState['pending']>[number] =>
                    Boolean(p) &&
                    typeof p.groupId === 'string' &&
                    typeof p.actionId === 'string' &&
                    typeof p.sender === 'string' &&
                    typeof p.expiresAtMs === 'number' &&
                    typeof p.op === 'number' &&
                    typeof p.lamport === 'number' &&
                    typeof p.actor === 'string',
                )
              : [],
          };
        }
      } catch {
        this.itemStates = {};
      }
      try {
        const storedOutbox = JSON.parse((await AsyncStorage.getItem(LOCAL_OUTBOX_KEY)) ?? '[]') as unknown[];
        this.pendingLocalText = storedOutbox.filter((value): value is PendingLocalText => {
          if (!value || typeof value !== 'object') return false;
          const entry = value as Partial<PendingLocalText>;
          return (
            typeof entry.id === 'string' &&
            typeof entry.groupId === 'string' &&
            typeof entry.eventId === 'string' &&
            typeof entry.originId === 'string' &&
            typeof entry.seq === 'number' &&
            typeof entry.text === 'string' &&
            typeof entry.createdAtMs === 'number' &&
            typeof entry.expiresAtMs === 'number'
          );
        });
      } catch {
        this.pendingLocalText = [];
      }
      try {
        const origins = JSON.parse((await AsyncStorage.getItem(SHARE_ORIGIN_KEY)) ?? '{}') as Record<string, unknown>;
        this.shareOrigins = {};
        for (const [key, value] of Object.entries(origins)) {
          if (typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value)) this.shareOrigins[key] = value;
        }
      } catch {
        this.shareOrigins = {};
      }
      this.pendingAdmits = parsePendingAdmits(await AsyncStorage.getItem(PENDING_ADMITS_KEY));
      if (nectoNative?.historyLoad) {
        try {
          const stored = await nectoNative.historyLoad();
          // historyLoad returns one serialized HistoryEntry per row, not a
          // JSON array; wrapping each row keeps a malformed row from wiping
          // the rest of the restored history.
          const restored = stored.flatMap((row) => parseHistory(`[${row}]`));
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
      this.history = this.history.map((entry) =>
        entry.groupIds ? { ...entry, groupIds: [...new Set(entry.groupIds.map(canonicalGroupKey))] } : entry,
      );
      for (const state of Object.values(this.itemStates)) {
        state.groups = [...new Set(state.groups.map(canonicalGroupKey))];
        state.pending = (state.pending ?? []).map((pending) => ({
          ...pending,
          groupId: canonicalGroupKey(pending.groupId),
        }));
      }
      // Project the durable file ledger only after history and item-state
      // tombstones are restored; otherwise deleted file records get re-added
      // here on every launch before the tombstone is known.
      await this.refreshFileTransfers().catch(() => undefined);
      this.expirePendingLocalOutbox(Date.now());
      try {
        const rawRoutes = JSON.parse((await AsyncStorage.getItem(ROUTE_MEMORY_KEY)) ?? '{}') as Record<string, unknown>;
        this.routeMemory = {};
        for (const [id, origin] of Object.entries(rawRoutes)) {
          if (origin === 'lan' || origin === 'direct' || origin === 'relay') this.routeMemory[id] = origin;
        }
      } catch {
        this.routeMemory = {};
      }
      this.batteryIgnored = await nectoNative.isIgnoringBatteryOptimizations().catch(() => null);
      this.notificationListenerEnabled = await nectoNative.isNotificationListenerEnabled().catch(() => null);
      await this.restoreDeferredClipAcks();
      this.localReady = true;
      this.flushDeferredClipAcks();
      void this.consumeSharePairingPrompt();

      if (this.paused) {
        this.phase = 'paused';
        this.schedulePauseResume();
        this.emit();
        return;
      }
      if (!this.binding) {
        this.phase = 'unpaired';
        this.emit();
        void this.startUnpairedPairServer();
        return;
      }
      try {
        await nectoNative.startService();
      } catch {
        /* service may be restricted in background */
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
        this.error = t('services:runtime.auto-reconnect-paused-lan-direct-connections-are-still-available');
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
    DeviceEventEmitter.addListener('NectoServiceState', (event: { active?: boolean } | undefined) => {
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
    options?: { allowLocalGroup?: boolean },
  ): Promise<void> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    if (!this.identity)
      throw new Error(t('services:runtime.this-device-hasnt-finished-initializing-please-try-again-later'));
    let localOnlyInvite = false;
    let parsedInvite = false;
    try {
      const parsed = parsePairingURI(uriText.trim());
      parsedInvite = true;
      localOnlyInvite =
        parsed.hubUrl === LOCAL_GROUP_URL || (!parsed.hubUrl && !parsed.hubDeviceId && !parsed.hubEd25519Public);
    } catch {
      // parsePairingURI throws its own clearer error below.
    }
    // Local invitations may come from the nearby-device flow or from scanning
    // this device's QR code. Callers must opt in explicitly; the server join
    // entry only accepts shared-group invitation codes.
    if (localOnlyInvite && !options?.allowLocalGroup) {
      throw new Error(t('services:runtime.tap-scan-in-the-top-right-corner-or-tap-a-nearby-device-to-start'));
    }
    if (parsedInvite && this.groups.some((group) => group.kind === 'shared') && !localOnlyInvite) {
      throw new Error(t('services:runtime.this-device-has-already-joined-a-server-device-network-leave-the'));
    }
    // Adding a local LAN peer is additive: it must not tear down the shared
    // hub session or the direct listener that other paired devices are using.
    const addingLocalToExisting = localOnlyInvite && this.groups.some((group) => !group.pending);
    const previousPrimaryGroupId = this.primaryGroupId;
    if (!addingLocalToExisting) {
      this.connectGeneration += 1;
      this.connecting = false;
      if (this.session) await this.stopSession();
      await this.stopDirectServer();
      this.clearReconnectTimer();
      this.phase = 'connecting';
      this.error = null;
      this.emit();
    }
    try {
      let result;
      const joinViaLanDiscovery = async (fallbackError: unknown) => {
        if (!quicBridge || typeof nectoNative?.discoverHubQuic !== 'function') throw fallbackError;
        let parsed;
        try {
          parsed = parsePairingURI(uriText.trim());
        } catch {
          throw fallbackError;
        }
        // The mDNS record is only an address hint; the handshake still pins
        // the inviter device id from the QR.
        const found = await nectoNative.discoverHubQuic(toHex(parsed.inviterDeviceId), 2000).catch(() => null);
        if (!found) throw fallbackError;
        return joinPairingViaLan(uriText.trim(), this.identity!, {
          bridge: quicBridge,
          endpoint: found.address,
          confirmSAS,
          capabilities: CAPABILITIES,
          timeoutMs: 60_000,
          deviceName: this.settings.deviceName,
          platform: 3,
        });
      };
      if (localOnlyInvite) {
        // A local-only invitation has no server to dial. Go straight to the
        // LAN discovery path instead of spending the 60-second WSS timeout.
        result = await joinViaLanDiscovery(
          new Error(t('services:runtime.the-device-was-not-found-on-the-local-network')),
        );
      } else {
        try {
          result = await joinPairingViaWss(uriText.trim(), this.identity, {
            confirmSAS,
            capabilities: CAPABILITIES,
            timeoutMs: 60_000,
            deviceName: this.settings.deviceName,
            platform: 3,
          });
        } catch (hubError) {
          // A semantic rejection (expired/used code, declined SAS) is final:
          // do not re-prompt through mDNS.
          if (
            /aborted by SAS|invitation (expired|already used|canceled|cancelled)|invalid confirm/i.test(
              errorText(hubError),
            )
          ) {
            throw hubError;
          }
          // The inviter may still be reachable directly on the LAN while the
          // server is offline.
          result = await joinViaLanDiscovery(hubError);
        }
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
        keys: result.keys.map((entry) => ({ epoch: entry.epoch, key: entry.key.slice() })),
        seenMessageIds: [],
        seenEventIds: [],
        peers: [
          {
            deviceId: result.inviterDeviceId.slice(),
            name: result.inviterName || 'Inviter',
            online: true,
            platform: result.inviterPlatform ?? 0,
            capabilities: Number(result.inviterCapabilities ?? 0),
            idPub: result.inviterEd25519Public.slice(),
            xPub: result.peerX25519Public.slice(),
          },
        ],
      };
      const hadGroups = this.groups.length > 0;
      if (!localGroup) {
        // At most one shared group per device. Joining a new shared group
        // drops the old shared group but keeps every local-pair group.
        this.groups = this.groups.filter((group) => group.kind !== 'shared' || group.id === joinedBinding.groupId);
      }
      this.installGroup({
        id: joinedBinding.groupId,
        kind: localGroup ? 'local' : 'shared',
        binding: joinedBinding,
        state: joinedState,
      });
      if (addingLocalToExisting) {
        this.primaryGroupId = previousPrimaryGroupId;
      } else if (localGroup && this.groups.some((group) => group.kind === 'shared')) {
        this.primaryGroupId = this.groups.find((group) => group.kind === 'shared')!.id;
      } else {
        this.primaryGroupId = joinedBinding.groupId;
      }
      if (!addingLocalToExisting) this.transportKind = null;
      this.paused = false;
      this.revoked = false;
      this.settings.paused = false;
      this.settings.reconnectPausedUntilMs = 0;
      this.pushGroupKeysToSessions();
      if (!hadGroups) {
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
        pairWrites.push([PENDING_ADMITS_KEY, '[]']);
      }
      await AsyncStorage.multiSet(pairWrites);
      try {
        await nectoNative.startService();
      } catch {
        /* best effort */
      }
      if (addingLocalToExisting) {
        // The shared connection and its listener were never stopped. Merge
        // the new local group's key set and probe its peer without marking
        // the whole device offline or dialing a replacement hub session.
        this.pushGroupKeysToSessions();
        this.setPairingOutcome('success', t('services:runtime.paired-the-lan-device-network-is-ready'));
        void this.startDirectServer();
        this.emit();
        if (this.primaryGroup()?.kind === 'shared' && !this.session && this.phase !== 'connecting') {
          void this.connect();
        }
        return;
      }
      if (isLocalOnlyBinding(this.binding)) {
        this.setPairingOutcome('success', t('services:runtime.paired-the-lan-device-network-is-ready'));
        void this.startDirectServer();
        this.phase = 'offline';
        this.error = null;
        this.emit();
        return;
      }
      void this.startDirectServer();
      void this.startRelayListener();
      this.setPairingOutcome('success', t('services:runtime.paired-starting-sync'));
      this.phase = 'connecting';
      this.emit();
      void this.connect();
    } catch (error) {
      if (addingLocalToExisting) {
        // Pairing was an additive local action while the existing hub/LAN
        // links remained live. Surface the error to the scanner's toast but
        // do not change the current connection phase or restart anything.
        throw error;
      }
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
   * Create an invitation-only local group for LAN pairing. It is not an active
   * pairing until the other device confirms the SAS and the peer is stored.
   * The invitation can be shown as this device's QR code or delivered over an
   * authenticated LAN pairing session.
   */
  async createLocalGroup(): Promise<void> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    if (!this.identity)
      throw new Error(t('services:runtime.this-device-hasnt-finished-initializing-please-try-again-later'));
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
    const hadActiveGroups = this.groups.some((group) => !group.pending);
    this.installGroup({
      id: binding.groupId,
      kind: 'local',
      binding,
      state: { nextSeq: 1, keys: [{ epoch: 1, key }], seenMessageIds: [], seenEventIds: [], peers: [] },
      pending: true,
      pendingExpiresAtMs: nowMs + 30 * 60 * 1000,
    });
    this.selectPrimaryGroup();
    this.paused = false;
    this.revoked = false;
    if (!hadGroups) {
      this.pendingAdmits = [];
      this.removedPeerIds.clear();
      this.routeMemory = {};
      this.lanSeenIds.clear();
      this.lanAddressCache.clear();
      this.settings = { ...this.settings, paused: false, reconnectPausedUntilMs: 0 };
    }
    await this.persistGroups();
    const writes: [string, string][] = [
      [SETTINGS_KEY, JSON.stringify(this.settings)],
      [REVOKED_KEY, '0'],
    ];
    if (!hadGroups) {
      writes.push([PENDING_ADMITS_KEY, '[]']);
    }
    await AsyncStorage.multiSet(writes);
    try {
      await nectoNative.startService();
    } catch {
      /* best effort */
    }
    if (!hadActiveGroups) {
      this.phase = 'offline';
      this.error = null;
    }
    // The group is still pending: it carries one invitation but is not an
    // active access yet. The local shell remains mounted regardless. Adding
    // it must not mark an already-online shared connection as offline.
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
    if (!quicBridge || !this.identity) throw new Error(t('services:runtime.this-device-doesnt-support-lan-pairing'));
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-pairing'));
    const idHex = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(idHex)) throw new Error(t('services:runtime.invalid-device-id'));
    const client = await this.connectUnpairedLanDevice(idHex);
    try {
      if (!client.needsPairing)
        throw new Error(t('services:runtime.the-other-device-has-already-joined-the-device-network-no-need-t-2'));
      client.sendControl(MessageTypes.PairRequest, new Map([[1, this.settings.deviceName]]));
      // The target asks its local user before issuing an invitation, so the
      // clicker must allow for a real approval decision rather than 5 seconds.
      const deadline = Date.now() + 100_000;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0)
          throw new Error(t('services:runtime.the-other-device-didnt-confirm-the-pairing-request-try-again-lat'));
        const message = await withTimeout(
          client.receiveMessage(),
          remaining,
          t('services:runtime.timed-out-waiting-for-the-other-device-to-confirm-the-pairing-re'),
        );
        if (message.kind !== SealedKind.Control) continue;
        const control = decodeControl(message.payload);
        if (control.type === MessageTypes.PairReject)
          throw new Error(t('services:runtime.the-other-device-declined-the-pairing-request'));
        if (control.type !== MessageTypes.PairOffer) continue;
        const uri = getText(control.msg, 1);
        const parsed = parsePairingURI(uri);
        if (toHex(parsed.inviterDeviceId) !== idHex)
          throw new Error(t('services:runtime.the-pairing-code-returned-by-the-other-device-is-invalid'));
        client.close();
        await this.pair(uri, confirmSAS, { allowLocalGroup: true });
        return;
      }
    } finally {
      try {
        client.close();
      } catch {
        /* best effort */
      }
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
    if (!quicBridge || !this.identity) throw new Error(t('services:runtime.this-device-doesnt-support-lan-pairing'));
    if (!this.binding || !this.hasActiveGroup() || !this.state)
      throw new Error(t('services:runtime.pair-first-then-invite-a-new-device'));
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-inviting-a-new-device'));
    const idHex = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(idHex)) throw new Error(t('services:runtime.invalid-device-id'));
    const client = await this.connectUnpairedLanDevice(idHex);
    try {
      if (!client.needsPairing)
        throw new Error(t('services:runtime.the-other-device-has-already-joined-the-device-network-no-need-t'));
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
      try {
        client.close();
      } catch {
        /* best effort */
      }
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
    if (!quicBridge || !this.identity) throw new Error(t('services:runtime.this-device-doesnt-support-lan-pairing'));
    const idHex = deviceIdHex.toLowerCase();
    const bridge = quicBridge;
    const ownerIdentity = this.identity;
    const targetId = fromHex(idHex);
    const connect = (endpoint: string) =>
      QuicClient.connect(bridge, `quic://${endpoint}`, {
        identity: ownerIdentity,
        capabilities: CAPABILITIES,
        peerLookup: () => undefined,
        expectedServerId: targetId,
        allowUnpaired: true,
        handshakeTimeoutMs: 3000,
        dialTimeoutMs: 3000,
      });
    let address = this.cachedLanAddress(idHex);
    if (!address) address = await this.findLanPairingAddress(idHex);
    if (!address) throw new Error(t('services:runtime.the-device-was-not-found-on-the-local-network'));
    try {
      return await connect(address);
    } catch (firstError) {
      // Do not keep retrying the same dead port on the next tap.
      this.lanAddressCache.delete(idHex);
      const refreshed = await this.findLanPairingAddress(idHex);
      if (!refreshed || refreshed === address) {
        console.warn('[necto] LAN pairing address refresh unchanged', firstError);
        throw new Error(t('services:runtime.timed-out-connecting-to-the-other-device-make-sure-necto-is-open'));
      }
      try {
        return await connect(refreshed);
      } catch (retryError) {
        console.warn('[necto] LAN pairing retry failed', retryError);
        throw new Error(t('services:runtime.timed-out-connecting-to-the-other-device-make-sure-necto-is-open'));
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

  /** Create a one-time pairing code for the shared (server) group only. */
  async createPairingInvitation(): Promise<{ uri: string; expiresAtMs: number }> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    if (!this.identity) throw new Error(t('services:runtime.pair-first-then-generate-a-pairing-code'));
    this.prunePendingLocalGroups();
    const shared = this.groups.find((group) => group.kind === 'shared' && !group.pending);
    if (!shared) {
      throw new Error(t('services:runtime.youre-not-connected-to-a-server-to-pair-with-a-nearby-device-sca'));
    }
    if (this.phase !== 'online') {
      throw new Error(t('services:runtime.youre-not-connected-to-a-server-connect-first-to-generate-an-inv'));
    }
    return this.issuePairingInvitation(shared);
  }

  /**
   * Start a fresh local group and return its one-time invitation. It can be
   * displayed by this device as a QR code for another device to scan.
   */
  async createLocalPairingInvitation(): Promise<{ uri: string; expiresAtMs: number }> {
    await this.createLocalGroup();
    const group = this.groups.filter((candidate) => candidate.kind === 'local' && candidate.pending).at(-1);
    if (!group) throw new Error(t('services:runtime.couldnt-set-up-lan-pairing-make-sure-this-device-has-finished-in'));
    return this.issuePairingInvitation(group);
  }

  private async issuePairingInvitation(inviteGroup: MobileRuntimeGroup): Promise<{ uri: string; expiresAtMs: number }> {
    if (!this.identity)
      throw new Error(t('services:runtime.this-device-hasnt-finished-initializing-please-try-again-later'));
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-generating-a-pairing-code'));
    if (inviteGroup.kind === 'local' && this.groupPeers(inviteGroup).length >= 1) {
      throw new Error(t('services:runtime.this-lan-pairing-already-has-two-devices-scan-a-different-lan-de'));
    }
    const binding = inviteGroup.binding;
    const state = inviteGroup.state;
    let epoch = 0;
    for (const entry of state.keys) if (entry.epoch > epoch) epoch = entry.epoch;
    if (epoch === 0) throw new Error(t('services:runtime.no-usable-device-network-key-on-this-device-yet'));
    if (typeof nectoNative?.encodeQr !== 'function') {
      throw new Error(t('services:runtime.this-version-doesnt-support-showing-qr-codes-update-necto'));
    }
    this.pairingFromDiscovery = false;
    const now = Date.now();
    for (const pending of this.pairingServers.values()) pending.close();
    this.pairingServers.clear();
    this.invitations = [];
    const { invitation, token } = createInvitation({
      identity: this.identity,
      groupId: decodeBase64(binding.groupId),
      keyEntries: state.keys.map((entry) => ({ epoch: entry.epoch, key: entry.key.slice() })),
      epoch,
      ttlMs: PAIRING_INVITE_TTL_MS,
      nowMs: now,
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
      ...(localGroup
        ? {
            // A local group has no server: omit every hub field entirely so
            // older and newer Go clients both classify the invite as LAN-only.
          }
        : {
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
    return { uri, expiresAtMs: invitation.expiresAtMs };
  }

  /** Rate limit for LAN click-pairing: true while the device is under the per-minute cap. */
  private allowPairRequest(remoteId: string): boolean {
    const now = Date.now();
    const recent = (this.pairRequestTimes.get(remoteId) ?? []).filter((at) => now - at < PAIR_REQUEST_WINDOW_MS);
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
        const active = interfaces.filter((item) => item.up && item.active);
        if (active.length > 0 && !active.some((item) => selected.includes(item.id))) return false;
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
        const active = interfaces.filter((item) => item.up && item.active);
        const selected = this.settings.lanNetworks;
        const eligible = Array.isArray(selected) ? active.filter((item) => selected.includes(item.id)) : active;
        for (const iface of eligible) {
          const address = iface.addresses.find((item) => !item.includes(':')) ?? iface.addresses[0];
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
        identity: this.identity,
        capabilities: CAPABILITIES,
        keyEpoch,
        allowPairing: true,
        peerLookup: (id) => this.lanPeerKey(id),
        acceptTimeoutMs: 0,
        handshakeTimeoutMs: 3500,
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
          await nectoNative.advertiseQuic(toHex(this.identity.deviceId), port, fingerprint, this.settings.deviceName);
        } catch (error) {
          this.error = t('services:runtime.local-network-discovery-failed-check-your-wi-fi-and-try-again');
          this.emit();
        }
      }
      void this.acceptDirectConnections(server);
    } catch (error) {
      this.error = t('services:runtime.local-direct-listener-failed-check-your-network-and-try-again');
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

  private hasActiveLocalGroup(): boolean {
    return this.activeGroups().some((group) => group.kind === 'local');
  }

  private scheduleLocalPresenceProbe(delayMs = 0): void {
    if (this.localPresenceTimer !== null || this.paused || !this.hasActiveLocalGroup() || !quicBridge) return;
    const timer = setTimeout(() => {
      this.localPresenceTimer = null;
      void this.probeLocalGroupPresence();
    }, delayMs);
    // Tests run under Node: do not keep the process alive solely for presence.
    (timer as unknown as { unref?: () => void }).unref?.();
    this.localPresenceTimer = timer;
  }

  /** Restart the countdown so a fresh LAN scan/resume probes immediately. */
  private kickLocalPresenceProbe(): void {
    if (this.paused || !this.hasActiveLocalGroup() || !quicBridge) return;
    this.clearLocalPresenceTimer();
    this.scheduleLocalPresenceProbe(0);
  }

  private noteLocalConnectFailure(deviceId: string): void {
    const attempts = (this.localConnectAttempts.get(deviceId) ?? 0) + 1;
    this.localConnectAttempts.set(deviceId, attempts);
    const delay = Math.min(
      LOCAL_CONNECT_BACKOFF_BASE_MS * 2 ** Math.min(attempts - 1, 16),
      LOCAL_CONNECT_BACKOFF_MAX_MS,
    );
    this.localConnectNextTry.set(deviceId, Date.now() + delay);
  }

  private clearLocalConnectFailure(deviceId: string): void {
    this.localConnectAttempts.delete(deviceId);
    this.localConnectNextTry.delete(deviceId);
  }

  /** Sleep only until the earliest due retry, capped by the idle sweep. */
  private nextLocalPresenceDelayMs(): number {
    let nextTry = Number.POSITIVE_INFINITY;
    for (const group of this.activeGroups()) {
      if (group.kind !== 'local') continue;
      for (const peer of this.groupPeers(group)) {
        if (this.liveDirectSession(peer.deviceId, false)) continue;
        const due = this.localConnectNextTry.get(toHex(peer.deviceId)) ?? 0;
        nextTry = Math.min(nextTry, due || Date.now());
      }
    }
    if (!Number.isFinite(nextTry)) return LOCAL_PRESENCE_IDLE_MS;
    return Math.max(250, Math.min(LOCAL_PRESENCE_IDLE_MS, nextTry - Date.now()));
  }

  /**
   * Keep one authenticated LAN session to every active local-group peer.
   * Existing sessions are not pinged from JS: the transport keepalive detects
   * an unreachable peer. A missing link is dialed once, and repeated failures
   * back off per peer instead of starting a new handshake every few seconds.
   */
  private async probeLocalGroupPresence(): Promise<void> {
    if (this.paused || !this.hasActiveLocalGroup()) return;
    for (const session of [...this.directSessions]) {
      if (!session.isRunning) {
        this.directSessions.delete(session);
        this.directSessionOrigins.delete(session);
        this.refreshDirectOnlineId(toHex(session.hub.deviceId));
      }
    }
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
    await Promise.all(
      [...targets].map(async (id) => {
        if (this.paused || this.localPresenceProbing.has(id)) return;
        const due = this.localConnectNextTry.get(id) ?? 0;
        if (due > Date.now()) return;
        this.localPresenceProbing.add(id);
        try {
          await this.connectPeer(id, undefined, false);
          this.clearLocalConnectFailure(id);
        } catch {
          // The peer is offline or no longer on this LAN. The next attempt is
          // delayed exponentially, up to one minute, without creating a timer
          // per failed peer.
          this.noteLocalConnectFailure(id);
        } finally {
          this.localPresenceProbing.delete(id);
        }
      }),
    );
    if (!this.paused && this.hasActiveLocalGroup()) {
      this.scheduleLocalPresenceProbe(this.nextLocalPresenceDelayMs());
    }
  }

  private async stopDirectServer(): Promise<void> {
    this.clearLocalPresenceTimer();
    this.localPresenceProbing.clear();
    this.localConnectAttempts.clear();
    this.localConnectNextTry.clear();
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
      try {
        await nectoNative.stopAdvertiseQuic();
      } catch {
        /* best effort */
      }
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
        identity: this.identity,
        capabilities: CAPABILITIES,
        keyEpoch: 0,
        allowPairing: true,
        peerLookup: () => undefined,
        acceptTimeoutMs: 0,
        handshakeTimeoutMs: 3500,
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
          await nectoNative.advertiseQuic(toHex(this.identity.deviceId), port, fingerprint, this.settings.deviceName);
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
    // The native mDNS advertiser is shared with the paired direct listener.
    // Only clear it when this side actually owned the advertisement; callers
    // such as createLocalGroup() also run while a direct listener is active.
    if (server) {
      if (typeof nectoNative?.stopAdvertiseQuic === 'function') {
        try {
          await nectoNative.stopAdvertiseQuic();
        } catch {
          /* best effort */
        }
      }
      await server.close().catch(() => undefined);
    }
  }

  private async acceptUnpairedPairConnections(server: QuicServer): Promise<void> {
    while (this.unpairedServer === server) {
      let transport: QuicClient;
      try {
        transport = await server.accept();
      } catch {
        if (this.unpairedServer !== server) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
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
            await this.pair(
              uri,
              (sas, peer) =>
                new Promise<boolean>((resolve) => {
                  this.pendingJoinSasRequest = {
                    sas,
                    inviterName: peer?.name,
                    inviterId: peer?.deviceId ? toHex(peer.deviceId) : undefined,
                    resolve,
                  };
                  this.emit();
                }),
              { allowLocalGroup: true },
            );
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
      try {
        transport.close();
      } catch {
        /* best effort */
      }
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
        identity: this.identity,
        capabilities: CAPABILITIES,
        keyEpoch,
        serverDeviceId: hub.deviceId,
        serverPublicKey: hub.ed25519Public,
        peerLookup: (id) => {
          const peers = this.state?.peers ?? [];
          return peers.find((peer) => sameBytes(peer.deviceId, id))?.idPub;
        },
        handshakeTimeoutMs: 3500,
        dialTimeoutMs: 3500,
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
        try {
          transport.close();
        } catch {
          /* ignore */
        }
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
      try {
        listener.close();
      } catch {
        /* best effort */
      }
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
        this.error = t('services:runtime.could-not-accept-a-local-direct-connection-check-your-network-an');
        this.emit();
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (this.directServer !== server) {
        transport.close();
        return;
      }
      if (transport.result.needsPairing) {
        void this.handlePairingTransport(transport);
        continue;
      }
      void this.attachDirectTransport(transport).catch(() => {
        this.error = t('services:runtime.local-direct-session-failed-try-again-later');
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
    if (!this.identity) {
      transport.close();
      return;
    }
    let server: PairingServer | null = null;
    let candidateId = '';
    // A candidate that never completes PairConfirm cannot hold this session
    // open forever. Before PairHello, allow the same 65 seconds as before;
    // once an invitation is claimed, let the SAS prompt stay open until that
    // invitation's own deadline (which can be up to five minutes).
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const armDeadline = (delayMs: number): void => {
      if (deadline !== null) clearTimeout(deadline);
      deadline = setTimeout(
        () => {
          try {
            transport.close();
          } catch {
            /* best effort */
          }
        },
        Math.max(0, delayMs),
      );
    };
    armDeadline(65_000);
    const now = Date.now();
    this.invitations = this.invitations.filter((item) => item.eligible(now) || item.expiresAtMs > now - 60_000);
    const reject = (candidate: Uint8Array, reason: PairRejectReason): void => {
      const body = encodePairReject({
        candidateDeviceId: candidate,
        inviterDeviceId: this.identity!.deviceId,
        reason,
      });
      transport.sendControl(MessageTypes.PairReject, asMap(decodeCbor(body)));
    };
    const fail = (message = t(PAIRING_INVITE_FAILED)): void => {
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
            if (
              previous &&
              previous.server.usesInvitation(invitation) &&
              invitation.reopenForRetry(hello.deviceId, Date.now())
            ) {
              reopened = true;
            } else {
              console.warn('[necto] LAN pairing invitation not eligible');
              reject(
                hello.deviceId,
                Date.now() >= invitation.expiresAtMs
                  ? PairRejectReason.InvitationExpired
                  : PairRejectReason.InvitationUsed,
              );
              break;
            }
          }
          let next: PairingServer;
          try {
            next = new PairingServer({
              identity: this.identity,
              invitation,
              peerEd25519Public: transport.result.peerEd25519Public,
              name: this.settings.deviceName,
              platform: 3,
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
            server: next,
            sas: next.sas(),
            name: hello.name,
            close: () => {
              try {
                transport.close();
              } catch {
                /* best effort */
              }
            },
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
          this.setPairingOutcome('success', t(PAIRING_INVITE_SUCCESS));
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
            fail(canceled ? t(PAIRING_INVITE_DECLINED) : t(PAIRING_INVITE_FAILED));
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
    const targetGroup = (this.invitationGroupId && this.groupById(this.invitationGroupId)) || this.primaryGroup();
    if (!targetGroup) return;
    if (
      targetGroup.kind === 'local' &&
      this.groupPeers(targetGroup).some((peer) => !sameBytes(peer.deviceId, result.peerDeviceId))
    ) {
      throw new Error(t('services:runtime.lan-pairing-supports-at-most-two-devices'));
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
        name: peerName,
        platform: peerPlatform,
        capabilities: typeof capabilities === 'bigint' ? Number(capabilities) : capabilities,
        joinedAtMs: Date.now(),
      };
      // Queue the admit BEFORE the first await. A hub state event arriving
      // during the storage write replaces the peer list; applySessionState
      // re-adds every queued member, so this ordering is what keeps the new
      // peer (and its idPub for the direct handshake) from being dropped.
      this.pendingAdmits = [...this.pendingAdmits.filter((pending) => pending.deviceId !== deviceIdHex), item];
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
          deviceId: fromHex(item.deviceId),
          idPub: decodeBase64(item.idPub),
          xPub: decodeBase64(item.xPub),
          name: item.name,
          platform: item.platform,
          capabilities: item.capabilities,
          joinedAtMs: item.joinedAtMs,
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
    this.pendingAdmits = this.pendingAdmits.filter((item) => item.deviceId.toLowerCase() !== deviceIdHex);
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
      peers: this.state.peers.filter((peer) => !sameBytes(peer.deviceId, target)),
      revokedPeerIds: [...new Set([...(this.state.revokedPeerIds ?? []), deviceIdHex])].sort(),
    };
    this.directOnlineIds.delete(deviceIdHex);
    for (const session of [...this.directSessions]) {
      session.markPeerRevoked(target);
      session.mergePeers(this.allPeers());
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
      throw new Error(t('services:runtime.pair-first-or-wait-for-necto-to-finish-initializing'));
    }
    let session: DeviceSession | null = null;
    const directPeerId = toHex(transport.result.peerDeviceId);
    this.applyAdvertisedCapabilities(directPeerId, transport.result.capabilities);
    session = await DeviceSession.connect({
      identity: this.identity,
      hub: {
        url: '',
        deviceId: transport.result.peerDeviceId,
        ed25519Public: transport.result.peerEd25519Public,
        groupId: decodeBase64(this.binding.groupId),
      },
      keys: this.state.keys,
      groupKeySets: this.groupKeySets(),
      groupMembers: this.groupMemberSets(),
      isGroupMember: (groupId, sender) => this.isGroupMemberInGroup(groupId, sender),
      nextSeq: this.state.nextSeq,
      originSeqs: this.state.originSeqs,
      seenMessageIds: this.state.seenMessageIds,
      seenEventIds: this.state.seenEventIds,
      peers: this.allPeers(),
      revokedPeerIds: [...this.removedPeerIds],
      capabilities: CAPABILITIES,
      deviceName: this.settings.deviceName,
      platform: 3,
      transport,
      directPeer: true,
      localGroupIds: this.activeGroups()
        .filter((group) => group.kind === 'local')
        .map((group) => toHex(decodeBase64(group.id))),
      acceptedClipKinds: ACCEPTED_CLIP_KINDS,
      autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
      ...this.policyReceiverOption(),
      incomingChunkSpool: this.incomingChunkSpool,
      onIncomingFilePlanned: this.onIncomingFilePlanned,
      onFileTargetDelivered: this.onFileTargetDelivered,
      spoolCanAdmit: this.spoolCanAdmit,
      onFileTransferProgress: this.onFileProgress,
      onClip: (record) => this.handleIncomingClip(record),
      onItemState: (state, context) => this.handleRemoteItemState(state, context),
      onClipAck: (record) => this.handleRemoteClipAck(record),
      onFileReceived: (record) => this.handleIncomingFile(record),
      onFileProgress: (progress) => this.handleIncomingFileProgress(progress),
      fileState: this.fileState,
      openIncomingChunk: quicBridge?.openPreparedChunk
        ? (input) =>
            quicBridge!.openPreparedChunk!(
              input.fileKey,
              input.contentId,
              input.index,
              input.offset,
              input.ciphertext,
              input.cid,
              input.plainLen,
            )
        : undefined,
      ...(quicBridge?.openIncomingFile
        ? {
            openIncomingFile: (
              manifest: Uint8Array,
              _groupKey: Uint8Array,
              transferId: Uint8Array,
              fileKey?: Uint8Array,
              contentId?: Uint8Array,
            ) => {
              if (!fileKey || !contentId) {
                return Promise.reject(new Error('device: missing v2 file key material'));
              }
              return quicBridge!.openIncomingFile!(manifest, fileKey, contentId, transferId);
            },
            consumeIncomingFileChunk: (chunkFrame: Uint8Array) => quicBridge!.consumeIncomingFileChunk!(chunkFrame),
            closeIncomingFile: (handle: number) => quicBridge!.closeIncomingFile!(handle),
          }
        : {}),
      onNotificationReply: (record) => this.handleNotificationReply(record),
      onStateChange: (state) => this.handleDirectStateChange(state),
      onDevicesChanged: (peers, authoritative) => this.handleDirectDevicesChanged(peers, authoritative),
      onLocalGroupLeave: (groupId) => {
        void this.handleLocalGroupLeave(groupId);
      },
      onError: (error) => {
        if (session) {
          this.directSessions.delete(session);
          this.directSessionOrigins.delete(session);
        }
        this.refreshDirectOnlineId(directPeerId);
        // A session that ended unexpectedly counts as a failed reconnect
        // attempt. This prevents a peer that accepts and immediately drops a
        // connection from causing an unthrottled redial loop.
        this.noteLocalConnectFailure(directPeerId);
        this.kickLocalPresenceProbe();
        if (session) void session.stop().catch(() => undefined);
        // The hub session is unaffected, so only real direct-session errors
        // belong in the global error banner.
        if (!isPeerClosedError(error)) {
          this.error = t('services:runtime.local-direct-connection-error-try-again-later');
          this.emit();
        }
      },
      onStopped: () => {
        if (session) {
          this.directSessions.delete(session);
          this.directSessionOrigins.delete(session);
        }
        this.refreshDirectOnlineId(directPeerId);
        this.kickLocalPresenceProbe();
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
    // A local-pair send has no hub reconnect hook. Once a verified direct
    // session is live, pick up fresh LAN rows even when a previous app process
    // was killed before it could write a retry deadline (next_try_ms is still
    // 0). Do not bypass scheduled backoff or wake hub targets here.
    void this.resumeLedgerOutgoingTransfers(this.session, false, true).catch(() => undefined);
    return session;
  }

  /**
   * LAN groups have no hub DevList, so a stale peer capability row can block
   * file sends forever (older joins stored zero capabilities). The freshly
   * authenticated direct handshake is authoritative: merge its advertisement
   * back into every group before the session snapshots the peer list.
   */
  private applyAdvertisedCapabilities(deviceIdHex: string, capabilities: number | bigint): void {
    const value = Number(capabilities);
    if (!Number.isSafeInteger(value) || value < 0) return;
    let changed = false;
    for (const group of this.activeGroups()) {
      let groupChanged = false;
      const peers = group.state.peers.map((peer) => {
        if (toHex(peer.deviceId) !== deviceIdHex || Number(peer.capabilities) === value) {
          return peer;
        }
        groupChanged = true;
        return { ...peer, capabilities: value };
      });
      if (!groupChanged) continue;
      group.state = { ...group.state, peers };
      changed = true;
    }
    if (!changed) return;
    void this.persistGroups();
    this.emit();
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
        this.settings = { ...this.settings, reconnectPausedUntilMs: 0 };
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

  private async openTransport(): Promise<{ kind: TransportKind; client: MemberTransport }> {
    if (!this.identity || !this.binding) throw new Error(t('services:runtime.pair-first'));
    const hub = storedToHub(this.binding);
    const peerLookup = (id: Uint8Array) => (sameBytes(id, hub.deviceId) ? hub.ed25519Public : undefined);
    const diagnostics: string[] = [];

    if (this.binding.quicUrl && quicBridge) {
      try {
        const client = await QuicClient.connect(quicBridge, this.binding.quicUrl, {
          identity: this.identity,
          capabilities: CAPABILITIES,
          peerLookup,
          expectedServerId: hub.deviceId,
          allowUnpaired: false,
          handshakeTimeoutMs: 3500,
          dialTimeoutMs: 3500,
        });
        return { kind: 'quic', client };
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
              identity: this.identity,
              capabilities: CAPABILITIES,
              peerLookup,
              expectedServerId: hub.deviceId,
              allowUnpaired: false,
              handshakeTimeoutMs: 3500,
              dialTimeoutMs: 3500,
            });
            // The mDNS hit is only an address hint; the handshake above pinned
            // the expected server device_id. Save the working endpoint.
            this.binding.quicUrl = endpoint;
            void AsyncStorage.setItem(BINDING_KEY, JSON.stringify(this.binding)).catch(() => undefined);
            return { kind: 'quic', client };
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
        identity: this.identity,
        capabilities: CAPABILITIES,
        peerLookup,
        expectedServerId: hub.deviceId,
        allowUnpaired: false,
      });
      return { kind: 'wss', client };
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
        try {
          transport.close();
        } catch {
          /* ignore */
        }
        return;
      }
      const session = await DeviceSession.connect({
        identity: this.identity,
        hub: storedToHub(this.binding),
        keys: this.state.keys,
        groupKeySets: this.groupKeySets(),
        groupMembers: this.groupMemberSets(),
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
        autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
        ...this.policyReceiverOption(),
        incomingChunkSpool: this.incomingChunkSpool,
        onIncomingFilePlanned: this.onIncomingFilePlanned,
        onFileTargetDelivered: this.onFileTargetDelivered,
        spoolCanAdmit: this.spoolCanAdmit,
        onFileTransferProgress: this.onFileProgress,
        onClip: (record: DeviceClipRecord) => this.handleIncomingClip(record),
        onItemState: (state, context) => this.handleRemoteItemState(state, context),
        onClipAck: (record: DeviceClipAck) => this.handleRemoteClipAck(record),
        onNotificationReply: (record: DeviceNotificationReply) => this.handleNotificationReply(record),
        onFileReceived: (record: DeviceFileRecord) => this.handleIncomingFile(record),
        onFileProgress: (progress) => this.handleIncomingFileProgress(progress),
        fileState: this.fileState,
        openIncomingChunk: quicBridge?.openPreparedChunk
          ? (input) =>
              quicBridge!.openPreparedChunk!(
                input.fileKey,
                input.contentId,
                input.index,
                input.offset,
                input.ciphertext,
                input.cid,
                input.plainLen,
              )
          : undefined,
        ...(quicBridge?.openIncomingFile
          ? {
              openIncomingFile: (
                manifest: Uint8Array,
                _groupKey: Uint8Array,
                transferId: Uint8Array,
                fileKey?: Uint8Array,
                contentId?: Uint8Array,
              ) => {
                if (!fileKey || !contentId) {
                  return Promise.reject(new Error('device: missing v2 file key material'));
                }
                return quicBridge!.openIncomingFile!(manifest, fileKey, contentId, transferId);
              },
              consumeIncomingFileChunk: (chunkFrame: Uint8Array) => quicBridge!.consumeIncomingFileChunk!(chunkFrame),
              closeIncomingFile: (handle: number) => quicBridge!.closeIncomingFile!(handle),
            }
          : {}),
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
      void this.maintainTransferSpool().catch(() => undefined);
      void this.resumeLedgerOutgoingTransfers(session).catch(() => undefined);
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
        try {
          transport.close();
        } catch {
          /* ignore */
        }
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
      removedGroups = this.groups.filter((group) => this.groupHex(group) === removedKey);
    } else if (this.groups.some((group) => group.kind === 'shared')) {
      removedGroups = this.groups.filter((group) => group.kind === 'shared');
    } else {
      removedGroups = [...this.groups];
    }
    const removedGroupIds = new Set(removedGroups.map((group) => group.id));
    this.groups = this.groups.filter((group) => !removedGroupIds.has(group.id));
    this.purgeGroupReferences(new Set(removedGroups.map((group) => this.groupHex(group))));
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
      try {
        await nectoNative?.startService();
      } catch {
        /* best effort */
      }
      await this.startDirectServer();
      if (this.primaryGroup()?.kind === 'shared') void this.connect();
      this.emit();
      return;
    }
    try {
      await nectoNative?.stopService();
    } catch {
      /* best effort */
    }
    // Server revocation removes only the server access. Local history and
    // local consent preferences stay available to the local application.
    this.routeMemory = {};
    this.lanSeenIds.clear();
    this.lanAddressCache.clear();
    this.pendingAdmits = [];
    this.removedPeerIds.clear();
    this.transportKind = null;
    this.revoked = true;
    this.phase = 'unpaired';
    this.error = t(REVOKED_MESSAGE);
    await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY, ROUTE_MEMORY_KEY, PENDING_ADMITS_KEY]).catch(
      () => undefined,
    );
    await AsyncStorage.multiSet([
      [SETTINGS_KEY, JSON.stringify(this.settings)],
      [REVOKED_KEY, '1'],
    ]).catch(() => undefined);
    console.warn('[necto] device membership was revoked', errorText(cause));
    this.emit();
    this.restoreUnpairedListener();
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
      const originSeqs: Record<string, number> = { ...current.originSeqs };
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
        peers = peers.filter((peer) => !this.removedPeerIds.has(toHex(peer.deviceId)));
      }
      if (replacePeers) {
        // A hub DevList may race the queued MemberAdmit after a LAN pairing.
        // Keep the locally paired peer visible until the hub confirms it.
        for (const pending of this.pendingAdmits) {
          const id = fromHex(pending.deviceId);
          if (this.removedPeerIds.has(pending.deviceId.toLowerCase())) continue;
          if (!peers.some((peer) => sameBytes(peer.deviceId, id))) {
            peers = [
              ...peers,
              {
                deviceId: id,
                name: pending.name,
                online: true,
                platform: pending.platform,
                capabilities: pending.capabilities,
                idPub: decodeBase64(pending.idPub),
                xPub: decodeBase64(pending.xPub),
              },
            ];
          }
        }
      }
      this.state = {
        nextSeq: Math.max(current.nextSeq, incoming.nextSeq),
        keys: this.pruneKeys([...keys.values()].sort((a, b) => a.epoch - b.epoch)),
        seenMessageIds,
        seenEventIds,
        peers,
        revokedPeerIds: [
          ...new Set([...(current.revokedPeerIds ?? []), ...(incoming.revokedPeerIds ?? []), ...this.removedPeerIds]),
        ]
          .filter((id) => !readmitted.has(id))
          .sort(),
        ...(Object.keys(originSeqs).length > 0 ? { originSeqs } : {}),
        // Only the hub session's outbox is durable; LAN sessions retry in memory.
        ...(replacePeers
          ? { outbox: incoming.outbox ?? [] }
          : current.outbox !== undefined
            ? { outbox: current.outbox }
            : {}),
      };
    }
    void AsyncStorage.setItem(SYNC_KEY, serializeSyncState(this.state)).catch(() => undefined);
    this.session?.mergeSeenIds(this.state.seenMessageIds, this.state.seenEventIds);
    this.session?.bumpNextSeq(this.state.nextSeq);
    this.session?.mergeOriginSeqs(this.state.originSeqs);
    // A direct session is device-level and can carry envelopes for every
    // group this device belongs to. `this.state` is only the primary group's
    // state, so using its peer list here would strip the other groups' peers
    // from the session and then mark the session inactive immediately after
    // it connected. Use the complete active roster instead.
    const activePeers = this.allPeers();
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
      direct.mergePeers(activePeers);
      const stillActive = activePeers.some((peer) => sameBytes(peer.deviceId, direct.hub.deviceId));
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
    return keys.filter(
      (entry) => entry.epoch >= currentEpoch - 1 || entry.receivedAtMs === undefined || entry.receivedAtMs > cutoff,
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
      this.settings = { ...this.settings, reconnectPausedUntilMs: 0 };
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
      throw new Error(t('services:runtime.auto-reconnect-pause-duration-must-be-between-1-minute-and-7-day'));
    }
    if (!this.binding) throw new Error(t('services:runtime.pair-first-then-pause-auto-reconnect'));
    const untilMs = Date.now() + minutes * 60_000;
    this.settings = { ...this.settings, reconnectPausedUntilMs: untilMs };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
    if (!this.session && !this.connecting && !this.paused) this.scheduleReconnect();
    this.emit();
  }

  /** Resume automatic reconnects immediately. */
  async resumeReconnect(): Promise<void> {
    this.settings = { ...this.settings, reconnectPausedUntilMs: 0 };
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
    if (
      this.settings.lanEnabled === false ||
      (Array.isArray(this.settings.lanNetworks) && this.settings.lanNetworks.length === 0)
    ) {
      this.lanSeenIds.clear();
      return [];
    }
    const native = nectoNative;
    const discoverLanDevices = native?.discoverLanDevices;
    if (typeof discoverLanDevices !== 'function') return [];
    // A scan is an app-wide operation. The devices page, pairing fallback and
    // the pre-send route can all ask at once; everyone must await the same
    // native browse instead of fighting over the single NSD scanner.
    if (this.lanScanPromise) return this.lanScanPromise;
    const timeout = Number.isFinite(timeoutMs) ? Math.max(300, Math.min(15_000, Math.floor(timeoutMs))) : 1800;
    const run = (async (): Promise<LanDeviceInfo[]> => {
      const found = await discoverLanDevices(timeout);
      const selfId = this.identity ? toHex(this.identity.deviceId).toLowerCase() : '';
      const seen = new Set<string>();
      const out: LanDeviceInfo[] = [];
      for (const item of found ?? []) {
        const id = String(item.deviceId ?? '').toLowerCase();
        if (!/^[0-9a-f]{32}$/.test(id) || id === selfId || seen.has(id)) continue;
        if (!item.address || !item.host || !Number.isFinite(item.port)) continue;
        const name =
          typeof item.name === 'string'
            ? item.name
                .replace(/[\u0000-\u001f\u007f]/g, ' ')
                .trim()
                .slice(0, 64)
            : '';
        seen.add(id);
        this.rememberLanAddress(id, item.address);
        out.push({ ...item, deviceId: id, ...(name ? { name } : {}) });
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
    })();
    this.lanScanPromise = run;
    try {
      return await run;
    } finally {
      if (this.lanScanPromise === run) this.lanScanPromise = null;
    }
  }

  /** Persist and apply the simultaneous incoming file limit to live sessions. */
  async setMaxConcurrentIncomingFiles(limit: number): Promise<void> {
    const value = Math.max(0, Math.min(32, Math.floor(limit) || 0));
    this.settings = { ...this.settings, maxConcurrentIncomingFiles: value };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.incomingFileLimiter.setLimit(value);
    this.emit();
  }

  async setMaxConcurrentOutgoingFiles(limit: number): Promise<void> {
    const value = Math.max(0, Math.min(32, Math.floor(limit) || 0));
    this.settings = { ...this.settings, maxConcurrentOutgoingFiles: value };
    this.outgoingFileLimiter.setLimit(value);
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
  }

  async setUploadPolicy(policy: 'eager' | 'lazy'): Promise<void> {
    this.settings = { ...this.settings, uploadPolicy: policy };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
  }

  async setAutoAcceptFiles(enabled: boolean): Promise<void> {
    this.settings = { ...this.settings, autoAcceptFiles: enabled };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
  }

  async setMaxFileBytes(bytes: number): Promise<void> {
    const value = Math.max(0, Math.floor(bytes) || 0);
    this.settings = { ...this.settings, maxFileBytes: value };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
  }

  /** Persist the stale-clipboard auto-apply threshold for future and live clips. */
  async setAutoApplyMaxAgeMinutes(minutes: number): Promise<void> {
    const value = Math.max(0, Math.min(10080, Math.floor(minutes) || 0));
    this.settings = { ...this.settings, autoApplyMaxAgeMinutes: value };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setAutoApplyMaxAgeMs(value * 60_000);
    for (const direct of this.directSessions) direct.setAutoApplyMaxAgeMs(value * 60_000);
    this.emit();
  }

  /** Persist the automatic retry budget for outgoing file shares. */
  async setFileRetryCount(count: number): Promise<void> {
    const value = Math.max(0, Math.min(MAX_FILE_RETRY_COUNT, Math.floor(count) || 0));
    this.settings = { ...this.settings, fileRetryCount: value };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    // Adopt the new budget on existing non-terminal targets too, matching the
    // desktop SetFileRetryCount backfill for recent transfers.
    const ledger = this.transferLedger;
    if (ledger?.available) {
      void (async () => {
        const rows = await ledger.listTransfers(true, 500).catch(() => []);
        for (const row of rows) {
          if (row.direction !== 'out') continue;
          for (const target of await ledger.listTargets(row.transferId).catch(() => [])) {
            if (['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state)) continue;
            await ledger.setTargetRetryBudget(row.transferId, target.peerId, value).catch(() => undefined);
          }
        }
      })().catch(() => undefined);
    }
    this.emit();
  }

  /** Persist the shared local spool policy used by desktop and Android. */
  async setSpoolPolicy(maxBytes: number, ttlHours: number): Promise<void> {
    const bytes = Math.max(
      64 * 1024 * 1024,
      Math.min(8192 * 1024 * 1024, Math.round(maxBytes / (64 * 1024 * 1024)) * (64 * 1024 * 1024)),
    );
    const hours = Math.max(1, Math.min(720, Math.floor(ttlHours) || 1));
    this.settings = { ...this.settings, spoolMaxBytes: bytes, spoolTtlHours: hours };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    await this.maintainTransferSpool().catch(() => undefined);
    this.emit();
  }

  /**
   * Run the same reference-aware spool policy as desktop through the native
   * LedgerBridge/SpoolBridge. Without the native bridge this is a no-op; iOS
   * therefore has no silent half-supported persistent resume path.
   */
  async maintainTransferSpool(sweep = true): Promise<SpoolReportRow | null> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return null;
    const policy = {
      maxBytes: this.settings.spoolMaxBytes,
      ttlHours: this.settings.spoolTtlHours,
    };
    const report = sweep ? await ledger.spoolSweep(policy) : await ledger.spoolStats(policy);
    if (sweep) {
      const now = Date.now();
      const expired = await ledger.expireTargets(now - policy.ttlHours * 3_600_000, now);
      if (expired > 0) await this.settleTerminalLedgerTransfers();
    }
    this.spoolReport = report;
    this.emit();
    return report;
  }

  /** Aggregate active transfers whose targets were expired by the sliding TTL. */
  private async settleTerminalLedgerTransfers(): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    for (const row of await ledger.listTransfers(true, 500)) {
      const targets = await ledger.listTargets(row.transferId);
      if (targets.length === 0) continue;
      if (targets.some((target) => !['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state))) continue;
      // Same terminal precedence as the desktop aggregateFileTargetState:
      // failed > declined > cancelled > rejected > delivered. A declined
      // target is a rejected row whose reason names the decline, so it has to
      // win over a sibling cancellation just like it does on the desktop.
      const failed = targets.find((target) => target.state === 'failed');
      const declined = targets.find((target) => target.state === 'rejected' && /declin/i.test(target.reason ?? ''));
      const cancelled = targets.find((target) => target.state === 'cancelled');
      const rejected = targets.find((target) => target.state === 'rejected');
      let final: 'done' | 'failed' | 'rejected' | 'cancelled' = 'done';
      let finalReason: string | undefined;
      if (failed) {
        final = 'failed';
        finalReason = failed.lastError || failed.reason;
      } else if (declined) {
        final = 'rejected';
        finalReason = declined.reason || declined.lastError;
      } else if (cancelled) {
        final = 'cancelled';
        finalReason = cancelled.reason || cancelled.lastError;
      } else if (rejected) {
        final = 'rejected';
        finalReason = rejected.reason || rejected.lastError;
      }
      await ledger.saveTransfer({
        ...row,
        state: final,
        updatedAtMs: Date.now(),
        ...(final === 'done' ? { bytesDone: row.size, error: undefined } : {}),
        ...(finalReason ? { error: finalReason } : {}),
      });
      if (final === 'done' || final === 'rejected' || final === 'cancelled') {
        await AsyncStorage.removeItem(`necto.filekey.v1.${toHex(decodeBase64(row.transferId))}`).catch(() => undefined);
      }
    }
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /**
   * Commit the item/transfer/target ledger and protected file key before the
   * protocol layer emits the first FileOffer. Without the native bridge this
   * is a no-op (feature-unavailable path); with it, a ledger or key-store
   * failure propagates and the FileOffer is not sent.
   */
  /**
   * Seal a file_key under the dedicated file-key Keystore alias, with the
   * transfer id as AAD. Older builds without the dedicated methods use the
   * generic secret bridge; a memory-only ledger keeps the key in process.
   */
  private async sealAndStoreFileKey(transferHex: string, fileKey: Uint8Array, memoryFallback: boolean): Promise<void> {
    const plain = encodeBase64(fileKey);
    let sealed: string | null | undefined;
    if (nectoNative?.sealFileKey) sealed = await nectoNative.sealFileKey(plain, transferHex);
    else if (nectoNative?.sealSecret) sealed = await nectoNative.sealSecret(plain);
    if (sealed) {
      await AsyncStorage.setItem(`necto.filekey.v1.${transferHex}`, sealed);
      return;
    }
    if (memoryFallback) {
      // Process-local fallback (iOS/tests): keep the key outside the ledger
      // row so plaintext metadata never contains file_key.
      this.memoryFileKeys.set(transferHex, fileKey.slice());
      return;
    }
    throw new Error('device: protected file key store is unavailable');
  }

  private async loadStoredFileKey(transferHex: string): Promise<Uint8Array | null> {
    const sealed = await AsyncStorage.getItem(`necto.filekey.v1.${transferHex}`);
    if (sealed) {
      let plain: string | null = null;
      try {
        if (nectoNative?.unsealFileKey) plain = await nectoNative.unsealFileKey(sealed, transferHex);
        else if (nectoNative?.unsealSecret) plain = await nectoNative.unsealSecret(sealed);
      } catch {
        plain = null;
      }
      return plain ? decodeBase64(plain) : null;
    }
    const memoryKey = this.memoryFileKeys.get(transferHex);
    return memoryKey ? memoryKey.slice() : null;
  }

  private async persistFilePlan(plan: FilePlannedEvent): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const now = Date.now();
    const transferId = encodeBase64(plan.transferId);
    if (plan.offer.fileKey) {
      await this.sealAndStoreFileKey(
        toHex(plan.transferId),
        plan.offer.fileKey,
        ledger instanceof MemoryTransferLedger,
      );
    }
    const sanitizedOffer = { ...plan.offer, fileKey: undefined };
    const offerBody = encodeFileOffer(sanitizedOffer);
    await ledger.saveTransfer({
      transferId,
      direction: 'out',
      state: 'offer',
      name: plan.offer.name,
      size: plan.offer.size,
      ...(plan.offer.mime ? { mime: plan.offer.mime } : {}),
      manifestDigest: encodeBase64(plan.offer.manifestDigest),
      ...(plan.offer.manifest ? { manifest: encodeBase64(plan.offer.manifest) } : {}),
      offer: encodeBase64(offerBody),
      createdAtMs: now,
      updatedAtMs: now,
      bytesDone: 0,
      acceptedAtMs: 0,
      uploadPolicy: plan.uploadPolicy,
      groupId: encodeBase64(plan.groupId),
      ...(this.identity ? { originDevice: encodeBase64(this.identity.deviceId) } : {}),
      ...(plan.offer.originId ? { originId: encodeBase64(plan.offer.originId) } : {}),
    });
    // Only recipients the plan actually targets get rows, matching the desktop
    // Plan rule ("one target per allowed recipient"). A peer whose file
    // permission is disabled never enters the FileOffer plan, so it must not
    // be seeded into the ledger as a synthetic rejected target either.
    const targetPeers = plan.targets.map(encodeBase64);
    await ledger.addTargets(transferId, targetPeers, now);
    const targets = await ledger.listTargets(transferId);
    const policy = { ...defaultTargetPolicy(), retryBudget: this.settings.fileRetryCount };
    for (const target of targets) {
      const reduced = applyTargetEvent(
        {
          ...target,
          retryBudget: this.settings.fileRetryCount,
        },
        {
          type: 'offer_queued',
          route: plan.route,
          nowMs: now,
        },
        policy,
      );
      await ledger.setTargetRoute({
        ...target,
        route: reduced.target.route,
        routeEpoch: reduced.target.routeEpoch,
        nextTryMs: reduced.target.nextTryMs,
        lastError: reduced.target.lastError ?? '',
        updatedAtMs: now,
      });
      await ledger.setTargetState(transferId, target.peerId, reduced.target.state, '', now);
    }
    if (plan.offer.originId) {
      const originId = toHex(plan.offer.originId);
      for (const peer of plan.targets) {
        const key = `${originId}:${toHex(peer)}`;
        const transfers = this.pendingLedgerTargets.get(key) ?? new Set<string>();
        transfers.add(transferId);
        this.pendingLedgerTargets.set(key, transfers);
      }
    }
    await ledger.addChunkRefs(
      plan.chunks.map((ref) => ({
        transferId,
        chunkId: encodeBase64(ref.chunkId),
        sizeBytes: ref.len + 16,
        createdAtMs: now,
        lastProgressAtMs: now,
      })),
    );
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /**
   * Mark a successful one-target file plan delivered. Multi-target group
   * sessions resolve on the first FileDone, so the runtime intentionally
   * leaves the remaining target rows for per-peer progress / coordinator
   * reconciliation instead of over-reporting delivery.
   */
  private async finalizeFilePlan(outcome: FileFinishedEvent): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const transferId = encodeBase64(outcome.transferId);
    const targets = await ledger.listTargets(transferId);
    if (targets.length !== 1) {
      await this.refreshFileTransfers().catch(() => undefined);
      return;
    }
    const now = Date.now();
    if (!outcome.ok) {
      const reason = outcome.reason ?? '';
      let targetState: 'rejected' | 'cancelled' | 'failed' | null = null;
      let transferState: 'rejected' | 'cancelled' | 'failed' | null = null;
      if (/storage_full/i.test(reason)) {
        targetState = transferState = 'failed';
      } else if (/reject|declin/i.test(reason)) {
        targetState = transferState = 'rejected';
      } else if (/cancel/i.test(reason)) {
        targetState = transferState = 'cancelled';
      } else if (/file transfer failed/i.test(reason)) {
        targetState = transferState = 'failed';
      }
      if (!targetState || !transferState) {
        await this.refreshFileTransfers().catch(() => undefined);
        return;
      }
      await ledger.setTargetState(transferId, targets[0].peerId, targetState, reason.replace(/^device:\s*/, ''), now);
      const failedRow = await ledger.getTransfer(transferId);
      if (failedRow) {
        await ledger.saveTransfer({
          ...failedRow,
          state: transferState,
          updatedAtMs: now,
          error: reason.replace(/^device:\s*/, ''),
        });
      }
      await this.refreshFileTransfers().catch(() => undefined);
      return;
    }
    await ledger.setTargetState(transferId, targets[0].peerId, 'delivered', '', now);
    const row = await ledger.getTransfer(transferId);
    if (!row) {
      await this.refreshFileTransfers().catch(() => undefined);
      return;
    }
    await ledger.saveTransfer({
      ...row,
      state: 'done',
      bytesDone: row.size,
      updatedAtMs: now,
      acceptedAtMs: row.acceptedAtMs || now,
      error: undefined,
    });
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /** Persist an accepted incoming transfer before its FileAccept (with Have). */
  private async persistIncomingFilePlan(event: IncomingFilePlannedEvent): Promise<void> {
    const transferId = encodeBase64(event.transferId);
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    if (await ledger.getTransfer(transferId)) return;
    const now = Date.now();
    if (event.offer.fileKey) {
      await this.sealAndStoreFileKey(
        toHex(event.transferId),
        event.offer.fileKey,
        ledger instanceof MemoryTransferLedger,
      );
    }
    const storedOffer = encodeFileOffer({ ...event.offer, fileKey: undefined });
    await ledger.saveTransfer({
      transferId,
      direction: 'in',
      state: 'offer',
      name: event.offer.name,
      size: event.offer.size,
      ...(event.offer.mime ? { mime: event.offer.mime } : {}),
      manifestDigest: encodeBase64(event.offer.manifestDigest),
      manifest: encodeBase64(event.offer.manifest ?? encodeManifest(event.manifest)),
      offer: encodeBase64(storedOffer),
      sender: encodeBase64(event.sender),
      createdAtMs: now,
      updatedAtMs: now,
      bytesDone: 0,
      acceptedAtMs: 0,
      groupId: encodeBase64(event.groupId),
      originDevice: encodeBase64(event.sender),
      ...(event.offer.originId ? { originId: encodeBase64(event.offer.originId) } : {}),
    });
    await this.refreshFileTransfers().catch(() => undefined);
  }

  private async finalizeIncomingFilePlan(record: DeviceFileRecord): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const transferId = encodeBase64(record.transferId);
    const row = await ledger.getTransfer(transferId);
    if (!row || row.direction !== 'in') return;
    const now = Date.now();
    await ledger.saveTransfer({
      ...row,
      state: 'done',
      bytesDone: row.size,
      updatedAtMs: now,
      acceptedAtMs: row.acceptedAtMs || now,
      error: undefined,
    });
    await AsyncStorage.removeItem(`necto.filekey.v1.${toHex(record.transferId)}`).catch(() => undefined);
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /**
   * After a hub connection is online, continue non-terminal outgoing group
   * copies from the durable ledger. The same transfer_id/FileOffer/fileKey is
   * reused and the sealed chunk spool supplies only the missing ChunkFrames.
   */
  private async resumeLedgerOutgoingTransfers(
    session: DeviceSession | null,
    dueOnly = false,
    freshLANOnly = false,
  ): Promise<void> {
    if (this.resumeLedgerInFlight) return;
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    this.resumeLedgerInFlight = true;
    try {
      const rows = await ledger.listTransfers(true, 100);
      for (const row of rows) {
        if (row.direction !== 'out' || (row.state !== 'offer' && row.state !== 'active') || !row.manifest || !row.offer)
          continue;
        // The live attempt owns its pending entry until it settles. A direct
        // reconnect or timer tick must not start a second offer for the same
        // transfer while that attempt is still in flight.
        if (this.fileState.pendingFiles.has(toHex(decodeBase64(row.transferId)))) continue;
        const allTargets = await ledger.listTargets(row.transferId);
        if (row.originId) {
          const originHex = toHex(decodeBase64(row.originId));
          for (const target of allTargets) {
            if (target.bytesDone > 0) {
              this.updateShareTargetHistoryBytes(originHex, toHex(decodeBase64(target.peerId)), target.bytesDone);
            }
          }
        }
        const now = Date.now();
        const pendingTargets = allTargets.filter((target) => {
          if (['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state)) return false;
          if (freshLANOnly && (target.nextTryMs !== 0 || target.route === 'hub')) return false;
          if (dueOnly) return target.nextTryMs > 0 && target.nextTryMs <= now;
          return target.nextTryMs === 0 || target.nextTryMs <= now;
        });
        const hubTargets = pendingTargets.filter((target) => target.route === 'hub');
        // An empty route is a fresh attempt (initial plan or manual retry):
        // try the direct path first and let the shared reducer fall back to
        // hub on a recoverable failure.
        const lanTargets = pendingTargets.filter((target) => target.route === 'lan' || target.route === '');
        if (hubTargets.length === 0 && lanTargets.length === 0) continue;
        const transferBytes = decodeBase64(row.transferId);
        const fileKey = await this.loadStoredFileKey(toHex(transferBytes));
        if (!fileKey || fileKey.length !== 32) continue;
        let storedOffer;
        try {
          storedOffer = decodeFileOffer(decodeBase64(row.offer));
        } catch {
          continue;
        }
        const offer = { ...storedOffer, fileKey, transferId: transferBytes };
        const manifestBytes = decodeBase64(row.manifest);
        const groupId = row.groupId ? decodeBase64(row.groupId) : undefined;
        const loadChunk = async (chunkId: Uint8Array): Promise<Uint8Array | null> =>
          await ledger.spoolGet(encodeBase64(chunkId));
        let terminalFailure = false;
        const markTerminal = async (error: unknown): Promise<void> => {
          if (error instanceof DeviceSessionError && error.terminal) {
            const reason = /epoch is stale/i.test(error.message)
              ? 'epoch_rotated'
              : /source_missing/i.test(error.message)
                ? 'source_missing'
                : '';
            if (reason) {
              terminalFailure = true;
              const nowMs = Date.now();
              for (const target of allTargets) {
                if (!['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state)) {
                  await ledger.setTargetState(row.transferId, target.peerId, 'failed', reason, nowMs);
                }
              }
              const current = await ledger.getTransfer(row.transferId);
              if (current) {
                await ledger.saveTransfer({
                  ...current,
                  state: 'failed',
                  error: reason,
                  updatedAtMs: nowMs,
                });
              }
            }
          }
        };
        const recordRetry = async (targets: typeof pendingTargets, error: unknown): Promise<void> => {
          if (error instanceof DeviceSessionError && error.terminal) return;
          let exhausted = false;
          for (const target of targets) {
            try {
              const result = await this.recordLedgerTargetFailure(row, target, error);
              if (result.exhausted) exhausted = true;
            } catch {
              /* leave due/backoff unchanged on ledger errors */
            }
          }
          if (exhausted) await this.settleTerminalLedgerTransfers();
        };
        if (hubTargets.length > 0 && session) {
          try {
            await session.resumeFileOffer(offer, manifestBytes, {
              ...(groupId ? { groupId } : {}),
              recipients: hubTargets.map((target) => decodeBase64(target.peerId)),
              timeoutMs: 30_000,
              loadChunk,
            });
          } catch (error) {
            await markTerminal(error);
            if (!terminalFailure) await recordRetry(hubTargets, error);
          }
        }
        // Transient errors stay non-terminal for the next reconnect/TTL.
        if (terminalFailure || lanTargets.length === 0) continue;
        // A persisted route=lan must resume over verified LAN only. Relay is
        // deliberately excluded because it is not the LAN route in the
        // cross-platform transfer contract.
        const allowRelay = false;
        for (const target of lanTargets) {
          const peerBytes = decodeBase64(target.peerId);
          const peer = this.snapshotDevices().find((device) => toHex(device.deviceId) === toHex(peerBytes));
          if (!peer) continue;
          try {
            const { session: directSession } = await this.connectPeer(toHex(peer.deviceId), undefined, allowRelay);
            await directSession.resumeFileOffer(offer, manifestBytes, {
              ...(groupId ? { groupId } : {}),
              recipients: [peerBytes],
              timeoutMs: 30_000,
              loadChunk,
            });
          } catch (error) {
            await markTerminal(error);
            if (terminalFailure) break;
            await recordRetry([target], error);
          }
        }
      }
      await this.refreshFileTransfers().catch(() => undefined);
    } finally {
      this.resumeLedgerInFlight = false;
    }
  }

  /** Persist one authenticated per-peer FileDone and settle the copy when all targets are terminal. */
  private async recordFileTargetDelivered(event: FileTargetDeliveredEvent): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const transferId = encodeBase64(event.transferId);
    const peerId = encodeBase64(event.peerId);
    const now = Date.now();
    await ledger.setTargetState(transferId, peerId, event.ok ? 'delivered' : 'failed', event.reason ?? '', now);
    const row = await ledger.getTransfer(transferId);
    if (event.ok && row?.originId) {
      this.setSharedFilePeerDelivery(toHex(decodeBase64(row.originId)), toHex(event.peerId), 'delivered');
    }
    const targets = await ledger.listTargets(transferId);
    if (targets.some((target) => !['delivered', 'rejected', 'failed', 'cancelled'].includes(target.state))) {
      await this.refreshFileTransfers().catch(() => undefined);
      return;
    }
    if (!row) {
      await this.refreshFileTransfers().catch(() => undefined);
      return;
    }
    let final: 'done' | 'failed' | 'rejected' | 'cancelled' = 'done';
    if (targets.some((target) => target.state === 'failed')) final = 'failed';
    else if (targets.some((target) => target.state === 'rejected')) final = 'rejected';
    else if (targets.some((target) => target.state === 'cancelled')) final = 'cancelled';
    await ledger.saveTransfer({
      ...row,
      state: final,
      updatedAtMs: now,
      ...(final === 'done' ? { bytesDone: row.size, error: undefined } : {}),
    });
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /**
   * Persist reconnect catch-up and apply it to every live authenticated
   * session. Turning it off affects only not-yet-delivered backlog.
   */
  async setCatchUpEnabled(enabled: boolean): Promise<void> {
    this.settings = { ...this.settings, catchUpEnabled: enabled };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setCatchUpEnabled(enabled);
    for (const direct of this.directSessions) direct.setCatchUpEnabled(enabled);
    this.emit();
  }

  /** Rename this device. Only the display name changes; identity/group keys stay. */
  async setDeviceName(raw: string): Promise<void> {
    const name = raw.trim();
    if (!name) {
      throw new Error(t('services:runtime.the-device-name-cant-be-empty'));
    }
    if ([...name].length > 120) {
      throw new Error(t('services:runtime.the-device-name-cant-exceed-120-characters'));
    }
    if (
      [...name].some((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return code < 0x20 || code === 0x7f;
      })
    ) {
      throw new Error(t('services:runtime.the-device-name-cant-contain-control-characters'));
    }
    if (name === this.settings.deviceName) return;
    this.settings = { ...this.settings, deviceName: name };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.session?.setDeviceName(name);
    for (const direct of this.directSessions) direct.setDeviceName(name);
    this.emit();
  }

  /**
   * Persist the clipboard retention policy and prune immediately. File
   * transfer rows and pinned items are not governed by this limit; 0 means
   * unlimited for either dimension.
   */
  async setRetentionPolicy(days: number, items: number): Promise<void> {
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      throw new Error(t('services:runtime.retention-days-must-be-between-0-and-3650'));
    }
    if (!Number.isInteger(items) || items < 0 || items > MAX_RETENTION_ITEMS) {
      throw new Error(t('services:runtime.retention-items-must-be-between-0-and-50000'));
    }
    this.settings = { ...this.settings, retentionDays: days, retentionItems: items };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    const retained = pruneHistoryEntries(this.history, days, items);
    if (retained.length !== this.history.length) {
      this.history = retained;
      await this.persistHistory();
    }
    this.emit();
  }

  /** Persist and immediately apply the manual LAN mode switch. */
  async setLanEnabled(enabled: boolean): Promise<void> {
    this.settings = { ...this.settings, lanEnabled: enabled };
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
    const next = networkIds === null ? null : [...new Set(networkIds.map((id) => id.trim()).filter(Boolean))];
    this.settings = { ...this.settings, lanNetworks: next };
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
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(t('services:runtime.invalid-device-id'));
    if (this.identity && id === toHex(this.identity.deviceId)) {
      throw new Error(t('services:runtime.cannot-remove-this-device'));
    }
    const hasShared = this.groups.some(
      (group) => group.kind === 'shared' && this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id),
    );
    const hasLocal = this.groups.some(
      (group) => group.kind === 'local' && this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id),
    );
    if (!hasShared && !hasLocal)
      throw new Error(t('services:runtime.that-device-is-not-in-the-current-device-network'));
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
    const shared = this.groups.find((group) => group.kind === 'shared');
    if (!shared) throw new Error(t('services:runtime.youre-not-in-a-server-device-network-right-now'));
    if (!this.session || this.phase !== 'online') {
      throw new Error(t('services:runtime.connect-to-the-server-to-leave-the-server-device-network-check-y'));
    }
    const epoch = await this.session.leaveSharedGroup();
    const removedKey = this.groupHex(shared);
    const peerIds = this.groupPeers(shared).map((peer) => toHex(peer.deviceId));
    this.groups = this.groups.filter((group) => group !== shared);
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
      this.restoreUnpairedListener();
      return epoch;
    }
    // The hub session is gone; only local groups (if any) remain. Stop direct
    // sessions for peers that were only present in the left shared group.
    for (const peerId of peerIds) {
      const stillAny = this.groups.some((group) =>
        this.groupPeers(group).some((peer) => toHex(peer.deviceId) === peerId),
      );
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
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(t('services:runtime.invalid-device-id'));
    const shared = this.groups.find(
      (group) => group.kind === 'shared' && this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id),
    );
    if (!shared) throw new Error(t('services:runtime.that-device-is-not-in-the-server-device-network'));
    if (!this.session || this.phase !== 'online') {
      throw new Error(t('services:runtime.connect-to-the-server-to-remove-server-access-check-your-connect'));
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
    const localStill = this.groups.some(
      (group) => group.kind === 'local' && this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id),
    );
    // Filter the shared membership explicitly. This is what separates
    // "remove server access" from dissolving a local pair with the same peer.
    shared.state = {
      ...shared.state,
      peers: shared.state.peers.filter((peer) => toHex(peer.deviceId) !== id),
    };
    if (!localStill) {
      this.removedPeerIds.add(id);
      this.dropRemovedPeerFromView(id);
      if (this.settings.peerPermissions[id]) {
        const next = { ...this.settings.peerPermissions };
        delete next[id];
        this.settings = { ...this.settings, peerPermissions: next };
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
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(t('services:runtime.invalid-device-id'));
    const target = fromHex(id);
    const localGroups = this.activeGroups().filter(
      (group) => group.kind === 'local' && this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id),
    );
    if (localGroups.length === 0) throw new Error(t('services:runtime.that-device-isnt-connected-over-lan'));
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
        } catch {
          /* offline */
        }
      }
    }
    if (noticeSent) {
      // The teardown below closes the QUIC connection with an error, which
      // can discard the buffered notice before it reaches the peer. Let the
      // native writer flush it first; the local removal itself is unaffected.
      await new Promise((resolve) => setTimeout(resolve, LEAVE_NOTICE_FLUSH_MS));
    }
    const removedKeys = new Set(localGroups.map((group) => this.groupHex(group)));
    for (const group of localGroups) {
      this.groups = this.groups.filter((candidate) => candidate.id !== group.id);
    }
    this.purgeGroupReferences(removedKeys);
    const stillAny = this.groups.some((group) => this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id));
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
      // The paired LAN listener carries the old group state and was bound to
      // the session we just dissolved. Stop it before returning to the
      // discoverable, needs-pairing listener used for a fresh LAN pairing.
      await this.stopDirectServer();
      this.primaryGroupId = null;
      this.phase = 'unpaired';
      this.transportKind = null;
      this.revoked = false;
      await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY]).catch(() => undefined);
      this.emit();
      this.restoreUnpairedListener();
      return localGroups.length;
    }
    this.emit();
    return localGroups.length;
  }

  /** Remove every local reference to a dissolved group without touching others. */
  private purgeGroupReferences(removedKeys: ReadonlySet<string>): void {
    if (removedKeys.size === 0) return;
    for (const state of Object.values(this.itemStates)) {
      state.groups = state.groups.filter((id) => !removedKeys.has(canonicalGroupKey(id)));
      state.pending = (state.pending ?? []).filter((pending) => !removedKeys.has(canonicalGroupKey(pending.groupId)));
    }
    this.pendingLocalText = this.pendingLocalText.filter((entry) => !removedKeys.has(canonicalGroupKey(entry.groupId)));
    let historyChanged = false;
    this.history = this.history.map((entry) => {
      if (!entry.groupIds) return entry;
      const groupIds = entry.groupIds.filter((id) => !removedKeys.has(canonicalGroupKey(id)));
      if (groupIds.length === entry.groupIds.length) return entry;
      historyChanged = true;
      return { ...entry, groupIds: groupIds.length > 0 ? groupIds : undefined };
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
      if (!this.groupPeers(group).some((peer) => toHex(peer.deviceId) === id)) continue;
      void this.handleLocalGroupLeave(fromHex(this.groupHex(group)));
    }
  }

  /** A peer sent an authenticated, encrypted A.11 dissolution notice. */
  private async handleLocalGroupLeave(groupId: Uint8Array): Promise<void> {
    const key = toHex(groupId);
    const group = this.groupByAnyId(key);
    if (!group || group.kind !== 'local' || group.pending) return;
    const peerIds = this.groupPeers(group).map((peer) => toHex(peer.deviceId));
    const removedKey = this.groupHex(group);
    this.groups = this.groups.filter((candidate) => candidate.id !== group.id);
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
      this.restoreUnpairedListener();
      return;
    }
    this.selectPrimaryGroup();
    await this.persistGroups();
    for (const peerId of peerIds) {
      const stillAny = this.groups.some((candidate) =>
        this.groupPeers(candidate).some((peer) => toHex(peer.deviceId) === peerId),
      );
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
      sendMask: 0,
      recvMask: 0,
      remoteSendMask: ContentMaskAll,
      remoteRecvMask: ContentMaskAll,
      sendEnabled: true,
      recvEnabled: true,
      revision: 0,
      remoteRevision: 0,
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
    const peerPermissions = { ...this.settings.peerPermissions };
    const ids = new Set<string>([
      ...Object.keys(peerPermissions),
      ...(this.state?.peers ?? []).map((peer) => toHex(peer.deviceId)),
    ]);
    if (this.identity) ids.delete(toHex(this.identity.deviceId));
    for (const id of ids) {
      const base = peerPermissions[id] ?? {
        sendMask: 0,
        recvMask: 0,
        remoteSendMask: ContentMaskAll,
        remoteRecvMask: ContentMaskAll,
        sendEnabled: true,
        recvEnabled: true,
        revision: 0,
        remoteRevision: 0,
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
    this.settings = { ...this.settings, syncPermissions: next, peerPermissions };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    this.cancelDisallowedPendingOutbox();
    await this.announcePeerPolicies();
  }

  /**
   * Toggle a direction for one specific device. This is an all-or-nothing
   * switch: enabling selects every category, disabling clears them all. The
   * switch state is derived from whether the direction mask is non-empty.
   */
  async setPeerSyncControl(
    deviceIdHex: string,
    patch: { sendEnabled?: boolean; recvEnabled?: boolean },
  ): Promise<void> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(t('services:runtime.invalid-device-id'));
    const current = this.permissionState(id);
    // The switch state is derived from the category mask, not stored
    // independently: any selected category means the direction is on.
    const sendOn = current.sendMask !== 0;
    const recvOn = current.recvMask !== 0;
    const sendEnabled = patch.sendEnabled ?? sendOn;
    const recvEnabled = patch.recvEnabled ?? recvOn;
    if (sendEnabled === sendOn && recvEnabled === recvOn) return;
    const next: PeerPermissionState = {
      ...current,
      sendEnabled,
      recvEnabled,
      ...(sendEnabled !== sendOn
        ? {
            sendMask: sendEnabled ? ContentMaskAll : 0,
            customSendMask: sendEnabled ? ContentMaskAll : 0,
          }
        : {}),
      ...(recvEnabled !== recvOn
        ? {
            recvMask: recvEnabled ? ContentMaskAll : 0,
            customRecvMask: recvEnabled ? ContentMaskAll : 0,
          }
        : {}),
      revision: current.revision + 1,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: { ...this.settings.peerPermissions, [id]: next },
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
      return recipients.every((id) => this.peerAllowsSend(id, entry.contentType!));
    };
    const sessions: DeviceSession[] = [];
    if (this.session) sessions.push(this.session);
    for (const direct of this.directSessions) sessions.push(direct);
    for (const session of sessions) {
      for (const entry of session.cancelOutboxEntries(allowed)) {
        if (!entry.eventId) continue;
        this.setDeliveryState(entry.eventId, 'rejected', `send_disabled:${contentTypeName(entry.contentType ?? 0)}`);
      }
    }
  }

  /**
   * Toggle one content class for one peer in one direction. This is the
   * per-device matrix equivalent of the desktop panel and is independent of
   * the other direction. Any enabled category also keeps the direction
   * master switch on; clearing the last category turns it off.
   */
  async setPeerContentPermission(
    deviceIdHex: string,
    direction: 'send' | 'recv',
    contentType: number,
    allowed: boolean,
  ): Promise<void> {
    const id = deviceIdHex.toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(t('services:runtime.invalid-device-id'));
    if (!Number.isInteger(contentType) || contentType < 0 || contentType >= 7) {
      throw new Error(t('services:runtime.unknown-content-type'));
    }
    const current = this.permissionState(id);
    const bit = 1 << contentType;
    const currentMask = direction === 'send' ? current.sendMask : current.recvMask;
    const nextMask = allowed ? currentMask | bit : currentMask & ~bit;
    if (nextMask === currentMask) return;
    const nextEnabled = nextMask !== 0;
    const next: PeerPermissionState = {
      ...current,
      sendEnabled: direction === 'send' ? nextEnabled : current.sendMask !== 0,
      recvEnabled: direction === 'recv' ? nextEnabled : current.recvMask !== 0,
      ...(direction === 'send'
        ? { customSendMask: nextMask, sendMask: nextMask }
        : { customRecvMask: nextMask, recvMask: nextMask }),
      revision: current.revision + 1,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: { ...this.settings.peerPermissions, [id]: next },
    };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    if (direction === 'send') this.cancelDisallowedPendingOutbox();
    await this.announcePeerPolicies();
  }

  private policySnapshot(id: string): PeerPolicySnapshot {
    const state = this.permissionState(id);
    return {
      version: 1,
      revision: state.revision,
      sendMask: state.sendMask,
      recvMask: state.recvMask,
    };
  }

  private peerAllowsSend(id: string, contentType: number): boolean {
    const state = this.permissionState(id);
    return ((state.sendMask >>> contentType) & 1) === 1 && ((state.remoteRecvMask >>> contentType) & 1) === 1;
  }

  /**
   * Explain a failed preflight without lumping "this device turned sending
   * off" together with "the other device's last report disallows receiving".
   * Both are valid reasons for no eligible peer, but they are fixed in
   * different places and the user-reported toast used to name neither the
   * content category nor the side that blocked it.
   */
  private noAllowedSendError(contentType: number, peers: DevicePeerRecord[]): Error {
    const label = t(contentTypeLabelKey(contentType));
    const bit = 1 << contentType;
    let locallyBlocked = 0;
    let remoteBlocked = 0;
    for (const peer of peers) {
      const state = this.permissionState(toHex(peer.deviceId));
      if ((state.sendMask & bit) === 0) locallyBlocked += 1;
      if ((state.remoteRecvMask & bit) === 0) remoteBlocked += 1;
    }
    const localOff = locallyBlocked === peers.length;
    const remoteOff = remoteBlocked === peers.length;
    if (localOff && !remoteOff) {
      return new Error(t('services:runtime.this-device-has-not-allowed-sending-this-content-type', { 0: label }));
    }
    if (remoteOff && !localOff) {
      return new Error(t('services:runtime.no-paired-device-allows-receiving-this-content-type', { 0: label }));
    }
    return new Error(
      t('services:runtime.no-paired-device-allows-both-sending-and-receiving-this-content-type', { 0: label }),
    );
  }

  private peerAllowsReceive(id: string, contentType: number): boolean {
    return ((this.permissionState(id).recvMask >>> contentType) & 1) === 1;
  }

  private handleRemotePeerPolicy(sender: Uint8Array, snapshot: PeerPolicySnapshot): void {
    const id = toHex(sender).toLowerCase();
    const current = this.permissionState(id);
    const sameMasks = snapshot.sendMask === current.remoteSendMask && snapshot.recvMask === current.remoteRecvMask;
    if (snapshot.revision < current.remoteRevision || (snapshot.revision === current.remoteRevision && sameMasks))
      return;
    const next: PeerPermissionState = {
      ...current,
      remoteSendMask: snapshot.sendMask,
      remoteRecvMask: snapshot.recvMask,
      remoteRevision: snapshot.revision,
    };
    this.settings = {
      ...this.settings,
      peerPermissions: { ...this.settings.peerPermissions, [id]: next },
    };
    void AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.emit();
    this.cancelDisallowedPendingOutbox();
  }

  private announcePeerPolicyTo(session: DeviceSession, recipient: Uint8Array): void {
    try {
      session.sendPeerPolicy(recipient, this.policySnapshot(toHex(recipient)));
    } catch (error) {
      console.warn('[necto] send peer policy failed', error);
    }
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
      onPeerPolicy: (sender: Uint8Array, snapshot: PeerPolicySnapshot) => this.handleRemotePeerPolicy(sender, snapshot),
      receiveAllowed: (senderHex: string, contentType: number) => this.peerAllowsReceive(senderHex, contentType),
      fileTransferDeclined: (transferId: Uint8Array) => this.declinedFileTransferIds.has(toHex(transferId)),
      catchUpEnabled: this.settings.catchUpEnabled,
      incomingFileLimiter: this.incomingFileLimiter,
      maxIncomingFileBytes: this.settings.maxFileBytes,
      defaultUploadPolicy: this.settings.uploadPolicy,
      autoAcceptFiles: this.settings.autoAcceptFiles,
    };
  }

  /**
   * Pause clipboard and network sync. With `minutes`, the pause expires
   * automatically; without it the user must resume manually.
   */
  async pause(minutes?: number): Promise<void> {
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60)) {
      throw new Error(t('services:runtime.pause-duration-must-be-between-1-minute-and-7-days'));
    }
    if (this.paused) return;
    const pausedUntilMs = minutes === undefined ? 0 : Date.now() + minutes * 60_000;
    this.paused = true;
    this.connectGeneration += 1;
    this.connecting = false;
    this.settings = { ...this.settings, paused: true, pausedUntilMs };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
    this.clearLocalPresenceTimer();
    await this.stopSession();
    await this.stopDirectServer();
    this.phase = 'paused';
    this.error = null;
    this.schedulePauseResume();
    this.emit();
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    this.clearPauseTimer();
    this.paused = false;
    this.settings = { ...this.settings, paused: false, pausedUntilMs: 0, reconnectPausedUntilMs: 0 };
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    if (!this.binding) {
      this.phase = 'unpaired';
      this.emit();
      this.restoreUnpairedListener();
      return;
    }
    try {
      await nectoNative?.startService();
    } catch {
      /* best effort */
    }
    void this.startDirectServer();
    void this.startRelayListener();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    void this.connect();
  }

  private clearPauseTimer(): void {
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
  }

  private schedulePauseResume(): void {
    this.clearPauseTimer();
    if (!this.paused || this.settings.pausedUntilMs <= 0) return;
    const delay = Math.max(1, this.settings.pausedUntilMs - Date.now());
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      void this.expireTimedPause();
    }, delay);
    // Node's timers keep the process alive while tests wait for another task.
    (this.pauseTimer as unknown as { unref?: () => void }).unref?.();
  }

  private async expireTimedPause(): Promise<void> {
    if (!this.paused || this.settings.pausedUntilMs <= 0) return;
    if (this.settings.pausedUntilMs > Date.now()) {
      this.schedulePauseResume();
      return;
    }
    await this.resume();
  }

  private itemStateKey(originDevice: string, originId: string): string {
    return `${originDevice}:${originId}`;
  }

  private historyItemStateKey(entry: HistoryEntry): string | null {
    const originId = (entry.originId ?? entry.id).toLowerCase();
    const originDevice = (
      entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')
    ).toLowerCase();
    if (!originDevice || !originId) return null;
    return this.itemStateKey(originDevice, originId);
  }

  private historyItemState(entry: HistoryEntry): MobileItemState | undefined {
    const key = this.historyItemStateKey(entry);
    return key ? this.itemStates[key] : undefined;
  }

  /** A deleted tombstone or a local clear keeps a row out of the content list. */
  private isHistoryEntryHidden(entry: HistoryEntry): boolean {
    const state = this.historyItemState(entry);
    return state?.deleted === true || state?.locallyHidden === true;
  }

  private isFileTransferHidden(item: ProjectedFileTransfer): boolean {
    const originId = (item.originId ?? item.transferId).toLowerCase();
    const originDevice = (
      item.originDevice ?? (item.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')
    ).toLowerCase();
    if (!originDevice || !originId) return false;
    const state = this.itemStates[this.itemStateKey(originDevice, originId)];
    return state?.deleted === true || state?.locallyHidden === true;
  }

  private ensureHistoryItemState(entry: HistoryEntry): MobileItemState | undefined {
    const originId = (entry.originId ?? entry.id).toLowerCase();
    const originDevice = (
      entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')
    ).toLowerCase();
    if (!originDevice || !originId) return undefined;
    return this.ensureItemState(originDevice, originId, entry.contentId);
  }

  private ensureItemState(
    originDevice: string,
    originId: string,
    contentId?: string,
    groupId?: string,
  ): MobileItemState {
    const key = this.itemStateKey(originDevice, originId);
    let state = this.itemStates[key];
    if (!state) {
      state = {
        originDevice,
        originId,
        contentId,
        pinned: false,
        read: false,
        deleted: false,
        locallyHidden: false,
        pinLamport: 0,
        pinActor: '',
        pinAction: '',
        deleteLamport: 0,
        deleteActor: '',
        deleteAction: '',
        maxLamport: 0,
        actions: [],
        groups: [],
        pending: [],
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

  private compareItemStateTuple(
    lamport: number,
    actor: string,
    action: string,
    otherLamport: number,
    otherActor: string,
    otherAction: string,
  ): number {
    if (lamport !== otherLamport) return lamport > otherLamport ? 1 : -1;
    if (actor !== otherActor) return actor > otherActor ? 1 : -1;
    if (action !== otherAction) return action > otherAction ? 1 : -1;
    return 0;
  }

  private historyForItem(state: MobileItemState): HistoryEntry | undefined {
    return this.history.find((entry) => {
      const originId = entry.originId ?? entry.id;
      const originDevice =
        entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '');
      return originId === state.originId && originDevice === state.originDevice;
    });
  }

  /** Merge one action using the design's tuple/dedupe rules. */
  private applyItemStateAction(
    state: MobileItemState,
    action: {
      op: number;
      lamport: number;
      actor: string;
      actionId: string;
    },
  ): boolean {
    if (state.actions.includes(action.actionId)) return false;
    state.actions.push(action.actionId);
    if (state.actions.length > 5000) state.actions.splice(0, state.actions.length - 5000);
    state.maxLamport = Math.max(state.maxLamport, action.lamport);
    let changed = false;
    if (action.op === 3) {
      if (
        this.compareItemStateTuple(
          action.lamport,
          action.actor,
          action.actionId,
          state.deleteLamport,
          state.deleteActor,
          state.deleteAction,
        ) >= 0
      ) {
        state.deleted = true;
        state.deleteLamport = action.lamport;
        state.deleteActor = action.actor;
        state.deleteAction = action.actionId;
        changed = true;
      }
    } else if (action.op === 0 || action.op === 1) {
      if (
        !state.deleted &&
        this.compareItemStateTuple(
          action.lamport,
          action.actor,
          action.actionId,
          state.pinLamport,
          state.pinActor,
          state.pinAction,
        ) > 0
      ) {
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
      this.history = this.history.filter((candidate) => candidate !== entry);
    } else if (entry) {
      this.history = this.history.map((candidate) =>
        candidate !== entry
          ? candidate
          : {
              ...candidate,
              pinned: state.pinned,
              lamport: state.maxLamport,
              pinLamport: state.pinLamport,
              pinActor: state.pinActor,
              pinAction: state.pinAction,
              read: state.read,
            },
      );
    }
    this.persistItemStates();
    void this.persistHistory();
    this.emit();
    return true;
  }

  private applyPendingItemStates(state: MobileItemState, groupId: string): void {
    const now = Date.now();
    const pending = state.pending ?? [];
    const applicable = pending.filter((p) => p.groupId === groupId && p.expiresAtMs > now);
    state.pending = pending.filter((p) => !applicable.includes(p));
    for (const p of applicable) {
      this.applyItemStateAction(state, { op: p.op, lamport: p.lamport, actor: p.actor, actionId: p.actionId });
    }
  }

  private async handleRemoteItemState(
    state: ItemState,
    context?: { groupId: Uint8Array; sender: Uint8Array },
  ): Promise<void> {
    const originDeviceBytes =
      state.originDevice && state.originDevice.length === 16 ? state.originDevice : context?.sender;
    if (!originDeviceBytes) return;
    const originDevice = toHex(originDeviceBytes);
    const originId = toHex(state.originId);
    const actionId = toHex(state.actionId);
    const groupId = context ? toHex(context.groupId) : '';
    const itemState = this.ensureItemState(originDevice, originId);
    if (groupId && !itemState.groups.includes(groupId)) {
      if (!itemState.pending) itemState.pending = [];
      if (!itemState.pending.some((p) => p.actionId === actionId && p.groupId === groupId)) {
        itemState.pending.push({
          groupId,
          sender: context ? toHex(context.sender) : '',
          actionId,
          expiresAtMs: Date.now() + 7 * 24 * 60 * 60 * 1000,
          op: state.op,
          lamport: Number(state.lamport),
          actor: toHex(state.actor),
        });
      }
      this.persistItemStates();
      return;
    }
    this.applyItemStateAction(itemState, {
      op: state.op,
      lamport: Number(state.lamport),
      actor: toHex(state.actor),
      actionId,
    });
  }

  /** Apply the receiver's application-level result to the matching sent item. */
  private handleRemoteClipAck(record: DeviceClipAck): void {
    const id = toHex(record.eventId);
    if (
      !this.history.some(
        (entry) => entry.direction === 'out' && (entry.id === id || entry.deliveryEventPeers?.[id] !== undefined),
      )
    ) {
      // A direct send learns its event id only after session.sendClip resolves.
      // The receiver sends ClipAck before its transport EnvelopeAck, so this
      // result can get here first. Keep it for initOutgoingDelivery below.
      this.deferClipAck(record);
      return;
    }
    const sender = toHex(record.sender);
    const groupKey = record.groupId && record.groupId.length === 16 ? canonicalGroupKey(toHex(record.groupId)) : '';
    let changed = false;
    let needsDefer = false;
    const deliveryState: HistoryEntry['deliveryState'] =
      record.result === 4
        ? 'rejected'
        : record.result === 0 || record.result === 3
          ? 'delivered'
          : record.result === 1
            ? 'skipped'
            : 'failed';
    this.history = this.history.map((entry) => {
      if (entry.direction !== 'out') return entry;
      const mappedPeer = entry.deliveryEventPeers?.[id];
      const isPrimary = entry.id === id;
      if (!isPrimary && !mappedPeer) return entry;
      if (entry.deliveryPeers) {
        const peerKey = mappedPeer ?? sender;
        // Only a peer this event was actually sent to may settle the row.
        if (mappedPeer && mappedPeer !== sender) return entry;
        if (!Object.prototype.hasOwnProperty.call(entry.deliveryPeers, peerKey)) {
          // Extra-group fan-out registers its recipients only after the
          // primary-group send has appended the event. A fast receiver can
          // ack that copy before initOutgoingDelivery adds this peer/copy, so
          // keep the ack instead of dropping it; registration flushes it.
          needsDefer = true;
          return entry;
        }
        const current = entry.deliveryPeers[peerKey];
        let peerState: DeliveryPeerEntry;
        if (current.copies && Object.keys(current.copies).length > 0) {
          const copyKey =
            groupKey || (Object.keys(current.copies).length === 1 ? Object.keys(current.copies)[0] : '__unscoped__');
          const copies = {
            ...current.copies,
            [copyKey]: { state: deliveryState, reason: record.reason, updatedAtMs: Date.now() },
          };
          peerState = { ...current, ...aggregateDeliveryStates(Object.values(copies)), copies };
        } else if (groupKey) {
          // The peer may exist from a legacy/aggregate-only row before its
          // per-group copies are registered. Keep the ack in the matching
          // copy so a later initOutgoingDelivery cannot overwrite it with
          // the initial pending/sending state.
          const copies = {
            [groupKey]: { state: deliveryState, reason: record.reason, updatedAtMs: Date.now() },
          };
          peerState = { ...current, ...aggregateDeliveryStates(Object.values(copies)), copies };
        } else {
          peerState = { ...current, state: deliveryState, reason: record.reason, updatedAtMs: Date.now() };
        }
        const peers: DeliveryPeerMap = {
          ...entry.deliveryPeers,
          [peerKey]: peerState,
        };
        const aggregate = aggregateDelivery(peers);
        changed = true;
        return {
          ...entry,
          deliveryPeers: peers,
          deliveryState: aggregate.state,
          deliveryReason: aggregate.reason,
          deliveryUpdatedAtMs: Date.now(),
        };
      }
      if (!isPrimary) return entry;
      changed = true;
      if (groupKey) {
        // A local history row being sent for the first time (or a legacy
        // single-recipient row) has no deliveryPeers yet. Seed the matching
        // peer/copy from this ack so the later initOutgoingDelivery cannot
        // replace the applied result with the initial sending state.
        const peers: DeliveryPeerMap = {
          [sender]: {
            state: deliveryState,
            reason: record.reason,
            updatedAtMs: Date.now(),
            copies: { [groupKey]: { state: deliveryState, reason: record.reason, updatedAtMs: Date.now() } },
          },
        };
        const aggregate = aggregateDelivery(peers);
        return {
          ...entry,
          deliveryPeers: peers,
          deliveryState: aggregate.state,
          deliveryReason: aggregate.reason,
          deliveryUpdatedAtMs: Date.now(),
        };
      }
      return {
        ...entry,
        deliveryState,
        deliveryReason: record.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (needsDefer) this.deferClipAck(record);
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  private deferClipAck(record: DeviceClipAck): void {
    const key = deferredClipAckKey(record);
    const known = this.deferredClipAcks.some((candidate) => deferredClipAckKey(candidate) === key);
    if (known) return;
    this.deferredClipAcks.push(record);
    if (this.deferredClipAcks.length > 64) this.deferredClipAcks.shift();
    void this.persistDeferredClipAcks();
  }

  private flushDeferredClipAcks(): void {
    if (this.deferredClipAcks.length === 0) return;
    const records = this.deferredClipAcks;
    this.deferredClipAcks = [];
    for (const record of records) this.handleRemoteClipAck(record);
    void this.persistDeferredClipAcks();
  }

  private persistDeferredClipAcks(): Promise<void> {
    const write =
      this.deferredClipAcks.length === 0
        ? AsyncStorage.removeItem(DEFERRED_CLIP_ACKS_KEY)
        : AsyncStorage.setItem(
            DEFERRED_CLIP_ACKS_KEY,
            JSON.stringify(this.deferredClipAcks.map(deferredClipAckToJSON)),
          );
    return write.catch(() => undefined);
  }

  private async restoreDeferredClipAcks(): Promise<void> {
    try {
      const raw = JSON.parse((await AsyncStorage.getItem(DEFERRED_CLIP_ACKS_KEY)) ?? '[]') as unknown;
      if (!Array.isArray(raw)) {
        this.deferredClipAcks = [];
        return;
      }
      const seen = new Set<string>();
      const records: DeviceClipAck[] = [];
      for (const value of raw) {
        const record = deferredClipAckFromJSON(value);
        if (!record) continue;
        const key = deferredClipAckKey(record);
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(record);
      }
      this.deferredClipAcks = records.slice(-64);
    } catch {
      this.deferredClipAcks = [];
    }
  }

  private async handleIncomingClip(record: DeviceClipRecord): Promise<void> {
    const id = toHex(record.eventId);
    const originDevice = toHex(record.origin);
    const originId = record.originId ? toHex(record.originId) : id;
    const contentId = toHex(record.contentId);
    const groupId = record.groupId ? toHex(record.groupId) : undefined;
    const existing = this.history.find(
      (entry) =>
        entry.id === id ||
        ((entry.originId ?? entry.id) === originId &&
          (entry.originDevice ?? (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')) ===
            originDevice),
    );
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
        this.history = this.history.filter((entry) => entry !== existing);
        await this.persistHistory();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.emit();
      return;
    }
    // A later delivery of the same item is new evidence that it should be
    // visible again after a local-only "Clear content history".
    if (itemState.locallyHidden) {
      itemState.locallyHidden = false;
      this.persistItemStates();
    }
    if (existing) {
      const currentExisting =
        this.history.find(
          (entry) =>
            entry.id === id ||
            ((entry.originId ?? entry.id) === originId &&
              (entry.originDevice ??
                (entry.direction === 'out' && this.identity ? toHex(this.identity.deviceId) : '')) === originDevice),
        ) ?? existing;
      if (groupId) {
        const groupIds = [...new Set([...(currentExisting.groupIds ?? []), groupId])];
        this.history = this.history.map((entry) =>
          entry === currentExisting
            ? {
                ...entry,
                groupIds,
                contentId: entry.contentId ?? contentId,
                pinned: itemState.pinned,
                lamport: itemState.maxLamport,
                pinLamport: itemState.pinLamport,
                pinActor: itemState.pinActor,
                pinAction: itemState.pinAction,
                read: itemState.read,
              }
            : entry,
        );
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
      if (!record.inline || record.inline.length === 0)
        throw new Error(t('services:runtime.clipboard-content-is-empty'));
      const kind = record.kind === ClipKind.HTML ? 'html' : record.kind === ClipKind.RTF ? 'rtf' : 'png';
      historyText =
        record.preview ??
        (kind === 'html'
          ? t('common:html-clipboard')
          : kind === 'rtf'
            ? t('common:rtf-clipboard')
            : t('common:png-image'));
      clipKind = kind;
      payloadBase64 = encodeBase64(record.inline);
      if (!record.sensitive && !stale) {
        if (!nectoNative || typeof nectoNative.writeClipboardRich !== 'function') {
          this.error = t('services:runtime.this-version-doesnt-support-formatted-clipboard-content-update-n');
        } else {
          try {
            const written = await nectoNative.writeClipboardRich(kind, payloadBase64, record.preview ?? null);
            if (!written) throw new Error(t('services:runtime.couldnt-write-to-clipboard'));
          } catch {
            // The authenticated event has already arrived and is worth saving
            // even when Android refuses the background clipboard write. Keep
            // it in history so the user can copy it manually, just like the
            // text path below.
            this.error = t('services:runtime.couldnt-write-to-the-system-clipboard-please-try-again-later');
          }
        }
      }
    } else if (!record.sensitive && !stale) {
      try {
        await nectoNative?.writeClipboard(record.text);
      } catch (error) {
        this.error = t('services:runtime.couldnt-write-to-the-system-clipboard-please-try-again-later');
      }
    }
    this.appendHistory({
      id,
      direction: 'in',
      kind: 'text',
      clipKind,
      payloadBase64,
      text: historyText,
      originId: record.originId ? toHex(record.originId) : undefined,
      originDevice: toHex(record.origin),
      contentId: record.contentId ? toHex(record.contentId) : undefined,
      lamport: itemState.maxLamport,
      pinLamport: itemState.pinLamport,
      pinActor: itemState.pinActor,
      pinAction: itemState.pinAction,
      read: itemState.read,
      groupIds: groupId ? [groupId] : undefined,
      atMs: Date.now(),
      from: toHex(record.origin).slice(0, 8),
      receiveState: 'received',
      pinned: itemState.pinned || record.pinned || undefined,
      sensitive: record.sensitive || undefined,
      // I4: 'peer' is a device-local label for "the sender flagged this".
      // Only the sender's boolean crosses the wire; a receiver-side re-check
      // hit (design I3 / §6.4) must record the locally matched rule id
      // instead, never 'peer', so the two sources stay distinguishable.
      sensitiveRule: record.sensitive ? 'peer' : undefined,
    });
    if (!groupWasKnown && groupId) {
      await this.resendCurrentItemStateToGroup(itemState, groupId);
    }
  }

  private handleIncomingFileProgress(progress: DeviceFileProgress): void {
    const id = toHex(progress.transferId);
    if (progress.phase === 'done') {
      if (this.incomingTransfers.delete(id)) this.emit();
      return;
    }
    if (progress.phase === 'failed' || progress.phase === 'cancelled') {
      if (progress.phase === 'failed' && progress.reason === 'declined') {
        this.setPairingOutcome('success', t('services:runtime.file-declined'));
      } else if (progress.phase === 'cancelled' && progress.reason === 'sender_cancelled') {
        this.setPairingOutcome('success', t('services:runtime.the-sender-cancelled-the-file'));
      }
      this.rememberIncomingTerminal(progress);
      if (this.incomingTransfers.delete(id)) this.emit();
      return;
    }
    const senderId = toHex(progress.sender);
    const sender = this.snapshotDevices().find((device) => toHex(device.deviceId) === senderId);
    const existing = this.incomingTransfers.get(id);
    this.incomingTransfers.set(id, {
      id,
      senderId,
      senderName: existing?.senderName ?? (sender ? peerDisplayName(sender) : senderId.slice(0, 8)),
      name: progress.name,
      ...(progress.mime ? { mime: progress.mime } : {}),
      size: progress.size,
      receivedBytes: Math.min(progress.size, progress.receivedBytes),
      receivedChunks: progress.receivedChunks,
      chunkCount: progress.chunkCount,
      phase: progress.phase,
      source: progress.source ?? existing?.source ?? 'lan',
    });
    const now = Date.now();
    if (progress.phase === 'receiving' && now - this.incomingProgressEmitAt < 120) {
      return;
    }
    this.incomingProgressEmitAt = now;
    this.emit();
  }

  /** Persist a receiver-side terminal outcome on the incoming transfer row. */
  private async recordIncomingTerminalLedger(
    progress: DeviceFileProgress,
    receiveState: NonNullable<HistoryEntry['receiveState']>,
  ): Promise<void> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const transferId = encodeBase64(progress.transferId);
    const row = await ledger.getTransfer(transferId).catch(() => null);
    if (!row || row.direction !== 'in' || row.state === 'done') return;
    const state: TransferLedgerRow['state'] =
      receiveState === 'declined' ? 'rejected' : receiveState === 'cancelled' ? 'cancelled' : 'failed';
    const error = progress.reason ?? (receiveState === 'declined' ? 'recipient_declined' : receiveState);
    await ledger.saveTransfer({
      ...row,
      state,
      error,
      updatedAtMs: Date.now(),
    });
    await this.refreshFileTransfers().catch(() => undefined);
  }

  /** Keep a receiver-side history row for cancelled, declined or failed files. */
  private rememberIncomingTerminal(progress: DeviceFileProgress): void {
    if (progress.phase === 'cancelled' && progress.reason !== 'sender_cancelled') return;
    const id = toHex(progress.transferId);
    const senderId = toHex(progress.sender);
    const originId = progress.originId ? toHex(progress.originId) : undefined;
    // The durable ledger projection seeds an origin-scoped incoming row as
    // soon as the offer arrives. A terminal progress event belongs to that
    // same row: appending a transfer-id row would leave the visible row with
    // no receiveState/receiveReason and show a duplicate.
    const existing = this.history.find(
      (entry) =>
        entry.direction === 'in' &&
        entry.kind === 'file' &&
        (entry.id === id ||
          (originId !== undefined &&
            (entry.originId ?? entry.id) === originId &&
            (entry.originDevice ?? entry.from) === senderId)),
    );
    if (existing?.path) return;
    const receiveState: HistoryEntry['receiveState'] =
      progress.phase === 'cancelled' ? 'cancelled' : progress.reason === 'declined' ? 'declined' : 'failed';
    this.appendHistory({
      id: existing?.id ?? id,
      direction: 'in',
      kind: 'file',
      name: progress.name,
      ...(progress.mime ? { mime: progress.mime } : {}),
      size: progress.size,
      ...(originId ? { originId } : {}),
      ...(progress.contentId ? { contentId: toHex(progress.contentId) } : {}),
      originDevice: senderId,
      ...(progress.groupId ? { groupIds: [toHex(progress.groupId)] } : {}),
      atMs: existing?.atMs ?? Date.now(),
      from: senderId.slice(0, 8),
      receiveState,
      ...(progress.reason ? { receiveReason: progress.reason } : {}),
    });
    void this.recordIncomingTerminalLedger(progress, receiveState).catch(() => undefined);
  }

  private async handleIncomingFile(record: DeviceFileRecord): Promise<void> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    await this.finalizeIncomingFilePlan(record).catch(() => undefined);
    const originDevice = toHex(record.sender);
    const originId = toHex(record.originId ?? record.transferId);
    const contentId = toHex(record.contentId ?? record.blobId);
    const groupId = record.groupId ? toHex(record.groupId) : undefined;
    const priorItemState = this.itemStates[this.itemStateKey(originDevice, originId)];
    const groupWasKnown = Boolean(groupId && priorItemState?.groups.includes(groupId));
    const itemState = this.ensureItemState(originDevice, originId, contentId, groupId);
    if (itemState.contentId && itemState.contentId !== contentId) {
      throw new Error(t('services:runtime.file-item-has-mismatched-content-id'));
    }
    if (groupId) this.applyPendingItemStates(itemState, groupId);
    const existing = this.history.find(
      (entry) => (entry.originId ?? entry.id) === originId && entry.originDevice === originDevice,
    );
    if (itemState.deleted) {
      if (existing) {
        this.history = this.history.filter((entry) => entry !== existing);
        await this.persistHistory();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.persistItemStates();
      this.emit();
      return;
    }
    if (itemState.locallyHidden) {
      itemState.locallyHidden = false;
      this.persistItemStates();
    }
    if (existing) {
      if (groupId) {
        const groupIds = [...new Set([...(existing.groupIds ?? []), groupId])];
        this.history = this.history.map((entry) => (entry === existing ? { ...entry, groupIds } : entry));
        await this.persistHistory();
        this.emit();
      }
      if (!groupWasKnown && groupId) {
        await this.resendCurrentItemStateToGroup(itemState, groupId);
      }
      this.persistItemStates();
      return;
    }
    const path =
      record.stagedPath && nectoNative.saveReceivedFileFromPath
        ? await nectoNative.saveReceivedFileFromPath(record.name, record.mime ?? null, record.stagedPath)
        : await nectoNative.saveReceivedFile(record.name, encodeBase64(record.data), record.mime ?? null);
    this.appendHistory({
      id: toHex(record.transferId),
      direction: 'in',
      kind: 'file',
      name: record.name,
      originId,
      originDevice,
      contentId,
      groupIds: groupId ? [groupId] : undefined,
      mime: record.mime,
      size: record.size,
      path,
      atMs: Date.now(),
      from: originDevice.slice(0, 8),
      receiveState: 'received',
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
    // Deleted items keep their tombstone; late or background updates must not
    // recreate the record after the user removed it from the content list.
    if (this.isHistoryEntryHidden(entry)) return;
    const existingIndex = this.history.findIndex((item) => item.id === entry.id);
    if (existingIndex >= 0) {
      // The same item can arrive/send through several groups; keep one history
      // row and union its group ids/delivery state instead of duplicating it.
      this.history = this.history.map((item, index) => {
        if (index !== existingIndex) return item;
        const groupIds = [...new Set([...(item.groupIds ?? []), ...(entry.groupIds ?? [])])];
        const deliveryPeers = entry.deliveryPeers ?? item.deliveryPeers;
        return {
          ...item,
          ...entry,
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
    this.history = pruneHistoryEntries(
      [{ ...entry }, ...this.history],
      this.settings.retentionDays,
      this.settings.retentionItems,
    );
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

  /**
   * Cancel scheduled retries and native inbox entries for deleted outgoing
   * file rows. Clearing the timer prevents a later drain from recreating the
   * deleted history entry, while an active upload is aborted immediately.
   */
  private discardPendingShareTasks(origins: Set<string>): string[] {
    if (origins.size === 0) return [];
    const shareIds: string[] = [];
    for (const [shareId, originHex] of Object.entries(this.shareOrigins)) {
      if (!origins.has(originHex.toLowerCase())) continue;
      delete this.shareOrigins[shareId];
      shareIds.push(shareId);
    }
    if (this.activeShareOriginHex && origins.has(this.activeShareOriginHex)) {
      this.shareAbort?.abort();
      this.clearShareTransfer();
    }
    if (shareIds.length > 0) {
      void this.persistShareOrigins();
      for (const shareId of shareIds) this.suppressedShareIds.add(shareId);
    }
    return shareIds;
  }

  private async deleteDiscardedSharedFiles(ids: string[]): Promise<void> {
    if (!nectoNative || ids.length === 0) return;
    await Promise.all(
      ids.map(async (id) => {
        try {
          await nectoNative!.deleteSharedFile(id);
        } catch {
          // Keep suppressing the id so a later drain cannot recreate the deleted row.
        }
      }),
    );
  }

  /**
   * Keep a shared file visible in Content even when its first send fails.
   * Retrying updates the same origin-scoped row instead of adding duplicates.
   */
  private rememberSharedFile(
    item: PendingShare,
    originHex: string,
    deliveryState: 'pending' | 'delivered' | 'failed',
  ): void {
    const existing = this.history.find((entry) => entry.kind === 'file' && entry.originId === originHex);
    if (existing) {
      if (existing.deliveryPeers && Object.keys(existing.deliveryPeers).length > 0) {
        return;
      }
      if (existing.deliveryState !== deliveryState) {
        this.appendHistory({ ...existing, deliveryState });
      }
      return;
    }
    this.appendHistory({
      id: originHex,
      direction: 'out',
      kind: 'file',
      name: item.name || 'shared-file',
      originId: originHex,
      originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
      mime: item.mime,
      size: item.size,
      atMs: Date.now(),
      deliveryState,
    });
  }

  /** Seed one detail row per paired peer, including peers already blocked by permissions. */
  private initializeSharedFileDelivery(originHex: string): void {
    const entry = this.history.find((candidate) => candidate.kind === 'file' && candidate.originId === originHex);
    if (!entry) return;
    const peers: DeliveryPeerMap = { ...(entry.deliveryPeers ?? {}) };
    let changed = false;
    const fileBit = 1 << ContentType.File;
    for (const group of this.activeGroups()) {
      for (const peer of this.groupPeers(group)) {
        const peerId = toHex(peer.deviceId);
        if (peers[peerId]) continue;
        if (this.peerAllowsSend(peerId, ContentType.File)) {
          peers[peerId] = { state: 'pending' };
        } else {
          const permission = this.permissionState(peerId);
          peers[peerId] = {
            state: 'rejected',
            reason: (permission.sendMask & fileBit) === 0 ? 'send_disabled' : 'receive_disabled',
          };
        }
        changed = true;
      }
    }
    if (!changed) {
      this.emit();
      return;
    }
    const aggregate = aggregateDelivery(peers);
    this.history = this.history.map((candidate) =>
      candidate === entry
        ? {
            ...candidate,
            deliveryPeers: peers,
            deliveryState: aggregate.state,
            deliveryReason: aggregate.reason,
            deliveryUpdatedAtMs: Date.now(),
          }
        : candidate,
    );
    void this.persistHistory();
    this.emit();
  }

  private setSharedFilePeerDelivery(
    originHex: string,
    peerId: string,
    state: 'pending' | 'sending' | 'delivered' | 'rejected',
    reason?: string,
  ): void {
    const canonicalState = deliveryStateFromReason(state, reason) ?? state;
    void this.recordLedgerTargetState(originHex, peerId, canonicalState, reason).catch(() => undefined);
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.kind !== 'file' || entry.originId !== originHex) return entry;
      const peers: DeliveryPeerMap = { ...(entry.deliveryPeers ?? {}) };
      const current = peers[peerId];
      if (current?.state === 'cancelled' || current?.state === 'declined') {
        return entry;
      }
      if (current?.state === 'delivered' && canonicalState !== 'delivered') return entry;
      if (current?.state === canonicalState && (current.reason ?? '') === (reason ?? '')) {
        return entry;
      }
      const next: DeliveryPeerEntry = {
        ...(current ?? {}),
        state: canonicalState,
        ...(reason ? { reason } : {}),
        ...(current?.retryCount !== undefined ? { retryCount: current.retryCount } : {}),
      };
      if (canonicalState === 'delivered' && entry.size !== undefined) {
        next.bytesDone = entry.size;
      }
      if (!reason) delete next.reason;
      peers[peerId] = next;
      const aggregate = aggregateDelivery(peers);
      changed = true;
      return {
        ...entry,
        deliveryPeers: peers,
        deliveryState: aggregate.state,
        deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (!changed) {
      this.emit();
      return;
    }
    const peerName = this.shareTargetName(peerId);
    if (canonicalState === 'delivered') {
      this.setPairingOutcome('success', t('services:runtime.file-sent-to-device', { 0: peerName }));
    } else if (canonicalState === 'cancelled') {
      this.setPairingOutcome('success', t('services:runtime.file-send-cancelled-for-device', { 0: peerName }));
    } else if (canonicalState === 'declined') {
      this.setPairingOutcome(
        'danger',
        t('services:runtime.the-recipient-declined-the-file-from-device', { 0: peerName }),
      );
    }
    void this.persistHistory();
    this.emit();
  }

  private rejectPendingSharedFilePeers(originHex: string, reason?: string): void {
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.kind !== 'file' || entry.originId !== originHex || !entry.deliveryPeers) {
        return entry;
      }
      let peersChanged = false;
      const peers: DeliveryPeerMap = { ...entry.deliveryPeers };
      for (const [peerId, record] of Object.entries(peers)) {
        if (record.state !== 'pending') continue;
        peers[peerId] = {
          state: deliveryStateFromReason('rejected', reason) ?? 'rejected',
          ...(reason ? { reason } : {}),
        };
        peersChanged = true;
      }
      if (!peersChanged) return entry;
      const aggregate = aggregateDelivery(peers);
      changed = true;
      return {
        ...entry,
        deliveryPeers: peers,
        deliveryState: aggregate.state,
        deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (!changed) return;
    void this.recordLedgerOriginState(originHex, 'rejected', reason).catch(() => undefined);
    void this.persistHistory();
    this.emit();
  }

  private forgetPendingSharedFileHistory(originHex: string): void {
    const next = this.history.filter(
      (entry) =>
        !(
          entry.kind === 'file' &&
          entry.originId === originHex &&
          entry.deliveryState === 'pending' &&
          !entry.groupIds?.length
        ),
    );
    if (next.length === this.history.length) return;
    this.history = next;
    void this.persistHistory();
    this.emit();
  }

  /**
   * A pending history row is the durable retry marker for a native share.
   * If the JS runtime restarts after takePendingShare() removed the native
   * queue entry, put the same id back when its inbox file is still present.
   */
  private persistLocalOutbox(): Promise<void> {
    return AsyncStorage.setItem(LOCAL_OUTBOX_KEY, JSON.stringify(this.pendingLocalText)).catch(() => undefined);
  }

  private async queueLocalText(
    group: MobileRuntimeGroup,
    text: string,
    eventId: string,
    originId: string,
    seq: number,
    peers?: DevicePeerRecord[],
  ): Promise<void> {
    if (
      this.pendingLocalText.some(
        (entry) => entry.groupId === group.id && entry.eventId === eventId && entry.seq === seq,
      )
    )
      return;
    const now = Date.now();
    this.pendingLocalText.push({
      id: toHex(secureRandomBytes(16)),
      groupId: group.id,
      eventId,
      originId,
      seq,
      text,
      createdAtMs: now,
      expiresAtMs: now + 7 * 24 * 60 * 60 * 1000,
    });
    this.ensurePendingLocalGroupDelivery(group, eventId, peers);
    await this.persistLocalOutbox();
  }

  private async queueLocalClip(
    group: MobileRuntimeGroup,
    kind: number,
    payload: Uint8Array,
    mime: string | undefined,
    preview: string | undefined,
    eventId: string,
    originId: string,
    seq: number,
    peers?: DevicePeerRecord[],
  ): Promise<void> {
    if (
      this.pendingLocalText.some(
        (entry) => entry.groupId === group.id && entry.eventId === eventId && entry.seq === seq,
      )
    )
      return;
    const now = Date.now();
    this.pendingLocalText.push({
      id: toHex(secureRandomBytes(16)),
      groupId: group.id,
      eventId,
      originId,
      seq,
      text: preview ?? '',
      kind,
      payloadBase64: encodeBase64(payload),
      mime,
      preview,
      createdAtMs: now,
      expiresAtMs: now + 7 * 24 * 60 * 60 * 1000,
    });
    this.ensurePendingLocalGroupDelivery(group, eventId, peers);
    await this.persistLocalOutbox();
  }

  /** Retry durable LAN-only text copies when a direct peer becomes reachable. */
  private async flushPendingLocalText(): Promise<void> {
    if (this.pendingLocalText.length === 0) return;
    if (this.flushingLocalText) {
      this.localTextFlushQueued = true;
      return;
    }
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
          this.pendingLocalText = this.pendingLocalText.filter((candidate) => candidate !== entry);
          changed = true;
          continue;
        }
        const group = this.groupByAnyId(entry.groupId);
        if (!group) {
          this.pendingLocalText = this.pendingLocalText.filter((candidate) => candidate !== entry);
          changed = true;
          continue;
        }
        const clipKind = entry.kind ?? ClipKind.Text;
        const clipPayload = entry.payloadBase64
          ? decodeBase64(entry.payloadBase64)
          : new TextEncoder().encode(entry.text);
        if (group.kind === 'shared') {
          const contentType = contentTypeForClip(clipKind, clipPayload);
          const groupPeers = this.groupPeers(group);
          const allowedPeers = groupPeers.filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
          // Older queued entries (and hub-only rosters) may have no local peer
          // list; preserve the hub broadcast in that case.
          if (groupPeers.length > 0 && allowedPeers.length === 0) continue;
          let failedPeers = allowedPeers;
          if (allowedPeers.length > 0) {
            try {
              const sent = entry.payloadBase64
                ? await this.sendClipToLANPeers(clipKind, clipPayload, {
                    mime: entry.mime,
                    preview: entry.preview,
                    peers: allowedPeers,
                    groupId: decodeBase64(entry.groupId),
                    eventId: fromHex(entry.eventId),
                    originId: fromHex(entry.originId),
                    seq: entry.seq,
                  })
                : await this.sendTextToLANPeers(entry.text, allowedPeers, {
                    groupId: decodeBase64(entry.groupId),
                    eventId: fromHex(entry.eventId),
                    originId: fromHex(entry.originId),
                    seq: entry.seq,
                  });
              failedPeers = sent ? sent.failed : allowedPeers;
            } catch {
              failedPeers = allowedPeers;
            }
            if (failedPeers.length === 0) {
              this.pendingLocalText = this.pendingLocalText.filter((candidate) => candidate !== entry);
              changed = true;
              continue;
            }
          }
          if (!(this.session && this.phase === 'online')) continue;
          const recipients = failedPeers.length > 0 ? failedPeers.map((peer) => peer.deviceId.slice()) : undefined;
          try {
            const action = {
              groupId: decodeBase64(group.binding.groupId),
              eventId: fromHex(entry.eventId),
              originId: fromHex(entry.originId),
              seq: entry.seq,
            };
            if (!entry.kind && !entry.payloadBase64) {
              await this.sendTextThroughHub(entry.text, recipients, false, action);
            } else {
              await this.session.sendClip(clipKind, clipPayload, {
                mime: entry.mime,
                preview: entry.preview,
                timeoutMs: 15_000,
                ...action,
                ...(recipients ? { recipients } : {}),
              });
            }
            this.pendingLocalText = this.pendingLocalText.filter((candidate) => candidate !== entry);
            changed = true;
          } catch {
            // Keep the shared-group copy for the next reconnect.
          }
          continue;
        }
        const contentType = contentTypeForClip(clipKind, clipPayload);
        const peers = this.groupPeers(group).filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (peers.length === 0) continue;
        try {
          const sent = entry.payloadBase64
            ? await this.sendClipToLANPeers(clipKind, clipPayload, {
                mime: entry.mime,
                preview: entry.preview,
                peers,
                groupId: decodeBase64(entry.groupId),
                eventId: fromHex(entry.eventId),
                originId: fromHex(entry.originId),
                seq: entry.seq,
              })
            : await this.sendTextToLANPeers(entry.text, peers, {
                groupId: decodeBase64(entry.groupId),
                eventId: fromHex(entry.eventId),
                originId: fromHex(entry.originId),
                seq: entry.seq,
              });
          if (sent && sent.failed.length === 0) {
            this.pendingLocalText = this.pendingLocalText.filter((candidate) => candidate !== entry);
            changed = true;
          }
        } catch {
          // Keep the copy for the next reconnect; TTL is enforced above.
        }
      }
      if (changed) await this.persistLocalOutbox();
    } finally {
      this.flushingLocalText = false;
      if (this.localTextFlushQueued) {
        this.localTextFlushQueued = false;
        void this.flushPendingLocalText();
      }
    }
  }

  /**
   * Queue a text for every active group without waiting for the network
   * round-trip. The pending outbox owns delivery/retry afterwards, which
   * mirrors the desktop SendText path: local history is committed first and
   * the caller gets an immediate "queued" result.
   */
  private async queueTextToActiveGroups(text: string): Promise<'queued' | null> {
    const groups = this.activeGroups();
    if (groups.length === 0) return null;
    const payload = new TextEncoder().encode(text);
    const contentType = contentTypeForClip(ClipKind.Text, payload);
    const plans = groups
      .map((group) => ({
        group,
        peers: this.groupPeers(group).filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType)),
      }))
      .filter((plan) => plan.peers.length > 0);
    if (plans.length === 0) return null;

    const eventId = toHex(secureRandomBytes(16));
    const self = toHex(this.identity!.deviceId);
    this.appendHistory({
      id: eventId,
      direction: 'out',
      kind: 'text',
      text,
      atMs: Date.now(),
      deliveryState: 'pending',
    });
    for (const { group, peers } of plans) {
      const seq = group.state.nextSeq;
      group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
      await this.queueLocalText(group, text, eventId, eventId, seq, peers);
      const row = this.history.find((item) => item.id === eventId);
      if (row) row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
      this.ensureItemState(self, eventId, undefined, this.groupHex(group));
    }
    await this.persistGroups();
    await this.persistHistory();
    this.emit();
    void this.flushPendingLocalText();
    return 'queued';
  }

  async sendText(text: string): Promise<AddressOrigin | 'hub' | 'queued' | 'saved-local'> {
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-sending'));
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
    const detection = detectSensitiveText(text);
    if (detection.sensitive) {
      this.rememberLocalSensitiveText(text, detection.rule);
      return 'saved-local';
    }
    const payload = new TextEncoder().encode(text);
    if (payload.length > INLINE_THRESHOLD) return this.sendTextPrimary(text);
    const queued = await this.queueTextToActiveGroups(text);
    if (queued !== null) return queued;
    const originalPrimary = this.primaryGroupId;
    const canSend = (group: MobileRuntimeGroup): boolean =>
      this.groupPeers(group).length > 0 ||
      (group.kind === 'shared' && Boolean(this.session && this.phase === 'online'));
    let chosen: MobileRuntimeGroup | null = this.primaryGroup();
    if (chosen?.kind === 'shared' && this.phase !== 'online') {
      const local = this.groups.find((group) => group.kind === 'local' && this.groupPeers(group).length > 0);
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
    const beforeIds = new Set(this.history.map((entry) => entry.id));
    let result: AddressOrigin | 'hub';
    try {
      result = await this.sendTextPrimary(text);
    } catch (error) {
      const failedEntry = this.history.find(
        (item) => !beforeIds.has(item.id) && item.direction === 'out' && item.kind === 'text' && item.text === text,
      );
      if (
        chosen?.kind === 'local' &&
        error instanceof Error &&
        (error.message.startsWith(LAN_UNAVAILABLE_PREFIX) || error.message.startsWith(t(LAN_UNAVAILABLE_PREFIX)))
      ) {
        let entry = failedEntry;
        if (!entry) {
          const eventId = toHex(secureRandomBytes(16));
          this.appendHistory({
            id: eventId,
            direction: 'out',
            kind: 'text',
            text,
            originId: eventId,
            originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
            atMs: Date.now(),
            deliveryState: 'pending',
          });
          entry = this.history.find((item) => item.id === eventId);
        }
        if (entry) {
          const seq = chosen.state.nextSeq;
          chosen.state.nextSeq = Math.max(chosen.state.nextSeq, seq + 1);
          const allowedPeers = this.groupPeers(chosen).filter((peer) =>
            this.peerAllowsSend(toHex(peer.deviceId), ContentType.Text),
          );
          await this.queueLocalText(chosen, text, entry.id, entry.originId ?? entry.id, seq, allowedPeers);
          entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen)])];
          this.ensureItemState(
            toHex(this.identity!.deviceId),
            entry.originId ?? entry.id,
            entry.contentId,
            this.groupHex(chosen),
          );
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
    const entry = this.history.find(
      (item) => !beforeIds.has(item.id) && item.direction === 'out' && item.kind === 'text' && item.text === text,
    );
    const eventIdHex = entry?.id;
    const chosenId = chosen?.id;
    if (entry && chosenId) {
      entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen!)])];
      this.ensureItemState(
        toHex(this.identity!.deviceId),
        entry.originId ?? entry.id,
        entry.contentId,
        this.groupHex(chosen!),
      );
      void this.persistHistory();
    }
    if (eventIdHex) {
      const eventId = fromHex(eventIdHex);
      const originId = eventId.slice();
      const contentType = contentTypeForClip(ClipKind.Text, payload);
      for (const group of [...this.activeGroups()]) {
        if (group.id === chosenId) continue;
        const allowed = this.groupPeers(group).filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (allowed.length === 0) continue;
        const seq = group.state.nextSeq;
        group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
        let deliveredAll = false;
        try {
          const sent = await this.sendTextToLANPeers(text, allowed, {
            groupId: decodeBase64(group.binding.groupId),
            eventId,
            originId,
            seq,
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
        const row = this.history.find((item) => item.id === eventIdHex);
        if (row) {
          row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
          this.ensureItemState(
            toHex(this.identity!.deviceId),
            row.originId ?? row.id,
            row.contentId,
            this.groupHex(group),
          );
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
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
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
    const allowed = peers.filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
    if (peers.length > 0 && allowed.length === 0) {
      throw this.noAllowedSendError(contentType, peers);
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
              text,
              direct.failed.map((peer) => peer.deviceId.slice()),
              false,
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
        text,
        peers.length === 0 ? undefined : allowed.map((peer) => peer.deviceId.slice()),
      );
    }
    throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
  }

  /**
   * Text above the inline limit cannot travel as a ClipPut; send it as a
   * text file over the same LAN-first, hub-fallback routes as text.
   */
  private async sendOversizeText(
    payload: Uint8Array,
    _peers: DevicePeerRecord[],
    _hubOnline: boolean,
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
    data: Uint8Array,
    name: string,
    mime: string,
    _peers?: DevicePeerRecord[],
    _hubOnline?: boolean,
  ): Promise<AddressOrigin | 'hub'> {
    const originId = secureRandomBytes(16);
    const contentId = blobId(data);
    const fileKey = secureRandomBytes(32);
    const originHex = toHex(originId);
    let firstOrigin: AddressOrigin | 'hub' | null = null;
    let lastError: unknown;
    let recorded = false;
    for (const group of this.activeGroups()) {
      const peers = this.groupPeers(group).filter((peer) =>
        this.peerAllowsSend(toHex(peer.deviceId), ContentType.File),
      );
      if (peers.length === 0) continue;
      const groupId = decodeBase64(group.id);
      try {
        if (group.kind === 'shared' && this.session && this.phase === 'online') {
          const result = await this.session.sendFile(data, name, {
            mime,
            timeoutMs: SHARED_FILE_TIMEOUT_MS,
            groupId,
            originId,
            contentId,
            fileKey,
            onFilePlanned: this.onFilePlanned,
            onFileFinished: this.onFileFinished,
            recipients: peers.map((peer) => peer.deviceId.slice()),
          });
          if (!recorded) {
            this.appendHistory({
              id: toHex(result.msgId),
              direction: 'out',
              kind: 'file',
              originId: originHex,
              originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
              contentId: toHex(contentId),
              groupIds: [this.groupHex(group)],
              name,
              mime,
              size: data.length,
              atMs: Date.now(),
            });
            recorded = true;
          }
          const row = this.history.find((entry) => entry.originId === originHex);
          if (row) {
            row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
            row.contentId = toHex(contentId);
          }
          firstOrigin ??= 'hub';
          continue;
        }
        const sent = await this.sendFileToLANPeers(data, name, mime, undefined, undefined, {
          peers,
          groupId,
          originId,
          contentId,
          recordHistory: !recorded,
          fileKey,
        });
        const row = this.history.find((entry) => entry.originId === originHex);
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
    throw (
      lastError ?? new Error(t('services:runtime.text-exceeds-256-kib-and-can-only-be-sent-as-a-file-but-no-sendi'))
    );
  }

  private directSendPeers(): DevicePeerRecord[] {
    const identity = this.identity;
    const state = this.state;
    if (!identity || !state) return [];
    return state.peers.filter((peer) => !sameBytes(peer.deviceId, identity.deviceId) && peer.idPub !== undefined);
  }

  private async sendTextThroughHub(
    text: string,
    recipients?: Uint8Array[],
    recordHistory = true,
    action?: { groupId?: Uint8Array; eventId?: Uint8Array; originId?: Uint8Array; seq?: number },
  ): Promise<'hub'> {
    const session = this.session;
    if (!session || this.phase !== 'online') throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
    const sensitive = detectSensitiveText(text);
    const primary = this.primaryGroup();
    const groupKey = action?.groupId ? toHex(action.groupId) : primary ? this.groupHex(primary) : undefined;
    const deliveryPeers: DeliveryPeerMap | undefined =
      recipients && recipients.length > 0 ? pendingDeliveryPeers(recipients.map(toHex), groupKey) : undefined;
    return this.sendThroughHub(
      session,
      {
        direction: 'out',
        kind: 'text',
        text,
        ...(sensitive.sensitive ? { sensitive: true, sensitiveRule: sensitive.rule } : {}),
        ...(deliveryPeers ? { deliveryPeers } : {}),
      },
      (onQueued) =>
        session.sendText(text, {
          timeoutMs: 15_000,
          ...(recipients ? { recipients } : {}),
          ...(sensitive.sensitive ? { sensitive: true } : {}),
          ...(action ?? {}),
          // recordHistory=false passes no hook; keep the option absent then.
          ...(onQueued ? { onQueued } : {}),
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
    send: (onQueued?: (sent: { eventId: Uint8Array }) => void) => Promise<unknown>,
    recordHistory: boolean,
  ): Promise<'hub'> {
    if (!recordHistory) {
      await send();
      return 'hub';
    }
    let queuedId: string | null = null;
    try {
      const result = await send((sent) => {
        queuedId = toHex(sent.eventId);
        this.appendHistory({ ...row, id: queuedId, atMs: Date.now(), deliveryState: 'pending' });
      });
      if (queuedId !== null) this.markPendingDeliverySending(queuedId);
      const sentOriginId = (result as { originId?: Uint8Array } | null)?.originId;
      if (sentOriginId && queuedId !== null) {
        const originId = toHex(sentOriginId);
        this.history = this.history.map((entry) => (entry.id === queuedId ? { ...entry, originId } : entry));
        void this.persistHistory();
      }
      if (queuedId === null) {
        // The session did not report the queued id (no onQueued support);
        // record the row from the send result instead.
        const eventId = (result as { eventId?: Uint8Array } | null)?.eventId;
        if (eventId) this.appendHistory({ ...row, id: toHex(eventId), atMs: Date.now(), deliveryState: 'pending' });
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
  private setDeliveryState(id: string, deliveryState: HistoryEntry['deliveryState'], deliveryReason?: string): void {
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.id !== id || entry.direction !== 'out') return entry;
      changed = true;
      return { ...entry, deliveryState, deliveryReason, deliveryUpdatedAtMs: Date.now() };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  /** Move queued clipboard delivery records to the shared in-flight state. */
  private markPendingDeliverySending(historyId: string): void {
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.id !== historyId || entry.direction !== 'out') return entry;
      if (!entry.deliveryPeers) {
        if (entry.deliveryState !== 'pending') return entry;
        changed = true;
        return {
          ...entry,
          deliveryState: 'sending' as const,
          deliveryUpdatedAtMs: Date.now(),
        };
      }
      let peersChanged = false;
      const peers: DeliveryPeerMap = { ...entry.deliveryPeers };
      for (const [peerId, peer] of Object.entries(peers)) {
        if (peer.copies && Object.keys(peer.copies).length > 0) {
          let copiesChanged = false;
          const copies = { ...peer.copies };
          for (const [groupKey, copy] of Object.entries(copies)) {
            if (copy.state !== 'pending') continue;
            copies[groupKey] = { ...copy, state: 'sending', updatedAtMs: Date.now() };
            copiesChanged = true;
          }
          if (!copiesChanged) continue;
          peers[peerId] = {
            ...peer,
            ...aggregateDeliveryStates(Object.values(copies)),
            copies,
          };
          peersChanged = true;
        } else if (peer.state === 'pending') {
          peers[peerId] = { ...peer, state: 'sending', updatedAtMs: Date.now() };
          peersChanged = true;
        }
      }
      if (!peersChanged) return entry;
      const aggregate = aggregateDelivery(peers);
      changed = true;
      return {
        ...entry,
        deliveryPeers: peers,
        deliveryState: aggregate.state,
        deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
  }

  /** Register the peers of a locally queued copy before its ACK can arrive. */
  private ensurePendingLocalGroupDelivery(
    group: MobileRuntimeGroup,
    eventId: string,
    peers?: DevicePeerRecord[],
  ): void {
    const deliveries = (peers ?? this.groupPeers(group)).map((peer) => ({
      eventId,
      peerId: toHex(peer.deviceId),
      groupId: this.groupHex(group),
    }));
    if (deliveries.length > 0) this.initOutgoingDelivery(eventId, deliveries);
  }

  /** Mark the group copy of one expired local-outbox entry as expired. */
  private markLocalDeliveryExpired(pending: PendingLocalText): boolean {
    const groupKey = canonicalGroupKey(pending.groupId);
    const now = Date.now();
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.direction !== 'out') return entry;
      if (entry.id !== pending.eventId && (!pending.originId || entry.originId !== pending.originId)) {
        return entry;
      }
      if (!entry.deliveryPeers) {
        if (entry.deliveryState !== 'pending') return entry;
        changed = true;
        return {
          ...entry,
          deliveryState: 'expired' as const,
          deliveryReason: 'delivery_expired',
          deliveryUpdatedAtMs: now,
        };
      }
      let entryChanged = false;
      const peers: DeliveryPeerMap = { ...entry.deliveryPeers };
      for (const [peerId, peer] of Object.entries(peers)) {
        if (!peer.copies) continue;
        const copy = peer.copies[groupKey];
        if (!copy || (copy.state !== undefined && copy.state !== 'pending')) continue;
        const copies = {
          ...peer.copies,
          [groupKey]: { state: 'expired' as const, reason: 'delivery_expired', updatedAtMs: now },
        };
        peers[peerId] = { ...peer, ...aggregateDeliveryStates(Object.values(copies)), copies };
        entryChanged = true;
      }
      if (!entryChanged) return entry;
      changed = true;
      const aggregate = aggregateDelivery(peers);
      return {
        ...entry,
        deliveryPeers: peers,
        deliveryState: aggregate.state,
        deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: now,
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
    const expired = this.pendingLocalText.filter((entry) => entry.expiresAtMs <= now);
    if (expired.length === 0) return;
    this.pendingLocalText = this.pendingLocalText.filter((entry) => entry.expiresAtMs > now);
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
    deliveries: { eventId: string; peerId: string; groupId?: string }[],
    initialState: 'pending' | 'sending' = 'pending',
  ): void {
    if (deliveries.length === 0) return;
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.id !== historyId || entry.direction !== 'out') return entry;
      const peers: DeliveryPeerMap = { ...(entry.deliveryPeers ?? {}) };
      const eventPeers: Record<string, string> = { ...(entry.deliveryEventPeers ?? {}) };
      for (const delivery of deliveries) {
        const current = peers[delivery.peerId] ?? { state: initialState };
        const groupKey = delivery.groupId ? canonicalGroupKey(delivery.groupId) : '';
        if (groupKey) {
          const copies = {
            ...(current.copies ?? {}),
            [groupKey]: current.copies?.[groupKey] ?? { state: initialState },
          };
          peers[delivery.peerId] = {
            ...current,
            ...aggregateDeliveryStates(Object.values(copies)),
            copies,
          };
        } else {
          peers[delivery.peerId] = current;
        }
        if (delivery.eventId !== entry.id) eventPeers[delivery.eventId] = delivery.peerId;
      }
      const aggregate = aggregateDelivery(peers);
      changed = true;
      return {
        ...entry,
        deliveryPeers: peers,
        ...(Object.keys(eventPeers).length > 0 ? { deliveryEventPeers: eventPeers } : {}),
        deliveryState: aggregate.state,
        deliveryReason: aggregate.reason,
        deliveryUpdatedAtMs: Date.now(),
      };
    });
    if (changed) {
      void this.persistHistory();
      this.emit();
    }
    if (initialState === 'sending') this.markPendingDeliverySending(historyId);
    // A direct send can receive its application ACK before it gets here.
    this.flushDeferredClipAcks();
  }

  private async sendTextToLANPeers(
    text: string,
    peers?: DevicePeerRecord[],
    action?: { groupId?: Uint8Array; eventId?: Uint8Array; originId?: Uint8Array; seq?: number },
  ): Promise<{ origin: AddressOrigin; eventId: string; failed: DevicePeerRecord[] } | null> {
    peers ??= this.directSendPeers();
    if (peers.length === 0) return null;
    let delivered: { origin: AddressOrigin; eventId: string } | null = null;
    const failed: DevicePeerRecord[] = [];
    const deliveries: { eventId: string; peerId: string; groupId?: string }[] = [];
    const primary = this.primaryGroup();
    const groupKey = action?.groupId ? toHex(action.groupId) : primary ? this.groupHex(primary) : undefined;
    const fixedEventId = action?.eventId ? toHex(action.eventId) : '';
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
        const sentEventId = fixedEventId || sent.eventId;
        if (!delivered) delivered = fixedEventId ? { ...sent, eventId: fixedEventId } : sent;
        deliveries.push({
          eventId: sentEventId,
          peerId: toHex(peer.deviceId),
          ...(groupKey ? { groupId: groupKey } : {}),
        });
      } catch (error) {
        lastError = error;
        failed.push(peer);
      }
    }
    if (delivered) {
      this.appendSentClip(delivered.eventId, ClipKind.Text, payload, text, sensitiveMark(detection));
      this.initOutgoingDelivery(delivered.eventId, deliveries, 'sending');
      return { ...delivered, failed };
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
  async sendTextToPeer(
    deviceIdHex: string,
    text: string,
    directEndpoint?: string,
  ): Promise<AddressOrigin | 'hub' | 'saved-local'> {
    const detection = detectSensitiveText(text);
    if (detection.sensitive) {
      this.rememberLocalSensitiveText(text, detection.rule);
      return 'saved-local';
    }
    const payload = new TextEncoder().encode(text);
    const contentType = contentTypeForClip(ClipKind.Text, payload);
    if (!this.peerAllowsSend(deviceIdHex, contentType)) {
      throw new Error(t('services:runtime.that-device-cant-receive-this-content-type-or-sending-is-turned'));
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
          sensitive: detection.sensitive,
        },
        directEndpoint,
      );
      this.appendSentClip(sent.eventId, ClipKind.Text, payload, text, sensitiveMark(detection));
      this.flushDeferredClipAcks();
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
    deviceIdHex: string,
    payload: Uint8Array,
    directEndpoint?: string,
  ): Promise<AddressOrigin | 'hub'> {
    if (!this.peerAllowsSend(deviceIdHex, ContentType.File)) {
      throw new Error(t('services:runtime.that-device-cant-receive-files-extra-long-text-can-only-be-sent'));
    }
    const name = `clipboard-${formatFileStamp(Date.now())}.txt`;
    const fileKey = secureRandomBytes(32);
    if (this.peerAllowsSend(deviceIdHex, ContentType.File)) {
      try {
        const { session, origin } = await this.connectPeer(deviceIdHex, directEndpoint);
        const result = await session.sendFile(payload, name, {
          mime: 'text/plain',
          timeoutMs: SHARED_FILE_TIMEOUT_MS,
          fileKey,
          onFilePlanned: this.onFilePlanned,
          onFileFinished: this.onFileFinished,
        });
        this.appendHistory({
          id: toHex(result.msgId),
          direction: 'out',
          kind: 'file',
          name,
          mime: 'text/plain',
          size: payload.length,
          atMs: Date.now(),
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
        mime: 'text/plain',
        timeoutMs: SHARED_FILE_TIMEOUT_MS,
        recipients: [fromHex(deviceIdHex)],
        fileKey,
        onFilePlanned: this.onFilePlanned,
        onFileFinished: this.onFileFinished,
      });
      this.appendHistory({
        id: toHex(result.msgId),
        direction: 'out',
        kind: 'file',
        name,
        mime: 'text/plain',
        size: payload.length,
        atMs: Date.now(),
      });
      return 'hub';
    }
    throw new Error(t('services:runtime.text-exceeds-256-kib-and-can-only-be-sent-as-a-file-but-no-sendi'));
  }

  private rememberLanAddress(deviceIdHex: string, address: string): void {
    const id = deviceIdHex.toLowerCase();
    if (!address) return;
    const previous = this.lanAddressCache.get(id)?.address;
    if (previous && previous !== address) this.clearLocalConnectFailure(id);
    this.lanAddressCache.set(id, { address, seenAt: Date.now() });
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
  ): Promise<{ session: DeviceSession; origin: AddressOrigin }> {
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
    const foundPeer = this.findPeerEntry(deviceIdHex);
    const peer = foundPeer?.peer;
    if (!peer || !peer.idPub)
      throw new Error(t('services:runtime.device-information-hasnt-finished-syncing-please-try-again-later'));
    const live = this.liveDirectSession(peer.deviceId, allowRelay);
    if (live) {
      // Sending several texts must not pay for a fresh mDNS scan, QUIC
      // handshake and full DeviceSession setup on every message. Reuse the
      // already authenticated direct link to this exact peer and keep the
      // presence set consistent with it.
      this.directOnlineIds.add(deviceIdHex);
      return live;
    }
    if (!quicBridge || !nectoNative)
      throw new Error(t('services:runtime.this-device-doesnt-support-this-connection-method-update-necto'));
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
    const peerLookup = (id: Uint8Array) => (sameBytes(id, peer.deviceId) ? peer.idPub : undefined);
    const candidates: { origin: AddressOrigin; endpoint: string }[] = [];
    const cachedAddress = this.cachedLanAddress(deviceIdHex);
    const lanEnabled = this.settings.lanEnabled !== false;
    if (lanEnabled) {
      if (cachedAddress) candidates.push({ origin: 'lan', endpoint: `cached:${cachedAddress}` });
      candidates.push({ origin: 'lan', endpoint: 'mdns' });
    }
    if (allowRelay) candidates.push({ origin: 'relay', endpoint: binding.quicUrl ?? '' });
    if (directEndpoint && lanEnabled) candidates.push({ origin: 'direct', endpoint: directEndpoint });
    const selected = await selectAddress<MemberTransport>(candidates, {
      preferred: this.routeMemory[deviceIdHex],
      timeoutMs: 2000,
      // Protocol LAN budget: discovery + connection is one 2s total budget,
      // not 2s per candidate address.
      totalTimeoutMs: 2000,
      tryCandidate: async (candidate, candidateTimeoutMs) => {
        if (candidate.origin === 'lan') {
          const fromCache = candidate.endpoint.startsWith('cached:');
          let address = fromCache ? candidate.endpoint.slice('cached:'.length) : '';
          if (!address) {
            const found = await native.discoverHubQuic(deviceIdHex, candidateTimeoutMs);
            if (!found) throw new Error(t('services:runtime.the-device-was-not-found-on-the-local-network'));
            address = found.address;
          }
          try {
            const client = await QuicClient.connect(bridge, `quic://${address}`, {
              identity: this.identity!,
              capabilities: CAPABILITIES,
              peerLookup,
              expectedServerId: peer.deviceId,
              allowUnpaired: false,
              advertiseIdentity: true,
              handshakeTimeoutMs: 2000,
              dialTimeoutMs: 2000,
            });
            if (client.needsPairing) {
              // The pinned handshake completed in pairing mode: the peer no
              // longer lists this device, so the local pair is gone there.
              client.close();
              this.handlePeerDissolvedEvidence(deviceIdHex);
              throw new Error(t('services:runtime.the-other-device-has-removed-lan-pairing-with-this-device'));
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
            identity: this.identity!,
            capabilities: CAPABILITIES,
            peerLookup,
            expectedServerId: peer.deviceId,
            allowUnpaired: false,
            advertiseIdentity: true,
            handshakeTimeoutMs: candidateTimeoutMs,
            dialTimeoutMs: candidateTimeoutMs,
          });
          if (client.needsPairing) {
            client.close();
            this.handlePeerDissolvedEvidence(deviceIdHex);
            throw new Error(t('services:runtime.the-other-device-has-removed-lan-pairing-with-this-device'));
          }
          return client;
        }
        if (!binding.quicUrl)
          throw new Error(t('services:runtime.no-local-direct-connection-address-is-configured-for-the-server'));
        return RelayClient.connect(bridge, binding.quicUrl, {
          identity: this.identity!,
          capabilities: CAPABILITIES,
          peerLookup,
          serverDeviceId: hub.deviceId,
          serverPublicKey: hub.ed25519Public,
          targetDeviceId: peer.deviceId,
          handshakeTimeoutMs: candidateTimeoutMs,
          dialTimeoutMs: candidateTimeoutMs,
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
    return { session, origin: selected.origin };
  }

  /** An already authenticated, still-running session to this direct peer. */
  private liveDirectSession(
    peerDeviceId: Uint8Array,
    allowRelay = true,
  ): { session: DeviceSession; origin: AddressOrigin } | null {
    for (const session of this.directSessions) {
      if (!session.isRunning || !sameBytes(session.hub.deviceId, peerDeviceId)) continue;
      const origin = this.directSessionOrigins.get(session) ?? this.routeMemory[toHex(peerDeviceId)] ?? 'lan';
      if (!allowRelay && origin === 'relay') continue;
      return { session, origin };
    }
    return null;
  }

  private async sendClipToPeer(
    deviceIdHex: string,
    kind: number,
    payload: Uint8Array,
    options: {
      mime?: string;
      preview?: string;
      timeoutMs?: number;
      sensitive?: boolean;
      groupId?: Uint8Array;
      eventId?: Uint8Array;
      originId?: Uint8Array;
      seq?: number;
    },
    directEndpoint?: string,
  ): Promise<{ origin: AddressOrigin; eventId: string }> {
    const contentType = contentTypeForClip(kind, payload);
    if (!this.peerAllowsSend(deviceIdHex, contentType)) {
      throw new Error(t('services:runtime.that-device-cant-receive-this-content-type-or-sending-is-turned'));
    }
    const defaultGroupId = this.binding ? decodeBase64(this.binding.groupId) : undefined;
    const groupHex = options.groupId ?? defaultGroupId;
    const sendGroup = groupHex ? this.groupByAnyId(toHex(groupHex)) : this.primaryGroup();
    const allowRelay = !sendGroup || sendGroup.kind === 'shared';
    const { session, origin } = await this.connectPeer(deviceIdHex, directEndpoint, allowRelay);
    const result = await session.sendClip(kind, payload, {
      mime: options.mime,
      preview: options.preview,
      timeoutMs: options.timeoutMs ?? 15_000,
      sensitive: options.sensitive,
      ...((options.groupId ?? defaultGroupId) ? { groupId: options.groupId ?? defaultGroupId } : {}),
      ...(options.eventId ? { eventId: options.eventId } : {}),
      ...(options.originId ? { originId: options.originId } : {}),
      ...(options.seq === undefined ? {} : { seq: options.seq }),
    });
    return { origin, eventId: toHex(result.eventId) };
  }

  private appendSentClip(
    eventId: string,
    kind: number,
    payload: Uint8Array,
    text: string,
    extra?: Pick<HistoryEntry, 'sensitive' | 'sensitiveRule' | 'groupIds'> & { originId?: string },
  ): void {
    const history: HistoryEntry = {
      id: eventId,
      direction: 'out',
      kind: 'text',
      text,
      atMs: Date.now(),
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
      mime?: string;
      preview?: string;
      groupId?: Uint8Array;
      eventId?: Uint8Array;
      originId?: Uint8Array;
      seq?: number;
      sensitive?: boolean;
      peers?: DevicePeerRecord[];
    },
  ): Promise<{
    origin: AddressOrigin;
    eventId: string;
    failed: DevicePeerRecord[];
    deliveries: { eventId: string; peerId: string; groupId?: string }[];
  } | null> {
    const contentType = contentTypeForClip(kind, payload);
    const peers = (options.peers ?? this.directSendPeers()).filter((peer) =>
      this.peerAllowsSend(toHex(peer.deviceId), contentType),
    );
    if (peers.length === 0) return null;
    let delivered: { origin: AddressOrigin; eventId: string } | null = null;
    let lastError: unknown;
    const failed: DevicePeerRecord[] = [];
    const deliveries: { eventId: string; peerId: string; groupId?: string }[] = [];
    const primary = this.primaryGroup();
    const groupKey = options.groupId ? toHex(options.groupId) : primary ? this.groupHex(primary) : undefined;
    for (const peer of peers) {
      try {
        const sent = await this.sendClipToPeer(toHex(peer.deviceId), kind, payload, options);
        if (!delivered) delivered = sent;
        deliveries.push({
          eventId: sent.eventId,
          peerId: toHex(peer.deviceId),
          ...(groupKey ? { groupId: groupKey } : {}),
        });
      } catch (error) {
        lastError = error;
        failed.push(peer);
      }
    }
    if (!delivered) console.warn('[necto] no LAN peer accepted the clipboard', lastError);
    return delivered ? { ...delivered, failed, deliveries } : null;
  }

  private directFileUploadIdentity(
    originHex: string,
    peerId: string,
    groupId?: Uint8Array,
  ): { transferId: Uint8Array; createdAtMs: number } {
    const key = `${originHex}:${peerId}:${groupId ? toHex(groupId) : ''}`;
    const existing = this.directFileUploadIds.get(key);
    if (existing) return existing;
    const state = {
      transferId: secureRandomBytes(16),
      createdAtMs: Date.now(),
    };
    this.directFileUploadIds.set(key, state);
    return state;
  }

  private async sendFileToLANPeers(
    ...args: Parameters<MobileRuntime['sendFileToLANPeersUnlimited']>
  ): Promise<Awaited<ReturnType<MobileRuntime['sendFileToLANPeersUnlimited']>>> {
    return this.withOutgoingSlot(() => this.sendFileToLANPeersUnlimited(...args));
  }

  private async sendFileToLANPeersUnlimited(
    data: Uint8Array | null,
    name: string,
    mime?: string,
    onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
    options?: {
      peers?: DevicePeerRecord[];
      groupId?: Uint8Array;
      originId?: Uint8Array;
      contentId?: Uint8Array;
      fileKey?: Uint8Array;
      recordHistory?: boolean;
      preparedItem?: PendingShare;
      onPeerStart?: (peer: DevicePeerRecord) => void;
      onPeerBytesProgress?: (peer: DevicePeerRecord, uploadedBytes: number, totalBytes: number) => void;
      onPeerResult?: (peer: DevicePeerRecord, state: 'delivered' | 'pending' | 'rejected', error?: unknown) => void;
    },
  ): Promise<{
    origin: AddressOrigin;
    failed: DevicePeerRecord[];
    rejected: DevicePeerRecord[];
    blobId?: Uint8Array;
  }> {
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-sending'));
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
    const peers = (options?.peers ?? this.directSendPeers()).filter(
      (peer) =>
        this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
        (!options?.originId || this.sharePeerNeedsSend(toHex(options.originId), toHex(peer.deviceId))),
    );
    if (peers.length === 0) throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
    if (!data && !options?.preparedItem) {
      throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
    }
    let delivered: AddressOrigin | null = null;
    let deliveredId: string | null = null;
    let deliveredBlobId: Uint8Array | undefined;
    let deliveredSize: number | undefined;
    let lastError: unknown;
    const failed: DevicePeerRecord[] = [];
    const rejected: DevicePeerRecord[] = [];
    let terminalError: unknown;
    let peerCancelled = false;
    for (const peer of peers) {
      if (signal?.aborted) break;
      const peerId = toHex(peer.deviceId);
      if (options?.originId && !this.sharePeerNeedsSend(toHex(options.originId), peerId)) {
        continue;
      }
      const peerAbort = new AbortController();
      const abortPeer = () => peerAbort.abort();
      const uploadKey = options?.originId
        ? `${toHex(options.originId)}:${peerId}:${options.groupId ? toHex(options.groupId) : ''}`
        : null;
      let connectedOrigin: AddressOrigin | undefined;
      signal?.addEventListener('abort', abortPeer, { once: true });
      this.sharePeerAborts.set(peerId, peerAbort);
      try {
        options?.onPeerStart?.(peer);
        const peerProgress =
          onBytesProgress || options?.onPeerBytesProgress
            ? (uploadedBytes: number, totalBytes: number) => {
                options?.onPeerBytesProgress?.(peer, uploadedBytes, totalBytes);
                onBytesProgress?.(uploadedBytes, totalBytes);
              }
            : undefined;
        // A server relay is not a LAN route for file transfers. Keep relay
        // available for clipboard/direct control traffic, but file sends must
        // either use an identity-pinned LAN path or fall back to the shared
        // hub route so ledger route semantics stay identical to desktop.
        const { session, origin } = await this.connectPeer(peerId, undefined, false);
        connectedOrigin = origin;
        if (peerAbort.signal.aborted) {
          throw new Error('device: file transfer cancelled');
        }
        const result = options?.preparedItem
          ? await this.sendSharedFileNatively(
              session,
              options.preparedItem,
              name,
              peerProgress ?? (() => undefined),
              peerAbort.signal,
              undefined,
              {
                ...(options.groupId ? { groupId: options.groupId } : {}),
                ...(options.originId ? { originId: options.originId } : {}),
                ...(options.contentId ? { contentId: options.contentId } : {}),
                ...(options.fileKey ? { fileKey: options.fileKey } : {}),
                ...(options.originId
                  ? {
                      fileUploadIdentity: this.directFileUploadIdentity(
                        toHex(options.originId),
                        peerId,
                        options.groupId,
                      ),
                    }
                  : {}),
              },
            )
          : await session.sendFile(data ?? new Uint8Array(0), name, {
              mime,
              timeoutMs: SHARED_FILE_TIMEOUT_MS,
              ...(peerProgress ? { onBytesProgress: peerProgress } : {}),
              signal: peerAbort.signal,
              ...(options?.groupId ? { groupId: options.groupId } : {}),
              ...(options?.originId ? { originId: options.originId } : {}),
              ...(options?.contentId ? { contentId: options.contentId } : {}),
              ...(options?.fileKey ? { fileKey: options.fileKey } : {}),
              onFilePlanned: this.onFilePlanned,
              onFileFinished: this.onFileFinished,
            });
        delivered = origin;
        if (!deliveredId) deliveredId = toHex(result.msgId);
        if (!deliveredBlobId) deliveredBlobId = result.blobId.slice();
        if (deliveredSize === undefined) deliveredSize = result.size;
        options?.onPeerResult?.(peer, 'delivered');
        if (uploadKey) this.directFileUploadIds.delete(uploadKey);
      } catch (error) {
        const cancelledByUser = peerAbort.signal.aborted && !signal?.aborted;
        lastError = error;
        if (cancelledByUser) {
          peerCancelled = true;
          rejected.push(peer);
          if (uploadKey) this.directFileUploadIds.delete(uploadKey);
          options?.onPeerResult?.(peer, 'rejected', error);
        } else if (isAlreadyReceivedByPeer(error)) {
          if (uploadKey) this.directFileUploadIds.delete(uploadKey);
          options?.onPeerResult?.(peer, 'delivered');
          delivered ??= connectedOrigin ?? 'lan';
        } else if (isTerminalFileRejection(error)) {
          rejected.push(peer);
          terminalError = error;
          if (uploadKey) this.directFileUploadIds.delete(uploadKey);
          options?.onPeerResult?.(peer, 'rejected', error);
        } else {
          failed.push(peer);
          options?.onPeerResult?.(peer, 'pending', error);
        }
        if (signal?.aborted) break;
      } finally {
        signal?.removeEventListener('abort', abortPeer);
        if (this.sharePeerAborts.get(peerId) === peerAbort) {
          this.sharePeerAborts.delete(peerId);
        }
      }
    }
    if (delivered) {
      if (options?.recordHistory !== false) {
        const originHex = options?.originId ? toHex(options.originId) : undefined;
        const groupKey = options?.groupId ? toHex(options.groupId) : undefined;
        if (!originHex || !this.history.some((entry) => entry.originId === originHex)) {
          this.appendHistory({
            id: deliveredId ?? '',
            direction: 'out',
            kind: 'file',
            name,
            size: deliveredSize ?? data?.length ?? 0,
            originId: originHex,
            originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
            mime,
            ...(options?.contentId ? { contentId: toHex(options.contentId) } : {}),
            ...(groupKey ? { groupIds: [groupKey] } : {}),
            atMs: Date.now(),
          });
        }
      }
      return {
        origin: delivered,
        failed,
        rejected,
        ...(deliveredBlobId ? { blobId: deliveredBlobId } : {}),
      };
    }
    if (terminalError !== undefined) {
      const terminal = new Error(terminalError instanceof Error ? terminalError.message : String(terminalError));
      (terminal as Error & { terminal?: boolean }).terminal = true;
      throw terminal;
    }
    if (
      failed.length === 0 &&
      (peerCancelled ||
        Boolean(
          options?.originId &&
          peers.every((peer) => !this.sharePeerNeedsSend(toHex(options.originId!), toHex(peer.deviceId))),
        ))
    ) {
      throw shareTargetCancelledError();
    }
    console.warn('[necto] no LAN peer accepted the file', lastError);
    throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
  }

  /** Acquire the Runtime-wide outgoing slot for one group-copy send. */
  private async withOutgoingSlot<T>(task: () => Promise<T>): Promise<T> {
    await this.outgoingFileLimiter.acquire();
    try {
      return await task();
    } finally {
      this.outgoingFileLimiter.release();
    }
  }

  /**
   * Save text that failed the send-time sensitivity check as a local-only
   * history row. Avoid stacking the same blocked text every time the user taps
   * send again.
   */
  private rememberLocalSensitiveText(text: string, rule?: string): void {
    const duplicate = this.history.some(
      (entry) =>
        entry.kind === 'text' && entry.direction === 'local' && entry.text === text && entry.sensitive === true,
    );
    if (duplicate) return;
    this.appendHistory({
      id: toHex(secureRandomBytes(16)),
      direction: 'local',
      kind: 'text',
      clipKind: 'text',
      text,
      atMs: Date.now(),
      from: t('common:this-device'),
      sensitive: true,
      ...(rule ? { sensitiveRule: rule } : {}),
    });
  }

  /** Re-run the clipboard heuristics against a stored entry before resending. */
  private detectClipboardPayloadSensitivity(
    clipKind: 'text' | 'html' | 'rtf' | 'png',
    payload: Uint8Array,
    preview?: string,
  ): { sensitive: boolean; rule?: string } {
    if (clipKind === 'png') return { sensitive: false };
    if (clipKind === 'text') {
      return detectSensitiveText(new TextDecoder().decode(payload));
    }
    const text = preview ?? '';
    return detectClipboardSensitivity({
      text,
      ...(clipKind === 'html'
        ? { html: new TextDecoder().decode(payload) }
        : { rtf: new TextDecoder().decode(payload) }),
    });
  }

  /**
   * Save a foreground clipboard snapshot to local history without sending it
   * to any device. Android only permits clipboard reads while the app is in
   * the foreground; this path does not require an access group.
   */
  async captureLocalClipboardSnapshot(clip: ClipboardRead): Promise<boolean> {
    if (this.paused || clip.sensitive) return false;
    const choice = chooseClipboardContent(clip);
    if (!choice) return false;
    const text = clip.text ?? '';
    if (choice.kind === ClipKind.Text) {
      const trimmed = text.trim();
      if (!trimmed) return false;
      try {
        parsePairingURI(trimmed);
        return false;
      } catch {
        // Ordinary clipboard text.
      }
    }
    const clipKind =
      choice.kind === ClipKind.HTML
        ? 'html'
        : choice.kind === ClipKind.RTF
          ? 'rtf'
          : choice.kind === ClipKind.ImagePNG
            ? 'png'
            : 'text';
    const payloadBase64 = encodeBase64(choice.payload);
    const duplicate =
      choice.kind === ClipKind.Text
        ? this.history.some(
            (entry) =>
              entry.kind === 'text' &&
              (entry.clipKind === undefined || entry.clipKind === 'text') &&
              entry.text === text,
          )
        : this.history.some(
            (entry) => entry.kind === 'text' && entry.clipKind === clipKind && entry.payloadBase64 === payloadBase64,
          );
    if (duplicate) return false;
    const detection = detectClipboardSensitivity(clip);
    this.appendHistory({
      id: toHex(secureRandomBytes(16)),
      direction: 'local',
      kind: 'text',
      clipKind,
      payloadBase64,
      text: choice.historyText,
      atMs: Date.now(),
      from: t('common:this-device'),
      ...(detection.sensitive ? { sensitive: true, sensitiveRule: detection.rule } : {}),
    });
    return true;
  }

  /**
   * Send the current clipboard in its richest inline form (falls back to
   * text). Heuristically sensitive content is stored locally and never sent
   * from this ordinary send action.
   */
  async sendClipboardRich(): Promise<'sent' | 'saved-local'> {
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-sending'));
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    const clip = await nectoNative.readClipboard();
    if (!clip) throw new Error(t('services:runtime.clipboard-is-empty'));
    return this.sendClipboardSnapshot(clip);
  }

  /**
   * Send a clipboard snapshot the user confirmed. The foreground prompt uses
   * this so the exact previewed payload is sent even if the clipboard changes
   * while the dialog is open.
   */
  async sendClipboardSnapshot(clip: ClipboardRead): Promise<'sent' | 'saved-local'> {
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-sending'));
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state)
      throw new Error(t('services:runtime.pair-first'));
    if (clip.sensitive) throw new Error(t('common:the-system-marked-this-clipboard-content-as-sensitive-so-it-was'));
    if (detectClipboardSensitivity(clip).sensitive) {
      await this.captureLocalClipboardSnapshot(clip);
      return 'saved-local';
    }
    const choice = chooseClipboardContent(clip);
    if (!choice) throw new Error(t('services:runtime.theres-no-content-in-the-clipboard-to-send'));
    if (choice.kind === ClipKind.Text) {
      return (await this.sendText(clip.text ?? '')) === 'saved-local' ? 'saved-local' : 'sent';
    }
    const originalPrimary = this.primaryGroupId;
    const canSend = (group: MobileRuntimeGroup): boolean =>
      this.groupPeers(group).filter((peer) =>
        this.peerAllowsSend(toHex(peer.deviceId), contentTypeForClip(choice.kind, choice.payload)),
      ).length > 0 ||
      (group.kind === 'shared' && Boolean(this.session && this.phase === 'online'));
    let chosen: MobileRuntimeGroup | null = this.primaryGroup();
    if (chosen?.kind === 'shared' && this.phase !== 'online') {
      const local = this.groups.find((group) => group.kind === 'local' && this.groupPeers(group).length > 0);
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
    const beforeIds = new Set(this.history.map((entry) => entry.id));
    try {
      await this.sendClipboardSnapshotPrimary(clip, choice);
    } catch (error) {
      const failedEntry = this.history.find((item) => !beforeIds.has(item.id) && item.direction === 'out');
      if (
        chosen?.kind === 'local' &&
        error instanceof Error &&
        (error.message.startsWith(LAN_UNAVAILABLE_PREFIX) || error.message.startsWith(t(LAN_UNAVAILABLE_PREFIX)))
      ) {
        let eventIdHex = failedEntry?.id;
        let entry = failedEntry;
        if (!entry) {
          eventIdHex = toHex(secureRandomBytes(16));
          this.appendSentClip(eventIdHex, choice.kind, choice.payload, choice.historyText);
          entry = this.history.find((item) => item.id === eventIdHex);
        }
        if (entry) {
          const seq = chosen.state.nextSeq;
          chosen.state.nextSeq = Math.max(chosen.state.nextSeq, seq + 1);
          const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
          const allowedPeers = this.groupPeers(chosen).filter((peer) =>
            this.peerAllowsSend(toHex(peer.deviceId), contentTypeForClip(choice.kind, choice.payload)),
          );
          await this.queueLocalClip(
            chosen,
            choice.kind,
            choice.payload,
            choice.mime,
            preview,
            entry.id,
            entry.originId ?? entry.id,
            seq,
            allowedPeers,
          );
          entry.groupIds = [...new Set([...(entry.groupIds ?? []), this.groupHex(chosen)])];
          entry.originDevice = this.identity ? toHex(this.identity.deviceId) : undefined;
          entry.deliveryState = 'pending';
          this.ensureItemState(
            toHex(this.identity!.deviceId),
            entry.originId ?? entry.id,
            entry.contentId,
            this.groupHex(chosen),
          );
          this.primaryGroupId = originalPrimary;
          await this.persistGroups();
          await this.persistHistory();
          this.emit();
          return 'sent';
        }
      }
      this.primaryGroupId = originalPrimary;
      throw error;
    }
    const entry = this.history.find((item) => !beforeIds.has(item.id) && item.direction === 'out');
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
        const allowed = this.groupPeers(group).filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
        if (allowed.length === 0) continue;
        const seq = group.state.nextSeq;
        group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
        let deliveredAll = false;
        try {
          const sent = await this.sendClipToLANPeers(choice.kind, choice.payload, {
            mime: choice.mime,
            preview,
            groupId: decodeBase64(group.binding.groupId),
            eventId,
            originId,
            seq,
            peers: allowed,
          });
          if (sent) {
            deliveredAll = sent.failed.length === 0;
            this.appendSentClip(eventIdHex, choice.kind, choice.payload, choice.historyText);
            this.initOutgoingDelivery(eventIdHex, sent.deliveries, 'sending');
          }
        } catch (error) {
          console.warn('[necto] extra group rich clip fan-out failed', error);
        }
        if (!deliveredAll) {
          await this.queueLocalClip(
            group,
            choice.kind,
            choice.payload,
            choice.mime,
            preview,
            eventIdHex,
            toHex(originId),
            seq,
            allowed,
          );
        }
        const row = this.history.find((item) => item.id === eventIdHex);
        if (row) {
          row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
          this.ensureItemState(
            toHex(this.identity!.deviceId),
            row.originId ?? row.id,
            row.contentId,
            this.groupHex(group),
          );
        }
      }
    }
    this.primaryGroupId = originalPrimary;
    await this.persistGroups();
    if (eventIdHex) await this.persistHistory();
    this.emit();
    return 'sent';
  }

  private async sendClipboardSnapshotPrimary(
    clip: ClipboardRead,
    choice: NonNullable<ReturnType<typeof chooseClipboardContent>>,
  ): Promise<void> {
    const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
    const hubOnline = Boolean(this.session && this.phase === 'online');
    const peers = this.directSendPeers();
    const contentType = contentTypeForClip(choice.kind, choice.payload);
    const allowed = peers.filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
    if (peers.length > 0 && allowed.length === 0) {
      throw this.noAllowedSendError(contentType, peers);
    }
    const primary = this.primaryGroup();
    const groupKey = primary ? this.groupHex(primary) : undefined;
    const direct =
      allowed.length > 0
        ? await this.sendClipToLANPeers(choice.kind, choice.payload, {
            mime: choice.mime,
            preview,
          })
        : null;
    const hubSession = this.session;
    if (direct) {
      this.appendSentClip(direct.eventId, choice.kind, choice.payload, choice.historyText);
      this.initOutgoingDelivery(direct.eventId, direct.deliveries, 'sending');
      // LAN succeeded for some recipients but not all. Offer only the missed
      // recipients to the hub instead of forcing the whole content through
      // the server (or dropping the failed recipients).
      if (direct.failed.length > 0 && hubOnline && hubSession) {
        const failed = direct.failed.map((peer) => peer.deviceId.slice());
        const kind = choice.kind;
        const payload = choice.payload;
        try {
          await this.sendThroughHub(
            hubSession,
            { direction: 'out', kind: 'text', text: choice.historyText },
            (onQueued) =>
              hubSession.sendClip(kind, payload, {
                mime: choice.mime,
                preview,
                timeoutMs: 15_000,
                recipients: failed,
                onQueued,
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
          direction: 'out',
          kind: 'text',
          text: choice.historyText,
          ...(allowed.length > 0
            ? {
                deliveryPeers: pendingDeliveryPeers(
                  allowed.map((peer) => toHex(peer.deviceId)),
                  groupKey,
                ),
              }
            : {}),
          ...(kind !== ClipKind.Text
            ? {
                clipKind:
                  kind === ClipKind.HTML
                    ? 'html'
                    : kind === ClipKind.RTF
                      ? 'rtf'
                      : kind === ClipKind.ImagePNG
                        ? 'png'
                        : 'text',
                payloadBase64: encodeBase64(payload),
              }
            : {}),
        },
        (onQueued) =>
          hubSession.sendClip(kind, payload, {
            mime: choice.mime,
            preview,
            timeoutMs: 15_000,
            ...(peers.length > 0 ? { recipients: allowed.map((peer) => peer.deviceId.slice()) } : {}),
            onQueued,
          }),
        true,
      );
      return;
    }
    throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
  }

  /** Put a locally stored history entry back on the system clipboard. */
  async copyToClipboard(text: string): Promise<void> {
    if (!text) throw new Error(t('services:runtime.theres-no-text-to-copy'));
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    const written = await nectoNative.writeClipboard(text);
    if (!written) throw new Error(t('services:runtime.couldnt-write-to-the-system-clipboard-please-try-again-later'));
  }

  /** Copy a rich history row back to the OS clipboard using its saved payload. */
  async copyHistoryEntry(entry: HistoryEntry): Promise<void> {
    if (entry.kind === 'file') throw new Error(t('services:runtime.view-file-records-on-the-file-history-page'));
    if (entry.clipKind && entry.clipKind !== 'text' && entry.payloadBase64) {
      if (!nectoNative || typeof nectoNative.writeClipboardRich !== 'function') {
        throw new Error(t('services:runtime.this-version-doesnt-support-formatted-clipboard-content-update-n'));
      }
      const written = await nectoNative.writeClipboardRich(entry.clipKind, entry.payloadBase64, entry.text ?? null);
      if (!written) throw new Error(t('services:runtime.couldnt-write-to-the-system-clipboard-please-try-again-later'));
      return;
    }
    await this.copyToClipboard(entry.text ?? '');
  }

  /**
   * Explicitly publish one existing local history item once, including a
   * sensitive item that was intentionally kept local at capture time. The
   * original event_id/origin_id are reused so receivers update the same item
   * instead of creating a duplicate.
   */
  async confirmSendHistoryEntry(id: string): Promise<void> {
    if (this.paused) throw new Error(t('services:runtime.sync-is-paused-resume-sync-before-sending'));
    if (!this.binding || !this.hasActiveGroup() || !this.identity || !this.state) {
      throw new Error(t('services:runtime.pair-first'));
    }
    const entry = this.history.find((item) => item.id === id);
    if (!entry || entry.kind !== 'text') {
      throw new Error(t('services:runtime.only-a-local-clipboard-record-can-be-confirmed-sent'));
    }
    const self = toHex(this.identity.deviceId);
    if (entry.direction === 'in' || (entry.originDevice && entry.originDevice !== self)) {
      throw new Error(t('services:runtime.only-a-record-created-on-this-device-can-be-confirmed-sent'));
    }
    if (!/^[0-9a-f]{32}$/i.test(entry.id)) {
      throw new Error(t('services:runtime.this-clipboard-record-cant-be-resent'));
    }
    const clipKind = entry.clipKind ?? 'text';
    const kind =
      clipKind === 'html'
        ? ClipKind.HTML
        : clipKind === 'rtf'
          ? ClipKind.RTF
          : clipKind === 'png'
            ? ClipKind.ImagePNG
            : ClipKind.Text;
    let payload: Uint8Array;
    if (clipKind === 'text') {
      payload = new TextEncoder().encode(entry.text ?? '');
    } else {
      if (!entry.payloadBase64) {
        throw new Error(t('services:runtime.this-clipboard-record-has-no-inline-content-to-send'));
      }
      payload = decodeBase64(entry.payloadBase64);
    }
    if (payload.length === 0) {
      throw new Error(t('services:runtime.clipboard-content-is-empty'));
    }
    if (payload.length > INLINE_THRESHOLD) {
      throw new Error(t('services:runtime.this-clipboard-record-is-too-large-to-confirm-send-directly'));
    }
    const detection = this.detectClipboardPayloadSensitivity(clipKind, payload, entry.text);
    // A manual confirmation may send a sensitive record once, but ordinary
    // resends keep the same detection decision as every other send path.
    //
    // Known divergence, pinned by design I7 / §6.5: re-running the *live*
    // policy here means a rule added after capture can retroactively change
    // the `sensitive` flag an old record is sent out with. The desktop's
    // RepublishEvent (core/service/clip_sensitive.go) judges only the stored
    // marker, and the design standardises on that semantics. When this lands,
    // drop the re-detection and lock the behaviour with a shared vector.
    const sensitive = entry.sensitive === true || detection.sensitive;
    const contentType = contentTypeForClip(kind, payload);
    const eventId = fromHex(entry.id);
    const originHex = (entry.originId ?? entry.id).toLowerCase();
    const originId = fromHex(originHex);
    const mime =
      clipKind === 'html'
        ? 'text/html'
        : clipKind === 'rtf'
          ? 'text/rtf'
          : clipKind === 'png'
            ? 'image/png'
            : 'text/plain';
    const preview = entry.text ? [...entry.text].slice(0, 200).join('') : undefined;
    const deliveries: { eventId: string; peerId: string; groupId?: string }[] = [];
    const sentGroups: string[] = [];
    let delivered = false;
    let lastError: unknown;
    for (const group of this.activeGroups()) {
      const peers = this.groupPeers(group).filter((peer) => this.peerAllowsSend(toHex(peer.deviceId), contentType));
      if (peers.length === 0) continue;
      const seq = group.state.nextSeq;
      group.state.nextSeq = Math.max(group.state.nextSeq, seq + 1);
      const groupKey = this.groupHex(group);
      const groupBytes = decodeBase64(group.id);
      let groupDelivered = false;
      try {
        if (group.kind === 'shared' && this.session && this.phase === 'online') {
          await this.session.sendClip(kind, payload, {
            mime,
            preview,
            sensitive,
            groupId: groupBytes,
            eventId,
            originId,
            seq,
            timeoutMs: 15_000,
            recipients: peers.map((peer) => peer.deviceId.slice()),
          });
          for (const peer of peers) {
            deliveries.push({ eventId: entry.id, peerId: toHex(peer.deviceId), groupId: groupKey });
          }
          groupDelivered = true;
        } else {
          const sent = await this.sendClipToLANPeers(kind, payload, {
            mime,
            preview,
            sensitive,
            groupId: groupBytes,
            eventId,
            originId,
            seq,
            peers,
          });
          if (sent && sent.failed.length < peers.length) {
            deliveries.push(...sent.deliveries);
            groupDelivered = true;
          }
        }
      } catch (error) {
        lastError = error;
      }
      if (groupDelivered) {
        delivered = true;
        sentGroups.push(groupKey);
      }
    }
    if (!delivered) {
      throw lastError ?? new Error(t('services:runtime.no-paired-device-can-receive-this-content-right-now'));
    }
    entry.direction = 'out';
    entry.originId = originHex;
    entry.originDevice = self;
    entry.sensitive = sensitive || undefined;
    if (sensitive) entry.sensitiveRule = entry.sensitiveRule ?? detection.rule;
    entry.groupIds = [...new Set([...(entry.groupIds ?? []), ...sentGroups])];
    for (const groupKey of sentGroups) {
      this.ensureItemState(self, originHex, entry.contentId, groupKey);
    }
    this.initOutgoingDelivery(entry.id, deliveries, 'sending');
    await this.persistGroups();
    await this.persistHistory();
    this.emit();
  }

  /**
   * Broadcast one local item-state action to every authenticated session.
   * Each envelope carries the same action_id so receivers apply it once even
   * when the item is present in several groups.
   */
  private async sendItemStateToGroup(group: MobileRuntimeGroup, message: ItemState): Promise<boolean> {
    const groupId = decodeBase64(group.binding.groupId);
    const sessions = new Set<DeviceSession>();
    const members = new Set(this.groupPeers(group).map((peer) => toHex(peer.deviceId)));
    if (group.kind === 'shared' && this.session) sessions.add(this.session);
    for (const session of this.directSessions) {
      if (!members.has(toHex(session.hub.deviceId))) continue;
      if (group.kind === 'local' && this.directSessionOrigins.get(session) === 'relay') continue;
      sessions.add(session);
    }
    let delivered = false;
    await Promise.all(
      [...sessions].map(async (session) => {
        try {
          await session.sendItemState(message, { timeoutMs: 15_000, groupId });
          delivered = true;
        } catch {
          // Retried by the next local action/reconnect; state is also persisted.
        }
      }),
    );
    return delivered;
  }

  /** Queue one ItemState copy for a group in the item's durable outbox. */
  private queueItemStateCopy(state: MobileItemState, groupId: string, message: ItemState): void {
    const groupKey = canonicalGroupKey(groupId);
    const actionId = toHex(message.actionId);
    if (!state.outbox) state.outbox = [];
    if (state.outbox.some((entry) => entry.groupId === groupKey && entry.actionId === actionId)) return;
    state.outbox.push({
      groupId: groupKey,
      actionId,
      op: message.op,
      lamport: Number(message.lamport),
      actor: toHex(message.actor),
      expiresAtMs: Date.now() + ITEM_STATE_TTL_MS,
    });
  }

  /** Replay the current winning state after an item first appears in a group. */
  private async resendCurrentItemStateToGroup(state: MobileItemState, groupId: string): Promise<void> {
    if (!this.groupByAnyId(groupId)) return;
    const originId = fromHex(state.originId);
    const originDevice = fromHex(state.originDevice);
    if (state.pinLamport > 0 && state.pinAction) {
      this.queueItemStateCopy(state, groupId, {
        originId,
        originDevice,
        op: state.pinned ? ItemStateOp.Pin : ItemStateOp.Unpin,
        lamport: state.pinLamport,
        actor: fromHex(state.pinActor),
        actionId: fromHex(state.pinAction),
      });
    }
    if (state.deleted && state.deleteAction) {
      this.queueItemStateCopy(state, groupId, {
        originId,
        originDevice,
        op: ItemStateOp.Delete,
        lamport: state.deleteLamport,
        actor: fromHex(state.deleteActor),
        actionId: fromHex(state.deleteAction),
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
              originId,
              originDevice,
              op: copy.op,
              lamport: copy.lamport,
              actor: fromHex(copy.actor),
              actionId: fromHex(copy.actionId),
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
          state.outbox = state.outbox?.filter((entry) => !processed.has(entry));
        }
      }
      if (changed) this.persistItemStates();
      return delivered;
    })().finally(() => {
      this.itemStateFlushPromise = null;
    });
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
      originId,
      originDevice,
      op,
      lamport,
      actor: this.identity.deviceId.slice(),
      actionId: secureRandomBytes(16),
    };
    this.applyItemStateAction(itemState, {
      op,
      lamport,
      actor: toHex(state.actor),
      actionId: toHex(state.actionId),
    });
    // State never widens item.groups. If an old row has no recorded group,
    // keep the change local instead of backfilling every group.
    const targetGroups = this.activeGroups().filter((group) => itemState.groups.includes(this.groupHex(group)));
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
    const entry = this.history.find((item) => item.id === id);
    if (!entry) return;
    const pinned = !entry.pinned;
    this.history = this.history.map((item) => (item.id === id ? { ...item, pinned } : item));
    await this.persistHistory();
    this.emit();
    try {
      const synced = await this.broadcastItemState(entry, pinned ? ItemStateOp.Pin : ItemStateOp.Unpin);
      if (!synced) throw new Error('no session');
    } catch {
      this.error = pinned
        ? t('services:runtime.pin-saved-on-this-device-but-it-couldnt-be-synced-to-other-devic')
        : t('services:runtime.unpinning-was-saved-on-this-device-but-couldnt-be-synced-to-othe');
      this.emit();
    }
  }

  /** Delete one local history row; this does not affect messages already delivered. */
  async removeHistoryEntry(id: string): Promise<void> {
    const entry = this.history.find((item) => item.id === id);
    if (!entry) return;
    const discardedShares =
      entry.kind === 'file' && entry.direction === 'out'
        ? this.discardPendingShareTasks(new Set([(entry.originId ?? entry.id).toLowerCase()]))
        : [];
    const next = this.history.filter((item) => item.id !== id);
    this.history = next;
    await this.persistHistory();
    this.emit();
    await this.deleteDiscardedSharedFiles(discardedShares);
    try {
      const synced = await this.broadcastItemState(entry, ItemStateOp.Delete);
      if (!synced) throw new Error('no session');
    } catch {
      this.error = t('services:runtime.deleted-on-this-device-but-other-devices-couldnt-be-notified');
      this.emit();
    }
  }

  /** Clear unpinned clipboard history while keeping file records and pins. */
  async clearTextHistory(): Promise<number> {
    const removed = this.history.filter((entry) => entry.kind === 'text' && !entry.pinned).length;
    if (removed === 0) return 0;
    this.history = this.history.filter((entry) => entry.kind === 'file' || entry.pinned);
    await this.persistHistory();
    this.emit();
    return removed;
  }

  /** Clear all unpinned local content records; saved files stay on disk. */
  async clearUnpinnedHistory(): Promise<number> {
    const removedEntries = this.history.filter((entry) => !entry.pinned);
    const removed = removedEntries.length;
    if (removed === 0) return 0;
    let itemStatesChanged = false;
    for (const entry of removedEntries) {
      if (entry.kind !== 'file') continue;
      const state = this.ensureHistoryItemState(entry);
      if (state && !state.locallyHidden) {
        state.locallyHidden = true;
        itemStatesChanged = true;
      }
    }
    const origins = new Set<string>();
    for (const entry of removedEntries) {
      if (entry.kind === 'file' && entry.direction === 'out') {
        origins.add((entry.originId ?? entry.id).toLowerCase());
      }
    }
    const discardedShares = this.discardPendingShareTasks(origins);
    this.history = this.history.filter((entry) => entry.pinned);
    if (itemStatesChanged) this.persistItemStates();
    await this.persistHistory();
    this.emit();
    await this.deleteDiscardedSharedFiles(discardedShares);
    return removed;
  }

  private shareTargetName(peerId: string): string {
    const device = this.snapshotDevices().find((candidate) => toHex(candidate.deviceId) === peerId);
    return device ? peerDisplayName(device) : peerId.slice(0, 8);
  }

  private sharePeerNeedsSend(originHex: string, peerId: string): boolean {
    const item = this.fileTransfers.find(
      (candidate) => candidate.direction === 'out' && candidate.originId === originHex,
    );
    if (item) {
      const target = item.targets.find((candidate) => candidate.peerId === peerId);
      if (!target) return true;
      return (
        target.state === 'pending' || (target.state === 'sending' && target.retryCount > 0 && target.nextTryMs > 0)
      );
    }
    const state = this.history.find((entry) => entry.kind === 'file' && entry.originId === originHex)?.deliveryPeers?.[
      peerId
    ]?.state;
    return (
      state !== 'delivered' &&
      state !== 'sending' &&
      state !== 'rejected' &&
      state !== 'declined' &&
      state !== 'cancelled' &&
      state !== 'failed' &&
      state !== 'expired' &&
      state !== 'partial_expired' &&
      state !== 'skipped'
    );
  }

  private hasPendingShareTargets(originHex: string): boolean {
    return this.activeGroups().some((group) =>
      this.groupPeers(group).some(
        (peer) =>
          this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
          this.sharePeerNeedsSend(originHex, toHex(peer.deviceId)),
      ),
    );
  }

  private markShareTargetsSending(originHex: string, peerIds: string[], via: 'lan' | 'server' = 'lan'): void {
    for (const peerId of peerIds) {
      this.setSharedFilePeerDelivery(originHex, peerId, 'sending');
      const ids = this.ledgerTransferIdsFor(originHex, peerId);
      const ledger = this.transferLedger;
      if (!ledger?.available || ids.length === 0) continue;
      const now = Date.now();
      for (const transferId of ids) {
        void ledger
          .listTargets(transferId)
          .then(async (targets) => {
            const target = targets.find((candidate) => candidate.peerId === encodeBase64(fromHex(peerId)));
            if (!target) return;
            if (
              target.route !== (via === 'lan' ? 'lan' : 'hub') &&
              target.routeEpoch > 0 &&
              target.state !== 'pending' &&
              target.state !== 'sending'
            )
              return;
            await ledger.setTargetState(transferId, target.peerId, 'sending', '', now).catch(() => false);
            await this.refreshFileTransfers();
          })
          .catch(() => undefined);
      }
    }
    this.emit();
  }

  /** Persist transfer-level byte progress reported by the hub/stream send. */
  private updateFileTransferProgress(originHex: string, uploadedBytes: number): void {
    const ledger = this.transferLedger;
    if (!ledger?.available) return;
    const item = this.fileTransfers.find(
      (candidate) => candidate.direction === 'out' && candidate.originId === originHex,
    );
    const ids = (item?.transferIds ?? []).map((id) => encodeBase64(fromHex(id)));
    if (ids.length === 0) return;
    const bounded = Math.max(item?.bytesDone ?? 0, Math.max(0, uploadedBytes));
    if (item && bounded <= item.bytesDone) return;
    const now = Date.now();
    void Promise.all(
      ids.map(async (id) => {
        const changed = await ledger.updateTransferProgress(id, bounded, now).catch(() => false);
        if (changed) await ledger.touchTransferProgress(id, now).catch(() => 0);
        return changed;
      }),
    ).then(() => this.refreshFileTransfers().catch(() => undefined));
  }

  private updateShareTargetProgress(originHex: string, peerId: string, uploadedBytes: number): void {
    const item = this.fileTransfers.find(
      (candidate) => candidate.direction === 'out' && candidate.originId === originHex,
    );
    const target = item?.targets.find((candidate) => candidate.peerId === peerId);
    if (!item || !target) return;
    if (isTerminalDeliveryState(target.state)) return;
    const bounded = Math.max(target.bytesDone, Math.min(item.size, uploadedBytes));
    const record = this.history.find((entry) => entry.kind === 'file' && entry.originId === originHex)?.deliveryPeers?.[
      peerId
    ];
    if (bounded <= (record?.bytesDone ?? 0)) return;
    this.updateShareTargetHistoryBytes(originHex, peerId, bounded);
    const ledger = this.transferLedger;
    // Derive the transfer ids from the durable projection instead of the
    // process-local plan index: after a restart pendingLedgerTargets is empty
    // and resumed per-target progress would otherwise never be accounted.
    const transfers = ledger?.available ? this.ledgerTransferIdsFor(originHex, peerId) : [];
    if (ledger && transfers.length > 0) {
      const peerBytes = encodeBase64(fromHex(peerId));
      const now = Date.now();
      void Promise.all(
        transfers.map((transferId) =>
          ledger.updateTargetProgress(transferId, peerBytes, bounded, now).catch(() => false),
        ),
      ).then(() => this.refreshFileTransfers().catch(() => undefined));
    }
  }

  /** Keep the history-facing delivery model on the same byte truth as the live card and ledger. */
  private updateShareTargetHistoryBytes(originHex: string, peerId: string, bytes: number): void {
    let changed = false;
    this.history = this.history.map((entry) => {
      if (entry.kind !== 'file' || entry.originId !== originHex || !entry.deliveryPeers?.[peerId]) {
        return entry;
      }
      const current = entry.deliveryPeers[peerId];
      const bounded = Math.max(0, Math.min(entry.size ?? bytes, bytes));
      if ((current.bytesDone ?? 0) >= bounded) return entry;
      changed = true;
      const peers = { ...entry.deliveryPeers, [peerId]: { ...current, bytesDone: bounded } };
      return { ...entry, deliveryPeers: peers };
    });
    if (changed) {
      this.emit();
    }
  }

  private ensureServerUploadState(
    originHex: string,
    group: MobileRuntimeGroup,
    size: number,
  ): HistoryEntry['serverUpload'] | undefined {
    const entry = this.history.find((candidate) => candidate.kind === 'file' && candidate.originId === originHex);
    if (!entry) return undefined;
    const groupId = this.groupHex(group);
    let epoch = 0;
    for (const key of group.state.keys) {
      if (key.epoch > epoch) epoch = key.epoch;
    }
    const existing = entry.serverUpload;
    if (existing && existing.groupId === groupId && existing.epoch === epoch && existing.uploadedBytes <= size) {
      return existing;
    }
    const state = {
      groupId,
      epoch,
      transferId: toHex(secureRandomBytes(16)),
      createdAtMs: Date.now(),
      uploadedBytes: 0,
    };
    entry.serverUpload = state;
    void this.persistHistory();
    return state;
  }

  private setServerUploadProgress(_state: NonNullable<HistoryEntry['serverUpload']>, _size: number): void {
    // Upload progress lives on the durable transfer row; the ledger projection
    // is the only UI source (no separate in-memory share card).
  }

  private clearShareTransfer(_itemID?: string): void {
    for (const controller of this.sharePeerAborts.values()) controller.abort();
    this.sharePeerAborts.clear();
    this.activeShareOriginHex = null;
    this.emit();
  }

  /** Cancel one logical file item (or everything active when no key is given). */
  cancelFileTransfer(itemKey?: string): void {
    const ledger = this.transferLedger;
    const wanted = itemKey?.toLowerCase();
    const items = this.fileTransfers.filter(
      (item) =>
        item.direction === 'out' &&
        (!wanted || item.originId === wanted || item.transferId === wanted || item.transferIds.includes(wanted)),
    );
    const now = Date.now();
    const writes: Promise<boolean>[] = [];
    for (const item of items) {
      for (const target of item.targets) {
        if (isTerminalDeliveryState(target.state)) continue;
        const peer = encodeBase64(fromHex(target.peerId));
        for (const transferId of target.transferIds) {
          if (ledger?.available) {
            writes.push(
              ledger
                .setTargetState(encodeBase64(fromHex(transferId)), peer, 'cancelled', 'cancelled', now)
                .catch(() => false),
            );
          }
        }
        this.sharePeerAborts.get(target.peerId)?.abort();
      }
      if (!itemKey || item.originId === wanted || item.transferId === wanted) {
        if (this.activeShareOriginHex === item.originId) this.shareAbort?.abort();
      }
    }
    void Promise.all(writes).then(async () => {
      if (writes.length > 0) await this.settleTerminalLedgerTransfers().catch(() => undefined);
      await this.refreshFileTransfers().catch(() => undefined);
    });
    this.emit();
  }

  /** Cancels the active outgoing file share; kept as a compatibility alias. */
  cancelShareTransfer(): void {
    if (this.activeShareOriginHex) this.cancelFileTransfer(this.activeShareOriginHex);
    else this.cancelFileTransfer();
  }

  /** Cancel only this recipient; other targets in the same transfer continue. */
  cancelFileTarget(transferIdOrOrigin: string, peerId: string): void {
    const ledger = this.transferLedger;
    const wanted = transferIdOrOrigin.toLowerCase();
    const item = this.fileTransfers.find(
      (candidate) =>
        candidate.direction === 'out' && (candidate.originId === wanted || candidate.transferIds.includes(wanted)),
    );
    if (!item) return;
    const target = item.targets.find((candidate) => candidate.peerId === peerId);
    if (!target || isTerminalDeliveryState(target.state)) return;
    const peer = encodeBase64(fromHex(peerId));
    const now = Date.now();
    const writes: Promise<boolean>[] = [];
    for (const transferId of target.transferIds) {
      if (ledger?.available) {
        writes.push(
          ledger
            .setTargetState(encodeBase64(fromHex(transferId)), peer, 'cancelled', 'cancelled', now)
            .catch(() => false),
        );
      }
    }
    this.sharePeerAborts.get(peerId)?.abort();
    void Promise.all(writes).then(async () => {
      if (writes.length > 0) await this.settleTerminalLedgerTransfers().catch(() => undefined);
      await this.refreshFileTransfers().catch(() => undefined);
    });
    this.emit();
  }

  /** Kept as a compatibility alias for the previous in-memory UI action. */
  cancelShareTarget(transferId: string, peerId: string): void {
    this.cancelFileTarget(transferId, peerId);
  }

  /**
   * Manually retry one failed recipient. Mirrors the desktop RetryFileTarget:
   * the target is reset to a fresh pending attempt (retry counter and route
   * cleared) and the normal due-target router re-runs LAN-first/hub selection
   * with the same transfer_id/manifest/file_key/chunks.
   */
  async retryFileTarget(transferIdOrOrigin: string, peerId: string): Promise<boolean> {
    const ledger = this.transferLedger;
    if (!ledger?.available) return false;
    const wanted = transferIdOrOrigin.toLowerCase();
    const item = this.fileTransfers.find(
      (candidate) =>
        candidate.direction === 'out' && (candidate.originId === wanted || candidate.transferIds.includes(wanted)),
    );
    if (!item) return false;
    const target = item.targets.find((candidate) => candidate.peerId === peerId);
    if (!target || target.state !== 'failed') return false;
    const peer = encodeBase64(fromHex(peerId));
    const now = Date.now();
    let reset = false;
    for (const transferIdHex of target.transferIds) {
      const transferId = encodeBase64(fromHex(transferIdHex));
      const changed = await ledger.resetTargetManual(transferId, peer, now).catch(() => false);
      if (!changed) continue;
      reset = true;
      const row = await ledger.getTransfer(transferId).catch(() => null);
      if (row && row.direction === 'out') {
        await ledger
          .saveTransfer({
            ...row,
            state: 'active',
            updatedAtMs: now,
            error: undefined,
          })
          .catch(() => undefined);
      }
    }
    if (!reset) return false;
    await this.refreshFileTransfers().catch(() => undefined);
    this.emit();
    await this.resumeLedgerOutgoingTransfers(this.session, true);
    return true;
  }

  /** Decline one incoming file on the device that is receiving it. */
  async declineIncomingTransfer(id: string): Promise<boolean> {
    if (!/^[0-9a-f]{32}$/.test(id)) return false;
    const transferId = fromHex(id);
    const sessions = new Set<DeviceSession>();
    if (this.session) sessions.add(this.session);
    for (const direct of this.directSessions) sessions.add(direct);
    for (const session of sessions) {
      try {
        if (await session.declineIncomingFile(transferId)) {
          this.declinedFileTransferIds.add(id);
          if (this.declinedFileTransferIds.size > 500) {
            this.declinedFileTransferIds = new Set([...this.declinedFileTransferIds].slice(-500));
          }
          await AsyncStorage.setItem(
            DECLINED_FILE_TRANSFERS_KEY,
            JSON.stringify([...this.declinedFileTransferIds]),
          ).catch(() => undefined);
          return true;
        }
      } catch (error) {
        console.warn('[necto] decline incoming file failed', error);
      }
    }
    return false;
  }

  /**
   * Read a queued share in bounded slices. The native module copies the URI
   * into its inbox first; videos are far too large to pass through the bridge
   * as one base64 value.
   */
  private async readSharedFileBytes(item: PendingShare): Promise<Uint8Array> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
    if (nectoNative.readSharedFileChunk && Number.isSafeInteger(item.size) && item.size > 0) {
      const bytes = new Uint8Array(item.size);
      let offset = 0;
      while (offset < item.size) {
        const length = Math.min(SHARED_FILE_CHUNK_BYTES, item.size - offset);
        const base64 = await nectoNative.readSharedFileChunk(item.id, offset, length);
        if (!base64) break;
        const chunk = decodeBase64(base64);
        if (chunk.length === 0) break;
        if (offset + chunk.length > item.size)
          throw new Error(t('services:runtime.the-shared-files-content-has-changed-share-it-again'));
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== item.size)
        throw new Error(t('services:runtime.couldnt-read-the-shared-file-completely-please-share-it-again'));
      return bytes;
    }
    return decodeBase64(await nectoNative.readSharedFile(item.id));
  }

  private async *readSharedFileChunks(item: PendingShare): AsyncGenerator<Uint8Array> {
    if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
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
      if (offset + chunk.length > item.size)
        throw new Error(t('services:runtime.the-shared-files-content-has-changed-share-it-again'));
      yield chunk;
      offset += chunk.length;
    }
    if (offset !== item.size)
      throw new Error(t('services:runtime.couldnt-read-the-shared-file-completely-please-share-it-again'));
  }

  private async sharedFileContentId(item: PendingShare): Promise<Uint8Array> {
    if (typeof nectoNative?.hashSharedFile === 'function') {
      const result = await nectoNative.hashSharedFile(item.id);
      const contentId = decodeBase64(result.contentId);
      if (contentId.length !== 32 || result.size !== item.size) {
        throw new Error(t('services:runtime.the-shared-files-content-has-changed-share-it-again'));
      }
      return contentId;
    }
    // Compatibility with older Android builds: bounded reads + JS BLAKE3.
    // This is slow for large videos (about 43s per 100MB on Hermes).
    const hasher = blobIdHasher();
    for await (const chunk of this.readSharedFileChunks(item)) hasher.update(chunk);
    return hasher.digest();
  }

  private nativeFileEncoderAvailable(): boolean {
    return Boolean(
      nectoNative?.prepareSharedFile &&
      nectoNative.nextPreparedFileFrame &&
      nectoNative.finishPreparedFile &&
      nectoNative.closePreparedFile,
    );
  }

  private nativeDirectFileEncoderAvailable(): boolean {
    return (
      this.nativeFileEncoderAvailable() &&
      typeof nectoNative?.prepareSharedFileManifest === 'function' &&
      typeof quicBridge?.uploadPreparedFile === 'function'
    );
  }

  private sendSharedFileNatively(
    session: DeviceSession,
    item: PendingShare,
    name: string,
    onBytesProgress: (uploadedBytes: number, totalBytes: number) => void,
    signal: AbortSignal,
    recipients?: Uint8Array[],
    options?: {
      originId?: Uint8Array;
      contentId?: Uint8Array;
      fileKey?: Uint8Array;
      groupId?: Uint8Array;
      serverUpload?: HistoryEntry['serverUpload'];
      fileUploadIdentity?: { transferId: Uint8Array; createdAtMs: number };
    },
  ): Promise<SendFileResult> {
    const native = nectoNative;
    if (
      !native?.prepareSharedFile ||
      !native.nextPreparedFileFrame ||
      !native.finishPreparedFile ||
      !native.closePreparedFile
    ) {
      return Promise.reject(
        new Error(t('services:runtime.this-version-doesnt-support-native-share-encoding-update-necto')),
      );
    }
    const parseManifestResult = (raw: string) => {
      let parsed: { manifest?: unknown; chunkCount?: unknown; size?: unknown };
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(t('services:runtime.couldnt-generate-the-native-share-file-descriptor'));
      }
      if (
        typeof parsed.manifest !== 'string' ||
        typeof parsed.chunkCount !== 'number' ||
        typeof parsed.size !== 'number'
      ) {
        throw new Error(t('services:runtime.couldnt-generate-the-native-share-file-descriptor'));
      }
      return {
        manifest: decodeBase64(parsed.manifest),
        chunkCount: parsed.chunkCount,
        size: parsed.size,
      };
    };
    return session.sendPreparedFile(
      async ({ transferId, epoch: _epoch, groupKey: _groupKey, fileKey, contentId }) => {
        const prepared = await native.prepareSharedFile!(
          item.id,
          encodeBase64(fileKey),
          encodeBase64(contentId),
          encodeBase64(transferId),
        );
        return {
          size: prepared.size,
          async nextFrame() {
            const raw = await native.nextPreparedFileFrame!(prepared.handle);
            if (!raw) return null;
            let parsed: { frame?: unknown; plainLen?: unknown };
            try {
              parsed = JSON.parse(raw);
            } catch {
              throw new Error(t('services:runtime.couldnt-read-native-share-chunks'));
            }
            if (typeof parsed.frame !== 'string' || typeof parsed.plainLen !== 'number') {
              throw new Error(t('services:runtime.couldnt-read-native-share-chunks'));
            }
            return { frame: decodeBase64(parsed.frame), plainLen: parsed.plainLen };
          },
          async finish(meta) {
            const raw = await native.finishPreparedFile!(
              prepared.handle,
              meta.name,
              meta.mime ?? '',
              meta.epoch,
              meta.createdAtMs,
            );
            return parseManifestResult(raw);
          },
          async prepareManifest(meta) {
            if (!native.prepareSharedFileManifest) {
              throw new Error(t('services:runtime.this-version-doesnt-support-native-share-encoding-update-necto'));
            }
            const raw = await native.prepareSharedFileManifest(
              item.id,
              encodeBase64(fileKey),
              encodeBase64(contentId),
              encodeBase64(transferId),
              meta.name,
              meta.mime ?? '',
              meta.epoch,
              meta.createdAtMs,
            );
            return parseManifestResult(raw);
          },
          async uploadDirect(transport, ctx) {
            const upload = transport.uploadPreparedFile;
            if (typeof upload !== 'function') return null;
            let timer: ReturnType<typeof setInterval> | null = null;
            const readProgress = nectoNative?.preparedFileUploadProgress;
            if (readProgress) {
              let lastBytes = -1;
              let lastProgressAt = Date.now();
              let stallClosed = false;
              timer = setInterval(() => {
                void readProgress
                  .call(nectoNative, prepared.handle)
                  .then((progress) => {
                    const now = Date.now();
                    if (progress.uploadedBytes !== lastBytes) {
                      lastBytes = progress.uploadedBytes;
                      lastProgressAt = now;
                    }
                    ctx.onBytesProgress?.(progress.uploadedBytes, prepared.size);
                    // The native QUIC writer has no write timeout: if the receiver
                    // stops extending the stream window, this upload blocks forever
                    // and the share card freezes. Drop that stalled session so the
                    // existing per-device retry redials and resumes from have.
                    if (!stallClosed && now - lastProgressAt >= DIRECT_UPLOAD_STALL_MS) {
                      stallClosed = true;
                      try {
                        if (typeof transport.abort === 'function') transport.abort();
                        else transport.close();
                      } catch {
                        /* best effort */
                      }
                    }
                  })
                  .catch(() => undefined);
              }, 500);
            }
            try {
              return await upload.call(transport, prepared.handle, { signal: ctx.signal });
            } finally {
              if (timer !== null) clearInterval(timer);
            }
          },
          close: () => native.closePreparedFile!(prepared.handle).catch(() => undefined),
        };
      },
      name,
      {
        mime: item.mime,
        timeoutMs: SHARED_FILE_TIMEOUT_MS,
        onBytesProgress,
        signal,
        ...(recipients ? { recipients } : {}),
        ...(options?.originId ? { originId: options.originId } : {}),
        ...(options?.contentId ? { contentId: options.contentId } : {}),
        ...(options?.fileKey ? { fileKey: options.fileKey } : {}),
        ...(options?.groupId ? { groupId: options.groupId } : {}),
        onFilePlanned: this.onFilePlanned,
        onFileFinished: this.onFileFinished,
        ...(options?.serverUpload
          ? {
              transferId: fromHex(options.serverUpload.transferId),
              fileCreatedAtMs: options.serverUpload.createdAtMs,
              uploadResumeBytes: options.serverUpload.uploadedBytes,
            }
          : {}),
        ...(options?.fileUploadIdentity
          ? {
              transferId: options.fileUploadIdentity.transferId,
              fileCreatedAtMs: options.fileUploadIdentity.createdAtMs,
            }
          : {}),
      },
    );
  }

  /** Push pending ACTION_SEND / quick-tile items via server or the LAN fallback. */
  async drainPendingShares(): Promise<void> {
    if (this.drainingShares || !nectoNative || !this.binding || !this.hasActiveGroup() || this.paused) return;
    this.drainingShares = true;
    try {
      for (;;) {
        const item = await nectoNative.takePendingShare();
        if (!item) break;
        if (this.suppressedShareIds.delete(item.id)) {
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
          continue;
        }
        let shareController: AbortController | null = null;
        let sharedFileOriginHex: string | null = null;
        try {
          if (item.kind === 'text' && item.text) {
            await this.sendText(item.text);
          } else if (item.kind === 'file') {
            const name = item.name || 'shared-file';
            const controller = new AbortController();
            shareController = controller;
            this.shareAbort = controller;
            const fileOriginId = this.shareOriginFor(item.id);
            const fileKey = secureRandomBytes(32);
            const fileOriginHex = toHex(fileOriginId);
            sharedFileOriginHex = fileOriginHex;
            this.activeShareOriginHex = fileOriginHex;
            this.rememberSharedFile(item, fileOriginHex, 'pending');
            this.initializeSharedFileDelivery(fileOriginHex);
            let fileBytes: Uint8Array | null = null;
            let primaryContentId: Uint8Array | null = null;
            let primaryGroupId: string | undefined;
            let filePartialFailure = false;
            try {
              const onBytesProgress = (uploadedBytes: number) =>
                this.updateFileTransferProgress(fileOriginHex, uploadedBytes);
              const onPeerResult: (
                peer: DevicePeerRecord,
                state: 'delivered' | 'pending' | 'rejected',
                error?: unknown,
              ) => void = (peer, state, error) => {
                this.setSharedFilePeerDelivery(
                  fileOriginHex,
                  toHex(peer.deviceId),
                  state,
                  state === 'rejected' ? sharedFileRejectionReason(error) : undefined,
                );
              };
              const onPeerStart = (peer: DevicePeerRecord) => {
                this.markShareTargetsSending(fileOriginHex, [toHex(peer.deviceId)]);
              };
              const onPeerBytesProgress = (peer: DevicePeerRecord, uploadedBytes: number) => {
                this.updateShareTargetProgress(fileOriginHex, toHex(peer.deviceId), uploadedBytes);
              };
              const markRemainingDelivered = (
                peers: DevicePeerRecord[],
                result: { failed?: DevicePeerRecord[]; rejected?: DevicePeerRecord[] } | null | undefined,
              ) => {
                const failedIds = new Set((result?.failed ?? []).map((peer) => toHex(peer.deviceId)));
                const rejectedIds = new Set((result?.rejected ?? []).map((peer) => toHex(peer.deviceId)));
                for (const peer of peers) {
                  const peerId = toHex(peer.deviceId);
                  if (failedIds.has(peerId) || rejectedIds.has(peerId)) continue;
                  onPeerResult(peer, 'delivered');
                }
              };
              if (this.session && this.phase === 'online') {
                const nativeDirect = this.nativeDirectFileEncoderAvailable();
                const allPeers = this.directSendPeers();
                const primaryGroup = this.primaryGroup();
                primaryGroupId = primaryGroup?.id;
                if (!primaryContentId) {
                  const knownContentId = this.history.find(
                    (entry) => entry.kind === 'file' && entry.originId === fileOriginHex,
                  )?.contentId;
                  if (knownContentId) primaryContentId = fromHex(knownContentId);
                }
                // content_id is the stable plaintext BLAKE3 item identity, not
                // a per-attempt nonce. Compute it before any prepared/stream
                // send so a LAN failure and retry reuse exactly the same id.
                if (!primaryContentId) {
                  primaryContentId = await this.sharedFileContentId(item);
                }
                const allAllowedFilePeers = allPeers.filter((peer) =>
                  this.peerAllowsSend(toHex(peer.deviceId), ContentType.File),
                );
                const allowedPeers = (primaryGroup ? this.groupPeers(primaryGroup) : allPeers).filter(
                  (peer) =>
                    this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
                    this.sharePeerNeedsSend(fileOriginHex, toHex(peer.deviceId)),
                );
                if (allAllowedFilePeers.length === 0 && allPeers.length > 0) {
                  const blocked = this.noAllowedSendError(ContentType.File, allPeers);
                  (blocked as Error & { terminal?: boolean }).terminal = true;
                  throw blocked;
                }
                let failedPeers: DevicePeerRecord[] | null;
                if (allowedPeers.length > 0 && this.settings.lanEnabled !== false) {
                  try {
                    if (!nativeDirect) {
                      fileBytes = await this.readSharedFileBytes(item);
                      primaryContentId = blobId(fileBytes);
                    }
                    const direct = await this.sendFileToLANPeers(
                      fileBytes,
                      name,
                      item.mime,
                      onBytesProgress,
                      controller.signal,
                      {
                        peers: allowedPeers,
                        originId: fileOriginId,
                        preparedItem: nativeDirect ? item : undefined,
                        contentId: primaryContentId ?? undefined,
                        fileKey,
                        onPeerStart,
                        onPeerBytesProgress,
                        onPeerResult,
                      },
                    );
                    if (!primaryContentId && direct.blobId) {
                      primaryContentId = direct.blobId.slice();
                    }
                    failedPeers = direct.failed;
                    markRemainingDelivered(allowedPeers, direct);
                  } catch (error) {
                    if (controller.signal.aborted) throw error;
                    if (isTerminalFileRejection(error)) throw error;
                    // No LAN recipient accepted: retry all allowed peers via
                    // the hub. A receiver's structured FileAccept rejection
                    // must not be retried, so only transient errors belong
                    // here (the direct helper throws the generic LAN error
                    // for a terminal rejection today; see below).
                    failedPeers = allowedPeers.filter((peer) =>
                      this.sharePeerNeedsSend(fileOriginHex, toHex(peer.deviceId)),
                    );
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
                  const recipients =
                    failedPeers === null ? undefined : failedPeers.map((peer) => peer.deviceId.slice());
                  const serverUpload =
                    failedPeers && primaryGroup?.kind === 'shared'
                      ? this.ensureServerUploadState(fileOriginHex, primaryGroup, item.size)
                      : undefined;
                  if (serverUpload) {
                    this.setServerUploadProgress(serverUpload, item.size);
                  }
                  if (failedPeers && failedPeers.length > 0) {
                    this.markShareTargetsSending(
                      fileOriginHex,
                      failedPeers.map((peer) => toHex(peer.deviceId)),
                      'server',
                    );
                  }
                  const hubBytesProgress = (uploadedBytes: number) => {
                    if (serverUpload) {
                      const bounded = Math.max(
                        serverUpload.uploadedBytes,
                        Math.min(item.size, Math.max(0, uploadedBytes)),
                      );
                      serverUpload.uploadedBytes = bounded;
                      this.setServerUploadProgress(serverUpload, item.size);
                    }
                    if (failedPeers) {
                      for (const peer of failedPeers) {
                        this.updateShareTargetProgress(fileOriginHex, toHex(peer.deviceId), uploadedBytes);
                      }
                    }
                    onBytesProgress(uploadedBytes);
                  };
                  const result = await this.withOutgoingSlot(async () =>
                    this.nativeFileEncoderAvailable()
                      ? this.sendSharedFileNatively(
                          session,
                          item,
                          name,
                          hubBytesProgress,
                          controller.signal,
                          recipients,
                          {
                            originId: fileOriginId,
                            fileKey,
                            contentId: primaryContentId ?? undefined,
                            ...(serverUpload ? { serverUpload } : {}),
                          },
                        )
                      : nectoNative?.readSharedFileChunk && item.size > 0
                        ? session.sendFileStream(this.readSharedFileChunks(item), item.size, name, {
                            mime: item.mime,
                            timeoutMs: SHARED_FILE_TIMEOUT_MS,
                            onBytesProgress: hubBytesProgress,
                            signal: controller.signal,
                            originId: fileOriginId,
                            fileKey,
                            contentId: primaryContentId ?? undefined,
                            onFilePlanned: this.onFilePlanned,
                            onFileFinished: this.onFileFinished,
                            ...(recipients ? { recipients } : {}),
                          })
                        : session.sendFile(await this.readSharedFileBytes(item), name, {
                            mime: item.mime,
                            timeoutMs: SHARED_FILE_TIMEOUT_MS,
                            onBytesProgress: hubBytesProgress,
                            signal: controller.signal,
                            originId: fileOriginId,
                            fileKey,
                            contentId: primaryContentId ?? undefined,
                            onFilePlanned: this.onFilePlanned,
                            onFileFinished: this.onFileFinished,
                            ...(recipients ? { recipients } : {}),
                          }),
                  );
                  if (controller.signal.aborted) throw new Error('device: file transfer cancelled');
                  primaryContentId = result.blobId;
                  if (failedPeers) {
                    for (const peer of failedPeers) {
                      onPeerResult(peer, 'delivered');
                    }
                  }
                  const originHex = toHex(fileOriginId);
                  if (!this.history.some((entry) => entry.originId === originHex)) {
                    this.appendHistory({
                      id: toHex(result.msgId),
                      direction: 'out',
                      kind: 'file',
                      originId: originHex,
                      originDevice: this.identity ? toHex(this.identity.deviceId) : undefined,
                      name: item.name,
                      mime: item.mime,
                      size: item.size,
                      atMs: Date.now(),
                    });
                  }
                }
                if (primaryGroupId) {
                  const row = this.history.find((entry) => entry.originId === toHex(fileOriginId));
                  const group = this.groupByAnyId(primaryGroupId);
                  if (row && group) {
                    row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                    if (primaryContentId) row.contentId = toHex(primaryContentId);
                  }
                }
                // Shared delivery succeeded; every other active group gets
                // its own key/transfer copy with the same item origin id.
                if (primaryGroupId) {
                  const extraGroups = this.activeGroups().filter(
                    (group) =>
                      group.id !== primaryGroupId &&
                      this.groupPeers(group).some(
                        (peer) =>
                          this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
                          this.sharePeerNeedsSend(fileOriginHex, toHex(peer.deviceId)),
                      ),
                  );
                  if (extraGroups.length > 0 && !fileBytes && !nativeDirect) {
                    fileBytes = await this.readSharedFileBytes(item);
                  }
                  const contentId = primaryContentId ?? (fileBytes ? blobId(fileBytes) : null);
                  await Promise.all(
                    extraGroups.map(async (group) => {
                      const peers = this.groupPeers(group).filter(
                        (peer) =>
                          this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
                          this.sharePeerNeedsSend(fileOriginHex, toHex(peer.deviceId)),
                      );
                      if (peers.length === 0) return;
                      try {
                        const copy = await this.sendFileToLANPeers(
                          fileBytes,
                          name,
                          item.mime,
                          onBytesProgress,
                          controller.signal,
                          {
                            peers,
                            groupId: decodeBase64(group.id),
                            originId: fileOriginId,
                            contentId: contentId ?? undefined,
                            recordHistory: false,
                            fileKey,
                            preparedItem: nativeDirect ? item : undefined,
                            onPeerStart,
                            onPeerBytesProgress,
                            onPeerResult,
                          },
                        );
                        markRemainingDelivered(peers, copy);
                        if (copy.failed.length === 0) {
                          if (!primaryContentId && copy.blobId) {
                            primaryContentId = copy.blobId.slice();
                          }
                          const row = this.history.find((entry) => entry.originId === toHex(fileOriginId));
                          if (row) row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                        }
                      } catch (copyError) {
                        if (controller.signal.aborted) throw copyError;
                        if (isShareTargetCancelled(copyError)) return;
                        filePartialFailure = true;
                        console.warn('[necto] extra group file fan-out failed', copyError);
                      }
                    }),
                  );
                }
                if (filePartialFailure) {
                  throw new Error(
                    t('services:runtime.some-devices-havent-received-the-file-copies-yet-try-again-later'),
                  );
                }
              } else {
                // Surface permission blocks instead of reporting an
                // unavailable LAN when a peer is connected but files are off.
                const allFilePeers = this.activeGroups().flatMap((group) => this.groupPeers(group));
                const allowedFilePeers = allFilePeers.filter((peer) =>
                  this.peerAllowsSend(toHex(peer.deviceId), ContentType.File),
                );
                if (allFilePeers.length > 0 && allowedFilePeers.length === 0) {
                  const blocked = this.noAllowedSendError(ContentType.File, allFilePeers);
                  (blocked as Error & { terminal?: boolean }).terminal = true;
                  throw blocked;
                }
                const nativeDirect = this.nativeDirectFileEncoderAvailable();
                const hasPendingPeer = this.hasPendingShareTargets(fileOriginHex);
                const bytes = nativeDirect || !hasPendingPeer ? null : await this.readSharedFileBytes(item);
                let contentId = bytes ? blobId(bytes) : null;
                // Local-only / offline fan-out still uses prepared or stream
                // sending. It must carry the same full-plaintext content_id
                // instead of letting the lower layer invent one.
                if (!contentId) contentId = await this.sharedFileContentId(item);
                let recorded = !hasPendingPeer;
                let failedGroups = 0;
                let terminalError: unknown;
                await Promise.all(
                  this.activeGroups().map(async (group) => {
                    const peers = this.groupPeers(group).filter(
                      (peer) =>
                        this.peerAllowsSend(toHex(peer.deviceId), ContentType.File) &&
                        this.sharePeerNeedsSend(fileOriginHex, toHex(peer.deviceId)),
                    );
                    if (peers.length === 0) return;
                    try {
                      const sent = await this.sendFileToLANPeers(
                        bytes,
                        name,
                        item.mime,
                        onBytesProgress,
                        controller.signal,
                        {
                          peers,
                          groupId: decodeBase64(group.id),
                          originId: fileOriginId,
                          contentId: contentId ?? undefined,
                          fileKey,
                          preparedItem: nativeDirect ? item : undefined,
                          recordHistory: !recorded,
                          onPeerStart,
                          onPeerBytesProgress,
                          onPeerResult,
                        },
                      );
                      recorded = true;
                      markRemainingDelivered(peers, sent);
                      if (!contentId && sent.blobId) contentId = sent.blobId;
                      const row = this.history.find((entry) => entry.originId === fileOriginHex);
                      if (row) {
                        row.groupIds = [...new Set([...(row.groupIds ?? []), this.groupHex(group)])];
                        const resolvedContentId = sent.blobId ?? contentId;
                        if (resolvedContentId) row.contentId = toHex(resolvedContentId);
                      }
                      if (typeof sent === 'object' && sent !== null && sent.failed.length === 0) {
                        primaryGroupId = group.id;
                      }
                    } catch (copyError) {
                      if (controller.signal.aborted) throw copyError;
                      if (isShareTargetCancelled(copyError)) {
                        if (!this.hasPendingShareTargets(fileOriginHex)) recorded = true;
                        return;
                      }
                      if (isTerminalFileRejection(copyError)) {
                        if (!recorded) terminalError ??= copyError;
                      } else {
                        failedGroups += 1;
                      }
                      console.warn('[necto] local file fan-out failed', copyError);
                    }
                  }),
                );
                if (!recorded) {
                  if (terminalError !== undefined) throw terminalError;
                  throw new Error(t(LAN_UNAVAILABLE_MESSAGE));
                }
                if (failedGroups > 0) {
                  throw new Error(
                    t('services:runtime.some-devices-are-unreachable-for-now-the-file-is-kept-the-remain'),
                  );
                }
              }
              this.rememberSharedFile(item, fileOriginHex, 'delivered');
            } finally {
              if (this.shareAbort === controller) this.shareAbort = null;
              this.activeShareOriginHex = null;
              this.clearShareTransfer(item.id);
            }
          }
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
          this.forgetShareOrigin(item.id);
        } catch (error) {
          if (shareController?.signal.aborted) {
            await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
            this.forgetShareOrigin(item.id);
            if (sharedFileOriginHex) {
              this.forgetPendingSharedFileHistory(sharedFileOriginHex);
            }
            this.setPairingOutcome('success', t('services:runtime.share-cancelled'));
            this.emit();
            break;
          }
          const offlineNow = !(this.session && this.phase === 'online');
          const terminal = isTerminalFileRejection(error);
          if (terminal && sharedFileOriginHex) {
            const hasSettledRejection = Object.values(
              this.history.find((entry) => entry.kind === 'file' && entry.originId === sharedFileOriginHex)
                ?.deliveryPeers ?? {},
            ).some(
              (record) => record.state === 'rejected' || record.state === 'declined' || record.state === 'cancelled',
            );
            if (!hasSettledRejection) {
              this.rejectPendingSharedFilePeers(sharedFileOriginHex, sharedFileRejectionReason(error));
            }
          }
          const canRequeue = Boolean(nectoNative.requeuePendingShare);
          const ledgerRetry =
            item.kind === 'file' && !terminal && sharedFileOriginHex !== null
              ? await this.scheduleLedgerFileRetry(sharedFileOriginHex, error)
              : false;
          const retryText = item.kind === 'text' && !terminal && offlineNow && canRequeue;
          if (ledgerRetry && sharedFileOriginHex) {
            this.setPairingOutcome(
              'danger',
              t('services:runtime.some-devices-are-temporarily-unreachable-the-file-is-kept-the-re'),
            );
            this.emit();
            await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
            this.forgetShareOrigin(item.id);
            break;
          }
          if (retryText) {
            await nectoNative.requeuePendingShare!(item).catch(() => undefined);
            this.setPairingOutcome('danger', t(SHARE_OFFLINE_MESSAGE));
            this.emit();
            break;
          }
          if (sharedFileOriginHex) {
            this.rejectPendingSharedFilePeers(sharedFileOriginHex, sharedFileRejectionReason(error));
            this.rememberSharedFile(item, sharedFileOriginHex, 'failed');
          }
          const retryLimit = this.settings.fileRetryCount;
          const exhaustedNow =
            item.kind === 'file' &&
            !terminal &&
            Boolean(
              this.fileTransfers
                .find((candidate) => candidate.originId === sharedFileOriginHex)
                ?.targets.some((target) => target.state === 'failed' && target.reason === 'retry_limit'),
            );
          this.setPairingOutcome(
            'danger',
            exhaustedNow
              ? t('services:runtime.file-share-retry-limit-reached', {
                  0: retryLimit,
                })
              : item.kind === 'file' && terminal
                ? sharedFileFailureMessage(error)
                : t(SHARE_FAILED_MESSAGE),
          );
          this.emit();
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
          this.forgetShareOrigin(item.id);
        }
      }
    } catch (error) {
      console.warn('[necto] share send failed', error);
      this.setPairingOutcome('danger', t(SHARE_FAILED_MESSAGE));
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
        this.error = t('services:runtime.cant-reply-to-this-notification-the-original-notification-is-gon');
        this.emit();
      }
    } catch (error) {
      this.error = t('services:runtime.couldnt-send-the-notification-reply-please-try-again-later');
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
          await this.session.sendNotification(
            {
              id,
              appName: item.appName || item.package || 'Android',
              package: item.package || '',
              title: item.title,
              text: item.text,
              postedAtMs: Math.max(0, Math.round(item.postedAtMs)),
              replyable: item.replyable,
            },
            { timeoutMs: 15_000 },
          );
        } catch (error) {
          this.error = t('services:runtime.notification-sync-failed-please-try-again-later');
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
    void this.expireTimedPause();
    void this.refreshBatteryStatus();
    void this.refreshNotificationSetting();
    void this.consumeSharePairingPrompt();
    this.expirePendingLocalOutbox(Date.now());
    this.prunePendingLocalGroups();
    this.kickLocalPresenceProbe();
    if (this.hasActiveGroup() && !this.paused) {
      void this.drainPendingShares();
      void this.flushPendingLocalText();
    }
    if (this.phase === 'online') {
      void this.drainPendingNotifications();
    } else if (
      this.hasActiveGroup() &&
      !this.paused &&
      !this.connecting &&
      this.session === null &&
      this.reconnectTimer === null
    ) {
      void this.connect();
    }
  }

  /** Show the pairing hint persisted by Android's ShareActivity. */
  private async consumeSharePairingPrompt(): Promise<void> {
    if (!nectoNative?.takeSharePairingPrompt) return;
    const pending = await nectoNative.takeSharePairingPrompt().catch(() => false);
    if (!pending) return;
    if (this.hasActiveGroup()) return;
    this.setPairingOutcome('danger', t('services:runtime.pair-first'));
    this.emit();
  }
}
