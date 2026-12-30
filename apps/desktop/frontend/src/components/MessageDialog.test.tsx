import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageDialog } from "./MessageDialog";

describe("MessageDialog", () => {
  it("shows one confirmation action and renders its content through a portal", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { container } = render(
      <MessageDialog
        open
        title="请核对新设备的验证码"
        description="确认手机端也显示这组数字。"
        onConfirm={onConfirm}
      >
        <p>123456</p>
      </MessageDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "请核对新设备的验证码" });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog).toHaveTextContent("123456");
    expect(within(dialog).getAllByRole("button").map((button) => button.textContent)).toEqual(["确认"]);

    await user.click(within(dialog).getByRole("button", { name: "确认" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
