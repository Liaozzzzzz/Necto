import { render, screen } from "@testing-library/react";
import { ConfirmDialog } from "./ConfirmDialog";

describe("ConfirmDialog", () => {
  it("renders through a global portal and locks page scrolling while open", () => {
    const scroller = document.createElement("main");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    document.body.appendChild(scroller);

    const dialog = (open: boolean) => (
      <ConfirmDialog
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
});
