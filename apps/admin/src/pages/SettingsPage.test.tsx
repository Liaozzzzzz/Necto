import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fetchSettings, updateSettings } from "../lib/api";
import { SettingsPage } from "./SettingsPage";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, fetchSettings: vi.fn(), updateSettings: vi.fn() };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("SettingsPage", () => {
  it("loads queue limits and saves edited values", async () => {
    vi.mocked(fetchSettings).mockResolvedValue({
      queue: { envelope_ttl_hours: 168, max_envelopes_per_device: 2000, envelope_batch: 64 },
    });
    vi.mocked(updateSettings).mockResolvedValue({
      queue: { envelope_ttl_hours: 24, max_envelopes_per_device: 500, envelope_batch: 32 },
    });
    const user = userEvent.setup();
    render(<SettingsPage />);

    const ttl = await screen.findByLabelText("离线消息保留时间（小时）");
    expect(ttl).toHaveValue(168);
    await user.clear(ttl);
    await user.type(ttl, "24");
    const max = screen.getByLabelText("每台设备最多保留未投递消息数");
    await user.clear(max);
    await user.type(max, "500");
    const batch = screen.getByLabelText("单次投递窗口（条）");
    await user.clear(batch);
    await user.type(batch, "32");

    await user.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({
      queue: { envelope_ttl_hours: 24, max_envelopes_per_device: 500, envelope_batch: 32 },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("设置已保存并立即生效。");
  });
});
