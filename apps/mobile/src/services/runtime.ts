import AsyncStorage from '@react-native-async-storage/async-storage';
import {DeviceEventEmitter} from 'react-native';
import {
  ClipKind,
  DeviceCapabilities,
  DeviceSession,
  QuicClient,
  QuicServer,
  RelayListener,
  RelayClient,
  WssClient,
  blake3Parts,
  decodeBase64,
  encodeBase64,
  generateIdentity,
  isPeerClosedError,
  joinPairingViaWss,
  joinPairingViaLan,
  parsePairingURI,
  createInvitation,
  PairingServer,
  PairRejectReason,
  encodePairReject,
  decodePairHello,
  encodeCbor,
  decodeCbor,
  asMap,
  MessageTypes,
  SealedKind,
  decodeControl,
  type Invitation,
  type PairingResult,
  type DeviceClipRecord,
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
} from '@necto/core-ts';
import {selectAddress} from '@necto/core-ts';
import {nectoNative, quicBridge, type ClipboardRead, type DiscoveredHub, type PendingShare} from '@/services/native';
import {chooseClipboardContent} from '@/services/clipboard-choice';
import {bindingFromJoinResult, parseBinding, parseHistory, serializeIdentity, serializeSyncState, storedToHub, toHex, fromHex, deserializeIdentity, deserializeSyncState, type HistoryEntry, type StoredBinding} from '@/services/serialization';

const IDENTITY_KEY = 'necto.identity.v1';
const BINDING_KEY = 'necto.binding.v1';
const SYNC_KEY = 'necto.sync.v1';
const HISTORY_KEY = 'necto.history.v1';
const SETTINGS_KEY = 'necto.settings.v1';
const ROUTE_MEMORY_KEY = 'necto.routes.v1';
const REVOKED_KEY = 'necto.revoked.v1';
const PENDING_ADMITS_KEY = 'necto.pendingAdmits.v1';
const PAIRING_INVITE_TTL_MS = 5 * 60 * 1000;
const PAIRING_INVITE_SUCCESS = '新设备已加入并完成配对，现在可以给它发送剪贴板和文件。';
const PAIRING_INVITE_FAILED = '新设备未完成配对，这个配对码已失效。请重新生成配对码。';
const REVOKED_MESSAGE = '这台手机已从设备组中移除，与服务器的连接已断开。请联系管理员重新获取配对码后再连接。';
const SHARE_FAILED_MESSAGE = '分享发送失败，请稍后重试。';
const SHARE_OFFLINE_MESSAGE =
  '服务器离线，且暂时无法通过局域网发送分享内容。请确认电脑端 Necto 已打开，并与手机连接到同一个 Wi-Fi。';
const SHARED_FILE_CHUNK_BYTES = 256 * 1024;
const SHARED_FILE_TIMEOUT_MS = 10 * 60_000;
const HISTORY_LIMIT = 2000;
const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 5 * 60_000;
const LAN_ADDRESS_TTL_MS = 60_000;
const CAPABILITIES = DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Relay |
  DeviceCapabilities.Manifest | DeviceCapabilities.Notify;
const ACCEPTED_CLIP_KINDS: number[] = [ClipKind.Text, ClipKind.HTML, ClipKind.RTF, ClipKind.ImagePNG];
const REMOTE_ERR_REVOKED = 0x0006;
const LAN_UNAVAILABLE_MESSAGE =
  '未连接到服务器，也没有找到已配对的局域网设备。请确认对方已配对并打开 Necto，并与手机连接同一个 Wi-Fi；可在“设备”页查看当前 Wi-Fi 的 Necto 设备。';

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
}

