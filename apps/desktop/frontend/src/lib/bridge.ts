import type {
  CaptureResult,
  ClearResult,
  DesktopDelivery,
  DesktopFileVersion,
  DesktopFolder,
  DesktopDevice,
  DesktopInvitation,
  DesktopLanSettings,
  DesktopLanSettingsUpdate,
  DesktopNotification,
  DesktopPeerPermissions,
  DesktopPairRequest,
  DesktopPairingPending,
  DesktopPairingView,
  DesktopSettings,
  DesktopStatus,
  DesktopSyncPermissions,
  DesktopTransferResult,
  FileHistoryQuery,
  FileHistoryResult,
  HistoryDetail,
  HistoryEvent,
  HistoryQuery,
  SettingsUpdate,
  SpoolReport,
} from '@/lib/types';
import { t } from '@/i18n';

type Unsubscribe = () => void;

export interface WailsDesktopBindings {
  GetStatus(): Promise<DesktopStatus>;
  GetHistory(query: HistoryQuery): Promise<HistoryEvent[]>;
  GetEvent(id: string): Promise<HistoryDetail>;
  GetEventDeliveries(eventID: string): Promise<DesktopDelivery[]>;
  GetHistorySentTo(peerID: string, limit: number): Promise<HistoryEvent[]>;
  RetryEventDelivery(eventID: string, peerID: string): Promise<void>;
  ShareEvent(id: string): Promise<HistoryEvent>;
  SetPinned(id: string, pinned: boolean): Promise<HistoryEvent>;
  DeleteEvent(id: string): Promise<boolean>;
  ClearHistory(): Promise<ClearResult>;
  ApplyEvent(id: string): Promise<HistoryEvent>;
  GetFileHistory(query: FileHistoryQuery): Promise<FileHistoryResult>;
  SetFilePinned(transferID: string, pinned: boolean): Promise<void>;
  DeleteFileItem(transferID: string): Promise<void>;
  CancelFileTarget(transferID: string, peerID: string): Promise<boolean>;
  RetryFileTarget(transferID: string, peerID: string): Promise<number>;
  OpenLocalFile(transferID: string): Promise<void>;
  RevealLocalFile(transferID: string): Promise<void>;
  GetLocalFilePreview(transferID: string): Promise<string>;
  CaptureCurrentClipboard(): Promise<CaptureResult>;
  SetPaused(paused: boolean): Promise<DesktopStatus>;
  PauseFor(minutes: number): Promise<DesktopStatus>;
  PauseReconnect(minutes: number): Promise<DesktopStatus>;
  ResumeReconnect(): Promise<DesktopStatus>;
  GetSettings(): Promise<DesktopSettings>;
  UpdateSettings(input: SettingsUpdate): Promise<DesktopSettings>;
  CleanupStorage(): Promise<SpoolReport>;
  ChooseDownloadDirectory(): Promise<string>;
  GetDevices(): Promise<DesktopDevice[]>;
  SetPeerPermissions(deviceID: string, sendMask: number, receiveMask: number): Promise<DesktopPeerPermissions>;
  SetPeerSyncControl(deviceID: string, sendEnabled: boolean, receiveEnabled: boolean): Promise<DesktopPeerPermissions>;
  SetSyncPermissions(sendMask: number, receiveMask: number): Promise<DesktopSyncPermissions>;
  GetLanSettings(): Promise<DesktopLanSettings>;
  UpdateLanSettings(input: DesktopLanSettingsUpdate): Promise<DesktopLanSettings>;
  ScanLanDevices(): Promise<void>;
  JoinHub(uri: string): Promise<DesktopPairingView>;
  CreateLocalGroup(): Promise<DesktopStatus>;
  PairLANDiscovered(deviceID: string): Promise<DesktopPairingView>;
  InviteLANDiscovered(deviceID: string): Promise<DesktopInvitation>;
  ConnectLocalGroupToServer(serverURL: string, token: string): Promise<DesktopStatus>;
  CreatePairingInvitation(): Promise<DesktopInvitation>;
  CreateLocalPairingInvitation(): Promise<DesktopInvitation>;
  PendingPairings(): Promise<DesktopPairingPending[]>;
  PendingPairRequests(): Promise<DesktopPairRequest[]>;
  AnswerPairRequest(deviceID: string, accept: boolean): Promise<void>;
  AnswerPairingConfirmation(accept: boolean): Promise<void>;
  ProbeLanPeer(deviceID: string): Promise<boolean>;
  SendText(text: string): Promise<HistoryEvent>;
  SendFiles(paths: string[]): Promise<DesktopTransferResult[]>;
  ChooseFilesToSend(): Promise<DesktopTransferResult[]>;
  CancelTransfer(transferID: string): Promise<boolean>;
  GetFolders(): Promise<DesktopFolder[]>;
  GetFolderVersions(
    folderName: string,
    path: string,
    trashedOnly: boolean,
    limit: number,
  ): Promise<DesktopFileVersion[]>;
  RestoreFolderVersion(id: string): Promise<string>;
  PurgeFolderVersion(id: string): Promise<void>;
  SyncFoldersNow(): Promise<void>;
  RotateKey(): Promise<number>;
  RevokeDevice(deviceID: string): Promise<number>;
  RemoveServerAccess(deviceID: string): Promise<number>;
  LeaveSharedGroup(): Promise<number>;
  UnpairLocalDevice(deviceID: string): Promise<void>;
  GetPendingNotifications(): Promise<DesktopNotification[]>;
  ReplyNotification(notificationID: string, origin: string, text: string): Promise<boolean>;
}

