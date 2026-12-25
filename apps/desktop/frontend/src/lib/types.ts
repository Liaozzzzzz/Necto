export interface DesktopStatus {
  version: string;
  device_id: string;
  device_name: string;
  platform: string;
  paired: boolean;
  revoked: boolean;
  online: boolean;
  transport: string;
  epoch: number;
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
  reconnect_paused_until_ms: number;
  /** Device ids currently discovered on the LAN (mDNS hints only). */
  lan_candidates: string[];
  /** LAN devices with their current address hints for the devices page. */
  lan_devices: DesktopLanDevice[];
  local_only?: boolean;
}

export interface DesktopLanDevice {
  device_id: string;
  address: string;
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
  sensitive?: boolean;
  sensitive_rule?: string;
  degraded_from?: number;
}

export interface HistoryDetail extends HistoryEvent {
  text: string;
  content_base64?: string;
  files?: { name: string; size: number; available: boolean }[];
}

export interface DesktopDelivery {
  peer_id: string;
  peer_name: string;
  state: "queued" | "sent" | "acked" | "stored" | "skipped" | "failed" | "rejected" |
    "expired" | "partial_expired" | "unknown";
  state_code: number;
  attempts: number;
  next_try_ms: number;
  acked_at_ms: number;
  reason?: string;
  last_error?: string;
  expires_at_ms: number;
}

export interface HistoryQuery {
  query: string;
  limit: number;
  before_ms: number;
  pinned_only: boolean;
  kind?: number | null;
  origin?: string;
  since_ms?: number;
  until_ms?: number;
  exclude_sensitive?: boolean;
}

export type FileDirection = "all" | "in" | "out";
export type FileStatus = "all" | "active" | "done" | "failed" | "rejected" | "cancelled";
export type FileTimeRange = "all" | "today" | "7d" | "30d";

export interface FileHistoryQuery {
  query: string;
  direction: FileDirection;
  status: FileStatus;
  time_range: FileTimeRange;
  limit: number;
  offset: number;
}

export interface FileHistoryItem {
  transfer_id: string;
  direction: "in" | "out";
  state: "waiting" | "active" | "done" | "failed" | "rejected" | "cancelled" | "unknown";
  name: string;
  size_bytes: number;
  mime: string;
  bytes_done: number;
  local_path: string;
  sender: string;
  sender_name: string;
  error: string;
  pinned: boolean;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface FileHistorySummary {
  sent: number;
  received: number;
  active: number;
  failed: number;
}

export interface FileHistoryResult {
  items: FileHistoryItem[];
  total: number;
  has_more: boolean;
  summary: FileHistorySummary;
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
  download_dir: string;
  default_download_dir: string;
  config_path: string;
  data_dir: string;
  hub_url: string;
  hub_enabled: boolean;
  retain_days: number;
  retain_items: number;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  catch_up_enabled?: boolean;
}

export interface SettingsUpdate {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  catch_up_enabled?: boolean;
}

export interface DesktopDevice {
  device_id: string;
  name: string;
  platform: number;
  online: boolean;
  local: boolean;
  joined_at_ms: number;
  last_seen_ms: number;
  lan_address?: string;
  lan_last_success_ms?: number;
  server_online?: boolean;
  direct_online?: boolean;
  lan_discovered?: boolean;
  /** Seven-bit content masks; see CONTENT_TYPES in lib/content.ts. */
  send_mask?: number;
  receive_mask?: number;
  remote_send_mask?: number;
  remote_recv_mask?: number;
  via_server?: boolean;
  via_lan?: boolean;
}

export interface DesktopPeerPermissions {
  device_id: string;
  send_mask: number;
  receive_mask: number;
  remote_send_mask: number;
  remote_recv_mask: number;
}

export interface DesktopLanNetwork {
  id: string;
  name: string;
  kind: string;
  addresses: string[];
  selected: boolean;
  up: boolean;
}

export interface DesktopLanSettings {
  enabled: boolean;
  networks: DesktopLanNetwork[];
  port: number;
}

export interface DesktopLanSettingsUpdate {
  enabled: boolean;
  network_ids: string[];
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

export interface DesktopPairRequest {
  device_id: string;
  name: string;
  requested_at_ms: number;
}

export interface DesktopTransferResult {
  path: string;
  name: string;
  transfer_id: string;
}

export type HistorySection = "clipboard" | "files";

export type PageKey = "overview" | "send" | "history" | "folders" | "devices" | "settings";

export interface DesktopFolder {
  folder_id: string;
  name: string;
  path: string;
  mode: "sync" | "backup" | string;
  role: string;
  file_count: number;
  sync_bytes: number;
  peer_count: number;
}

export interface DesktopFileVersion {
  id: string;
  path: string;
  size_bytes: number;
  hash: string;
  reason: string;
  created_at_ms: number;
  trashed: boolean;
  expires_at_ms: number;
  restored_at_ms: number;
}

export type ToastTone = "success" | "info" | "danger";

export interface DesktopNotification {
  id: string;
  app_name: string;
  package: string;
  title: string;
  text: string;
  posted_at_ms: number;
  replyable: boolean;
  origin: string;
  origin_name: string;
  received_at_ms: number;
}
