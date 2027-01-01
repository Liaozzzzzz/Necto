import type {
  DesktopSettings,
  DesktopStatus,
  FileHistoryItem,
  FileHistoryResult,
  HistoryDetail,
  HistoryEvent,
} from '@/lib/types';

export function makeStatus(overrides: Partial<DesktopStatus> = {}): DesktopStatus {
  const status: DesktopStatus = {
    version: '0.1.0-dev',
    device_id: '0123456789abcdef0123456789abcdef',
    device_name: '书房电脑',
    platform: 'windows',
    paired: false,
    revoked: false,
    online: false,
    transport: '',
    epoch: 1,
    sync_available: false,
    paused: false,
    paused_until_ms: 0,
    clipboard_enabled: true,
    clipboard_watching: true,
    clipboard_poll_ms: 750,
    history_count: 2,
    pinned_count: 1,
    today_count: 1,
    today_text_count: 1,
    daily_counts: [],
    last_capture_ms: 1_766_000_000_000,
    captures_this_run: 2,
    sensitive_skipped: 0,
    autostart_enabled: false,
    autostart_supported: true,
    tray_available: true,
    config_path: 'C:/necto/necto.toml',
    data_dir: 'C:/necto',
    hub_url: '',
    hub_enabled: true,
    last_error: '',
    sync_note: '跨端同步服务尚未接入。当前仅在本机保存剪贴板历史。',
    reconnect_paused_until_ms: 0,
    lan_candidates: [],
    lan_devices: [],
    local_ready: true,
    server_access_state: 'none',
    ...overrides,
  };
  if (overrides.server_access_state === undefined) {
    status.server_access_state =
      status.revoked && !status.paired
        ? 'revoked'
        : status.paired && !status.local_only
          ? status.online
            ? 'online'
            : 'offline'
          : 'none';
  }
  return status;
}

export function makeSettings(overrides: Partial<DesktopSettings> = {}): DesktopSettings {
  return {
    device_name: '书房电脑',
    clipboard_enabled: true,
    poll_interval_ms: 750,
    autostart_enabled: false,
    autostart_supported: true,
    download_dir: 'C:/Users/test/Downloads',
    default_download_dir: 'C:/Users/test/Downloads',
    config_path: 'C:/necto/necto.toml',
    data_dir: 'C:/necto',
    hub_url: '',
    hub_enabled: true,
    retain_days: 30,
    retain_items: 5000,
    auto_apply_max_age_minutes: 10,
    max_concurrent_incoming: 3,
    max_concurrent_outgoing: 3,
    max_file_bytes: 128 * 1024 * 1024,
    upload_policy: 'eager',
    auto_accept: true,
    ...overrides,
  };
}

export function makeEvent(overrides: Partial<HistoryEvent> = {}): HistoryEvent {
  return {
    id: '019b3dc0-0000-7000-8000-000000000001',
    kind: 0,
    preview: 'hello world',
    size_bytes: 11,
    created_at_ms: 1_766_000_000_000,
    received_at_ms: 1_766_000_000_000,
    pinned: false,
    apply_state: 0,
    applied_at_ms: 0,
    origin: '0123456789abcdef0123456789abcdef',
    seq: 1,
    local: true,
    ...overrides,
  };
}

export function makeDetail(overrides: Partial<HistoryDetail> = {}): HistoryDetail {
  return {
    ...makeEvent(),
    text: 'hello world',
    ...overrides,
  };
}

export function makeFileItem(overrides: Partial<FileHistoryItem> = {}): FileHistoryItem {
  return {
    transfer_id: '019b3dc0-0000-7000-8000-000000000099',
    direction: 'out',
    delivery_state: 'delivered',
    name: '季度报告.pdf',
    size_bytes: 2_097_152,
    mime: 'application/pdf',
    bytes_done: 2_097_152,
    local_path: '',
    sender: '0123456789abcdef0123456789abcdef',
    sender_name: '书房电脑',
    error: '',
    pinned: false,
    created_at_ms: 1_766_000_000_000,
    updated_at_ms: 1_766_000_005_000,
    ...overrides,
  };
}

export function makeFileHistoryResult(overrides: Partial<FileHistoryResult> = {}): FileHistoryResult {
  return {
    items: [],
    total: 0,
    has_more: false,
    summary: { sent: 0, received: 0, active: 0, failed: 0 },
    ...overrides,
  };
}
