import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { makeDetail, makeEvent, makeFileHistoryResult, makeFileItem, makeSettings, makeStatus } from "./test/fixtures";
import type { DesktopStatus, HistoryEvent, HistoryQuery, SettingsUpdate } from "./lib/types";

const REMOTE_ORIGIN = "fedcba9876543210fedcba9876543210";

function installFakeWails(options: {
  initialStatus?: Partial<DesktopStatus>;
  initialEvents?: HistoryEvent[];
} = {}) {
  const first = makeEvent({
    id: "019b3dc0-0000-7000-8000-000000000001",
    preview: "hello world",
    size_bytes: 11,
    received_at_ms: 1_766_000_000_000,
  });
  const second = makeEvent({
    id: "019b3dc0-0000-7000-8000-000000000002",
    preview: "pinned note",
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
    hub_url: "ws://nas:8080/ws/v1",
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
      list = list.filter((event) => (texts.get(event.id) ?? "").toLowerCase().includes(q));
    }
    return list.slice(0, query.limit);
  });
  const GetStatus = vi.fn(async () => currentStatus);
  const GetSettings = vi.fn(async () => currentSettings);
  const GetEvent = vi.fn(async (id: string) => makeDetail({ ...events.find((event) => event.id === id)!, text: texts.get(id) ?? "" }));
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
  const CaptureCurrentClipboard = vi.fn(async () => ({ captured: false, reason: "empty", event: null }));
  const SendText = vi.fn(async (text: string) =>
    makeEvent({ id: "019b3dc0-0000-7000-8000-000000000300", preview: text, size_bytes: text.length }),
  );
  const GetFileHistory = vi.fn(async () => makeFileHistoryResult({
    items: [makeFileItem({ name: "季度报告.pdf" })],
    total: 1,
    summary: { sent: 1, received: 0, active: 0, failed: 0 },
  }));
  const ChooseDownloadDirectory = vi.fn(async () => "D:/Downloads/Necto");
  const GetPendingNotifications = vi.fn(async () => [] as import("./lib/types").DesktopNotification[]);
  const ReplyNotification = vi.fn(async () => true);
  const GetDevices = vi.fn(async () => {
    const localId = currentStatus.device_id;
    return [
      {
        device_id: localId, name: "书房电脑", platform: 1, online: true, local: true,
        joined_at_ms: 0, last_seen_ms: 0,
      },
      {
        device_id: REMOTE_ORIGIN, name: "书房手机", platform: 3, online: true, local: false,
        joined_at_ms: 0, last_seen_ms: 0,
      },
    ];
  });
  const JoinHub = vi.fn(async (_uri: string) => {
    currentStatus = {
      ...currentStatus,
      paired: true,
      online: true,
      sync_available: true,
      hub_url: "quic://nas.local:4433",
      epoch: 2,
    };
    return {
      device_id: currentStatus.device_id,
      hub_url: currentStatus.hub_url,
      sas: "123456",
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
  };
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, "go", {
    configurable: true,
    value: { main: { DesktopApp: bindings } },
  });
  Object.defineProperty(window, "runtime", {
    configurable: true,
    value: { EventsOn },
  });
  return bindings;
}

afterEach(() => {
  Reflect.deleteProperty(window, "go");
  Reflect.deleteProperty(window, "runtime");
});

