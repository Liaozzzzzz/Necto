import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/App';
import { makeDetail, makeEvent, makeFileHistoryResult, makeFileItem, makeSettings, makeStatus } from '@/test/fixtures';
import type {
  DesktopPairRequest,
  DesktopPairingPending,
  DesktopStatus,
  HistoryEvent,
  HistoryQuery,
  SettingsUpdate,
} from '@/lib/types';

const REMOTE_ORIGIN = 'fedcba9876543210fedcba9876543210';

function installFakeWails(
  options: {
    initialStatus?: Partial<DesktopStatus>;
    initialEvents?: HistoryEvent[];
  } = {},
) {
  const first = makeEvent({
    id: '019b3dc0-0000-7000-8000-000000000001',
    preview: 'hello world',
    size_bytes: 11,
    received_at_ms: 1_766_000_000_000,
  });
  const second = makeEvent({
    id: '019b3dc0-0000-7000-8000-000000000002',
    preview: 'pinned note',
    size_bytes: 11,
    received_at_ms: 1_766_000_001_000,
    pinned: true,
    seq: 2,
    origin: REMOTE_ORIGIN,
  });
  let currentStatus: DesktopStatus = makeStatus({
    paired: true,
    online: true,
    sync_available: true,
    hub_url: 'ws://nas:8080/ws/v1',
    ...options.initialStatus,
  });
  let currentSettings = makeSettings();
  let events: HistoryEvent[] = options.initialEvents ?? [second, first];
  const texts = new Map(events.map((event) => [event.id, event.preview]));

  const GetHistory = vi.fn(async (query: HistoryQuery) => {
    let list = [...events];
    if (query.pinned_only) list = list.filter((event) => event.pinned);
    if (query.origin) list = list.filter((event) => event.origin === query.origin);
    if (query.query.trim()) {
      const q = query.query.toLowerCase();
      list = list.filter((event) => (texts.get(event.id) ?? '').toLowerCase().includes(q));
    }
    return list.slice(0, query.limit);
  });
  const GetStatus = vi.fn(async () => currentStatus);
  const GetSettings = vi.fn(async () => currentSettings);
  const GetEvent = vi.fn(async (id: string) =>
    makeDetail({ ...events.find((event) => event.id === id)!, text: texts.get(id) ?? '' }),
  );
  const GetEventDeliveries = vi.fn(async () => []);
  const GetHistorySentTo = vi.fn(async () => []);
  const RetryEventDelivery = vi.fn(async () => undefined);
  const SetPaused = vi.fn(async (paused: boolean) => {
    currentStatus = { ...currentStatus, paused, paused_until_ms: 0 };
    return currentStatus;
  });
  const PauseFor = vi.fn(async (minutes: number) => {
    currentStatus = { ...currentStatus, paused: true, paused_until_ms: Date.now() + minutes * 60_000 };
    return currentStatus;
  });
  const ApplyEvent = vi.fn(async (id: string) => {
    const updated = { ...events.find((event) => event.id === id)!, apply_state: 1, applied_at_ms: Date.now() };
    events = events.map((event) => (event.id === id ? updated : event));
    return updated;
  });
  const SetPinned = vi.fn(async (id: string, pinned: boolean) => {
    const updated = { ...events.find((event) => event.id === id)!, pinned };
    events = events.map((event) => (event.id === id ? updated : event));
    return updated;
  });
  const DeleteEvent = vi.fn(async (id: string) => {
    events = events.filter((event) => event.id !== id);
    currentStatus = { ...currentStatus, history_count: events.length };
    return true;
  });
  const UpdateSettings = vi.fn(async (input: SettingsUpdate) => {
    currentSettings = { ...currentSettings, ...input };
    currentStatus = { ...currentStatus, device_name: currentSettings.device_name };
    return currentSettings;
  });
  const ClearHistory = vi.fn(async () => {
    const before = events.length;
    events = events.filter((event) => event.pinned);
    currentStatus = { ...currentStatus, history_count: events.length };
    return { removed: before - events.length };
  });
  const CaptureCurrentClipboard = vi.fn(async () => ({ captured: false, reason: 'empty', event: null }));
  const SendText = vi.fn(async (text: string) =>
    makeEvent({ id: '019b3dc0-0000-7000-8000-000000000300', preview: text, size_bytes: text.length }),
  );
  const GetFileHistory = vi.fn(async () =>
    makeFileHistoryResult({
      items: [makeFileItem({ name: '季度报告.pdf' })],
      total: 1,
      summary: { sent: 1, received: 0, active: 0, failed: 0 },
    }),
  );
  const ChooseDownloadDirectory = vi.fn(async () => 'D:/Downloads/Necto');
  const GetPendingNotifications = vi.fn(async () => [] as import('@/lib/types').DesktopNotification[]);
  const ReplyNotification = vi.fn(async () => true);
  const GetDevices = vi.fn(async () => {
    const localId = currentStatus.device_id;
    const local = {
      device_id: localId,
      name: '书房电脑',
      platform: 1,
      online: true,
      local: true,
      joined_at_ms: 0,
      last_seen_ms: 0,
    };
    if (!currentStatus.paired) return [local];
    return [
      local,
      {
        device_id: REMOTE_ORIGIN,
        name: '书房手机',
        platform: 3,
        online: true,
        local: false,
        joined_at_ms: 0,
        last_seen_ms: 0,
        via_server: true,
        accesses: [{ group_id: 'server-group', kind: 'server', state: 'active' }],
      },
    ];
  });
  const PendingPairRequests = vi.fn(async (): Promise<DesktopPairRequest[]> => []);
  const PendingPairings = vi.fn(async (): Promise<DesktopPairingPending[]> => []);
  const AnswerPairRequest = vi.fn(async () => undefined);
  const AnswerPairingConfirmation = vi.fn(async () => undefined);
  const ProbeLanPeer = vi.fn(async () => false);
  const UnpairLocalDevice = vi.fn(async () => undefined);
  const RemoveServerAccess = vi.fn(async () => currentStatus.epoch + 1);
  const RotateKey = vi.fn(async () => currentStatus.epoch + 1);
  const LeaveSharedGroup = vi.fn(async () => currentStatus.epoch + 1);
  const SetPeerPermissions = vi.fn(async (deviceID: string, send: number, recv: number) => ({
    device_id: deviceID,
    send_mask: send,
    receive_mask: recv,
    remote_send_mask: 127,
    remote_recv_mask: 127,
  }));
  const JoinHub = vi.fn(async (_uri: string) => {
    currentStatus = {
      ...currentStatus,
      paired: true,
      online: true,
      sync_available: true,
      hub_url: 'quic://nas.local:4433',
      epoch: 2,
      server_access_state: 'online',
    };
    return {
      device_id: currentStatus.device_id,
      hub_url: currentStatus.hub_url,
      sas: '123456',
      epoch: currentStatus.epoch,
    };
  });

  const bindings = {
    GetStatus,
    GetSettings,
    GetHistory,
    GetEvent,
    GetEventDeliveries,
    GetHistorySentTo,
    RetryEventDelivery,
    SetPaused,
    PauseFor,
    ApplyEvent,
    SetPinned,
    DeleteEvent,
    UpdateSettings,
    ClearHistory,
    CaptureCurrentClipboard,
    SendText,
    GetFileHistory,
    ChooseDownloadDirectory,
    GetPendingNotifications,
    ReplyNotification,
    GetDevices,
    JoinHub,
    PendingPairRequests,
    PendingPairings,
    AnswerPairRequest,
    AnswerPairingConfirmation,
    ProbeLanPeer,
    UnpairLocalDevice,
    RemoveServerAccess,
    RotateKey,
    LeaveSharedGroup,
    SetPeerPermissions,
  };
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, 'go', {
    configurable: true,
    value: { main: { DesktopApp: bindings } },
  });
  Object.defineProperty(window, 'runtime', {
    configurable: true,
    value: { EventsOn },
  });
  return { ...bindings, EventsOn };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
  Reflect.deleteProperty(window, 'runtime');
});

