import type {
  AuditEntry,
  DeviceItem,
  QueueItem,
  StatusResponse,
} from "@necto/web-shared";

export type PageKey = "overview" | "devices" | "queue" | "storage" | "audit" | "send";

export interface DashboardData {
  status: StatusResponse;
  devices: DeviceItem[];
  queue: QueueItem[];
  audit: AuditEntry[];
}
