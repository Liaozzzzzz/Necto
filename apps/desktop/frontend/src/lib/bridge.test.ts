import { desktop, errorText, hasDesktopBridge } from '@/lib/bridge';
import type { DesktopStatus, HistoryEvent } from '@/lib/types';

const statusFixture = {
  version: '0.1.0-dev',
  device_id: 'device',
  device_name: 'Desk',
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
  history_count: 0,
  pinned_count: 0,
  today_count: 0,
  last_capture_ms: 0,
  captures_this_run: 0,
  sensitive_skipped: 0,
  autostart_enabled: false,
  autostart_supported: true,
  tray_available: true,
  config_path: 'C:/necto/necto.toml',
  data_dir: 'C:/necto',
  hub_url: '',
  hub_enabled: true,
  last_error: '',
  sync_note: 'local only',
  reconnect_paused_until_ms: 0,
  lan_candidates: [],
  lan_devices: [],
} satisfies DesktopStatus;

function installBridge(overrides: Record<string, unknown> = {}) {
  const GetStatus = vi.fn(async () => statusFixture);
  const GetHistory = vi.fn(async (): Promise<HistoryEvent[]> => []);
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, 'go', {
    configurable: true,
    value: {
      main: {
        DesktopApp: {
          GetStatus,
          GetHistory,
          ...overrides,
        },
      },
    },
  });
  Object.defineProperty(window, 'runtime', {
    configurable: true,
    value: { EventsOn },
  });
  return { GetStatus, GetHistory, EventsOn };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
  Reflect.deleteProperty(window, 'runtime');
});

describe('Wails bridge', () => {
  it('reports absence instead of inventing local data', async () => {
    expect(hasDesktopBridge()).toBe(false);
    expect(() => desktop.getStatus()).toThrow('未连接到本机服务');
    expect(desktop.onStatusChanged(() => undefined)).toEqual(expect.any(Function));
  });

  it('calls the generated Wails bindings and fills defaults', async () => {
    const fake = installBridge();
    expect(hasDesktopBridge()).toBe(true);
    await expect(desktop.getStatus()).resolves.toEqual(statusFixture);
    await desktop.getHistory({ query: 'hello' });
    expect(fake.GetHistory).toHaveBeenCalledWith({
      query: 'hello',
      limit: 100,
      before_ms: 0,
      pinned_only: false,
      kind: null,
      origin: '',
      since_ms: 0,
      until_ms: 0,
      exclude_sensitive: false,
    });
  });

  it('fills file-history filter defaults before calling the binding', async () => {
    const GetFileHistory = vi.fn(async () => ({
      items: [],
      total: 0,
      has_more: false,
      summary: { sent: 0, received: 0, active: 0, failed: 0 },
    }));
    installBridge({ GetFileHistory });
    await desktop.getFileHistory({ query: 'report' });
    expect(GetFileHistory).toHaveBeenCalledWith({
      query: 'report',
      direction: 'all',
      status: 'all',
      time_range: 'all',
      limit: 50,
      offset: 0,
    });
  });

  it('subscribes through window.runtime and returns its unsubscriber', () => {
    const fake = installBridge();
    const off = vi.fn();
    fake.EventsOn.mockReturnValue(off);
    const unsubscribe = desktop.onHistoryChanged(() => undefined);
    expect(fake.EventsOn).toHaveBeenCalledWith('history:changed', expect.any(Function));
    unsubscribe();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it('wires the local file actions to their generated bindings', async () => {
    const OpenLocalFile = vi.fn(async () => undefined);
    const RevealLocalFile = vi.fn(async () => undefined);
    const GetLocalFilePreview = vi.fn(async () => 'data:image/png;base64,AAAA');
    installBridge({ OpenLocalFile, RevealLocalFile, GetLocalFilePreview });
    await desktop.openLocalFile('file-1');
    await desktop.revealLocalFile('file-1');
    await expect(desktop.getLocalFilePreview('file-1')).resolves.toBe('data:image/png;base64,AAAA');
    expect(OpenLocalFile).toHaveBeenCalledWith('file-1');
    expect(RevealLocalFile).toHaveBeenCalledWith('file-1');
    expect(GetLocalFilePreview).toHaveBeenCalledWith('file-1');
  });

  it('normalizes Go and JS errors', () => {
    expect(errorText('boom')).toBe('boom');
    expect(errorText(new Error('bad'))).toBe('bad');
    expect(errorText({ message: 'wails error' })).toBe('wails error');
    expect(errorText({ nope: true })).toBe('操作未完成，请稍后重试。');
  });
});