describe('Necto desktop App', () => {
  it('opens the local shell without any access and reads local state', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails({
      initialStatus: {
        paired: false,
        online: false,
        sync_available: false,
        hub_url: '',
        server_access_state: 'none',
      },
    });
    render(<App />);

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    expect(nav).toBeInTheDocument();
    expect(await screen.findByText('本机同步已开启')).toBeInTheDocument();
    expect(bindings.GetStatus).toHaveBeenCalled();
    await waitFor(() => expect(bindings.GetSettings).toHaveBeenCalled());
    expect(bindings.GetHistory).toHaveBeenCalled();
    expect(bindings.GetPendingNotifications).toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: /连接这台电脑到设备网络/ })).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: /设备/ }));
    expect(await screen.findByRole('heading', { name: /附近设备/ })).toBeInTheDocument();
    expect(screen.getByText('还没有其他设备')).toBeInTheDocument();
    // 服务器接入分区在第二个页签里；默认显示设备列表。
    expect(screen.queryByLabelText('服务器配对码')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '服务器接入' }));
    expect(screen.getByRole('heading', { name: '服务器远程接入' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '加入服务器设备网络' }));
    expect(screen.getByLabelText('服务器配对码')).toBeInTheDocument();
  });

  it('shows the local runtime pulse on the overview', async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dayStarts = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(today);
      day.setDate(today.getDate() - (6 - index));
      return day.getTime();
    });
    installFakeWails({
      initialStatus: {
        today_count: 3,
        today_text_count: 2,
        daily_counts: dayStarts.map((day_start_ms, index) => ({
          day_start_ms,
          count: index === 5 ? 2 : index === 6 ? 3 : 0,
        })),
      },
    });
    render(<App />);

    expect(await screen.findByText('本机同步已开启')).toBeInTheDocument();
    expect(screen.getByText('近 7 天收录')).toBeInTheDocument();
    expect(screen.getByText('文字 2')).toBeInTheDocument();
    expect(screen.getByText('其他内容 1')).toBeInTheDocument();
    expect(screen.getByText('昨天全天 2 条 · 今天 00:00 至今')).toBeInTheDocument();
    expect(screen.getByText('本机运行')).toBeInTheDocument();
    expect(screen.getByText('750 毫秒')).toBeInTheDocument();
    expect(screen.getByText('30 天 / 5,000 条')).toBeInTheDocument();
  });

  it('shows a server join error inside the device access card', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails({
      initialStatus: {
        paired: false,
        online: false,
        sync_available: false,
        hub_url: '',
        server_access_state: 'none',
      },
    });
    bindings.JoinHub.mockRejectedValueOnce(new Error('配对码已过期'));
    render(<App />);

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: /设备/ }));
    await user.click(screen.getByRole('tab', { name: '服务器接入' }));
    await user.click(screen.getByRole('button', { name: '加入服务器设备网络' }));
    await user.type(await screen.findByLabelText('服务器配对码'), 'necto://pair?v=1&group=expired');
    await user.click(screen.getByRole('button', { name: '接入服务器设备网络' }));

    expect(await screen.findByText('配对码已过期')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '主导航' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /设备列表/ }));
    expect(screen.getByRole('heading', { name: /附近设备/ })).toBeInTheDocument();
  });

  it('keeps the local shell usable after server access is revoked', async () => {
    const bindings = installFakeWails({
      initialStatus: {
        paired: false,
        revoked: true,
        online: false,
        sync_available: false,
        hub_url: '',
        server_access_state: 'revoked',
      },
    });
    render(<App />);

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    expect(await screen.findByText('本机同步已开启')).toBeInTheDocument();
    await waitFor(() => expect(bindings.GetHistory).toHaveBeenCalled());
    await userEvent.setup().click(within(nav).getByRole('button', { name: /设备/ }));
    await userEvent.setup().click(screen.getByRole('tab', { name: '服务器接入' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('服务器接入已被移除');
    await userEvent.setup().click(screen.getByRole('tab', { name: /设备列表/ }));
    expect(screen.getByRole('heading', { name: /附近设备/ })).toBeInTheDocument();
  });

  it('uses named source devices in history filters and can return to all sources', async () => {
    const user = userEvent.setup();
    const localId = makeStatus().device_id;
    const remoteEvents = Array.from({ length: 5 }, (_, index) =>
      makeEvent({
        id: `019b3dc0-0000-7000-8000-00000000010${index}`,
        preview: `remote ${index}`,
        origin: REMOTE_ORIGIN,
        received_at_ms: 1_766_000_000_000 + index,
        seq: index + 1,
      }),
    );
    const localEvent = makeEvent({
      id: '019b3dc0-0000-7000-8000-000000000200',
      preview: 'local old',
      origin: localId,
      received_at_ms: 1_766_000_000_500,
      seq: 6,
    });
    const bindings = installFakeWails({ initialEvents: [...remoteEvents, localEvent] });
    render(<App />);
    await screen.findByText('本机同步已开启');

    await user.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: /内容/ }));
    await waitFor(() => expect(bindings.GetDevices).toHaveBeenCalled());
    expect(await screen.findByText('local old')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '按来源设备筛选' }));
    await user.click(await screen.findByRole('option', { name: /书房手机/ }));
    await waitFor(() =>
      expect(bindings.GetHistory.mock.calls.some(([query]) => query.origin === REMOTE_ORIGIN)).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText('local old')).not.toBeInTheDocument());
    expect(screen.getAllByText(/来自 书房手机/).length).toBeGreaterThan(0);

    const callsBeforeReset = bindings.GetHistory.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '按来源设备筛选' }));
    expect(await screen.findByRole('option', { name: /书房电脑/ })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /书房电脑/ }));
    await waitFor(() =>
      expect(bindings.GetHistory.mock.calls.slice(callsBeforeReset).some(([query]) => query.origin === localId)).toBe(
        true,
      ),
    );
    expect(await screen.findByText('local old')).toBeInTheDocument();

    const callsBeforeAll = bindings.GetHistory.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '按来源设备筛选' }));
    await user.click(await screen.findByRole('option', { name: /全部来源设备/ }));
    await waitFor(() =>
      expect(bindings.GetHistory.mock.calls.slice(callsBeforeAll).some(([query]) => query.origin === '')).toBe(true),
    );
    expect(await screen.findByText('remote 0')).toBeInTheDocument();
  });

  it('loads real local state, pauses monitoring and applies a history entry', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);

    expect(await screen.findByText('本机同步已开启')).toBeInTheDocument();
    expect(await screen.findByText('hello world')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: '暂停同步' })[0]);
    await waitFor(() => expect(bindings.SetPaused).toHaveBeenCalledWith(true));
    expect(await screen.findByText('本机同步已暂停')).toBeInTheDocument();
    // 暂停/恢复只有顶栏一个入口；总览 hero 不再重复放开关。
    expect(screen.getAllByRole('button', { name: '恢复同步' })).toHaveLength(1);
    await user.click(screen.getAllByRole('button', { name: '恢复同步' })[0]);
    await waitFor(() => expect(bindings.SetPaused).toHaveBeenLastCalledWith(false));
    expect(await screen.findByText('本机同步已开启')).toBeInTheDocument();

    await user.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: /内容/ }));
    expect(await screen.findByText('hello world')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /hello world/ }));
    expect(await screen.findByRole('heading', { name: 'hello world' })).toBeInTheDocument();
    expect(await screen.findByText('hello world', { selector: 'pre' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /放回剪贴板/ }));
    await waitFor(() => expect(bindings.ApplyEvent).toHaveBeenCalledWith('019b3dc0-0000-7000-8000-000000000001'));
    // No "put back" confirmation note is shown after the action.
    expect(screen.queryByText(/已放回系统剪贴板/)).not.toBeInTheDocument();
  });

  it('searches history and updates settings through the bound methods', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText('本机同步已开启');

    await user.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: /内容/ }));
    await user.type(screen.getByRole('searchbox', { name: '搜索内容' }), 'note');
    await waitFor(() => {
      expect(screen.getByText('pinned note')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /hello world/ })).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '仅看置顶' }));
    await waitFor(() => expect(screen.getByText('筛选出 1 条', { exact: false })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /设置/ }));
    expect(await screen.findByRole('heading', { name: '设置' })).toBeInTheDocument();
    const name = screen.getByLabelText('设备名称');
    await user.clear(name);
    await user.type(name, '新的书房电脑');
    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    await waitFor(() => expect(bindings.UpdateSettings).toHaveBeenCalledTimes(1));
    expect(bindings.UpdateSettings).toHaveBeenCalledWith({
      device_name: '新的书房电脑',
      clipboard_enabled: true,
      poll_interval_ms: 750,
      autostart_enabled: false,
      download_dir: 'C:/Users/test/Downloads',
      auto_apply_max_age_minutes: 10,
      max_concurrent_incoming: 3,
      catch_up_enabled: true,
    });
  });

  it('merges clipboard and transfer records into one content timeline with quick send', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText('本机同步已开启');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: /内容 剪贴板记录与文件传输/ }));
    expect(await screen.findByRole('heading', { name: '内容' })).toBeInTheDocument();
    // 统一时间线：剪贴板记录与文件传输按时间汇入同一列表。
    expect(await screen.findByText('hello world')).toBeInTheDocument();
    expect(await screen.findByText('季度报告.pdf')).toBeInTheDocument();

    // 发送区常驻本页：展开后输入并发送。
    await user.click(screen.getByRole('button', { name: '发送文字' }));
    await user.type(screen.getByLabelText('要发送的文字'), '从电脑主动发送');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(bindings.SendText).toHaveBeenCalledWith('从电脑主动发送'));
    expect((await screen.findAllByText('已保存到本机历史，并加入待发送队列。')).length).toBeGreaterThan(0);
  });

  it('shows a global back-to-top button after scrolling the page body', async () => {
    const user = userEvent.setup();
    installFakeWails();
    render(<App />);
    await screen.findByText('本机同步已开启');

    const main = document.querySelector('main')!;
    expect(screen.queryByRole('button', { name: '回到顶部' })).not.toBeInTheDocument();

    const scrollTo = vi.fn();
    main.scrollTo = scrollTo;
    fireEvent.scroll(main, { target: { scrollTop: 600 } });
    const button = await screen.findByRole('button', { name: '回到顶部' });

    await user.click(button);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });

    fireEvent.scroll(main, { target: { scrollTop: 0 } });
    await waitFor(() => expect(screen.queryByRole('button', { name: '回到顶部' })).not.toBeInTheDocument());
  });

  it('shows transfer records inline on the content page, then changes the download directory', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText('本机同步已开启');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: /内容 剪贴板记录与文件传输/ }));
    // 文件记录与剪贴板记录同列；点开行后右侧内嵌显示文件详情，不再跳转独立页面。
    await user.click(await screen.findByRole('button', { name: /季度报告/ }));
    expect(await screen.findByTestId('file-detail')).toBeInTheDocument();
    expect(screen.getByText('类型')).toBeInTheDocument();
    expect(screen.queryByText('更改保存位置')).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: /设置/ }));
    expect(await screen.findByRole('heading', { name: '设置' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    const downloadDir = screen.getByLabelText('接收文件保存位置');
    expect(downloadDir).toHaveValue('C:/Users/test/Downloads');

    await user.click(screen.getByRole('button', { name: '选择文件夹' }));
    await waitFor(() => expect(bindings.ChooseDownloadDirectory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(downloadDir).toHaveValue('D:/Downloads/Necto'));
    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    await waitFor(() =>
      expect(bindings.UpdateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          download_dir: 'D:/Downloads/Necto',
        }),
      ),
    );
  });

  it('keeps page titles free of manual-style subtitles', async () => {
    const user = userEvent.setup();
    installFakeWails();
    render(<App />);
    expect(await screen.findByRole('heading', { name: '总览', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/从监听状态到近七日收录/)).not.toBeInTheDocument();

    const nav = screen.getByRole('navigation', { name: '主导航' });

    await user.click(within(nav).getByRole('button', { name: /内容 剪贴板记录与文件传输/ }));
    expect(await screen.findByRole('heading', { name: '内容', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/剪贴板记录与文件传输按时间汇入同一条流/)).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: /文件夹同步 增量同步、版本与回收站/ }));
    expect(await screen.findByRole('heading', { name: '文件夹同步', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/双向同步或单向备份/)).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: /设备与连接 配对与远程接入/ }));
    expect(await screen.findByRole('heading', { name: '设备与连接', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/本机身份、局域网配对与服务器远程接入/)).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: /设置 监听、启动与保存偏好/ }));
    expect(await screen.findByRole('heading', { name: '设置', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/监听、启动与后台、文件接收和本机数据偏好/)).not.toBeInTheDocument();
  });
});

