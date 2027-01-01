import type { DesktopDevice, DesktopPairingPending } from '@/lib/types';
import type { IconName } from '@/components/icon';
import { t } from '@/i18n';

export type PendingSecurityAction =
  | { kind: 'rotate' }
  | { kind: 'revoke'; device: DesktopDevice }
  | { kind: 'leaveShared' }
  | { kind: 'unpairLocal'; device: DesktopDevice };

export const platformNames: Record<number, string> = {
  0: 'Windows',
  1: 'macOS',
  2: 'Linux',
  3: 'Android',
  4: 'pages-devices:device-meta.server',
  5: 'pages-devices:device-meta.browser',
};

export function pairingSasKey(item: DesktopPairingPending): string {
  return `${item.device_id}:${item.sas}`;
}

export function devicePlatform(platform: number): string {
  const name = platformNames[platform];
  return name ? t(name) : t('common:unknown-device');
}

export function deviceIcon(device: DesktopDevice): IconName {
  if (device.local) return 'monitor';
  switch (device.platform) {
    case 0:
    case 1:
    case 2:
      return 'monitor';
    case 4:
      return 'database';
    default:
      return 'devices';
  }
}
