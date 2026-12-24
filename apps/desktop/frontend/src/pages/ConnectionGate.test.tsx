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
  await user.click(screen.getByRole("button", { name: /配对并连接/ }));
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

it("does not show discovered LAN devices on the pairing page", () => {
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
      onConnected={vi.fn(async () => undefined)}
    />,
  );

  expect(screen.queryByText(/局域网内发现/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("已发现的局域网设备")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("可点击配对的局域网设备")).not.toBeInTheDocument();
  expect(screen.queryByText("192.168.1.20:4433")).not.toBeInTheDocument();
  expect(screen.queryByText("01234567…cdef")).not.toBeInTheDocument();
  expect(screen.getByLabelText("配对码")).toBeInTheDocument();
});
