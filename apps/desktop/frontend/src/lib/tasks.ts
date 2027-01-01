import type { IconName } from "@/components/icon";
import { fileOutcome } from "@/lib/content";
import type {
  DeliveryOutcome,
  DesktopDelivery,
  FileHistoryItem,
  HistoryEvent,
} from "@/lib/types";

export type TaskBucket = "active" | "retrying" | "completed" | "failed" | "cancelled";
export type TaskState = DeliveryOutcome | "receiving" | "received";
/** Same content taxonomy as the mobile task list. */
export type TaskCategory = "text" | "link" | "html" | "rtf" | "image" | "file" | "color";

const TASK_COLOR_PATTERN =
  /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^(?:rgb|rgba|hsl|hsla)\([^)]*\)$/;
const TASK_LINK_PATTERN =
  /^(?:https?|ftp):\/\/(?:[^/?#\s@]+@)?(?:\[[0-9a-fA-F:.]+\]|[^/?#\s:@]+)(?::\d*)?(?:[/?#]\S*)?$/i;

/** The protocol kind → content category mapping (kind 0 additionally sniffs the preview). */
export function taskCategoryForKind(kind: number): TaskCategory {
  switch (kind) {
    case 1: return "html";
    case 2: return "rtf";
    case 3: return "image";
    case 4: return "file";
    default: return "text";
  }
}

export function taskCategoryForClip(event: HistoryEvent): TaskCategory {
  const byKind = taskCategoryForKind(event.kind);
  if (byKind !== "text") return byKind;
  const preview = event.preview.trim();
  if (TASK_COLOR_PATTERN.test(preview)) return "color";
  if (!/\s/.test(preview) && TASK_LINK_PATTERN.test(preview)) return "link";
  return "text";
}

export function taskCategoryForFile(item: FileHistoryItem): TaskCategory {
  if (
    item.mime?.trim().toLowerCase().startsWith("image/") ||
    /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(item.name)
  ) {
    return "image";
  }
  return "file";
}

/** Same category copy and i18n keys as the mobile content taxonomy. */
export const TASK_TYPE_ICONS: Record<TaskCategory, IconName> = {
  text: "text",
  link: "link",
  html: "html",
  rtf: "rich-text",
  image: "image",
  file: "file",
  color: "color",
};

export const TASK_TYPE_TONES: Record<TaskCategory, string> = {
  text: "bg-vermilion-soft text-vermilion",
  link: "bg-gold-soft text-gold",
  html: "bg-info-soft text-info",
  rtf: "bg-gold-soft text-gold",
  image: "bg-vermilion-soft text-vermilion",
  file: "bg-vermilion-soft text-vermilion",
  color: "bg-paper-deep text-muted",
};

export const TASK_CATEGORY_LABEL_KEYS: Record<TaskCategory, string> = {
  text: "common:text",
  link: "common:link",
  html: "common:html",
  rtf: "common:rich-text",
  image: "common:images",
  file: "common:files",
  color: "common:color",
};

export const TASK_BUCKETS: readonly TaskBucket[] = [
  "active",
  "retrying",
  "completed",
  "failed",
  "cancelled",
];

export const DEFAULT_TASK_FILTERS: readonly TaskBucket[] = [
  "active",
  "retrying",
];

/** One send task per recipient, plus one task per incoming file. */
export interface DesktopSyncTask {
  key: string;
  /** Clipboard event id or file transfer id. */
  entryId: string;
  source: "clip" | "file";
  direction: "in" | "out";
  name: string;
  /** Clipboard kind for clip tasks; file tasks leave this empty. */
  clipKind?: number;
  category: TaskCategory;
  state: TaskState;
  bucket: TaskBucket;
  reason?: string;
  peerId?: string;
  peerName?: string;
  retryCount: number;
  retryLimit: number;
  size?: number;
  transferredBytes?: number;
  /** Last state/attempt change for this task. */
  updatedAtMs: number;
  /** Next scheduled attempt when the delivery ledger knows it. */
  nextAttemptAtMs?: number;
}

export function taskBucketFor(state: TaskState, retryCount = 0): TaskBucket {
  switch (state) {
    case "pending":
      return retryCount > 0 ? "retrying" : "active";
    case "sending":
    case "receiving":
      return "active";
    case "delivered":
    case "received":
      return "completed";
    case "cancelled":
    case "skipped":
      return "cancelled";
    default:
      return "failed";
  }
}

/** Build tasks from the file-transfer list (one row per recipient target). */
export function buildFileTasks(items: FileHistoryItem[], retryLimit: number): DesktopSyncTask[] {
  const tasks: DesktopSyncTask[] = [];
  for (const item of items) {
    const category = taskCategoryForFile(item);
    if (item.direction === "out") {
      const targets = item.targets ?? [];
      if (targets.length > 0) {
        for (const target of targets) {
          const retryCount = target.retry_count ?? 0;
          tasks.push({
            key: `file:${item.transfer_id}:${target.peer_id}`,
            entryId: item.transfer_id,
            source: "file",
            direction: "out",
            category,
            name: item.name,
            state: target.state,
            bucket: taskBucketFor(target.state, retryCount),
            ...(target.reason ? { reason: target.reason } : {}),
            peerId: target.peer_id,
            peerName: target.peer_name,
            retryCount,
            retryLimit,
            size: item.size_bytes,
            ...(target.bytes_done !== undefined ? {transferredBytes: target.bytes_done} : {}),
            updatedAtMs: target.updated_at_ms || item.updated_at_ms,
          });
        }
      } else if (item.delivery_state) {
        tasks.push({
          key: `file:${item.transfer_id}`,
          entryId: item.transfer_id,
          source: "file",
          direction: "out",
          category,
          name: item.name,
          state: item.delivery_state,
          bucket: taskBucketFor(item.delivery_state, 0),
          ...(item.delivery_reason ? { reason: item.delivery_reason } : {}),
          retryCount: 0,
          retryLimit,
          size: item.size_bytes,
          transferredBytes: item.bytes_done,
          updatedAtMs: item.updated_at_ms,
        });
      }
    } else {
      const state = fileOutcome(item);
      if (!state) continue;
      tasks.push({
        key: `file:${item.transfer_id}`,
        entryId: item.transfer_id,
        source: "file",
        direction: "in",
        category,
        name: item.name,
        state,
        bucket: taskBucketFor(state, 0),
        ...(item.error || item.receive_state === "declined" || item.receive_state === "failed"
          ? { reason: item.error }
          : {}),
        ...(item.sender ? { peerId: item.sender } : {}),
        ...(item.sender_name ? { peerName: item.sender_name } : {}),
        retryCount: 0,
        retryLimit,
        size: item.size_bytes,
        transferredBytes: item.bytes_done,
        updatedAtMs: item.updated_at_ms,
      });
    }
  }
  return tasks;
}

/** Build one task per recipient from the clipboard delivery ledger. */
export function buildClipboardTasks(
  events: HistoryEvent[],
  deliveriesByEvent: Record<string, DesktopDelivery[]>,
  retryLimit: number,
): DesktopSyncTask[] {
  const tasks: DesktopSyncTask[] = [];
  for (const event of events) {
    const category = taskCategoryForClip(event);
    const deliveries = deliveriesByEvent[event.id] ?? [];
    for (const delivery of deliveries) {
      const retryCount = delivery.retry_count ?? 0;
      tasks.push({
        key: `clip:${event.id}:${delivery.peer_id}`,
        entryId: event.id,
        source: "clip",
        direction: "out",
        category,
        name: event.preview,
        clipKind: event.kind,
        state: delivery.state,
        bucket: taskBucketFor(delivery.state, retryCount),
        ...(delivery.reason || delivery.last_error
          ? { reason: delivery.reason || delivery.last_error }
          : {}),
        peerId: delivery.peer_id,
        peerName: delivery.peer_name,
        retryCount,
        retryLimit,
        size: event.size_bytes,
        updatedAtMs: delivery.updated_at_ms || event.received_at_ms,
        ...(delivery.next_try_ms && delivery.next_try_ms > 0
          ? { nextAttemptAtMs: delivery.next_try_ms }
          : {}),
      });
    }
  }
  return tasks;
}

/** Bucket order first, then the newest change within a bucket. */
export function sortTasks<T extends Pick<DesktopSyncTask, "bucket" | "updatedAtMs" | "key">>(tasks: T[]): T[] {
  const order = new Map(TASK_BUCKETS.map((bucket, index) => [bucket, index]));
  return [...tasks].sort(
    (left, right) =>
      (order.get(left.bucket) ?? 0) - (order.get(right.bucket) ?? 0) ||
      right.updatedAtMs - left.updatedAtMs ||
      left.key.localeCompare(right.key),
  );
}
