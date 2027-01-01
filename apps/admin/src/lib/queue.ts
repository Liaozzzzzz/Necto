import type { QueueItem, QueueRecipientStep } from '@necto/web-shared';
import { bodyTypeLabel } from '@/lib/format';

export type QueueTone = 'success' | 'neutral' | 'warning' | 'danger' | 'info';

export interface QueuePresentation {
  label: string;
  tone: QueueTone;
  /** Recipients that have received and persisted the envelope (delivered + acked). */
  received: number;
}

export function isFileMessageType(type: number): boolean {
  return type === 0x20 || type === 0x21 || type === 0x23 || type === 0x24;
}

/**
 * One logical queue row for a file thread, even though the server stores the
 * FileOffer/FileAccept/FileDone protocol messages separately.
 */
export function queueItemLabel(item: Pick<QueueItem, 'body_type'>): string {
  return isFileMessageType(item.body_type) ? '文件发送' : bodyTypeLabel(item.body_type);
}

/** Fine-grained protocol wording used only inside the collapsed technical log. */
export function queueEventTypeLabel(type: number): string {
  switch (type) {
    case 0x20:
      return '发送';
    case 0x21:
      return '受理';
    case 0x23:
      return '完成';
    case 0x24:
      return '取消';
    default:
      return bodyTypeLabel(type);
  }
}

export interface FileRecipientOperation {
  key: 'accept' | 'complete' | 'cancel';
  label: string;
  step: QueueRecipientStep | null;
}

/**
 * A file recipient has two meaningful device operations (accept and complete)
 * plus an optional cancel outcome. Raw protocol message names are deliberately
 * not exposed to this view.
 */
export function fileRecipientOperations(steps: QueueRecipientStep[]): FileRecipientOperation[] {
  const byType = (type: number) => steps.find((step) => step.message_type === type) ?? null;
  const operations: FileRecipientOperation[] = [
    { key: 'accept', label: '受理', step: byType(0x21) },
    { key: 'complete', label: '完成', step: byType(0x23) },
  ];
  const cancel = byType(0x24);
  if (cancel) operations.push({ key: 'cancel', label: '取消', step: cancel });
  return operations;
}

export function presentFileOperation(
  operation: FileRecipientOperation,
  cancelled: boolean,
): { label: string; tone: QueueTone } {
  if (!operation.step) {
    if (operation.key === 'cancel') return { label: '未取消', tone: 'neutral' };
    if (cancelled) return { label: operation.key === 'accept' ? '未受理' : '未完成', tone: 'warning' };
    return { label: `待${operation.label}`, tone: 'neutral' };
  }
  switch (operation.step.state) {
    case 0:
      return { label: `待${operation.label}`, tone: 'neutral' };
    case 1:
    case 2:
      return { label: `已${operation.label}`, tone: 'success' };
    case 3:
      return { label: `${operation.label}失败`, tone: 'danger' };
    case 4:
      return { label: `${operation.label}过期`, tone: 'warning' };
    default:
      return { label: `状态未知`, tone: 'neutral' };
  }
}

// The envelope row's own state only tracks expiry/all-acked. An envelope whose
// recipients all sent DeliveredAck is still state=0 until TTL, so the visible
// status has to be derived from the per-recipient delivery counts as well.
export function presentQueueItem(item: QueueItem): QueuePresentation {
  const received = Math.min(item.recipient_count, item.delivered + item.acked);
  if (item.state === 1) return { label: '已过期', tone: 'warning', received };
  if (item.state === 2) return { label: '全部确认', tone: 'success', received };
  if (item.recipient_count === 0) return { label: '无接收成员', tone: 'neutral', received: 0 };
  const handled = received + item.rejected;
  if (handled < item.recipient_count) {
    if (handled === 0) return { label: '等待投递', tone: 'neutral', received };
    return { label: '投递中', tone: 'neutral', received };
  }
  if (item.rejected > 0) return { label: '部分拒收', tone: 'warning', received };
  if (item.acked === item.recipient_count) return { label: '全部确认', tone: 'success', received };
  return { label: '全部送达', tone: 'success', received };
}

export function presentRecipientState(state: number): { label: string; tone: QueueTone } {
  switch (state) {
    case 0:
      return { label: '等待投递', tone: 'neutral' };
    case 1:
      return { label: '已送达', tone: 'success' };
    case 2:
      return { label: '已确认', tone: 'success' };
    case 3:
      return { label: '已拒收', tone: 'danger' };
    case 4:
      return { label: '已过期', tone: 'warning' };
    default:
      return { label: `未知状态 ${state}`, tone: 'neutral' };
  }
}

export function presentQueueEvent(kind: string): { label: string; tone: QueueTone } {
  switch (kind) {
    case 'queued':
      return { label: '入队', tone: 'info' };
    case 'delivered':
      return { label: '送达', tone: 'success' };
    case 'acked':
      return { label: '确认', tone: 'success' };
    case 'accepted':
      return { label: '受理', tone: 'success' };
    case 'completed':
      return { label: '完成', tone: 'success' };
    case 'cancelled':
      return { label: '取消', tone: 'warning' };
    case 'rejected':
      return { label: '拒收', tone: 'danger' };
    case 'expired':
      return { label: '过期', tone: 'warning' };
    default:
      return { label: kind, tone: 'neutral' };
  }
}
