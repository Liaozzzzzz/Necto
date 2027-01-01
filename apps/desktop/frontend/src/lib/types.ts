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
  /** Text captures today; older cores may omit the split. */
  today_text_count?: number;
  /** Last seven local calendar days, oldest first. */
  daily_counts?: DesktopDayCount[];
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
  /** The local core is ready. This, not `paired`, decides whether the shell shows. */
  local_ready?: boolean;
  /** Server access only: none|disabled|connecting|online|offline|revoked. */
  server_access_state?: ServerAccessState;
  /** Device-wide content permission defaults (Android's global masks). */
  sync_permissions?: DesktopSyncPermissions;
}

export interface DesktopSyncPermissions {
  send_mask: number;
  receive_mask: number;
}

export interface DesktopDayCount {
  day_start_ms: number;
  count: number;
}

export type ServerAccessState = 'none' | 'disabled' | 'connecting' | 'online' | 'offline' | 'paused' | 'revoked';

export interface DesktopLanDevice {
  device_id: string;
  address: string;
  name?: string;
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
  /** True when the user explicitly sent this clipboard event. */
  sent_by_user?: boolean;
  /** True when at least one device delivery exists for this clipboard event. */
  sent_to_device?: boolean;
  /** Outgoing clipboard item summary across logical recipients. */
  delivery_state?: DeliveryOutcome;
  delivery_reason?: string;
  delivery_total?: number;
  delivery_delivered?: number;
  sensitive?: boolean;
  sensitive_rule?: string;
  degraded_from?: number;
}

export interface HistoryDetail extends HistoryEvent {
  text: string;
  content_base64?: string;
  files?: { name: string; size: number; available: boolean }[];
  /** Aggregate by peer with per-group copies, matching the Android app. */
  delivery_peers?: Record<string, DesktopDeliveryPeer>;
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

export interface DesktopDeliveryCopy {
  state: DeliveryOutcome;
  reason?: string;
  updated_at_ms: number;
  retry_count?: number;
}

export interface DesktopDeliveryPeer extends DesktopDeliveryCopy {
  copies?: Record<string, DesktopDeliveryCopy>;
}

export interface DesktopDelivery extends DesktopDeliveryPeer {
  peer_id: string;
  peer_name: string;
  next_try_ms?: number;
  last_error?: string;
  expires_at_ms?: number;
  /** Current best route for this recipient, not a claim about a past ack. */
  route_transport?: 'lan' | 'server';
  route_state?: 'connected' | 'discovered' | 'unavailable' | 'unknown' | string;
  /** Route that most recently produced a valid ClipAck in this session. */
  last_route_transport?: 'lan' | 'server';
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

export type FileDirection = 'all' | 'in' | 'out';
export type FileStatus = 'all' | 'active' | 'done' | 'failed' | 'rejected' | 'cancelled';
export type FileTimeRange = 'all' | 'today' | '7d' | '30d';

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
  transfer_ids?: string[];
  direction: 'in' | 'out';
  /** Incoming only: the App's receiveState vocabulary; empty while in flight. */
  receive_state?: 'received' | 'declined' | 'cancelled' | 'failed';
  origin_id?: string;
  origin_device?: string;
  group_id?: string;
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
  targets?: DesktopFileTarget[];
  /** Item-level aggregate across every group copy (Android-shaped). */
  delivery_state?: DeliveryOutcome;
  delivery_reason?: string;
  delivery_peers?: Record<string, DesktopDeliveryPeer>;
}

export interface DesktopFileTarget {
  peer_id: string;
  peer_name: string;
  state: DeliveryOutcome;
  reason?: string;
  retry_count?: number;
  updated_at_ms: number;
  bytes_done?: number;
  transfer_ids?: string[];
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
  max_concurrent_outgoing: number;
  max_file_bytes: number;
  upload_policy: 'eager' | 'lazy';
  auto_accept: boolean;
  catch_up_enabled?: boolean;
  file_retry_count?: number;
  spool_max_bytes?: number;
  spool_ttl_hours?: number;
  spool_used_bytes?: number;
  spool_reclaimable_bytes?: number;
  spool_last_cleanup_ms?: number;
  spool_over_limit?: boolean;
}

export interface SettingsUpdate {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
  retain_days?: number;
  retain_items?: number;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  max_concurrent_outgoing?: number;
  max_file_bytes?: number;
  upload_policy?: 'eager' | 'lazy';
  auto_accept?: boolean;
  catch_up_enabled?: boolean;
  file_retry_count?: number;
  spool_max_bytes?: number;
  spool_ttl_hours?: number;
}

export interface SpoolReport {
  used_bytes: number;
  max_bytes: number;
  reclaimable_bytes: number;
  last_cleanup_ms: number;
  freed_bytes?: number;
  deleted_chunks?: number;
  over_limit: boolean;
  expired_chunks?: number;
  terminal_chunks?: number;
  orphan_chunks?: number;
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
  send_enabled?: boolean;
  receive_enabled?: boolean;
  remote_send_mask?: number;
  remote_recv_mask?: number;
  via_server?: boolean;
  via_lan?: boolean;
  /** Durable access memberships from local groups; one per group. */
  accesses?: DesktopDeviceAccess[];
  /** Runtime route state with provenance; never a durable relationship. */
  routes?: DesktopDeviceRoute[];
}

export interface DesktopDeviceAccess {
  group_id: string;
  kind: 'local' | 'server';
  state: 'active' | 'pending_confirmation' | string;
}

export interface DesktopDeviceRoute {
  group_id: string;
  transport: 'lan' | 'server';
  state: 'connected' | 'discovered' | 'unavailable' | 'unknown' | string;
  source?: string;
  last_ok_ms?: number;
}

export interface DesktopPeerPermissions {
  device_id: string;
  send_mask: number;
  receive_mask: number;
  send_enabled?: boolean;
  receive_enabled?: boolean;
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

export type PageKey = 'overview' | 'content' | 'folders' | 'devices' | 'settings';

export interface DesktopFolder {
  folder_id: string;
  name: string;
  path: string;
  mode: 'sync' | 'backup' | string;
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

export type ToastTone = 'success' | 'info' | 'danger';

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
