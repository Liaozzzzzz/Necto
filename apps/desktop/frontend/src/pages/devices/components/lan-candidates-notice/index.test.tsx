import { render, screen } from "@testing-library/react";
import { LanCandidatesNotice } from "@/pages/devices/components/lan-candidates-notice";

it("shows how many LAN devices were discovered and their id hints", () => {
  render(
    <LanCandidatesNotice
      candidates={[
        "0123456789abcdef0123456789abcdef",
        "fedcba9876543210fedcba9876543210",
      ]}
    />,
  );

  expect(screen.getByRole("status")).toHaveTextContent("局域网内发现 2 台 Necto 设备");
  const list = screen.getByLabelText("已发现的局域网设备");
  expect(list).toHaveTextContent("01234567…cdef");
  expect(list).toHaveTextContent("fedcba98…3210");
});

it("shows the discovery hint while no LAN device has answered yet", () => {
  render(<LanCandidatesNotice candidates={[]} />);

  expect(screen.getByRole("status")).toHaveTextContent("正在查找局域网内的 Necto 设备");
  expect(screen.getByRole("status")).toHaveTextContent("服务器离线，也可以先通过局域网配对");
});
