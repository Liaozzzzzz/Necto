import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Input } from "@/components/input";

function Controlled({ onClear }: { onClear?: () => void }) {
  const [value, setValue] = useState("hello");
  return (
    <Input
      aria-label="名称"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      allowClear
      onClear={() => {
        onClear?.();
        setValue("");
      }}
      prefix={<span>#</span>}
    />
  );
}

describe("Input", () => {
  it("supports a controlled value and prefix", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const input = screen.getByRole("textbox", { name: "名称" });
    expect(input).toHaveValue("hello");
    await user.type(input, "!");
    expect(input).toHaveValue("hello!");
  });

  it("renders an allowClear button and focuses the field after clearing", async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(<Controlled onClear={onClear} />);
    await user.click(screen.getByRole("button", { name: "清除" }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("");
  });

  it("marks invalid status and supports suffix content", () => {
    render(
      <Input aria-label="值" value="x" status="error" suffix={<span>单位</span>} readOnly />,
    );
    expect(screen.getByRole("textbox", { name: "值" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("单位")).toBeInTheDocument();
  });
});
