import { NativeModules } from 'react-native';
import { nativeQuicBridge, type NativeQuicBridgeModule, type QuicBridgePort } from '@necto/core-ts';
import { t } from '@/i18n';

export interface ClipboardRead {
  hasText: boolean;
  sensitive: boolean;
  text: string | null;
  html?: string | null;
  rtf?: string | null;
  pngBase64?: string | null;
}

export interface PendingShare {
  id: string;
  kind: 'text' | 'file';
  text?: string;
  name?: string;
  mime?: string;
  size: number;
}

export interface PendingNotification {
  id: string;
  appName: string;
  package: string;
  title?: string;
  text?: string;
  postedAtMs: number;
  replyable: boolean;
}

export interface DiscoveredHub {
  address: string;
  host: string;
  port: number;
  deviceId: string;
  /** Self-declared display name from the mDNS TXT record; untrusted hint. */
  name?: string;
}

export interface LanInterfaceInfo {
  id: string;
  name: string;
  addresses: string[];
  up: boolean;
  active: boolean;
}

export interface NectoNativeModule {
  readClipboard(): Promise<ClipboardRead | null>;
  writeClipboard(text: string): Promise<boolean>;
  writeClipboardRich(kind: 'html' | 'png' | 'rtf', base64: string, preview: string | null): Promise<boolean>;
  sealSecret(plain: string): Promise<string>;
  unsealSecret(blob: string): Promise<string>;
  /** Dedicated file-key alias; AAD binds the sealed blob to its transfer id. */
  sealFileKey?(plain: string, scope: string): Promise<string>;
  unsealFileKey?(blob: string, scope: string): Promise<string>;
  /** SQLite-backed local clipboard history (Android); absent in older builds. */
  historyLoad?(): Promise<string[]>;
  historyReplaceAll?(entriesJson: string): Promise<number>;
  takePendingShare(): Promise<PendingShare | null>;
  requeuePendingShare?(item: PendingShare): Promise<void>;
  readSharedFile(id: string): Promise<string>;
  /** Bounded read used by large-file streaming; absent in older builds. */
  readSharedFileChunk?(id: string, offset: number, length: number): Promise<string>;
  /** Native BLAKE3 of the shared plaintext, without copying it through JS. */
  hashSharedFile?(id: string): Promise<{ contentId: string; size: number }>;
  /** Native Go-core FastCDC + convergent chunk sealing; absent in older builds. */
  prepareSharedFile?(
    id: string,
    fileKeyBase64: string,
    contentIdBase64: string,
    transferIDBase64: string,
  ): Promise<{ handle: number; size: number }>;
  nextPreparedFileFrame?(handle: number): Promise<string | null>;
  finishPreparedFile?(handle: number, name: string, mime: string, epoch: number, createdAtMs: number): Promise<string>;
  closePreparedFile?(handle: number): Promise<void>;
  /** Build a file manifest without sending chunk frames (direct LAN sends). */
  prepareSharedFileManifest?(
    id: string,
    fileKeyBase64: string,
    contentIdBase64: string,
    transferIDBase64: string,
    name: string,
    mime: string,
    epoch: number,
    createdAtMs: number,
  ): Promise<string>;
  /** Lock-free progress for an upload running inside QuicBridge. */
  preparedFileUploadProgress?(handle: number): Promise<{ chunkCount: number; uploadedBytes: number }>;
  deleteSharedFile(id: string): Promise<void>;
  startService(): Promise<boolean>;
  stopService(): Promise<boolean>;
  updateStatus(label: string, active: boolean): Promise<void>;
  /** Tells the Android share target whether a paired device exists. */
  setShareAvailable?(available: boolean): Promise<void>;
  /** Whether an unpaired file share should show the in-app pairing prompt. */
  takeSharePairingPrompt?(): Promise<boolean>;
  getDeviceModel(): Promise<string>;
  /** Installed app version, e.g. `1.0` for release or `1.0-dev` for dev builds. */
  getAppVersion?(): Promise<string>;
  isIgnoringBatteryOptimizations(): Promise<boolean>;
  openBatteryOptimizationSettings(): Promise<boolean>;
  isNotificationListenerEnabled(): Promise<boolean>;
  openNotificationListenerSettings(): Promise<boolean>;
  takePendingNotification(): Promise<PendingNotification | null>;
  replyNotification(notificationId: string, text: string): Promise<boolean>;
  scanQrCode(): Promise<string | null>;
  /** Render text as a QR PNG and return its base64 (Android; optional in old builds). */
  encodeQr?(text: string, size: number): Promise<string>;
  saveReceivedFile(name: string, base64: string, mime: string | null): Promise<string>;
  /** Save a Go-core staged receive file without base64-ing its bytes through JS. */
  saveReceivedFileFromPath?(name: string, mime: string | null, path: string): Promise<string>;
  /** Open the system share sheet for a locally saved history file. */
  shareFile?(path: string, chooserTitle: string | null): Promise<boolean>;
  /** Resolve a saved path into a URI readable by React Native's Image. */
  resolveLocalFileUri?(path: string): Promise<string | null>;
  discoverHubQuic(deviceIdHex: string, timeoutMs: number): Promise<DiscoveredHub | null>;
  /** Browse every `_necto._udp` node on this Wi-Fi; optional in older builds. */
  discoverLanDevices?(timeoutMs: number): Promise<DiscoveredHub[]>;
  listLanInterfaces?(): Promise<LanInterfaceInfo[]>;
  advertiseQuic(deviceIdHex: string, port: number, fingerprintHex: string, deviceName: string): Promise<boolean>;
  stopAdvertiseQuic(): Promise<boolean>;
}

export const nectoNative = (NativeModules.Necto as NectoNativeModule | undefined) ?? null;

export const quicBridge: QuicBridgePort | null = NativeModules.QuicBridge
  ? nativeQuicBridge(NativeModules.QuicBridge as NativeQuicBridgeModule)
  : null;

export function requireNectoNative(): NectoNativeModule {
  if (!nectoNative) throw new Error(t('common:this-feature-isnt-available-yet-update-necto'));
  return nectoNative;
}
