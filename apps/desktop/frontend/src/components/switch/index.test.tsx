import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Switch } from "@/components/switch";

describe("Switch", () => {
  it("exposes switch semantics and toggles through onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <Switch checked={false} onChange={onChange} label="自动接收" />,
    );
    const control = screen.getByRole("switch", { name: "自动接收" });
    expect(control).toHaveAttribute("aria-checked", "false");

    await user.click(control);
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<Switch checked onChange={onChange} label="自动接收" />);
    expect(control).toHaveAttribute("aria-checked", "true");
  });

  it("disables itself while loading and exposes aria-busy", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Switch checked={false} loading onChange={onChange} label="自动接收" />);
    const control = screen.getByRole("switch", { name: "自动接收" });
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute("aria-busy", "true");
    await user.click(control);
    expect(onChange).not.toHaveBeenCalled();
  });
});
