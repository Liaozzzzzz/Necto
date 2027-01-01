import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InputNumber } from "@/components/input-number";

function Harness({
  initial = 3,
  min = 0,
  max = 32,
}: {
  initial?: number;
  min?: number;
  max?: number;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <InputNumber
        label="同时接收的文件数量"
        value={value}
        min={min}
        max={max}
        onChange={setValue}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe("InputNumber", () => {
  it("steps with the buttons and disables a button at its bound", async () => {
    const user = userEvent.setup();
    render(<Harness initial={1} min={0} max={2} />);

    const input = screen.getByRole("spinbutton", { name: "同时接收的文件数量" });
    const decrease = screen.getByRole("button", { name: "减少同时接收的文件数量" });
    const increase = screen.getByRole("button", { name: "增加同时接收的文件数量" });

    await user.click(increase);
    expect(input).toHaveValue(2);
    expect(increase).toBeDisabled();

    await user.click(decrease);
    expect(input).toHaveValue(1);
    await user.click(decrease);
    expect(input).toHaveValue(0);
    expect(decrease).toBeDisabled();
  });

  it("accepts typed integers, clamps values on blur and restores an empty draft", async () => {
    const user = userEvent.setup();
    render(<Harness initial={3} min={0} max={32} />);

    const input = screen.getByRole("spinbutton", { name: "同时接收的文件数量" });
    await user.clear(input);
    await user.type(input, "12");
    expect(input).toHaveValue(12);
    expect(screen.getByTestId("value")).toHaveTextContent("12");

    await user.clear(input);
    await user.type(input, "99");
    expect(input).toHaveValue(99);
    expect(input).toHaveAttribute("aria-invalid", "true");
    await user.tab();
    expect(input).toHaveValue(32);
    expect(screen.getByTestId("value")).toHaveTextContent("32");
    expect(input).not.toHaveAttribute("aria-invalid");

    await user.clear(input);
    expect(input).toHaveValue(null);
    await user.tab();
    expect(input).toHaveValue(32);
  });

  it("steps with the arrow keys and jumps to the bounds with Home and End", async () => {
    const user = userEvent.setup();
    render(<Harness initial={3} min={1} max={32} />);

    const input = screen.getByRole("spinbutton", { name: "同时接收的文件数量" });
    await user.type(input, "{ArrowUp}");
    expect(input).toHaveValue(4);
    await user.type(input, "{ArrowDown}{ArrowDown}");
    expect(input).toHaveValue(2);
    await user.type(input, "{End}");
    expect(input).toHaveValue(32);
    await user.type(input, "{Home}");
    expect(input).toHaveValue(1);
  });
});
