import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ClipKind,
  DeviceCapabilities,
  DeviceSession,
  QuicClient,
  QuicServer,
  WssClient,
  blake3Parts,
  decodeBase64,
  encodeBase64,
  generateIdentity,
  joinPairingViaWss,
  type DeviceClipRecord,
  type DeviceFileRecord,
  type DeviceIdentity,
  type DeviceNotificationReply,
  type DevicePeerRecord,
  type DeviceSessionState,
  type MemberTransport,
  type PairingURI,
} from '@necto/core-ts';
import {nectoNative, quicBridge} from './native';
import {
  bindingFromJoinResult, parseBinding, parseHistory, serializeIdentity, serializeSyncState,
  storedToHub, toHex, fromHex, deserializeIdentity, deserializeSyncState,
  type HistoryEntry, type StoredBinding,
} from './serialization';

const IDENTITY_KEY = 'necto.identity.v1';
const BINDING_KEY = 'necto.binding.v1';
const SYNC_KEY = 'necto.sync.v1';
const HISTORY_KEY = 'necto.history.v1';
const SETTINGS_KEY = 'necto.settings.v1';
const HISTORY_LIMIT = 200;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;
const CAPABILITIES = DeviceCapabilities.Text | DeviceCapabilities.FileDrop | DeviceCapabilities.Manifest | DeviceCapabilities.Notify;
const ACCEPTED_CLIP_KINDS: number[] = [ClipKind.Text, ClipKind.HTML, ClipKind.RTF, ClipKind.ImagePNG];

function portFromListenAddress(address: string): number {
  const match = /:(\d+)$/.exec(address);
  if (!match) return 0;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
}

export type RuntimePhase = 'loading' | 'unpaired' | 'connecting' | 'online' | 'offline' | 'paused' | 'error';
export type TransportKind = 'quic' | 'wss';

export interface RuntimeSnapshot {
  phase: RuntimePhase;
  paired: boolean;
  transport: TransportKind | null;
  error: string | null;
  deviceId: string | null;
  model: string;
  deviceName: string;
  devices: DevicePeerRecord[];
  history: HistoryEntry[];
  batteryIgnored: boolean | null;
  notificationListenerEnabled: boolean | null;
}