interface WailsRuntime {
  EventsOn(eventName: string, callback: (...args: unknown[]) => void): Unsubscribe;
  OnFileDrop?(callback: (x: number, y: number, paths: string[]) => void, useDropTarget: boolean): void;
  OnFileDropOff?(): void;
  WindowMinimise?(): void;
  WindowToggleMaximise?(): void;
  WindowIsMaximised?(): Promise<boolean>;
  WindowHide?(): void;
  Quit?(): void;
}

declare global {
  interface Window {
    go?: {
      main?: {
        DesktopApp?: WailsDesktopBindings;
      };
    };
    runtime?: WailsRuntime;
  }
}

export class BridgeUnavailableError extends Error {
  constructor() {
    super(t('lib:bridge.not-connected-to-the-local-service-open-this-from-the-necto-desk'));
    this.name = 'BridgeUnavailableError';
  }
}

function bindings(): WailsDesktopBindings {
  const app = typeof window === 'undefined' ? undefined : window.go?.main?.DesktopApp;
  if (!app) throw new BridgeUnavailableError();
  return app;
}

export function hasDesktopBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.go?.main?.DesktopApp);
}

export function errorText(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'string' && reason.trim()) return reason;
  if (reason && typeof reason === 'object') {
    const candidate = reason as { message?: unknown; error?: unknown };
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message;
    if (typeof candidate.error === 'string' && candidate.error.trim()) return candidate.error;
  }
  return t('lib:bridge.the-action-didnt-complete-please-try-again-later');
}

function subscribe(eventName: string, callback: () => void): Unsubscribe {
  const runtime = typeof window === 'undefined' ? undefined : window.runtime;
  if (!runtime?.EventsOn) return () => undefined;
  return runtime.EventsOn(eventName, callback);
}

/**
 * Thin typed facade over the Wails-generated window.go / window.runtime objects.
 * No mock data is used when Wails is absent: the UI shows an explanatory error.
 */
