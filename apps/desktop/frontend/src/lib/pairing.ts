import type { DesktopPairingPending } from '@/lib/types';

/**
 * Stable identity for one invitation's verification prompt. The same device
 * retrying creates a fresh SAS and must prompt again, so the device id alone
 * is not enough.
 */
export function pairingSasKey(item: DesktopPairingPending): string {
  return `${item.device_id}:${item.sas}`;
}