interface Settings {
  deviceName: string;
  paused: boolean;
}

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function parseSettings(text: string | null): Settings | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<Settings>;
    if (typeof raw.deviceName !== 'string' || typeof raw.paused !== 'boolean') return null;
    return {deviceName: raw.deviceName, paused: raw.paused};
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
  private settings: Settings = {deviceName: 'Android', paused: false};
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
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = RECONNECT_MIN_MS;
  private initialized = false;
  private drainingShares = false;
  private lastStatusLabel = '';
  private current: RuntimeSnapshot = {
    phase: 'loading', paired: false, transport: null, error: null, deviceId: null,
    model: 'Android', deviceName: 'Android', devices: [], history: [], batteryIgnored: null,
    notificationListenerEnabled: null,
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
      transport: this.transportKind,
      error: this.error,
      deviceId: this.identity ? toHex(this.identity.deviceId) : null,
      model: this.model,
      deviceName: this.settings.deviceName,
      devices: this.session ? this.session.devices() : this.state?.peers ?? [],
      history: this.history,
      batteryIgnored: this.batteryIgnored,
      notificationListenerEnabled: this.notificationListenerEnabled,
    };
    const label = this.statusLabel();
    if (nectoNative && label !== this.lastStatusLabel) {
      this.lastStatusLabel = label;
      void nectoNative.updateStatus(label, this.phase === 'online').catch(() => undefined);
    }
    for (const listener of [...this.listeners]) listener(this.current);
  }

  private statusLabel(): string {
    switch (this.phase) {
      case 'online':
        return `已连接 · ${(this.transportKind ?? 'wss').toUpperCase()}`;
      case 'connecting':
        return '正在连接…';
      case 'paused':
        return '已暂停';
      case 'unpaired':
        return '未配对';
      default:
        return '离线 · 点击重连';
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      if (!nectoNative) throw new Error('Necto 原生模块不可用');
      this.model = await nectoNative.getDeviceModel().catch(() => 'Android');
      this.settings = parseSettings(await AsyncStorage.getItem(SETTINGS_KEY)) ?? {
        deviceName: `Android · ${this.model}`, paused: false,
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
      this.state = deserializeSyncState(await AsyncStorage.getItem(SYNC_KEY)) ?? {
        nextSeq: 1, keys: [], seenMessageIds: [], seenEventIds: [], peers: [],
      };
      this.history = parseHistory(await AsyncStorage.getItem(HISTORY_KEY));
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
      this.phase = 'connecting';
      this.emit();
      void this.connect();
    } catch (error) {
      this.phase = 'error';
      this.error = errorText(error);
      this.emit();
    }
  }

  /** Pair by scanning/pasting a necto://pair URI. confirmSAS runs before confirm_C. */
  async pair(uriText: string, confirmSAS: (sas: string) => boolean | Promise<boolean>): Promise<void> {
    if (!nectoNative) throw new Error('Necto 原生模块不可用');
    if (!this.identity) throw new Error('设备身份尚未初始化');
    if (this.session) await this.stopSession();
    await this.stopDirectServer();
    this.clearReconnectTimer();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    try {
      const result = await joinPairingViaWss(uriText.trim(), this.identity, {
        confirmSAS, capabilities: CAPABILITIES, timeoutMs: 60_000,
      });
      this.binding = bindingFromJoinResult(result, quicUrlFromURI(result.uri));
      this.state = {
        nextSeq: 1,
        keys: result.keys.map(entry => ({epoch: entry.epoch, key: entry.key.slice()})),
        seenMessageIds: [], seenEventIds: [], peers: [],
      };
      this.history = [];
      this.transportKind = null;
      this.paused = false;
      this.settings.paused = false;
      await AsyncStorage.multiSet([
        [BINDING_KEY, JSON.stringify(this.binding)],
        [SYNC_KEY, serializeSyncState(this.state)],
        [HISTORY_KEY, '[]'],
        [SETTINGS_KEY, JSON.stringify(this.settings)],
      ]);
      try { await nectoNative.startService(); } catch { /* best effort */ }
      void this.startDirectServer();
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
   * Listen for desktop-initiated direct QUIC connections while paired. The
   * listener is independent of the hub connection: LAN sync can continue when
   * the NAS is offline. mDNS advertises only the bound port and identity hint;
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
        peerLookup: (id) => {
          const peers = this.state?.peers ?? [];
          return peers.find((peer) => sameBytes(peer.deviceId, id))?.idPub;
        },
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
          this.error = `mDNS 广播失败：${errorText(error)}`;
          this.emit();
        }
      }
      void this.acceptDirectConnections(server);
    } catch (error) {
      this.error = `LAN 监听失败：${errorText(error)}`;
      this.emit();
    } finally {
      if (generation === this.directGeneration) this.directStarting = false;
      if (generation !== this.directGeneration && server && this.directServer !== server) {
        await server.close().catch(() => undefined);
      }
    }
  }

  private async stopDirectServer(): Promise<void> {
    this.directGeneration++;
    this.directStarting = false;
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

  private async acceptDirectConnections(server: QuicServer): Promise<void> {
    while (this.directServer === server) {
      let transport: QuicClient;
      try {
        transport = await server.accept();
      } catch (error) {
        if (this.directServer !== server) return;
        this.error = `LAN 接入失败：${errorText(error)}`;
        this.emit();
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (this.directServer !== server) { transport.close(); return; }
      void this.attachDirectTransport(transport).catch((error) => {
        this.error = `LAN 对等会话失败：${errorText(error)}`;
        this.emit();
        transport.close();
      });
    }
  }

  private async attachDirectTransport(transport: QuicClient): Promise<void> {
    if (!this.identity || !this.binding || !this.state) { transport.close(); return; }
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
      onClip: (record) => this.handleIncomingClip(record),
      onFileReceived: (record) => this.handleIncomingFile(record),
      onNotificationReply: (record) => this.handleNotificationReply(record),
      onStateChange: (state) => this.handleDirectStateChange(state),
      onError: (error) => {
        this.error = `LAN 对等连接错误：${errorText(error)}`;
        this.emit();
        if (session) {
          this.directSessions.delete(session);
          void session.stop().catch(() => undefined);
        }
      },
    });
    this.directSessions.add(session);
    session.start();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.paused || !this.binding || this.reconnectTimer !== null) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private async openTransport(): Promise<{kind: TransportKind; client: MemberTransport}> {
    if (!this.identity || !this.binding) throw new Error('尚未配对');
    const hub = storedToHub(this.binding);
    const peerLookup = (id: Uint8Array) =>
      sameBytes(id, hub.deviceId) ? hub.ed25519Public : undefined;

    if (this.binding.quicUrl && quicBridge) {
      try {
        const client = await QuicClient.connect(quicBridge, this.binding.quicUrl, {
          identity: this.identity, capabilities: CAPABILITIES, peerLookup,
          expectedServerId: hub.deviceId, allowUnpaired: false,
          handshakeTimeoutMs: 3500, dialTimeoutMs: 3500,
        });
        return {kind: 'quic', client};
      } catch {
        // UDP blocked, stale port, or no QUIC listener: try mDNS, then WSS.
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
          } catch { /* discovered but unusable; fall back to WSS */ }
        }
      } catch { /* NSD can be unavailable (permission/ROM); WSS still works */ }
    }
    const client = await WssClient.connect(this.binding.url, {
      identity: this.identity, capabilities: CAPABILITIES, peerLookup,
      expectedServerId: hub.deviceId, allowUnpaired: false,
    });
    return {kind: 'wss', client};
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
        onClip: (record: DeviceClipRecord) => this.handleIncomingClip(record),
        onNotificationReply: (record: DeviceNotificationReply) => this.handleNotificationReply(record),
        onFileReceived: (record: DeviceFileRecord) => this.handleIncomingFile(record),
        onStateChange: (state: DeviceSessionState) => this.handleStateChange(state),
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
      void this.drainPendingShares();
      void this.drainPendingNotifications();
    } catch (error) {
      if (transport) {
        try { transport.close(); } catch { /* ignore */ }
      }
      this.error = errorText(error);
      this.phase = this.binding ? 'offline' : 'unpaired';
      this.emit();
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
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
      this.state = {
        nextSeq: Math.max(current.nextSeq, incoming.nextSeq),
        keys: [...keys.values()].sort((a, b) => a.epoch - b.epoch),
        seenMessageIds, seenEventIds,
        peers: replacePeers ? incoming.peers : current.peers,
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
    this.error = errorText(error);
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
    if (this.session) await this.stopSession();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    void this.connect();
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
    this.settings = {...this.settings, paused: false};
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)).catch(() => undefined);
    if (!this.binding) {
      this.phase = 'unpaired';
      this.emit();
      return;
    }
    try { await nectoNative?.startService(); } catch { /* best effort */ }
    void this.startDirectServer();
    this.phase = 'connecting';
    this.error = null;
    this.emit();
    void this.connect();
  }

  private async handleIncomingClip(record: DeviceClipRecord): Promise<void> {
    let historyText = record.text;
    if (record.kind === ClipKind.HTML || record.kind === ClipKind.RTF || record.kind === ClipKind.ImagePNG) {
      if (!record.inline || record.inline.length === 0) throw new Error('富剪贴板内容为空');
      if (!nectoNative || typeof nectoNative.writeClipboardRich !== 'function') {
        throw new Error('Necto 原生模块不支持富剪贴板');
      }
      const kind = record.kind === ClipKind.HTML ? 'html' : record.kind === ClipKind.RTF ? 'rtf' : 'png';
      const written = await nectoNative.writeClipboardRich(
        kind, encodeBase64(record.inline), record.preview ?? null,
      );
      if (!written) throw new Error(`写入 ${kind} 剪贴板失败`);
      historyText = record.preview ?? (kind === 'html' ? 'HTML 剪贴板' : kind === 'rtf' ? 'RTF 剪贴板' : 'PNG 图片');
    } else {
      try {
        await nectoNative?.writeClipboard(record.text);
      } catch (error) {
        this.error = `写入剪贴板失败：${errorText(error)}`;
      }
    }
    this.appendHistory({
      id: toHex(record.eventId), direction: 'in', kind: 'text', text: historyText,
      atMs: Date.now(), from: toHex(record.origin).slice(0, 8),
    });
  }

  private async handleIncomingFile(record: DeviceFileRecord): Promise<void> {
    if (!nectoNative) throw new Error('Necto 原生模块不可用');
    const path = await nectoNative.saveReceivedFile(
      record.name, encodeBase64(record.data), record.mime ?? null,
    );
    this.appendHistory({
      id: toHex(record.transferId), direction: 'in', kind: 'file', name: record.name,
      size: record.size, path, atMs: Date.now(), from: toHex(record.sender).slice(0, 8),
    });
  }

  private appendHistory(entry: HistoryEntry): void {
    this.history = [entry, ...this.history].slice(0, HISTORY_LIMIT);
    void AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(this.history)).catch(() => undefined);
    this.emit();
  }

  async sendText(text: string): Promise<void> {
    if (!this.session || this.phase !== 'online') throw new Error('尚未连接，请稍候重试');
    const result = await this.session.sendText(text, {timeoutMs: 15_000});
    this.appendHistory({
      id: toHex(result.eventId), direction: 'out', kind: 'text', text, atMs: Date.now(),
    });
  }

  /** Send the current clipboard in its rich HTML form (falls back to text). */
  async sendClipboardRich(): Promise<void> {
    if (!this.session || this.phase !== 'online') throw new Error('尚未连接，请稍候重试');
    if (!nectoNative) throw new Error('Necto 原生模块不可用');
    const clip = await nectoNative.readClipboard();
    if (!clip) throw new Error('剪贴板为空');
    if (clip.sensitive) throw new Error('系统把这个剪贴板条目标记为敏感，已跳过');
    const preview = clip.text ? [...clip.text].slice(0, 200).join('') : undefined;
    if (clip.html) {
      const payload = new TextEncoder().encode(clip.html);
      if (payload.length === 0) throw new Error('HTML 剪贴板内容为空');
      if (payload.length > 262144) throw new Error('HTML 剪贴板超过 256 KiB 内联上限');
      const result = await this.session.sendClip(ClipKind.HTML, payload, {
        mime: 'text/html', preview, timeoutMs: 15_000,
      });
      this.appendHistory({
        id: toHex(result.eventId), direction: 'out', kind: 'text',
        text: preview || 'HTML 剪贴板', atMs: Date.now(),
      });
      return;
    }
    if (clip.text) {
      await this.sendText(clip.text);
      return;
    }
    throw new Error('剪贴板里没有 HTML 或文本');
  }

  /** Put a locally stored history entry back on the system clipboard. */
  async copyToClipboard(text: string): Promise<void> {
    if (!text) throw new Error('没有可复制的文本');
    if (!nectoNative) throw new Error('Necto 原生模块不可用');
    const written = await nectoNative.writeClipboard(text);
    if (!written) throw new Error('写入系统剪贴板失败');
  }

  /** Delete one local history row; this does not affect messages already delivered. */
  async removeHistoryEntry(id: string): Promise<void> {
    const next = this.history.filter(entry => entry.id !== id);
    if (next.length === this.history.length) return;
    this.history = next;
    await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(this.history));
    this.emit();
  }

  /** Clear local text history while leaving received/sent file records intact. */
  async clearTextHistory(): Promise<number> {
    const removed = this.history.filter(entry => entry.kind === 'text').length;
    if (removed === 0) return 0;
    this.history = this.history.filter(entry => entry.kind !== 'text');
    await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(this.history));
    this.emit();
    return removed;
  }

  /** Push any pending ACTION_SEND / quick-tile text or files while connected. */
  async drainPendingShares(): Promise<void> {
    if (this.drainingShares || !nectoNative || !this.session || this.phase !== 'online') return;
    this.drainingShares = true;
    try {
      for (;;) {
        const item = await nectoNative.takePendingShare();
        if (!item) break;
        try {
          if (item.kind === 'text' && item.text) {
            await this.sendText(item.text);
          } else if (item.kind === 'file') {
            const base64 = await nectoNative.readSharedFile(item.id);
            const bytes = decodeBase64(base64);
            const result = await this.session.sendFile(bytes, item.name || 'shared-file', {
              mime: item.mime, timeoutMs: 120_000,
            });
            this.appendHistory({
              id: toHex(result.msgId), direction: 'out', kind: 'file',
              name: item.name, size: item.size, atMs: Date.now(),
            });
          }
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
        } catch (error) {
          this.error = `分享发送失败：${errorText(error)}`;
          this.emit();
          await nectoNative.deleteSharedFile(item.id).catch(() => undefined);
        }
      }
    } catch (error) {
      this.error = errorText(error);
      this.emit();
    } finally {
      this.drainingShares = false;
    }
  }

  private async handleNotificationReply(record: DeviceNotificationReply): Promise<void> {
    try {
      const delivered = await nectoNative?.replyNotification(toHex(record.notificationId), record.text);
      if (delivered === false) {
        this.error = '无法回复此通知：原通知已消失或不支持直接回复';
        this.emit();
      }
    } catch (error) {
      this.error = `注入通知回复失败：${errorText(error)}`;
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
          this.error = `通知镜像发送失败：${errorText(error)}`;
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
    if (this.phase === 'online') {
      void this.drainPendingShares();
      void this.drainPendingNotifications();
    } else if (this.binding && !this.paused && !this.connecting && this.session === null && this.reconnectTimer === null) {
      void this.connect();
    }
  }
}
