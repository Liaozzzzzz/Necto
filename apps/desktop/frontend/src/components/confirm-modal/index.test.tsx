import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmModal } from "@/components/confirm-modal";

describe("ConfirmModal", () => {
  it("renders through a global portal and locks page scrolling while open", () => {
    const scroller = document.createElement("main");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    document.body.appendChild(scroller);

    const dialog = (open: boolean) => (
      <ConfirmModal
        open={open}
        title="清空未置顶的记录？"
        description="确认后会删除没有置顶的历史。"
        confirmLabel="清空未置顶"
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />
    );
    const { container, rerender } = render(dialog(true));

    const portalDialog = screen.getByRole("dialog");
    expect(container.contains(portalDialog)).toBe(false);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("清空未置顶的记录？");
    expect(scroller.style.overflowY).toBe("hidden");

    rerender(dialog(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(scroller.style.overflowY).toBe("auto");

    scroller.remove();
  });

  it("moves focus into the dialog, traps Tab, and restores the trigger on close", async () => {
    const user = userEvent.setup();
    const trigger = document.createElement("button");
    trigger.textContent = "打开确认框";
    document.body.appendChild(trigger);
    trigger.focus();

    const dialog = (open: boolean) => (
      <ConfirmModal
        open={open}
        title="删除这条记录？"
        description="确认后会从本机历史中删除。"
        confirmLabel="确认删除"
        danger
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />
    );
    const { rerender } = render(dialog(true));
    const cancel = screen.getByRole("button", { name: "取消" });
    const confirm = screen.getByRole("button", { name: "确认删除" });

    await waitFor(() => expect(cancel).toHaveFocus());
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();

    rerender(dialog(false));
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

});
