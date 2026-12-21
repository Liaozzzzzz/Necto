import type {DevicePeerRecord} from '@necto/core-ts';
import type {HistoryEntry} from './serialization';
import type {RuntimeSnapshot} from './runtime';
import {toHex} from './serialization';

/** A peer without a profile name still deserves a readable label. */
export function peerDisplayName(device: DevicePeerRecord): string {
  const name = device.name?.trim();
  return name || '未命名设备';
}

/**
 * History rows only persist an 8-character prefix of the sender's device id.
 * Resolve it against the current device list so the UI can show the same
 * human-friendly name as the devices page instead of leaking a hex id.
 */
export function historySourceName(
  snapshot: RuntimeSnapshot,
  entry: Pick<HistoryEntry, 'direction' | 'from'>,
): string {
  if (entry.direction === 'out') return '本机';
  if (!entry.from) return '其他设备';
  const prefix = entry.from.toLowerCase();
  if (snapshot.deviceId?.toLowerCase().startsWith(prefix)) {
    return snapshot.deviceName || '本机';
  }
  const device = snapshot.devices.find(candidate =>
    toHex(candidate.deviceId).toLowerCase().startsWith(prefix),
  );
  return device ? peerDisplayName(device) : '未知设备';
}

/** One-line "from" copy shared by recent rows, history cards and file rows. */
export function historySourceText(
  snapshot: RuntimeSnapshot,
  entry: Pick<HistoryEntry, 'direction' | 'from'>,
): string {
  if (entry.direction === 'out') return '本机发送给其他设备';
  return `来自 ${historySourceName(snapshot, entry)}`;
}

export function clipboardKindLabel(kind?: HistoryEntry['clipKind']): string {
  switch (kind) {
    case 'html':
      return 'HTML';
    case 'rtf':
      return 'RTF';
    case 'png':
      return 'PNG 图片';
    default:
      return '纯文本';
  }
}
