import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DevicesPage } from "./DevicesPage";
import { makeStatus } from "../test/fixtures";
import type { DesktopDevice } from "../lib/types";

function installBindings(overrides: Record<string, unknown> = {}) {
  const devices: DesktopDevice[] = [
    { device_id: "local-id", name: "书房电脑", platform: 1, online: true, local: true, joined_at_ms: 1, last_seen_ms: 0 },
    { device_id: "remote-id", name: "客厅电脑", platform: 0, online: true, local: false, joined_at_ms: 2, last_seen_ms: Date.now() },
  ];
  const GetDevices = vi.fn(async () => devices);
  const JoinHub = vi.fn(async () => ({ device_id: "local-id", hub_url: "ws://nas:8080/ws/v1", sas: "123456", epoch: 1 }));
  const CreatePairingInvitation = vi.fn(async () => ({ uri: "necto://pair?v=1&knot=test", qr_data_url: "data:image/png;base64,AA==", expires_at_ms: Date.now() + 300_000 }));
  const PendingPairings = vi.fn(async () => []);
  const SendFiles = vi.fn(async (paths: string[]) => paths.map((path, i) => ({ path, name: path.split("/").pop() ?? path, transfer_id: `t${i}` })));
  const ChooseFilesToSend = vi.fn(async () => [{ path: "/tmp/a.txt", name: "a.txt", transfer_id: "t0" }]);
  const bindings = { GetDevices, JoinHub, CreatePairingInvitation, PendingPairings, SendFiles, ChooseFilesToSend, ...overrides };
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, "go", { configurable: true, value: { main: { DesktopApp: { ...bindings, ...overrides } } } });
  Object.defineProperty(window, "runtime", { configurable: true, value: { EventsOn } });
  return { GetDevices, JoinHub, CreatePairingInvitation, PendingPairings, SendFiles, ChooseFilesToSend, EventsOn };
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
    render(<DevicesPage status={makeStatus({ paired: false, online: false })} onRefreshStatus={refresh} />);

    const input = await screen.findByLabelText("配对码");
    await user.type(input, "necto://pair?v=1&knot=abc");
    await user.click(screen.getByRole("button", { name: /配对并连接/ }));
    await waitFor(() => expect(bindings.JoinHub).toHaveBeenCalledWith("necto://pair?v=1&knot=abc"));
    expect(await screen.findByRole("status")).toHaveTextContent(/配对成功/);
    expect(refresh).toHaveBeenCalled();
  });

  it("shows real devices and creates an invitation", async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    render(<DevicesPage status={makeStatus({ paired: true, online: true, hub_url: "ws://nas:8080/ws/v1" })} onRefreshStatus={vi.fn()} />);

    expect(await screen.findByText("2 台设备")).toBeInTheDocument();
    expect(screen.getByText("客厅电脑")).toBeInTheDocument();
    expect(screen.getAllByText("在线").length).toBeGreaterThanOrEqual(2);
    await user.click(screen.getByRole("button", { name: /生成配对码/ }));
    await waitFor(() => expect(bindings.CreatePairingInvitation).toHaveBeenCalledTimes(1));
    expect(await screen.findByDisplayValue("necto://pair?v=1&knot=test")).toBeInTheDocument();
    expect(screen.getByText(/等待新设备使用配对码连接/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /选择文件/ })).not.toBeInTheDocument();
    expect(screen.queryByText("DROP · 文件投递")).not.toBeInTheDocument();
  });
});
