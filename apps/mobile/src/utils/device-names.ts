import type {DevicePeerRecord} from '@necto/core-ts';
import {type HistoryEntry, toHex} from '@/services/serialization';
import type {RuntimeSnapshot} from '@/services/runtime';
import { t } from '@/i18n';

/** A peer without a profile name still deserves a readable label. */
export function peerDisplayName(device: DevicePeerRecord): string {
  const name = device.name?.trim();
  return name || t('utils:device-names.unnamed-device');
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
  if (entry.direction === 'out') return t('common:this-device');
  if (entry.direction === 'local') return t('common:this-device');
  if (!entry.from) return t('utils:device-names.other-devices');
  const prefix = entry.from.toLowerCase();
  if (snapshot.deviceId?.toLowerCase().startsWith(prefix)) {
    return snapshot.deviceName || t('common:this-device');
  }
  const device = snapshot.devices.find(candidate =>
    toHex(candidate.deviceId).toLowerCase().startsWith(prefix),
  );
  return device ? peerDisplayName(device) : t('utils:device-names.unknown-device');
}

/** One-line "from" copy shared by recent rows, history cards and file rows. */
export function historySourceText(
  snapshot: RuntimeSnapshot,
  entry: Pick<HistoryEntry, 'direction' | 'from'>,
): string {
  if (entry.direction === 'out') return t('utils:device-names.from-this-device-to-other-devices');
  if (entry.direction === 'local') return t('utils:device-names.this-devices-clipboard');
  return t('utils:device-names.from', {0: historySourceName(snapshot, entry)});
}

export function clipboardKindLabel(kind?: HistoryEntry['clipKind']): string {
  switch (kind) {
    case 'html':
      return 'HTML';
    case 'rtf':
      return 'RTF';
    case 'png':
      return t('common:png-image');
    default:
      return t('utils:device-names.plain-text');
  }
}