const DEFAULT_MAX_CONCURRENT_INCOMING = 3;
const DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES = 10;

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
    return {
      deviceName: raw.deviceName, paused: raw.paused,
      maxConcurrentIncomingFiles: Math.max(0, Math.min(32, Math.floor(maxConcurrent) || 0)),
      autoApplyMaxAgeMinutes: Math.max(0, Math.min(10080, Math.floor(autoAge) || 0)),
      reconnectPausedUntilMs: typeof raw.reconnectPausedUntilMs === 'number' &&
        Number.isFinite(raw.reconnectPausedUntilMs) ? Math.max(0, raw.reconnectPausedUntilMs) : 0,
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
export class MobileRuntime {
  private readonly listeners = new Set<(snapshot: RuntimeSnapshot) => void>();

  private identity: DeviceIdentity | null = null;
  private binding: StoredBinding | null = null;
  private state: DeviceSessionState | null = null;
  private settings: Settings = {
    deviceName: 'Android', paused: false,
    maxConcurrentIncomingFiles: DEFAULT_MAX_CONCURRENT_INCOMING,
    autoApplyMaxAgeMinutes: DEFAULT_AUTO_APPLY_MAX_AGE_MINUTES,
    reconnectPausedUntilMs: 0,
  };
  private history: HistoryEntry[] = [];

  private session: DeviceSession | null = null;
  private connecting = false;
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
  private directGeneration = 0;
  private readonly directSessions = new Set<DeviceSession>();
  private relayListener: RelayListener | null = null;
  private relayStarting = false;
  private relayGeneration = 0;
  private relayRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private relayBackoffMs = RECONNECT_MIN_MS;
  private routeMemory: Record<string, AddressOrigin> = {};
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
  private readonly pairingServers = new Map<string, {
    server: PairingServer;
    sas: string;
    close: () => void;
  }>();
  private pairingSas: string | null = null;
  private pairingInviteExpiresAtMs: number | null = null;
  private pairingCandidateId: string | null = null;
  private pairingOutcome: PairingOutcome | null = null;
  private pairingOutcomeSeq = 0;
  /** MemberAdmits for devices paired over LAN; retried until the hub lists them. */
  private pendingAdmits: PendingMemberAdmit[] = [];
  private current: RuntimeSnapshot = {
    phase: 'loading', paired: false, revoked: false, transport: null, error: null, deviceId: null,
    model: 'Android', deviceName: 'Android', devices: [], history: [], batteryIgnored: null,
    notificationListenerEnabled: null, pairingInviteExpiresAtMs: null, pairingSas: null,
      pairingCandidateId: null, pairingOutcome: null, shareTransfer: null,
      reconnectPausedUntilMs: 0,
  };

  getSnapshot = (): RuntimeSnapshot => this.current;

  subscribe = (listener: (snapshot: RuntimeSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit(): void {
    this.current = {
      phase: this.phase,
      paired: this.binding !== null,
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
      pairingOutcome: this.pairingOutcome,
      shareTransfer: this.shareTransfer,
      reconnectPausedUntilMs: this.settings.reconnectPausedUntilMs,
      maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
      autoApplyMaxAgeMinutes: this.settings.autoApplyMaxAgeMinutes,
    };
    const label = this.statusLabel();
    if (nectoNative && label !== this.lastStatusLabel) {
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
  }

  /**
   * The hub session's DevList is live, but it can lag behind a LAN pairing
   * (MemberAdmit still in flight). Merge both lists so a device just paired
   * over LAN is visible immediately; session fields win for presence.
   */
  private snapshotDevices(): DevicePeerRecord[] {
    const merged = new Map<string, DevicePeerRecord>();
    for (const peer of this.state?.peers ?? []) merged.set(toHex(peer.deviceId), peer);
    for (const live of this.session?.devices() ?? []) {
      const id = toHex(live.deviceId);
      const saved = merged.get(id);
      merged.set(id, {
        ...saved, ...live,
        idPub: live.idPub ?? saved?.idPub, xPub: live.xPub ?? saved?.xPub,
      });
    }
    return [...merged.values()];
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

      this.binding = parseBinding(await AsyncStorage.getItem(BINDING_KEY));
      this.revoked = !this.binding && (await AsyncStorage.getItem(REVOKED_KEY)) === '1';
      if (this.revoked) this.error = REVOKED_MESSAGE;
      this.state = deserializeSyncState(await AsyncStorage.getItem(SYNC_KEY)) ?? {
        nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [],
      };
      this.history = parseHistory(await AsyncStorage.getItem(HISTORY_KEY));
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
        return;
      }
      try { await nectoNative.startService(); } catch { /* service may be restricted in background */ }
      if (this.paused) {
        this.phase = 'paused';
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
  async pair(uriText: string, confirmSAS: (sas: string) => boolean | Promise<boolean>): Promise<void> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!this.identity) throw new Error('设备尚未完成初始化，请稍后重试。');
    if (this.session) await this.stopSession();
    await this.stopDirectServer();
    this.clearReconnectTimer();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    try {
      let result;
      try {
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
      this.binding = bindingFromJoinResult(result, result.uri.hubQuicUrl ?? quicUrlFromURI(result.uri));
      this.state = {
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
      this.history = [];
      this.pendingAdmits = [];
      this.lanAddressCache.clear();
      this.transportKind = null;
      this.paused = false;
      this.revoked = false;
      this.settings.paused = false;
      this.settings.reconnectPausedUntilMs = 0;
      await AsyncStorage.multiSet([
        [BINDING_KEY, JSON.stringify(this.binding)],
        [SYNC_KEY, serializeSyncState(this.state)],
        [HISTORY_KEY, '[]'],
        [SETTINGS_KEY, JSON.stringify(this.settings)],
        [REVOKED_KEY, '0'],
        [PENDING_ADMITS_KEY, '[]'],
      ]);
      if (nectoNative?.historyReplaceAll) {
        void nectoNative.historyReplaceAll('[]').catch(() => undefined);
      }
      try { await nectoNative.startService(); } catch { /* best effort */ }
      void this.startDirectServer();
      void this.startRelayListener();
      this.setPairingOutcome('success', `配对成功。验证码：${result.sas}。正在开始同步。`);
      this.phase = 'connecting';
      this.emit();
      void this.connect();
    } catch (error) {
      this.error = errorText(error);
      this.phase = this.binding ? 'offline' : 'unpaired';
      this.emit();
      throw error;
    }
  }

  /**
   * Generate a one-time LAN pairing invitation (shown as a QR / copied code).
   * It works while the server is unreachable: a new computer discovers this
   * device over mDNS, completes the same PairHello/Accept/Confirm exchange
   * over QUIC, and checks the six-digit SAS before joining. The new member is
   * admitted to the hub on the next hub connection.
   */
  async createPairingInvitation(): Promise<{uri: string; expiresAtMs: number}> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    if (!this.identity || !this.binding || !this.state) {
      throw new Error('请先完成配对，再生成配对码。');
    }
    if (this.paused) throw new Error('同步已暂停，请恢复后再生成配对码。');
    let epoch = 0;
    for (const entry of this.state.keys) if (entry.epoch > epoch) epoch = entry.epoch;
    if (epoch === 0) throw new Error('本机还没有可用的设备组密钥。');
    if (typeof nectoNative?.encodeQr !== 'function') {
      throw new Error('当前版本不支持显示二维码，请更新 Necto。');
    }
    const now = Date.now();
    this.invitations = this.invitations.filter((item) => item.eligible(now));
    const {invitation, token} = createInvitation({
      identity: this.identity,
      knotId: decodeBase64(this.binding.knotId),
      keyEntries: this.state.keys.map((entry) => ({epoch: entry.epoch, key: entry.key.slice()})),
      epoch, ttlMs: PAIRING_INVITE_TTL_MS, nowMs: now,
    });
    const parsed = hostPortFromURL(this.binding.url);
    const quicPortMatch = this.binding.quicUrl ? /:(\d+)(?:\/)?$/.exec(this.binding.quicUrl) : null;
    const quicPort = quicPortMatch ? Number(quicPortMatch[1]) : undefined;
    const fingerprint = blake3Parts(this.identity.ed25519Public).slice(0, 8);
    const uri = invitation.uri(token, {
      host: parsed?.hostPort,
      webPort: parsed?.port,
      quicPort: quicPort && quicPort > 0 && quicPort <= 65535 ? quicPort : undefined,
      fingerprint,
      hubUrl: this.binding.url,
      hubQuicUrl: this.binding.quicUrl,
      hubDeviceId: decodeBase64(this.binding.deviceId),
      hubEd25519Public: decodeBase64(this.binding.ed25519Public),
    });
    this.invitations.push(invitation);
    if (!this.pairingInviteExpiresAtMs || invitation.expiresAtMs > this.pairingInviteExpiresAtMs) {
      this.pairingInviteExpiresAtMs = invitation.expiresAtMs;
    }
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingOutcome = null;
    this.emit();
    void this.startDirectServer();
    return {uri, expiresAtMs: invitation.expiresAtMs};
  }

  cancelPairingInvitation(): void {
    for (const pending of this.pairingServers.values()) pending.close();
    this.invitations = [];
    this.pairingServers.clear();
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingInviteExpiresAtMs = null;
    this.pairingOutcome = null;
    this.emit();
  }

  /**
   * Listen for desktop-initiated direct QUIC connections while paired. The
   * listener is independent of the hub connection: LAN sync can continue when
   * the server is offline. mDNS advertises only the bound port and identity hint;
   * every accepted connection is authenticated by HandshakeServer.
   */
  private async startDirectServer(): Promise<void> {
    if (!quicBridge || !this.identity || !this.binding || !this.state) return;
    if (this.paused || this.directServer || this.directStarting) return;
    if (typeof nectoNative?.advertiseQuic !== 'function') return;
    let keyEpoch = 0;
    for (const entry of this.state.keys) if (entry.epoch > keyEpoch) keyEpoch = entry.epoch;
    if (keyEpoch === 0) return;
    this.directStarting = true;
    const generation = ++this.directGeneration;
    let server: QuicServer | null = null;
    try {
      server = await QuicServer.listen(quicBridge, '0.0.0.0:0', {
        identity: this.identity, capabilities: CAPABILITIES, knotId: decodeBase64(this.binding.knotId), keyEpoch,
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
      if (port > 0) {
        const fingerprint = toHex(blake3Parts(this.identity.ed25519Public).slice(0, 8));
        try {
          await nectoNative.advertiseQuic(toHex(this.identity.deviceId), port, fingerprint);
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
    const peer = this.state?.peers.find((item) => sameBytes(item.deviceId, id));
    if (peer?.idPub) return peer.idPub;
    const pending = this.pendingAdmits.find((item) => sameBytes(fromHex(item.deviceId), id));
    return pending ? decodeBase64(pending.idPub) : undefined;
  }

  private async stopDirectServer(): Promise<void> {
    this.directGeneration++;
    this.directStarting = false;
    this.stopRelayListener();
    // Invitations are in-memory capabilities tied to this listener. Stopping
    // the listener (pause, revoke, foreground-service stop) invalidates them.
    for (const pending of this.pairingServers.values()) pending.close();
    this.invitations = [];
    this.pairingServers.clear();
    this.pairingSas = null;
    this.pairingCandidateId = null;
    this.pairingInviteExpiresAtMs = null;
    this.pairingOutcome = null;
    const server = this.directServer;
    this.directServer = null;
    const sessions = [...this.directSessions];
    this.directSessions.clear();
    await Promise.allSettled(sessions.map((session) => session.stop()));
    if (typeof nectoNative?.stopAdvertiseQuic === 'function') {
      try { await nectoNative.stopAdvertiseQuic(); } catch { /* best effort */ }
    }
    if (server) await server.close().catch(() => undefined);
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
        identity: this.identity, capabilities: CAPABILITIES, knotId: decodeBase64(binding.knotId),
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
    // (or the UI's SAS prompt) open forever. Clients give up at 60 seconds.
    const deadline = setTimeout(() => { try { transport.close(); } catch { /* best effort */ } }, 65_000);
    const now = Date.now();
    this.invitations = this.invitations.filter((item) => item.eligible(now) ||
      (item.expiresAtMs > now - 60_000));
    const reject = (candidate: Uint8Array, reason: PairRejectReason): void => {
      const body = encodePairReject({
        candidateDeviceId: candidate, inviterDeviceId: this.identity!.deviceId, reason,
      });
      transport.sendControl(MessageTypes.PairReject, asMap(decodeCbor(body)));
    };
    const fail = (): void => {
      if (candidateId) this.pairingServers.delete(candidateId);
      this.syncPairingPrompt();
      // The invitation was claimed by this candidate; the code is spent even
      // though pairing did not finish, so close the card like the desktop.
      this.invitations = [];
      this.pairingInviteExpiresAtMs = null;
      this.setPairingOutcome('danger', PAIRING_INVITE_FAILED);
      this.emit();
    };
    try {
      for (;;) {
        const message = await transport.receiveMessage();
        if (message.kind !== SealedKind.Control) break;
        const control = decodeControl(message.payload);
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
            server: next, sas: next.sas(),
            close: () => { try { transport.close(); } catch { /* best effort */ } },
          });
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
          this.invitations = [];
          this.pairingInviteExpiresAtMs = null;
          this.setPairingOutcome('success', PAIRING_INVITE_SUCCESS);
          this.emit();
          return;
        }
        if (control.type === MessageTypes.PairReject) {
          if (server && candidateId && this.pairingServers.get(candidateId)?.server === server) {
            fail();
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
      clearTimeout(deadline);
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
    this.state = {
      ...this.state,
      peers: [...this.state.peers.filter((entry) => !sameBytes(entry.deviceId, peer.deviceId)), peer],
    };
    await AsyncStorage.setItem(SYNC_KEY, serializeSyncState(this.state));
    await AsyncStorage.setItem(PENDING_ADMITS_KEY, JSON.stringify(this.pendingAdmits));
    this.emit();
    this.flushPendingAdmits();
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

  private async attachDirectTransport(transport: MemberTransport): Promise<DeviceSession> {
    if (!this.identity || !this.binding || !this.state) {
      transport.close();
      throw new Error('请先完成配对，或等待 Necto 完成初始化。');
    }
    let session: DeviceSession | null = null;
    session = await DeviceSession.connect({
      identity: this.identity,
      hub: {
        url: '', deviceId: transport.result.peerDeviceId,
        ed25519Public: transport.result.peerEd25519Public, knotId: decodeBase64(this.binding.knotId),
      },
      keys: this.state.keys, nextSeq: this.state.nextSeq,
      seenMessageIds: this.state.seenMessageIds, seenEventIds: this.state.seenEventIds,
      peers: this.state.peers, capabilities: CAPABILITIES,
      deviceName: this.settings.deviceName, platform: 3, transport, directPeer: true,
      acceptedClipKinds: ACCEPTED_CLIP_KINDS,
      maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
      autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
      fileResumeStore: this.fileResumeStore,
      onClip: (record) => this.handleIncomingClip(record),
      onClipPin: (record) => this.handleRemoteClipPin(record),
      onClipDelete: (eventId) => this.handleRemoteClipDelete(eventId),
      onFileReceived: (record) => this.handleIncomingFile(record),
      onNotificationReply: (record) => this.handleNotificationReply(record),
      onStateChange: (state) => this.handleDirectStateChange(state),
      onError: (error) => {
        if (session) {
          this.directSessions.delete(session);
          void session.stop().catch(() => undefined);
        }
        // A peer closing a direct session is routine: the desktop connection
        // probe, for example, closes right after its Ping/Pong check. The hub
        // session is unaffected, so only real direct-session errors belong in
        // the global error banner.
        if (!isPeerClosedError(error)) {
          this.error = '本地直连出错，请稍后重试。';
          this.emit();
        }
      },
    });
    this.directSessions.add(session);
    session.start();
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
    this.connecting = true;
    this.clearReconnectTimer();
    if (this.phase === 'error') this.phase = 'connecting';
    this.phase = 'connecting';
    this.error = null;
    this.emit();

    let transport: MemberTransport | null = null;
    let attached: DeviceSession | null = null;
    try {
      const opened = await this.openTransport();
      transport = opened.client;
      const session = await DeviceSession.connect({
        identity: this.identity,
        hub: storedToHub(this.binding),
        keys: this.state.keys,
        nextSeq: this.state.nextSeq,
        seenMessageIds: this.state.seenMessageIds,
        seenEventIds: this.state.seenEventIds,
        peers: this.state.peers,
        capabilities: CAPABILITIES,
        deviceName: this.settings.deviceName,
        platform: 3,
        transport: opened.client,
        acceptedClipKinds: ACCEPTED_CLIP_KINDS,
        maxConcurrentIncomingFiles: this.settings.maxConcurrentIncomingFiles,
        autoApplyMaxAgeMs: this.settings.autoApplyMaxAgeMinutes * 60_000,
        onClip: (record: DeviceClipRecord) => this.handleIncomingClip(record),
        onClipPin: (record) => this.handleRemoteClipPin(record),
        onClipDelete: (eventId) => this.handleRemoteClipDelete(eventId),
        onNotificationReply: (record: DeviceNotificationReply) => this.handleNotificationReply(record),
        onFileReceived: (record: DeviceFileRecord) => this.handleIncomingFile(record),
        onStateChange: (state: DeviceSessionState) => this.handleStateChange(state),
        onDevicesChanged: (peers) => this.handleDevicesFromHub(peers),
        onError: (error: Error) => this.handleSessionError(attached, error),
      });
      attached = session;
      this.session = session;
      this.transportKind = opened.kind;
      this.phase = 'online';
      this.error = null;
      this.backoffMs = RECONNECT_MIN_MS;
      this.emit();
      session.start();
      this.flushPendingAdmits();
      void this.drainPendingShares();
      void this.drainPendingNotifications();
    } catch (error) {
      if (transport) {
        try { transport.close(); } catch { /* ignore */ }
      }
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
      this.connecting = false;
    }
  }

  /**
   * The hub rejected this device because its membership was revoked. Drop all
   * knot-specific state and return to the pairing screen; the identity and
   * local history stay on the device for a future pairing.
   */
  private async handleRevoked(cause: unknown): Promise<void> {
    this.clearReconnectTimer();
    await this.stopSession();
    await this.stopDirectServer();
    try { await nectoNative?.stopService(); } catch { /* best effort */ }
    this.binding = null;
    this.state = {nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: []};
    this.routeMemory = {};
    this.lanAddressCache.clear();
    this.pendingAdmits = [];
    this.transportKind = null;
    this.revoked = true;
    this.phase = 'unpaired';
    this.error = REVOKED_MESSAGE;
    await AsyncStorage.multiRemove([BINDING_KEY, SYNC_KEY, ROUTE_MEMORY_KEY, PENDING_ADMITS_KEY]).catch(() => undefined);
    await AsyncStorage.setItem(REVOKED_KEY, '1').catch(() => undefined);
    console.warn('[necto] device membership was revoked', errorText(cause));
    this.emit();
  }

  private handleStateChange(state: DeviceSessionState): void {
    this.applySessionState(state, true);
  }

  private handleDirectStateChange(state: DeviceSessionState): void {
    this.applySessionState(state, false);
  }

  /**
   * Hub and LAN sessions are separate DeviceSession instances. Merge their
   * seen ids/keys so a message received over one path is still deduplicated
   * after reconnecting over the other; a direct session must not replace the
   * hub's fresher DevList peer snapshot.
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
      let peers = replacePeers ? incoming.peers : current.peers;
      if (replacePeers) {
        // A hub DevList may race the queued MemberAdmit after a LAN pairing.
        // Keep the locally paired peer visible until the hub confirms it.
        for (const pending of this.pendingAdmits) {
          const id = fromHex(pending.deviceId);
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
        keys: [...keys.values()].sort((a, b) => a.epoch - b.epoch),
        seenMessageIds, seenEventIds,
        peers,
      };
    }
    void AsyncStorage.setItem(SYNC_KEY, serializeSyncState(this.state)).catch(() => undefined);
    this.session?.mergeSeenIds(this.state.seenMessageIds, this.state.seenEventIds);
    for (const direct of this.directSessions) {
      direct.mergeSeenIds(this.state.seenMessageIds, this.state.seenEventIds);
    }
    this.emit();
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
      seen.add(id);
      this.rememberLanAddress(id, item.address);
      out.push({...item, deviceId: id});
    }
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

  async pause(): Promise<void> {
    if (this.paused) return;
    this.paused = true;
    this.settings = {...this.settings, paused: true};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    this.clearReconnectTimer();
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

  private async handleRemoteClipPin(record: {eventId: Uint8Array; pinned: boolean}): Promise<void> {
    const id = toHex(record.eventId);
    const index = this.history.findIndex(entry => entry.id === id);
    if (index < 0) return;
    this.history = this.history.map((entry, i) => i === index ? {...entry, pinned: record.pinned} : entry);
    await this.persistHistory();
    this.emit();
  }

  private async handleRemoteClipDelete(eventId: Uint8Array): Promise<void> {
    const id = toHex(eventId);
    if (!this.history.some(entry => entry.id === id)) return;
    this.history = this.history.filter(entry => entry.id !== id);
    await this.persistHistory();
    this.emit();
  }

  private async handleIncomingClip(record: DeviceClipRecord): Promise<void> {
    const id = toHex(record.eventId);
    if (this.history.some(entry => entry.kind === 'text' && entry.id === id)) return;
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
      atMs: Date.now(), from: toHex(record.origin).slice(0, 8),
      pinned: record.pinned || undefined, sensitive: record.sensitive || undefined,
      sensitiveRule: record.sensitive ? 'peer' : undefined,
    });
  }

  private async handleIncomingFile(record: DeviceFileRecord): Promise<void> {
    if (!nectoNative) throw new Error('此功能暂不可用，请更新 Necto。');
    const path = await nectoNative.saveReceivedFile(
      record.name, encodeBase64(record.data), record.mime ?? null,
    );
    this.appendHistory({
      id: toHex(record.transferId), direction: 'in', kind: 'file', name: record.name,
      size: record.size, path, atMs: Date.now(), from: toHex(record.sender).slice(0, 8),
    });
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
    this.history = [entry, ...this.history]
      .filter(item => item.kind === 'file' || item.pinned || item.atMs >= cutoff)
      .slice(0, HISTORY_LIMIT);
    void this.persistHistory();
    this.emit();
  }

  async sendText(text: string): Promise<AddressOrigin | 'hub'> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.identity || !this.state) throw new Error('请先完成配对。');
    // Try paired peers directly even while our own hub session is healthy.
    // The other device may be offline from the server (for example while its
    // auto-reconnect is paused) and can still be reached over the LAN.
    const hubOnline = Boolean(this.session && this.phase === 'online');
    const peers = this.directSendPeers();
    if (peers.length > 0 && (!hubOnline || peers.length === 1)) {
      const direct = await this.sendTextToLANPeers(text);
      if (direct) return direct.origin;
    }
    if (hubOnline) {
      return this.sendTextThroughHub(text);
    }
    throw new Error(LAN_UNAVAILABLE_MESSAGE);
  }

  private directSendPeers(): DevicePeerRecord[] {
    const identity = this.identity;
    const state = this.state;
    if (!identity || !state) return [];
    return state.peers.filter(
      peer => !sameBytes(peer.deviceId, identity.deviceId) && peer.idPub !== undefined,
    );
  }

  private async sendTextThroughHub(text: string): Promise<'hub'> {
    const session = this.session;
    if (!session || this.phase !== 'online') throw new Error(LAN_UNAVAILABLE_MESSAGE);
    const result = await session.sendText(text, {timeoutMs: 15_000});
    this.appendHistory({
      id: toHex(result.eventId), direction: 'out', kind: 'text', text, atMs: Date.now(),
    });
    return 'hub';
  }

  private async sendTextToLANPeers(
    text: string,
  ): Promise<{origin: AddressOrigin; eventId: string} | null> {
    const peers = this.directSendPeers();
    if (peers.length === 0) return null;
    let delivered: {origin: AddressOrigin; eventId: string} | null = null;
    let lastError: unknown;
    const payload = new TextEncoder().encode(text);
    for (const peer of peers) {
      try {
        const sent = await this.sendClipToPeer(toHex(peer.deviceId), ClipKind.Text, payload, {
          mime: 'text/plain',
          preview: [...text].slice(0, 200).join(''),
        });
        if (!delivered) delivered = sent;
      } catch (error) {
        lastError = error;
      }
    }
    if (delivered) {
      this.appendSentClip(delivered.eventId, ClipKind.Text, payload, text);
      return delivered;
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
    try {
      const sent = await this.sendClipToPeer(
        deviceIdHex,
        ClipKind.Text,
        payload,
        {
          mime: 'text/plain',
          preview: [...text].slice(0, 200).join(''),
        },
        directEndpoint,
      );
      this.appendSentClip(sent.eventId, ClipKind.Text, payload, text);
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
  ): Promise<{session: DeviceSession; origin: AddressOrigin}> {
    if (!this.binding || !this.identity || !this.state) throw new Error('请先完成配对。');
    const peer = this.state.peers.find((candidate) => toHex(candidate.deviceId) === deviceIdHex);
    if (!peer || !peer.idPub) throw new Error('设备信息尚未同步完成，请稍后重试。');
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
    if (cachedAddress) candidates.push({origin: 'lan', endpoint: `cached:${cachedAddress}`});
    candidates.push({origin: 'lan', endpoint: 'mdns'});
    candidates.push({origin: 'relay', endpoint: binding.quicUrl ?? ''});
    if (directEndpoint) candidates.push({origin: 'direct', endpoint: directEndpoint});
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
              handshakeTimeoutMs: 2000, dialTimeoutMs: 2000,
            });
            this.rememberLanAddress(deviceIdHex, address);
            return client;
          } catch (error) {
            if (fromCache) this.lanAddressCache.delete(deviceIdHex.toLowerCase());
            throw error;
          }
        }
        if (candidate.origin === 'direct') {
          return QuicClient.connect(bridge, `quic://${candidate.endpoint}`, {
            identity: this.identity!, capabilities: CAPABILITIES, peerLookup,
            expectedServerId: peer.deviceId, allowUnpaired: false,
            handshakeTimeoutMs: 2000, dialTimeoutMs: 2000,
          });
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
    return {session, origin: selected.origin};
  }

  private async sendClipToPeer(
    deviceIdHex: string,
    kind: number,
    payload: Uint8Array,
    options: {mime?: string; preview?: string; timeoutMs?: number},
    directEndpoint?: string,
  ): Promise<{origin: AddressOrigin; eventId: string}> {
    const {session, origin} = await this.connectPeer(deviceIdHex, directEndpoint);
    const result = await session.sendClip(kind, payload, {
      mime: options.mime, preview: options.preview,
      timeoutMs: options.timeoutMs ?? 15_000,
    });
    return {origin, eventId: toHex(result.eventId)};
  }

  private appendSentClip(eventId: string, kind: number, payload: Uint8Array, text: string): void {
    const history: HistoryEntry = {
      id: eventId, direction: 'out', kind: 'text', text, atMs: Date.now(),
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
    options: {mime?: string; preview?: string},
  ): Promise<{origin: AddressOrigin; eventId: string} | null> {
    const peers = this.directSendPeers();
    if (peers.length === 0) return null;
    let delivered: {origin: AddressOrigin; eventId: string} | null = null;
    let lastError: unknown;
    for (const peer of peers) {
      try {
        const sent = await this.sendClipToPeer(
          toHex(peer.deviceId), kind, payload, options,
        );
        if (!delivered) delivered = sent;
      } catch (error) {
        lastError = error;
      }
    }
    if (!delivered) console.warn('[necto] no LAN peer accepted the clipboard', lastError);
    return delivered;
  }

  private async sendFileToLANPeers(
    data: Uint8Array,
    name: string,
    mime?: string,
    onBytesProgress?: (uploadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
  ): Promise<AddressOrigin> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.identity || !this.state) throw new Error('请先完成配对。');
    const peers = this.directSendPeers();
    if (peers.length === 0) throw new Error(LAN_UNAVAILABLE_MESSAGE);
    let delivered: AddressOrigin | null = null;
    let deliveredId: string | null = null;
    let lastError: unknown;
    for (const peer of peers) {
      if (signal?.aborted) break;
      try {
        const {session, origin} = await this.connectPeer(toHex(peer.deviceId));
        const result = await session.sendFile(data, name, {
          mime, timeoutMs: SHARED_FILE_TIMEOUT_MS,
          ...(onBytesProgress ? {onBytesProgress} : {}),
          ...(signal ? {signal} : {}),
        });
        delivered = origin;
        if (!deliveredId) deliveredId = toHex(result.msgId);
      } catch (error) {
        lastError = error;
        if (signal?.aborted) break;
      }
    }
    if (delivered) {
      this.appendHistory({
        id: deliveredId ?? '', direction: 'out', kind: 'file', name, size: data.length, atMs: Date.now(),
      });
      return delivered;
    }
    console.warn('[necto] no LAN peer accepted the file', lastError);
    throw new Error(LAN_UNAVAILABLE_MESSAGE);
  }

  /** Send the current clipboard in its richest inline form (falls back to text). */
  async sendClipboardRich(): Promise<void> {
    if (this.paused) throw new Error('同步已暂停，请恢复后再发送。');
    if (!this.binding || !this.identity || !this.state) throw new Error('请先完成配对。');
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
    if (!this.binding || !this.identity || !this.state) throw new Error('请先完成配对。');
    if (clip.sensitive) throw new Error('系统将这条剪贴板内容标记为敏感，已跳过。');
    const choice = chooseClipboardContent(clip);
    if (!choice) throw new Error('剪贴板中没有可发送的内容。');
    if (choice.kind === ClipKind.Text) {
      await this.sendText(clip.text ?? '');
      return;
    }
    const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
    const hubOnline = Boolean(this.session && this.phase === 'online');
    const peers = this.directSendPeers();
    const direct = peers.length > 0 && (!hubOnline || peers.length === 1)
      ? await this.sendClipToLANPeers(choice.kind, choice.payload, {
          mime: choice.mime, preview,
        })
      : null;
    if (direct) {
      this.appendSentClip(direct.eventId, choice.kind, choice.payload, choice.historyText);
      return;
    }
    if (hubOnline && this.session) {
      const result = await this.session.sendClip(choice.kind, choice.payload, {
        mime: choice.mime, preview, timeoutMs: 15_000,
      });
      this.appendSentClip(toHex(result.eventId), choice.kind, choice.payload, choice.historyText);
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
    if (this.session && this.phase === 'online') {
      void this.session.sendClipPin(fromHex(id), pinned, {timeoutMs: 15_000}).catch(() => {
        this.error = pinned
          ? '置顶已保存在本机，但未能同步到其他设备。'
          : '取消置顶已保存在本机，但未能同步到其他设备。';
        this.emit();
      });
    }
  }

  /** Delete one local history row; this does not affect messages already delivered. */
  async removeHistoryEntry(id: string): Promise<void> {
    const next = this.history.filter(entry => entry.id !== id);
    if (next.length === this.history.length) return;
    this.history = next;
    await this.persistHistory();
    this.emit();
    if (this.session && this.phase === 'online') {
      void this.session.sendClipDelete(fromHex(id), {timeoutMs: 15_000}).catch(() => {
        this.error = '已在本机删除，但未能通知其他设备。';
        this.emit();
      });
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
  ): Promise<SendFileResult> {
    const native = nectoNative;
    if (!native?.prepareSharedFile || !native.nextPreparedFileFrame ||
        !native.finishPreparedFile || !native.closePreparedFile) {
      return Promise.reject(new Error('当前版本不支持原生分享编码，请更新 Necto。'));
    }
    return session.sendPreparedFile(async ({transferId, epoch: _epoch, knotKey}) => {
      const prepared = await native.prepareSharedFile!(
        item.id, encodeBase64(knotKey), encodeBase64(transferId),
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
    });
  }

  /** Push pending ACTION_SEND / quick-tile items via server or the LAN fallback. */
  async drainPendingShares(): Promise<void> {
    if (this.drainingShares || !nectoNative || !this.binding || this.paused) return;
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
            try {
              const onBytesProgress = (uploadedBytes: number) =>
                this.updateShareTransfer(item.id, uploadedBytes);
              if (this.session && this.phase === 'online') {
                const session = this.session;
                const result = this.nativeFileEncoderAvailable()
                  ? await this.sendSharedFileNatively(
                      session, item, name, onBytesProgress, controller.signal,
                    )
                  : nectoNative.readSharedFileChunk && item.size > 0
                  ? await session.sendFileStream(this.readSharedFileChunks(item), item.size, name, {
                      mime: item.mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, onBytesProgress,
                      signal: controller.signal,
                    })
                  : await session.sendFile(await this.readSharedFileBytes(item), name, {
                      mime: item.mime, timeoutMs: SHARED_FILE_TIMEOUT_MS, onBytesProgress,
                      signal: controller.signal,
                    });
                if (controller.signal.aborted) throw new Error('device: file transfer cancelled');
                this.appendHistory({
                  id: toHex(result.msgId), direction: 'out', kind: 'file',
                  name: item.name, size: item.size, atMs: Date.now(),
                });
              } else {
                const bytes = await this.readSharedFileBytes(item);
                await this.sendFileToLANPeers(
                  bytes, name, item.mime, onBytesProgress, controller.signal,
                );
              }
            } finally {
              if (this.shareAbort === controller) this.shareAbort = null;
              this.clearShareTransfer(item.id);
            }
          }
          this.shareRetryAt = 0;
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
        } catch (error) {
          if (shareController?.signal.aborted) {
            this.shareRetryAt = 0;
            await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
            this.setPairingOutcome('success', '已取消分享。');
            this.emit();
            break;
          }
          const offlineNow = !(this.session && this.phase === 'online');
          if (offlineNow && nectoNative.requeuePendingShare) {
            await nectoNative.requeuePendingShare(item).catch(() => undefined);
            this.shareRetryAt = Date.now() + 30_000;
            this.setPairingOutcome('danger', SHARE_OFFLINE_MESSAGE);
            this.emit();
            break;
          }
          this.setPairingOutcome('danger', SHARE_FAILED_MESSAGE);
          this.emit();
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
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
    if (this.binding && !this.paused) {
      void this.drainPendingShares();
    }
    if (this.phase === 'online') {
      void this.drainPendingNotifications();
    } else if (this.binding && !this.paused && !this.connecting && this.session === null && this.reconnectTimer === null) {
      void this.connect();
    }
  }
}