export const desktop = {
  getStatus(): Promise<DesktopStatus> {
    return bindings().GetStatus();
  },
  getHistory(query: Partial<HistoryQuery> = {}): Promise<HistoryEvent[]> {
    return bindings().GetHistory({
      query: query.query ?? '',
      limit: query.limit ?? 100,
      before_ms: query.before_ms ?? 0,
      pinned_only: query.pinned_only ?? false,
      kind: query.kind ?? null,
      origin: query.origin ?? '',
      since_ms: query.since_ms ?? 0,
      until_ms: query.until_ms ?? 0,
      exclude_sensitive: query.exclude_sensitive ?? false,
    });
  },
  shareEvent(id: string): Promise<HistoryEvent> {
    return bindings().ShareEvent(id);
  },
  getEvent(id: string): Promise<HistoryDetail> {
    return bindings().GetEvent(id);
  },
  getEventDeliveries(eventID: string): Promise<DesktopDelivery[]> {
    return bindings().GetEventDeliveries(eventID);
  },
  getHistorySentTo(peerID: string, limit: number): Promise<HistoryEvent[]> {
    return bindings().GetHistorySentTo(peerID, limit);
  },
  retryEventDelivery(eventID: string, peerID: string): Promise<void> {
    return bindings().RetryEventDelivery(eventID, peerID);
  },
  setPinned(id: string, pinned: boolean): Promise<HistoryEvent> {
    return bindings().SetPinned(id, pinned);
  },
  deleteEvent(id: string): Promise<boolean> {
    return bindings().DeleteEvent(id);
  },
  clearHistory(): Promise<ClearResult> {
    return bindings().ClearHistory();
  },
  applyEvent(id: string): Promise<HistoryEvent> {
    return bindings().ApplyEvent(id);
  },
  getFileHistory(query: Partial<FileHistoryQuery> = {}): Promise<FileHistoryResult> {
    return bindings().GetFileHistory({
      query: query.query ?? '',
      direction: query.direction ?? 'all',
      status: query.status ?? 'all',
      time_range: query.time_range ?? 'all',
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  },
  setFilePinned(transferID: string, pinned: boolean): Promise<void> {
    return bindings().SetFilePinned(transferID, pinned);
  },
  deleteFileItem(transferID: string): Promise<void> {
    return bindings().DeleteFileItem(transferID);
  },
  cancelFileTarget(transferID: string, peerID: string): Promise<boolean> {
    return bindings().CancelFileTarget(transferID, peerID);
  },
  retryFileTarget(transferID: string, peerID: string): Promise<number> {
    return bindings().RetryFileTarget(transferID, peerID);
  },
  openLocalFile(transferID: string): Promise<void> {
    return bindings().OpenLocalFile(transferID);
  },
  revealLocalFile(transferID: string): Promise<void> {
    return bindings().RevealLocalFile(transferID);
  },
  getLocalFilePreview(transferID: string): Promise<string> {
    return bindings().GetLocalFilePreview(transferID);
  },
  captureCurrent(): Promise<CaptureResult> {
    return bindings().CaptureCurrentClipboard();
  },
  setPaused(paused: boolean): Promise<DesktopStatus> {
    return bindings().SetPaused(paused);
  },
  pauseFor(minutes: number): Promise<DesktopStatus> {
    return bindings().PauseFor(minutes);
  },
  pauseReconnect(minutes: number): Promise<DesktopStatus> {
    return bindings().PauseReconnect(minutes);
  },
  resumeReconnect(): Promise<DesktopStatus> {
    return bindings().ResumeReconnect();
  },
  getSettings(): Promise<DesktopSettings> {
    return bindings().GetSettings();
  },
  updateSettings(input: SettingsUpdate): Promise<DesktopSettings> {
    return bindings().UpdateSettings(input);
  },
  cleanupSpool(): Promise<SpoolReport> {
    return bindings().CleanupStorage();
  },
  chooseDownloadDirectory(): Promise<string> {
    return bindings().ChooseDownloadDirectory();
  },
  getDevices(): Promise<DesktopDevice[]> {
    return bindings().GetDevices();
  },
  setPeerPermissions(deviceID: string, sendMask: number, receiveMask: number): Promise<DesktopPeerPermissions> {
    return bindings().SetPeerPermissions(deviceID, sendMask, receiveMask);
  },
  setPeerSyncControl(deviceID: string, sendEnabled: boolean, receiveEnabled: boolean): Promise<DesktopPeerPermissions> {
    return bindings().SetPeerSyncControl(deviceID, sendEnabled, receiveEnabled);
  },
  setSyncPermissions(sendMask: number, receiveMask: number): Promise<DesktopSyncPermissions> {
    return bindings().SetSyncPermissions(sendMask, receiveMask);
  },
  getLanSettings(): Promise<DesktopLanSettings> {
    return bindings().GetLanSettings();
  },
  updateLanSettings(input: DesktopLanSettingsUpdate): Promise<DesktopLanSettings> {
    return bindings().UpdateLanSettings(input);
  },
  scanLanDevices(): Promise<void> {
    return bindings().ScanLanDevices();
  },
  joinHub(uri: string): Promise<DesktopPairingView> {
    return bindings().JoinHub(uri);
  },
  createLocalGroup(): Promise<DesktopStatus> {
    return bindings().CreateLocalGroup();
  },
  pairLanDiscovered(deviceID: string): Promise<DesktopPairingView> {
    return bindings().PairLANDiscovered(deviceID);
  },
  inviteLanDiscovered(deviceID: string): Promise<DesktopInvitation> {
    return bindings().InviteLANDiscovered(deviceID);
  },
  connectLocalGroupToServer(serverURL: string, token: string): Promise<DesktopStatus> {
    return bindings().ConnectLocalGroupToServer(serverURL, token);
  },
  createPairingInvitation(): Promise<DesktopInvitation> {
    return bindings().CreatePairingInvitation();
  },
  createLocalPairingInvitation(): Promise<DesktopInvitation> {
    return bindings().CreateLocalPairingInvitation();
  },
  pendingPairings(): Promise<DesktopPairingPending[]> {
    return bindings().PendingPairings();
  },
  pendingPairRequests(): Promise<DesktopPairRequest[]> {
    return bindings().PendingPairRequests();
  },
  answerPairRequest(deviceID: string, accept: boolean): Promise<void> {
    return bindings().AnswerPairRequest(deviceID, accept);
  },
  answerPairingConfirmation(accept: boolean): Promise<void> {
    return bindings().AnswerPairingConfirmation(accept);
  },
  onPairingJoinSas(callback: (sas: string, inviterName?: string) => void): Unsubscribe {
    const runtime = typeof window === 'undefined' ? undefined : window.runtime;
    if (!runtime?.EventsOn) return () => undefined;
    return runtime.EventsOn('pairing:join-sas', (payload) => {
      if (payload && typeof payload === 'object' && typeof (payload as { sas?: unknown }).sas === 'string') {
        const value = payload as { sas: string; inviterName?: unknown };
        callback(value.sas, typeof value.inviterName === 'string' ? value.inviterName : undefined);
      }
    });
  },
  probeLanPeer(deviceID: string): Promise<boolean> {
    return bindings().ProbeLanPeer(deviceID);
  },
  sendText(text: string): Promise<HistoryEvent> {
    return bindings().SendText(text);
  },
  sendFiles(paths: string[]): Promise<DesktopTransferResult[]> {
    return bindings().SendFiles(paths);
  },
  chooseFilesToSend(): Promise<DesktopTransferResult[]> {
    return bindings().ChooseFilesToSend();
  },
  cancelTransfer(transferID: string): Promise<boolean> {
    return bindings().CancelTransfer(transferID);
  },
  getFolders(): Promise<DesktopFolder[]> {
    return bindings().GetFolders();
  },
  getFolderVersions(
    folderName: string,
    path: string,
    trashedOnly: boolean,
    limit = 100,
  ): Promise<DesktopFileVersion[]> {
    return bindings().GetFolderVersions(folderName, path, trashedOnly, limit);
  },
  restoreFolderVersion(id: string): Promise<string> {
    return bindings().RestoreFolderVersion(id);
  },
  purgeFolderVersion(id: string): Promise<void> {
    return bindings().PurgeFolderVersion(id);
  },
  syncFoldersNow(): Promise<void> {
    return bindings().SyncFoldersNow();
  },
  rotateKey(): Promise<number> {
    return bindings().RotateKey();
  },
  removeServerAccess(deviceID: string): Promise<number> {
    return bindings().RemoveServerAccess(deviceID);
  },
  leaveSharedGroup(): Promise<number> {
    return bindings().LeaveSharedGroup();
  },
  unpairLocalDevice(deviceID: string): Promise<void> {
    return bindings().UnpairLocalDevice(deviceID);
  },
  revokeDevice(deviceID: string): Promise<number> {
    return bindings().RevokeDevice(deviceID);
  },
  getPendingNotifications(): Promise<DesktopNotification[]> {
    return bindings().GetPendingNotifications();
  },
  replyNotification(notificationID: string, origin: string, text: string): Promise<boolean> {
    return bindings().ReplyNotification(notificationID, origin, text);
  },
  onStatusChanged(callback: () => void): Unsubscribe {
    return subscribe('status:changed', callback);
  },
  onHistoryChanged(callback: () => void): Unsubscribe {
    return subscribe('history:changed', callback);
  },
  onDevicesChanged(callback: () => void): Unsubscribe {
    return subscribe('devices:changed', callback);
  },
  onTransferChanged(callback: () => void): Unsubscribe {
    return subscribe('transfer:changed', callback);
  },
  onNotification(callback: (notification: DesktopNotification) => void): Unsubscribe {
    const runtime = typeof window === 'undefined' ? undefined : window.runtime;
    if (!runtime?.EventsOn) return () => undefined;
    return runtime.EventsOn('notification:received', (payload) => {
      if (payload && typeof payload === 'object') callback(payload as DesktopNotification);
    });
  },
  onFileDrop(callback: (paths: string[]) => void): Unsubscribe {
    const runtime = typeof window === 'undefined' ? undefined : window.runtime;
    if (!runtime?.OnFileDrop) return () => undefined;
    runtime.OnFileDrop((_x, _y, paths) => callback(paths), true);
    return () => runtime.OnFileDropOff?.();
  },
  minimiseWindow(): void {
    window.runtime?.WindowMinimise?.();
  },
  toggleMaximiseWindow(): void {
    window.runtime?.WindowToggleMaximise?.();
  },
  isWindowMaximised(): Promise<boolean> {
    return window.runtime?.WindowIsMaximised?.() ?? Promise.resolve(false);
  },
  closeWindow(hideToTray: boolean): void {
    if (hideToTray) {
      window.runtime?.WindowHide?.();
    } else {
      window.runtime?.Quit?.();
    }
  },
};
