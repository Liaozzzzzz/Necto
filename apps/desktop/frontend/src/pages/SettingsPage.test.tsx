import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsPage } from "./SettingsPage";
import { makeSettings } from "../test/fixtures";
import type { SettingsUpdate } from "../lib/types";

describe("SettingsPage", () => {
  it("saves changed settings and reports validation errors from the backend", async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    let resolveSave: (() => void) | undefined;
    const onSave = vi.fn(async (input: SettingsUpdate) => {
      await new Promise<void>((resolve) => {
        resolveSave = resolve;
      });
      return makeSettings({ ...settings, ...input });
    });
    render(<SettingsPage settings={settings} onSave={onSave} />);

    const name = screen.getByLabelText("设备名称");
    await user.clear(name);
    await user.type(name, "新名字");
    await user.click(screen.getByRole("switch", { name: "登录后自动启动" }));
    expect(screen.getByRole("switch", { name: "登录后自动启动" })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      device_name: "新名字",
      clipboard_enabled: true,
      poll_interval_ms: 750,
      autostart_enabled: true,
      download_dir: "C:/Users/test/Downloads",
      auto_apply_max_age_minutes: 10,
      max_concurrent_incoming: 3,
      catch_up_enabled: true,
    });
    expect(screen.getAllByRole("button", { name: "正在保存…" }).every((button) => button.hasAttribute("disabled"))).toBe(true);
    resolveSave?.();
    await waitFor(() => expect(screen.queryByRole("button", { name: "正在保存…" })).not.toBeInTheDocument());
  });

  it("surfaces a save error and keeps the draft", async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    const onSave = vi.fn(async () => {
      throw new Error("配置文件不可写");
    });
    render(<SettingsPage settings={settings} onSave={onSave} />);
    const name = screen.getByLabelText("设备名称");
    await user.clear(name);
    await user.type(name, "另一个名字");
    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    expect(await screen.findByRole("alert")).toHaveTextContent("配置文件不可写");
    expect(screen.getByLabelText("设备名称")).toHaveValue("另一个名字");
  });

  it("disables autostart on platforms without the integration", () => {
    render(
      <SettingsPage
        settings={makeSettings({ autostart_supported: false })}
        onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))}
      />,
    );
    expect(screen.getByRole("switch", { name: "登录后自动启动" })).toBeDisabled();
    expect(screen.getByText("当前平台暂不支持在应用内设置登录后自动启动。")).toBeInTheDocument();
  });

  it("explains the close-to-tray fallback when the tray is unavailable", () => {
    render(
      <SettingsPage
        settings={makeSettings()}
        trayAvailable={false}
        onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))}
      />,
    );
    expect(screen.getByText(/当前环境无法使用系统托盘/)).toBeInTheDocument();
  });

  it("lets the user pick a download directory and resets to the system default", async () => {
    const user = userEvent.setup();
    const settings = makeSettings({ download_dir: "D:/Incoming" });
    const onChooseDirectory = vi.fn(async () => "D:/Downloads");
    const onSave = vi.fn(async (input: SettingsUpdate) => makeSettings({ ...settings, ...input }));
    render(
      <SettingsPage
        settings={settings}
        onSave={onSave}
        onChooseDirectory={onChooseDirectory}
      />,
    );
    const input = screen.getByLabelText("接收文件保存位置");
    expect(input).toHaveValue("D:/Incoming");

    await user.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => expect(input).toHaveValue("D:/Downloads"));
    expect(onChooseDirectory).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "恢复默认位置" }));
    expect(input).toHaveValue("C:/Users/test/Downloads");
    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      download_dir: "C:/Users/test/Downloads",
    })));
  });

  it("edits the numeric limits with the shared NumberInput", async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    const onSave = vi.fn(async (input: SettingsUpdate) => makeSettings({ ...settings, ...input }));
    render(<SettingsPage settings={settings} onSave={onSave} />);

    const clipAge = screen.getByRole("spinbutton", { name: "剪贴板自动应用最近分钟数" });
    const fileLimit = screen.getByRole("spinbutton", { name: "同时接收的文件数量" });
    await user.clear(clipAge);
    await user.type(clipAge, "120");
    await user.click(screen.getByRole("button", { name: "增加同时接收的文件数量" }));

    expect(clipAge).toHaveValue(120);
    expect(fileLimit).toHaveValue(4);

    await user.click(screen.getAllByRole("button", { name: "保存更改" })[0]);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      auto_apply_max_age_minutes: 120,
      max_concurrent_incoming: 4,
    })));
  });
});
