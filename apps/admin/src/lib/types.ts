import type {
  AuditEntry,
  DeviceItem,
  QueueItem,
  StatusResponse,
} from "@necto/web-shared";

export type PageKey = "overview" | "devices" | "queue" | "storage" | "audit" | "send" | "settings";

export interface QueueSettings {
  envelope_ttl_hours: number;
  max_envelopes_per_device: number;
  envelope_batch: number;
}

export interface SettingsResponse {
  queue: QueueSettings;
}

export interface DashboardData {
  status: StatusResponse;
  devices: DeviceItem[];
  queue: QueueItem[];
  audit: AuditEntry[];
}
