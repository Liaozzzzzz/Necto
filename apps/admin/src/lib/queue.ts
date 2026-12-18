import type { QueueItem } from "@necto/web-shared";

export type QueueTone = "success" | "neutral" | "warning" | "danger" | "info";

export interface QueuePresentation {
  label: string;
  tone: QueueTone;
  /** Recipients that have received and persisted the envelope (delivered + acked). */
  received: number;
}

// The envelope row's own state only tracks expiry/all-acked. An envelope whose
// recipients all sent DeliveredAck is still state=0 until TTL, so the visible
// status has to be derived from the per-recipient delivery counts as well.
export function presentQueueItem(item: QueueItem): QueuePresentation {
  const received = Math.min(item.recipient_count, item.delivered + item.acked);
  if (item.state === 1) return { label: "已过期", tone: "warning", received };
  if (item.state === 2) return { label: "全部确认", tone: "success", received };
  if (item.recipient_count === 0) return { label: "无收件成员", tone: "neutral", received: 0 };
  const handled = received + item.rejected;
  if (handled < item.recipient_count) {
    if (handled === 0) return { label: "等待投递", tone: "neutral", received };
    return { label: "投递中", tone: "neutral", received };
  }
  if (item.rejected > 0) return { label: "部分拒收", tone: "warning", received };
  if (item.acked === item.recipient_count) return { label: "全部确认", tone: "success", received };
  return { label: "全部送达", tone: "success", received };
}

export function presentRecipientState(state: number): { label: string; tone: QueueTone } {
  switch (state) {
    case 0:
      return { label: "等待投递", tone: "neutral" };
    case 1:
      return { label: "已送达", tone: "success" };
    case 2:
      return { label: "已确认", tone: "success" };
    case 3:
      return { label: "已拒收", tone: "danger" };
    case 4:
      return { label: "已过期", tone: "warning" };
    default:
      return { label: `未知状态 ${state}`, tone: "neutral" };
  }
}

export function presentQueueEvent(kind: string): { label: string; tone: QueueTone } {
  switch (kind) {
    case "queued":
      return { label: "入队", tone: "info" };
    case "delivered":
      return { label: "送达", tone: "success" };
    case "acked":
      return { label: "确认", tone: "success" };
    case "rejected":
      return { label: "拒收", tone: "danger" };
    case "expired":
      return { label: "过期", tone: "warning" };
    default:
      return { label: kind, tone: "neutral" };
  }
}