describe("Necto desktop App", () => {
  it("shows the server pairing entry without running runtime reads while unpaired", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails({
      initialStatus: { paired: false, online: false, sync_available: false, hub_url: "" },
    });
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: /连接这台电脑到设备网络/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "主导航" })).not.toBeInTheDocument();
    expect(screen.queryByText("剪贴板监听已开启")).not.toBeInTheDocument();
    expect(bindings.GetStatus).toHaveBeenCalled();
    expect(bindings.GetSettings).not.toHaveBeenCalled();
    expect(bindings.GetHistory).not.toHaveBeenCalled();
    expect(bindings.GetPendingNotifications).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("配对码"), "necto://pair?v=1&group=abc");
    await user.click(screen.getByRole("button", { name: "连接服务器" }));
    await waitFor(() =>
      expect(bindings.JoinHub).toHaveBeenCalledWith("necto://pair?v=1&group=abc"),
    );
    expect(await screen.findByText("剪贴板监听已开启")).toBeInTheDocument();
    await waitFor(() => expect(bindings.GetSettings).toHaveBeenCalledTimes(1));
    expect(bindings.GetHistory).toHaveBeenCalled();
  });

  it("keeps the connection entry and shows join errors", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails({
      initialStatus: { paired: false, online: false, sync_available: false, hub_url: "" },
    });
    bindings.JoinHub.mockRejectedValueOnce(new Error("配对码已过期"));
    render(<App />);

    await screen.findByRole("heading", { name: /连接这台电脑到设备网络/ });
    await user.type(screen.getByLabelText("配对码"), "necto://pair?v=1&group=expired");
    await user.click(screen.getByRole("button", { name: "连接服务器" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("配对码已过期");
    expect(screen.getByRole("heading", { name: /连接这台电脑到设备网络/ })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "主导航" })).not.toBeInTheDocument();
  });

  it("shows a revocation notice on the connection entry", async () => {
    const bindings = installFakeWails({
      initialStatus: {
        paired: false, revoked: true, online: false, sync_available: false, hub_url: "",
      },
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/已从设备网络中移除/);
    expect(screen.getByText("已移除 · 等待重新配对")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "主导航" })).not.toBeInTheDocument();
    expect(bindings.GetHistory).not.toHaveBeenCalled();
  });

  it("loads settings when a LAN join flips status through the status event", async () => {
    const bindings = installFakeWails({
      initialStatus: { paired: false, online: false, sync_available: false, hub_url: "" },
    });
    render(<App />);
    await screen.findByRole("heading", { name: /连接这台电脑到设备网络/ });

    bindings.GetStatus.mockImplementation(async () => makeStatus({
      paired: true, online: false, sync_available: true, local_only: true, hub_url: "",
      sync_note: "这是仅局域网设备网络：不连接服务器，局域网内的成员可直接同步。",
    }));
    const runtime = window.runtime as unknown as {
      EventsOn: { mock: { calls: Array<[string, () => void]> } };
    };
    const listeners = runtime.EventsOn.mock.calls.filter(([name]) => name === "status:changed");
    expect(listeners.length).toBeGreaterThan(0);

    await act(async () => { listeners[listeners.length - 1][1](); });
    await waitFor(() => {
      expect(screen.queryByText("读取本机剪贴板历史与设置。")).not.toBeInTheDocument();
    });
    expect(bindings.GetSettings).toHaveBeenCalled();
  });

  it("uses named source devices in history filters and can return to all sources", async () => {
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
      id: "019b3dc0-0000-7000-8000-000000000200",
      preview: "local old",
      origin: localId,
      received_at_ms: 1_766_000_000_500,
      seq: 6,
    });
    const bindings = installFakeWails({ initialEvents: [...remoteEvents, localEvent] });
    render(<App />);
    await screen.findByText("剪贴板监听已开启");
    await waitFor(() => expect(bindings.GetDevices).toHaveBeenCalled());

    await user.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: /历史/ }));
    expect(await screen.findByText("local old")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "按来源设备筛选" }));
    await user.click(await screen.findByRole("option", { name: /书房手机/ }));
    await waitFor(() =>
      expect(bindings.GetHistory.mock.calls.some(([query]) => query.origin === REMOTE_ORIGIN)).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText("local old")).not.toBeInTheDocument());
    expect(screen.getAllByText(/来自 书房手机/).length).toBeGreaterThan(0);

    const callsBeforeReset = bindings.GetHistory.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "按来源设备筛选" }));
    expect(await screen.findByRole("option", { name: /书房电脑/ })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /书房电脑/ }));
    await waitFor(() => expect(bindings.GetHistory.mock.calls.slice(callsBeforeReset).some(([query]) => query.origin === localId)).toBe(true));
    expect(await screen.findByText("local old")).toBeInTheDocument();

    const callsBeforeAll = bindings.GetHistory.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "按来源设备筛选" }));
    await user.click(await screen.findByRole("option", { name: /全部来源设备/ }));
    await waitFor(() =>
      expect(bindings.GetHistory.mock.calls.slice(callsBeforeAll).some(([query]) => query.origin === "")).toBe(true),
    );
    expect(await screen.findByText("remote 0")).toBeInTheDocument();
  });

  it("loads real local state, pauses monitoring and applies a history entry", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);

    expect(await screen.findByText("剪贴板监听已开启")).toBeInTheDocument();
    expect(await screen.findByText("hello world")).toBeInTheDocument();
    expect(screen.getByText("书房电脑")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: "暂停监听" })[0]);
    await waitFor(() => expect(bindings.SetPaused).toHaveBeenCalledWith(true));
    expect(await screen.findByText("剪贴板监听已暂停")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "恢复监听" })[0]);
    await waitFor(() => expect(bindings.SetPaused).toHaveBeenLastCalledWith(false));
    expect(await screen.findByText("剪贴板监听已开启")).toBeInTheDocument();

    await user.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: /历史/ }));
    expect(await screen.findByRole("heading", { name: "历史" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /hello world/ }));
    expect(await screen.findByText("这一条内容")).toBeInTheDocument();
    expect(await screen.findByText("hello world", { selector: "pre" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /放回剪贴板/ }));
    await waitFor(() => expect(bindings.ApplyEvent).toHaveBeenCalledWith("019b3dc0-0000-7000-8000-000000000001"));
    expect((await screen.findAllByText(/已放回系统剪贴板/)).length).toBeGreaterThan(0);
  });

  it("searches history and updates settings through the bound methods", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText("剪贴板监听已开启");

    await user.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: /历史/ }));
    await user.type(screen.getByRole("searchbox", { name: "搜索剪贴板历史" }), "note");
    await waitFor(() => {
      expect(screen.getByText("pinned note")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /hello world/ })).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "仅看置顶" }));
    await waitFor(() => expect(screen.getByText("筛选出 1 条", { exact: false })).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /设置/ }));
    expect(await screen.findByRole("heading", { name: "设置" })).toBeInTheDocument();
    const name = screen.getByLabelText("设备名称");
    await user.clear(name);
    await user.type(name, "新的书房电脑");
    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    await waitFor(() => expect(bindings.UpdateSettings).toHaveBeenCalledTimes(1));
    expect(bindings.UpdateSettings).toHaveBeenCalledWith({
      device_name: "新的书房电脑",
      clipboard_enabled: true,
      poll_interval_ms: 750,
      autostart_enabled: false,
      download_dir: "C:/Users/test/Downloads",
      auto_apply_max_age_minutes: 10,
      max_concurrent_incoming: 3,
      catch_up_enabled: true,
    });
  });

  it("collects proactive sending into its own page", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText("剪贴板监听已开启");

    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(screen.queryByRole("button", { name: "读取当前剪贴板" })).not.toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: /主动发送/ }));
    expect(await screen.findByRole("heading", { name: "主动发送" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "读取当前剪贴板" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("要发送的文字"), "从电脑主动发送");
    await user.click(screen.getByRole("button", { name: "发送文字" }));
    await waitFor(() => expect(bindings.SendText).toHaveBeenCalledWith("从电脑主动发送"));
    expect((await screen.findAllByText("已发送文字。")).length).toBeGreaterThan(0);

    await user.click(within(nav).getByRole("button", { name: /历史/ }));
    expect(screen.queryByRole("button", { name: "读取当前剪贴板" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("tab", { name: "文件历史" }));
    expect(screen.queryByRole("button", { name: "选择文件" })).not.toBeInTheDocument();
  });

  it("opens file history and changes the download directory", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    render(<App />);
    await screen.findByText("剪贴板监听已开启");

    expect(within(screen.getByRole("navigation", { name: "主导航" })).queryByRole("button", { name: "文件历史" })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: /历史/ }));
    await user.click(await screen.findByRole("tab", { name: "文件历史" }));
    expect(screen.getByRole("tab", { name: "文件历史" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "剪贴板历史" })).toHaveAttribute("aria-selected", "false");
    expect(await screen.findByText("季度报告.pdf")).toBeInTheDocument();
    expect(screen.queryByText("更改保存位置")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /设置/ }));
    expect(await screen.findByRole("heading", { name: "设置" })).toBeInTheDocument();
    const downloadDir = screen.getByLabelText("接收文件保存位置");
    expect(downloadDir).toHaveValue("C:/Users/test/Downloads");

    await user.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => expect(bindings.ChooseDownloadDirectory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(downloadDir).toHaveValue("D:/Downloads/Necto"));
    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    await waitFor(() => expect(bindings.UpdateSettings).toHaveBeenCalledWith(expect.objectContaining({
      download_dir: "D:/Downloads/Necto",
    })));
  });
});

describe("Necto desktop notification mirror", () => {
  it("shows a mirrored phone notification and replies to its origin", async () => {
    const user = userEvent.setup();
    const bindings = installFakeWails();
    const notification = {
      id: "00112233445566778899aabbccddeeff",
      app_name: "Messages",
      package: "com.example.messages",
      title: "Alice",
      text: "Are you there?",
      posted_at_ms: 1_766_000_000_000,
      replyable: true,
      origin: "a".repeat(32),
      origin_name: "Pixel",
      received_at_ms: 1_766_000_000_100,
    };
    bindings.GetPendingNotifications.mockResolvedValueOnce([notification]);
    render(<App />);
    expect(await screen.findByText("Are you there?")).toBeInTheDocument();
    expect(screen.getByText(/来自 Pixel/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("回复这条通知"), "On my way");
    await user.click(screen.getByRole("button", { name: "回复" }));
    await waitFor(() => expect(bindings.ReplyNotification).toHaveBeenCalledWith(
      notification.id, notification.origin, "On my way",
    ));
    expect(await screen.findByText("已把回复发回手机。")).toBeInTheDocument();
  });
});
