import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, it, expect, vi } from "vitest";
import { TransferProgressDock } from "./TransferProgressDock";
import { makeFileItem } from "../test/fixtures";

afterEach(() => {
  Reflect.deleteProperty(window, "go");
});

it("shows global file progress in a collapsible, scrollable dock and can cancel it", async () => {
  const CancelTransfer = vi.fn(async () => true);
  Object.defineProperty(window, "go", {
    configurable: true,
    value: { main: { DesktopApp: { CancelTransfer } } },
  });
  const onToast = vi.fn();
  const incoming = makeFileItem({
    transfer_id: "in-1",
    direction: "in",
    receive_state: undefined,
    delivery_state: undefined,
    name: "接收中的大文件.zip",
    size_bytes: 1000,
    bytes_done: 400,
    sender_name: "书房电脑",
  });
  const user = userEvent.setup();
  const { container } = render(
    <TransferProgressDock items={[incoming]} onToast={onToast} />,
  );

  const dock = screen.getByRole("complementary", { name: "传输进度" });
  expect(within(dock).getByText("1 个进行中")).toBeInTheDocument();
  expect(within(dock).getByText("接收中的大文件.zip")).toBeInTheDocument();
  expect(within(dock).getByText("来自 书房电脑")).toBeInTheDocument();
  expect(within(dock).getByText("400 B / 1000 B · 40%")).toBeInTheDocument();
  expect(container.querySelector('[style*="width: 40%"]')).not.toBeNull();
  expect(container.querySelector(".overflow-y-auto")).not.toBeNull();

  await user.click(within(dock).getByRole("button", { name: "收起传输进度" }));
  expect(screen.queryByRole("complementary", { name: "传输进度" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "展开传输进度" }));
  const reopened = screen.getByRole("complementary", { name: "传输进度" });

  await user.click(within(reopened).getByRole("button", { name: "拒收" }));
  await waitFor(() => expect(CancelTransfer).toHaveBeenCalledWith("in-1"));
  expect(onToast).toHaveBeenCalledWith("已取消该传输", "success");
});
