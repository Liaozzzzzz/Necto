export interface DesktopStatus {
  version: string;
  device_id: string;
  device_name: string;
  platform: string;
  paired: boolean;
  online: boolean;
  transport: string;
  sync_available: boolean;
  paused: boolean;
  paused_until_ms: number;
  clipboard_enabled: boolean;
  clipboard_watching: boolean;
  clipboard_poll_ms: number;
  history_count: number;
  pinned_count: number;
  today_count: number;
  last_capture_ms: number;
  captures_this_run: number;
  sensitive_skipped: number;
  autostart_enabled: boolean;
  autostart_supported: boolean;
  tray_available: boolean;
  config_path: string;
  data_dir: string;
  hub_url: string;
  hub_enabled: boolean;
  last_error: string;
  sync_note: string;
}

export interface HistoryEvent {
  id: string;
  kind: number;
  preview: string;
  size_bytes: number;
  created_at_ms: number;
  received_at_ms: number;
  pinned: boolean;
  apply_state: number;
  applied_at_ms: number;
  origin: string;
  seq: number;
  local: boolean;
}

export interface HistoryDetail extends HistoryEvent {
  text: string;
}

export interface HistoryQuery {
  query: string;
  limit: number;
  before_ms: number;
  pinned_only: boolean;
}

export interface ClearResult {
  removed: number;
}

export interface CaptureResult {
  captured: boolean;
  reason: string;
  event: HistoryEvent | null;
}

export interface DesktopSettings {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  autostart_supported: boolean;
  config_path: string;
  data_dir: string;
  hub_url: string;
  hub_enabled: boolean;
  retain_days: number;
  retain_items: number;
}

export interface SettingsUpdate {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
}

export interface DesktopDevice {
  device_id: string;
  name: string;
  platform: number;
  online: boolean;
  local: boolean;
  joined_at_ms: number;
  last_seen_ms: number;
}

export interface DesktopPairingView {
  device_id: string;
  hub_url: string;
  sas: string;
  epoch: number;
}

export interface DesktopInvitation {
  uri: string;
  qr_data_url: string;
  expires_at_ms: number;
}

export interface DesktopPairingPending {
  device_id: string;
  sas: string;
}

export interface DesktopTransferResult {
  path: string;
  name: string;
  transfer_id: string;
}

export type PageKey = "overview" | "history" | "devices" | "settings";

export type ToastTone = "success" | "info" | "danger";