describe('Necto desktop notification mirror', () => {
  it('shows a mirrored phone notification and replies to its origin', async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    const notification = {
      id: '00112233445566778899aabbccddeeff',
      app_name: 'Messages',
      package: 'com.example.messages',
      title: 'Alice',
      text: 'Are you there?',
      posted_at_ms: 1_766_000_000_000,
      replyable: true,
      origin: 'a'.repeat(32),
      origin_name: 'Pixel',
      received_at_ms: 1_766_000_000_100,
    };
    bindings.GetPendingNotifications.mockResolvedValueOnce([notification]);
    render(<App />);
    expect(await screen.findByText('Are you there?')).toBeInTheDocument();
    expect(screen.getByText(/来自 Pixel/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('回复这条通知'), 'On my way');
    await user.click(screen.getByRole('button', { name: '回复' }));
    await waitFor(() =>
      expect(bindings.ReplyNotification).toHaveBeenCalledWith(notification.id, notification.origin, 'On my way'),
    );
    expect(await screen.findByText('已把回复发回手机。')).toBeInTheDocument();
  });

  it('opens the command palette with ⌘K and composes text through a command', async () => {
    installFakeWails();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('navigation', { name: '主导航' });
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: '命令面板' });
    const input = within(dialog).getByRole('combobox', { name: '搜索页面、动作或外观设置…' });
    expect(input).toHaveFocus();

    await user.type(input, '发送文字');
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { name: '内容', level: 1 })).toBeInTheDocument();
    const textarea = await screen.findByLabelText('要发送的文字');
    await waitFor(() => expect(textarea).toHaveFocus());
    expect(screen.queryByRole('dialog', { name: '命令面板' })).not.toBeInTheDocument();
  });

  it('opens the command palette from the top bar and navigates by clicking a result', async () => {
    installFakeWails();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('navigation', { name: '主导航' });
    await user.click(screen.getByRole('button', { name: '打开命令面板（⌘K）' }));
    const dialog = await screen.findByRole('dialog', { name: '命令面板' });
    await user.type(within(dialog).getByRole('combobox'), '文件夹');
    await user.click(within(dialog).getByRole('option', { name: /文件夹同步/ }));
    expect(await screen.findByRole('heading', { name: '文件夹同步', level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '命令面板' })).not.toBeInTheDocument();
  });
  it('shows an incoming LAN pair request on any page', async () => {
    const bindings = installFakeWails();
    bindings.PendingPairRequests.mockResolvedValueOnce([
      { device_id: 'c'.repeat(32), name: 'Pixel 9', requested_at_ms: Date.now() },
    ]);
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: /内容/ }));
    const dialog = await screen.findByRole('dialog', { name: '允许这台设备发起配对？' });
    expect(within(dialog).getByText(/Pixel 9/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '允许配对' }));
    await waitFor(() => expect(bindings.AnswerPairRequest).toHaveBeenCalledWith('c'.repeat(32), true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows a pending pairing SAS on any page', async () => {
    const bindings = installFakeWails();
    bindings.PendingPairings.mockResolvedValueOnce([{ device_id: 'c'.repeat(32), sas: '123456' }]);
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('navigation', { name: '主导航' });
    const dialog = await screen.findByRole('dialog', { name: '请核对新设备的验证码' });
    expect(within(dialog).getByText('123456')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the join SAS event on any page', async () => {
    const bindings = installFakeWails();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('navigation', { name: '主导航' });
    const subscription = (
      bindings.EventsOn.mock.calls as unknown as [string, (payload: { sas: string; inviterName?: string }) => void][]
    ).find((call) => call[0] === 'pairing:join-sas');
    expect(subscription).toBeDefined();
    act(() => {
      subscription![1]({ sas: '654321', inviterName: 'Pixel 9' });
    });

    const dialog = await screen.findByRole('dialog', { name: '核对另一台设备上的验证码' });
    expect(within(dialog).getByText('654321')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认一致' }));
    await waitFor(() => expect(bindings.AnswerPairingConfirmation).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
