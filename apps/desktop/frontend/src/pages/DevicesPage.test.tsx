import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DevicesPage } from "./DevicesPage";
import { makeStatus } from "../test/fixtures";
import type { DesktopDevice } from "../lib/types";

function installBindings(overrides: Record<string, unknown> = {}) {
  const devices: DesktopDevice[] = [
    { device_id: "local-id", name: "书房电脑", platform: 1, online: true, local: true, joined_at_ms: 1, last_seen_ms: 0 },
    { device_id: "remote-id", name: "客厅电脑", platform: 0, online: true, local: false, joined_at_ms: 2, last_seen_ms: Date.now(), lan_address: "192.0.2.44:4433" },
  ];
  const GetDevices = vi.fn(async () => devices);
  const JoinHub = vi.fn(async () => ({ device_id: "local-id", hub_url: "ws://nas:8080/ws/v1", sas: "123456", epoch: 1 }));
  const CreatePairingInvitation = vi.fn(async () => ({ uri: "necto://pair?v=1&group=test", qr_data_url: "data:image/png;base64,AA==", expires_at_ms: Date.now() + 300_000 }));
  const PendingPairings = vi.fn(async () => []);
  const SendFiles = vi.fn(async (paths: string[]) => paths.map((path, i) => ({ path, name: path.split("/").pop() ?? path, transfer_id: `t${i}` })));
  const ChooseFilesToSend = vi.fn(async () => [{ path: "/tmp/a.txt", name: "a.txt", transfer_id: "t0" }]);
  const RotateKey = vi.fn(async () => 2);
  const RevokeDevice = vi.fn(async (_deviceID: string) => 3);
  const ProbeLanPeer = vi.fn(async (_deviceID: string) => true);
  const bindings = {
    GetDevices, JoinHub, CreatePairingInvitation, PendingPairings, SendFiles, ChooseFilesToSend,
    RotateKey, RevokeDevice, ProbeLanPeer, ...overrides,
  };
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, "go", { configurable: true, value: { main: { DesktopApp: { ...bindings, ...overrides } } } });
  Object.defineProperty(window, "runtime", { configurable: true, value: { EventsOn } });
  return {
    GetDevices, JoinHub, CreatePairingInvitation, PendingPairings, SendFiles, ChooseFilesToSend,
    RotateKey, RevokeDevice, ProbeLanPeer, EventsOn,
  };
}

afterEach(() => {
  Reflect.deleteProperty(window, "go");
  Reflect.deleteProperty(window, "runtime");
});

