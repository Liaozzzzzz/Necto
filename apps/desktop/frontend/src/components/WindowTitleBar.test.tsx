import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WindowTitleBar } from "./WindowTitleBar";

function installRuntime(overrides: Record<string, unknown> = {}) {
  const runtime = {
    EventsOn: vi.fn(() => vi.fn()),
    WindowMinimise: vi.fn(),
    WindowToggleMaximise: vi.fn(),
    WindowIsMaximised: vi.fn(async () => false),
    WindowHide: vi.fn(),
    Quit: vi.fn(),
    ...overrides,
  };
  Object.defineProperty(window, "runtime", { configurable: true, value: runtime });
  return runtime;
}

afterEach(() => {
  Reflect.deleteProperty(window, "runtime");
});

describe("WindowTitleBar", () => {
  it("uses a custom draggable strip and real Windows window controls", async () => {
    const runtime = installRuntime();
    const user = userEvent.setup();
    render(<WindowTitleBar platform="windows" trayAvailable />);

    expect(screen.getByTestId("window-titlebar")).toHaveClass("drag-region");
    await user.click(screen.getByRole("button", { name: "最小化窗口" }));
    expect(runtime.WindowMinimise).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "最大化窗口" }));
    expect(runtime.WindowToggleMaximise).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(runtime.WindowIsMaximised).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "关闭窗口" }));
    expect(runtime.WindowHide).toHaveBeenCalledTimes(1);
    expect(runtime.Quit).not.toHaveBeenCalled();
  });

  it("quits on close when no tray is available", async () => {
    const runtime = installRuntime();
    const user = userEvent.setup();
    render(<WindowTitleBar platform="windows" trayAvailable={false} />);
    await user.click(screen.getByRole("button", { name: "关闭窗口" }));
    expect(runtime.Quit).toHaveBeenCalledTimes(1);
    expect(runtime.WindowHide).not.toHaveBeenCalled();
  });

  it("leaves macOS traffic lights native and exposes no duplicate Windows buttons", () => {
    installRuntime();
    render(<WindowTitleBar platform="darwin" trayAvailable />);
    const titlebar = screen.getByTestId("window-titlebar");
    expect(titlebar).toHaveClass("pl-[78px]");
    expect(screen.queryByRole("button", { name: "关闭窗口" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "最小化窗口" })).not.toBeInTheDocument();
  });
});
