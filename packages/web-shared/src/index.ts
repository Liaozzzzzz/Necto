// Wire types shared by the NAS admin console and the desktop frontend.
// Field names intentionally mirror the Go JSON tags (snake_case).

export interface QueueSummary {
  pending: number;
  delivered: number;
  acked: number;
  rejected: number;
  active_envelopes: number;
  expired_envelopes: number;
  total_envelopes: number;
}

export interface StorageSummary {
  used_bytes: number;
  quota_bytes: number;
  chunk_bytes: number;
  chunk_count: number;
  envelope_bytes: number;
  envelope_count: number;
}

export interface DeviceSummary {
  total: number;
  active: number;
  online: number;
  revoked: number;
  web: number;
}

export interface AuditSummary {
  last_24h: number;
}

export interface StatusResponse {
  version: string;
  now_ms: number;
  started_at_ms: number;
  uptime_ms: number;
  queue: QueueSummary;
  storage: StorageSummary;
  devices: DeviceSummary;
  audit: AuditSummary;
}

export interface DeviceItem {
  device_id: string;
  name: string;
  platform: number;
  capabilities: number;
  joined_at_ms: number;
  last_seen_ms: number | null;
  state: number;
  revoked_at_ms: number | null;
  online: boolean;
}

export interface DevicesResponse {
  devices: DeviceItem[];
  snapshot_ms: number;
}

export interface QueueItem {
  envelope_id: number;
  thread_id: string;
  envelope_count: number;
  msg_id: string;
  sender: string;
  sender_name: string;
  epoch: number;
  body_type: number;
  state: number;
  sent_at_ms: number;
  expires_at_ms: number | null;
  received_at_ms: number;
  body_len: number;
  recipient_count: number;
  queued: number;
  delivered: number;
  acked: number;
  rejected: number;
}

export interface QueueResponse {
  items: QueueItem[];
  next_before_id: number | null;
}

export interface QueueRecipientStep {
  envelope_id: number;
  message_type: number;
  state: number;
  sent_at_ms: number;
  delivered_at_ms: number | null;
  acked_at_ms: number | null;
}

export interface QueueRecipient {
  device_id: string;
  name: string;
  platform: number;
  steps: QueueRecipientStep[];
}

export type QueueEventKind =
  | "queued"
  | "delivered"
  | "acked"
  | "accepted"
  | "completed"
  | "cancelled"
  | "rejected"
  | "expired";

export interface QueueEvent {
  at_ms: number;
  kind: QueueEventKind;
  message_type: number;
  device_id?: string;
  device_name?: string;
  detail: string;
}

export interface QueueDetail {
  envelope: QueueItem;
  recipients: QueueRecipient[];
  events: QueueEvent[];
}

export interface AuditEntry {
  id: number;
  ts_ms: number;
  actor: string;
  action: string;
  target: string;
  result: string;
  detail: string;
}

export interface AuditResponse {
  items: AuditEntry[];
  next_before_id: number | null;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  expires_at_ms: number;
  username: string;
}

export interface MeResponse {
  username: string;
  expires_at_ms: number;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  retry_after_ms?: number;
}