describe("DevicesPage", () => {
  it("joins a hub from a pasted pairing URI without restarting", async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const refresh = vi.fn(async () => undefined);
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: false, online: false })}
        onRefreshStatus={refresh}
        onToast={onToast}
      />,
    );

    const input = await screen.findByLabelText("服务器配对码");
    await user.type(input, "necto://pair?v=1&group=abc");
    await user.click(screen.getByRole("button", { name: /连接服务器/ }));
    await waitFor(() => expect(bindings.JoinHub).toHaveBeenCalledWith("necto://pair?v=1&group=abc"));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/配对成功/), "success"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it("marks shared-group and local-group memberships on device rows", async () => {
    const GetDevices = vi.fn(async () => [
      { device_id: "local-id", name: "本机", platform: 1, online: true, local: true, joined_at_ms: 1, last_seen_ms: 0 },
      { device_id: "shared-id", name: "共享设备", platform: 0, online: true, local: false, joined_at_ms: 2, last_seen_ms: Date.now(), via_server: true },
      { device_id: "local-peer-id", name: "本地设备", platform: 3, online: true, local: false, joined_at_ms: 3, last_seen_ms: Date.now(), via_lan: true },
    ]);
    installBindings({ GetDevices });
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByText("2 台设备")).toBeInTheDocument();
    expect(screen.getByText("共享设备")).toBeInTheDocument();
    expect(screen.getByText("本地设备")).toBeInTheDocument();
    expect(screen.getByTitle("这台设备通过服务器配对")).toBeInTheDocument();
    expect(screen.getByTitle("这台设备通过局域网扫描配对")).toBeInTheDocument();
  });

  it("shows the connect-server entry only when no server group exists", async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: false, local_only: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByRole("button", { name: "连接服务器" })).toBeInTheDocument();
    expect(screen.getByLabelText("服务器配对码")).toBeInTheDocument();
    expect(screen.queryByText("服务器设备管理")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /生成配对码/ })).not.toBeInTheDocument();
  });

  it("requires an online server connection to generate an invitation", async () => {
    const bindings = installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: false, hub_url: "ws://nas:8080/ws/v1" })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText("1 台设备");
    expect(screen.getByText("服务器设备管理")).toBeInTheDocument();
    expect(screen.getByText("当前未连接服务器，连接后才能生成邀请配对码。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /生成配对码/ })).toBeDisabled();
    expect(bindings.CreatePairingInvitation).not.toHaveBeenCalled();
  });

  it("orders current device, device list and nearby devices", async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, hub_url: "ws://nas:8080/ws/v1" })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText("1 台设备");
    const text = document.body.textContent ?? "";
    const current = text.indexOf("THIS DEVICE · 当前设备");
    const peers = text.indexOf("PEERS · 设备列表");
    const nearby = text.indexOf("NEARBY · 附近设备");
    expect(current).toBeGreaterThanOrEqual(0);
    expect(peers).toBeGreaterThan(current);
    expect(nearby).toBeGreaterThan(peers);
  });

  it("asks for the pairing SAS in a custom in-app modal", async () => {
    const user = userEvent.setup();
    let finish: ((value: any) => void) | undefined;
    const JoinHub = vi.fn((_uri: string) => new Promise<any>((resolve) => { finish = resolve; }));
    const AnswerPairingConfirmation = vi.fn(async (_accept: boolean) => {
      finish?.({ device_id: "local-id", hub_url: "ws://nas:8080/ws/v1", sas: "654321", epoch: 1 });
    });
    const bindings = installBindings({ JoinHub, AnswerPairingConfirmation });
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: false, online: false })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={onToast}
      />,
    );

    await user.type(await screen.findByLabelText("服务器配对码"), "necto://pair?v=1&group=abc");
    await user.click(screen.getByRole("button", { name: /连接服务器/ }));
    await waitFor(() => expect(JoinHub).toHaveBeenCalled());
    const subscription = (bindings.EventsOn.mock.calls as unknown as [string, (payload: {sas: string}) => void][])
      .find((call) => call[0] === "pairing:join-sas");
    expect(subscription).toBeDefined();
    act(() => { subscription![1]({sas: "654321"}); });

    const dialog = await screen.findByRole("dialog", { name: "核对另一台设备上的验证码" });
    expect(within(dialog).getByText("654321")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "不一致，取消",
      "确认一致",
    ]);
    await user.click(within(dialog).getByRole("button", { name: "确认一致" }));
    await waitFor(() => expect(AnswerPairingConfirmation).toHaveBeenCalledWith(true));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/配对成功/), "success"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows real devices and creates an invitation", async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, hub_url: "ws://nas:8080/ws/v1" })}
        onRefreshStatus={vi.fn()}
        onToast={onToast}
      />,
    );

    expect(await screen.findByText("1 台设备")).toBeInTheDocument();
    expect(screen.getByText("客厅电脑")).toBeInTheDocument();
    expect(screen.queryByText("192.0.2.44:4433")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /测试局域网直连 客厅电脑/ }));
    await waitFor(() => expect(bindings.ProbeLanPeer).toHaveBeenCalledWith("remote-id"));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/局域网直连成功/), "success"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getAllByText("在线").length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: /生成配对码/ }));
    await waitFor(() => expect(bindings.CreatePairingInvitation).toHaveBeenCalledTimes(1));
    expect(await screen.findByAltText("配对二维码")).toBeInTheDocument();
    // The pairing URI is deliberately absent from the rendered document; the
    // copy button can still place it on the clipboard.
    expect(document.body.textContent).not.toContain("necto://pair");
    expect(screen.getByText(/等待新设备使用配对码连接/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /选择文件/ })).not.toBeInTheDocument();
    expect(screen.queryByText("DROP · 文件投递")).not.toBeInTheDocument();
  });

  it("lists every nearby LAN device without exposing its IP address", async () => {
    installBindings();
    const unpairedId = "f".repeat(32);
    render(
      <DevicesPage
        status={makeStatus({
          paired: true,
          online: true,
          lan_devices: [
            { device_id: "remote-id", address: "192.0.2.44:4433" },
            { device_id: unpairedId, address: "192.0.2.55:51000" },
          ],
        })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    const heading = await screen.findByRole("heading", { name: "附近设备" });
    const section = heading.closest("section");
    expect(section).not.toBeNull();
    const lanList = within(section!);
    expect(lanList.getByText("发现 2 台")).toBeInTheDocument();
    expect(lanList.queryByText("192.0.2.44:4433")).not.toBeInTheDocument();
    expect(lanList.queryByText("192.0.2.55:51000")).not.toBeInTheDocument();
    expect(lanList.getByText("未配对设备")).toBeInTheDocument();
    expect(await lanList.findByText("客厅电脑")).toBeInTheDocument();
  });

  it("clears and explains an invitation after the phone loses or cancels the pairing", async () => {
    const user = userEvent.setup();
    let poll = 0;
    const PendingPairings = vi.fn(async () => {
      poll += 1;
      return poll === 1 ? [{ device_id: "candidate-id", sas: "123456" }] : [];
    });
    installBindings({ PendingPairings });
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn()}
        onToast={onToast}
      />,
    );

    await screen.findByText("1 台设备");
    await user.click(screen.getByRole("button", { name: /生成配对码/ }));
    await waitFor(
      () => expect(screen.getByText("123456")).toBeInTheDocument(),
      { timeout: 3000 },
    );
    const sasDialog = screen.getByRole("dialog", { name: "请核对新设备的验证码" });
    expect(within(sasDialog).getAllByRole("button").map((button) => button.textContent)).toEqual(["确认"]);
    await user.click(within(sasDialog).getByRole("button", { name: "确认" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看验证码" })).toBeInTheDocument();

    await waitFor(
      () =>
        expect(onToast).toHaveBeenCalledWith(
          "新设备拒绝加入，这个配对码已失效。请重新生成配对码。",
          "danger",
        ),
      { timeout: 8000 },
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("necto://pair?v=1&group=test")).not.toBeInTheDocument();
  }, 10_000);

  it("shows the new SAS when the same candidate retries the pairing", async () => {
    const user = userEvent.setup();
    let poll = 0;
    const PendingPairings = vi.fn(async () => {
      poll += 1;
      return [{ device_id: "candidate-id", sas: poll === 1 ? "123456" : "654321" }];
    });
    installBindings({ PendingPairings });
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText("1 台设备");
    await user.click(screen.getByRole("button", { name: /生成配对码/ }));
    expect(await screen.findByText("123456", undefined, { timeout: 3000 })).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog", { name: "请核对新设备的验证码" })).getByRole("button", { name: "确认" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // A retry creates a fresh transcript (and SAS) for the same candidate
    // instead of leaving the old acknowledgement suppressing the prompt.
    expect(
      await screen.findByText("654321", undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "请核对新设备的验证码" })).toBeInTheDocument();
  });

  it("rotates the group key only after confirmation", async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const refresh = vi.fn(async () => undefined);
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, epoch: 1 })}
        onRefreshStatus={refresh}
        onToast={onToast}
      />,
    );

    await screen.findByText("1 台设备");
    expect(screen.getByText("第 1 版")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更新密钥" }));
    expect(bindings.RotateKey).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "立即更新安全密钥？" })).toHaveTextContent(/当前为第 1 版密钥/);

    await user.click(screen.getByRole("button", { name: "确认更新" }));
    await waitFor(() => expect(bindings.RotateKey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/安全密钥已更新为第 2 版/), "success"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it("revokes a remote device after confirmation", async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, epoch: 2 })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={onToast}
      />,
    );

    await screen.findByText("客厅电脑");
    await user.click(screen.getByRole("button", { name: "移除设备 客厅电脑" }));
    expect(screen.getByRole("dialog", { name: "移除 客厅电脑？" })).toHaveTextContent(/局域网直连不受影响/);

    await user.click(screen.getByRole("button", { name: "确认移除" }));
    await waitFor(() => expect(bindings.RevokeDevice).toHaveBeenCalledWith("remote-id"));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/已移除 客厅电脑。安全密钥已更新为第 3 版/), "success"),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
