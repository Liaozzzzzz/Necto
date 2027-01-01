import type { DesktopSettings } from '@/lib/types';

export interface SettingsDraft {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  max_concurrent_outgoing: number;
  max_file_bytes_mib: number;
  upload_policy: 'eager' | 'lazy';
  auto_accept: boolean;
  catch_up_enabled: boolean;
  file_retry_count: number;
  spool_max_mib: number;
  spool_ttl_hours: number;
  retain_days: number;
  retain_items: number;
}

export const POLL_OPTIONS = [300, 500, 750, 1000, 1500, 2000];

export function draftFrom(settings: DesktopSettings): SettingsDraft {
  return {
    device_name: settings.device_name,
    clipboard_enabled: settings.clipboard_enabled,
    poll_interval_ms: settings.poll_interval_ms,
    autostart_enabled: settings.autostart_enabled,
    download_dir: settings.download_dir,
    auto_apply_max_age_minutes: settings.auto_apply_max_age_minutes,
    max_concurrent_incoming: settings.max_concurrent_incoming,
    max_concurrent_outgoing: settings.max_concurrent_outgoing,
    max_file_bytes_mib: Math.round((settings.max_file_bytes ?? 128 * 1024 * 1024) / (1024 * 1024)),
    upload_policy: settings.upload_policy ?? 'eager',
    auto_accept: settings.auto_accept ?? true,
    catch_up_enabled: settings.catch_up_enabled ?? true,
    file_retry_count: settings.file_retry_count ?? 5,
    spool_max_mib: Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024)),
    spool_ttl_hours: settings.spool_ttl_hours ?? 24,
    retain_days: settings.retain_days,
    retain_items: settings.retain_items,
  };
}
