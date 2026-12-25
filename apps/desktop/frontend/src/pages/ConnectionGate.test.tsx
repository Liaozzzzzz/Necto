import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConnectionGate } from "./ConnectionGate";
import { makeStatus } from "../test/fixtures";

afterEach(() => {
  Reflect.deleteProperty(window, "go");
  Reflect.deleteProperty(window, "runtime");
});

it("shows the custom in-app SAS dialog while the unpaired computer joins", async () => {
  const user = userEvent.setup();
  let finish: ((value: any) => void) | undefined;
  const JoinHub = vi.fn((_uri: string) => new Promise<any>((resolve) => { finish = resolve; }));
  const AnswerPairingConfirmation = vi.fn(async (accept: boolean) => {
    if (accept) finish?.({ device_id: "local-id", hub_url: "ws://nas:8080/ws/v1", sas: "654321", epoch: 1 });
  });
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, "go", {
    configurable: true,
    value: { main: { DesktopApp: { JoinHub, AnswerPairingConfirmation } } },
  });
  Object.defineProperty(window, "runtime", { configurable: true, value: { EventsOn } });

  const connected = vi.fn(async () => undefined);
  render(<ConnectionGate status={makeStatus({ paired: false, online: false })} onConnected={connected} />);

  await user.type(screen.getByLabelText("配对码"), "necto://pair?v=1&group=abc");
  await user.click(screen.getByRole("button", { name: /连接服务器/ }));
  await waitFor(() => expect(JoinHub).toHaveBeenCalled());

  const subscription = (EventsOn.mock.calls as unknown as [string, (payload: {sas: string; inviterName?: string}) => void][])
    .find((call) => call[0] === "pairing:join-sas");
  expect(subscription).toBeDefined();
  act(() => { subscription![1]({sas: "654321", inviterName: "书房电脑"}); });

  const dialog = await screen.findByRole("dialog", { name: "核对另一台设备上的验证码" });
  expect(within(dialog).getByText("654321")).toBeInTheDocument();
  expect(within(dialog).getByText(/加入「书房电脑」的设备网络/)).toBeInTheDocument();
  expect(within(dialog).getAllByRole("button").map((button) => button.textContent)).toEqual([
    "不一致，取消",
    "确认一致",
  ]);
  await user.click(within(dialog).getByRole("button", { name: "确认一致" }));
  await waitFor(() => expect(AnswerPairingConfirmation).toHaveBeenCalledWith(true));
  await waitFor(() => expect(connected).toHaveBeenCalled());
});

it("keeps LAN and pairing-code entries separate and pairs with a discovered device", async () => {
  const user = userEvent.setup();
  const PairLANDiscovered = vi.fn(async (_deviceID: string) => ({
    device_id: "0123456789abcdef0123456789abcdef", hub_url: "", sas: "654321", epoch: 1,
  }));
  Object.defineProperty(window, "go", {
    configurable: true,
    value: { main: { DesktopApp: { PairLANDiscovered } } },
  });
  Object.defineProperty(window, "runtime", { configurable: true, value: { EventsOn: vi.fn(() => vi.fn()) } });
  const connected = vi.fn(async () => undefined);
  render(
    <ConnectionGate
      status={makeStatus({
        paired: false,
        online: false,
        lan_candidates: ["0123456789abcdef0123456789abcdef"],
        lan_devices: [
          {
            device_id: "0123456789abcdef0123456789abcdef",
            address: "192.168.1.20:4433",
          },
        ],
      })}
      onConnected={connected}
    />,
  );

  const lanHeading = screen.getByRole("heading", { name: "扫描附近设备，进行局域网配对" });
  const codeHeading = screen.getByRole("heading", { name: "连接服务器" });
  expect(lanHeading.closest("section")).not.toBe(codeHeading.closest("section"));
  expect(screen.getByText("发现 1 台")).toBeInTheDocument();
  expect(screen.queryByText("192.168.1.20:4433")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /创建仅局域网设备网络/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText("配对码")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /通过局域网与设备/ }));
  await waitFor(() => expect(PairLANDiscovered).toHaveBeenCalledWith("0123456789abcdef0123456789abcdef"));
  await waitFor(() => expect(connected).toHaveBeenCalled());
});
