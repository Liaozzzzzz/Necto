import type { RuntimeSnapshot } from '@/services/runtime';
import { C } from '@/constants/theme';
import { t } from '@/i18n';

export function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

export function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function shortId(hex: string | null | undefined): string {
  return hex ? `${hex.slice(0, 8)}…` : '';
}

export function shortDeviceId(hex: string | null | undefined): string {
  if (!hex) return '—';
  return hex.length <= 14 ? hex : `${hex.slice(0, 8)}…${hex.slice(-4)}`;
}

export function platformLabel(platform: number): string {
  switch (platform) {
    case 0:
      return 'Windows';
    case 1:
      return 'macOS';
    case 2:
      return 'Linux';
    case 3:
      return 'Android';
    case 4:
      return t('common:server');
    case 5:
      return t('utils:format.browser');
    default:
      return t('common:devices');
  }
}

export function formatClock(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function formatDateTime(ms: number): string {
  const date = new Date(ms);
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
    2,
    '0',
  )}-${String(date.getDate()).padStart(2, '0')}`;
  return `${day} ${formatClock(ms)}`;
}

export function formatWhen(ms: number, now = Date.now()): string {
  const date = new Date(ms);
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return t('utils:format.today', { 0: formatClock(ms) });
  if (date.getFullYear() === current.getFullYear()) {
    return t('utils:format.text', { 0: date.getMonth() + 1, 1: date.getDate(), 2: formatClock(ms) });
  }
  return formatDateTime(ms);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const digits = unit === 1 && value < 10 ? 1 : unit === 1 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function statusColor(phase: RuntimeSnapshot['phase']): string {
  if (phase === 'online') return C.accent;
  if (phase === 'connecting') return C.gold;
  if (phase === 'error' || phase === 'offline') return C.danger;
  return C.muted;
}

export function statusLabel(snapshot: RuntimeSnapshot): string {
  if (snapshot.phase === 'loading') return t('utils:format.starting');
  if (snapshot.phase === 'paused') return t('common:paused');
  if (!snapshot.paired) return t('utils:format.this-device-only');
  if (snapshot.revoked) return t('utils:format.server-access-removed');
  if (snapshot.phase === 'online') return t('common:online');
  if (snapshot.phase === 'connecting') return t('common:connecting');
  if (snapshot.localOnly) return t('utils:format.lan-connection');
  return t('common:offline');
}
