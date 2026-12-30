import type { DesktopSettings } from "../../lib/types";

export interface SettingsDraft {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  catch_up_enabled: boolean;
  file_retry_count: number;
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
    catch_up_enabled: settings.catch_up_enabled ?? true,
    file_retry_count: settings.file_retry_count ?? 5,
  };
}
