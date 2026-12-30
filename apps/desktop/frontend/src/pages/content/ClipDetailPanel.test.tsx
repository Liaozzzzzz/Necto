import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipDetailPanel } from "./ClipDetailPanel";
import { makeDetail, makeEvent } from "../../test/fixtures";
import type { DesktopDelivery, HistoryDetail } from "../../lib/types";

function renderPanel(
  detail: HistoryDetail,
  deliveries: DesktopDelivery[] = [],
  opts: {
    onShare?: (id: string) => void;
    onDelete?: (id: string) => void | Promise<void>;
    onRetryDelivery?: (eventID: string, peerID: string) => void;
    onFilterRecipient?: (peerID: string, peerName: string) => void;
    localDeviceId?: string;
    originLabels?: Record<string, string>;
  } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onApply: vi.fn(),
    onShare: opts.onShare,
    onTogglePin: vi.fn(),
    onDelete: opts.onDelete ?? (() => undefined),
    onRetryDelivery: opts.onRetryDelivery ?? (() => undefined),
    onFilterRecipient: opts.onFilterRecipient ?? (() => undefined),
  };
  render(
    <ClipDetailPanel
      detail={detail}
      detailLoading={false}
      deliveries={deliveries}
      busy={null}
      localDeviceId={opts.localDeviceId}
      originLabels={opts.originLabels}
      {...handlers}
    />,
  );
  return handlers;
}

describe("ClipDetailPanel rich previews", () => {
  it("renders a PNG preview from the on-demand event content", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a3", kind: 3, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "iVBORw0KGgo=" });
    renderPanel(detail);
    const image = screen.getByRole("img", { name: "剪贴板图片预览" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
  });

  it("renders HTML only inside a scriptless, CSP-restricted sandbox and formats its source", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a4", kind: 1, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "PHA+aGVsbG8gPGI+cmljaDwvYj48L3A+" });
    renderPanel(detail);
    const frame = screen.getByTitle("网页内容预览");
    expect(frame).toHaveAttribute("sandbox", "");
    expect(frame).toHaveAttribute("scrolling", "auto");
    expect(frame.className).toContain("max-h-[320px]");
    expect(frame.className).toContain("overflow-y-auto");
    expect(frame.getAttribute("srcdoc")).toContain("hello <b>rich</b>");
    expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
    await user.click(screen.getByText("查看网页源代码"));
    const source = screen.getByText(/hello <b>rich<\/b>/);
    expect(source.tagName).toBe("PRE");
    expect(source.textContent).toBe("<p>\n  hello <b>rich</b>\n</p>");
  });

  it("shows RTF source text when available", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a5", kind: 2, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "e1xydGYxIGhlbGxvfQ==" });
    renderPanel(detail);
    expect(screen.getByText("{\\rtf1 hello}")).toBeInTheDocument();
  });
});

describe("ClipDetailPanel delivery ledger", () => {
  it("shows per-recipient ClipAck state, attempts and failure reason", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a6", preview: "synced" });
    const detail = makeDetail({ ...event, text: "synced" });
    const rows: DesktopDelivery[] = [
      { peer_id: "11111111111111111111111111111111", peer_name: "客厅电脑", state: "delivered", updated_at_ms: 1_766_000_001_000, retry_count: 1, route_transport: "lan", route_state: "connected", last_route_transport: "lan" },
      { peer_id: "22222222222222222222222222222222", peer_name: "书房手机", state: "failed", retry_count: 3, updated_at_ms: 0, reason: "", last_error: "no applier" },
    ];
    renderPanel(detail, rows);
    expect(screen.getByText("客厅电脑")).toBeInTheDocument();
    expect(screen.getByText("已送达")).toBeInTheDocument();
    expect(screen.getByText(/尝试 3 次/)).toBeInTheDocument();
    expect(screen.getByText("no applier")).toBeInTheDocument();
    expect(screen.getByText("最近送达路线：局域网直连")).toBeInTheDocument();
  });

  it("shows a stored sensitive receipt as received, without offering a retry", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a9", preview: "sensitive" });
    const detail = makeDetail({ ...event, text: "sensitive", sensitive: true });
    const rows: DesktopDelivery[] = [
      {
        peer_id: "55555555555555555555555555555555",
        peer_name: "客厅电脑",
        state: "delivered",
        retry_count: 0,
        updated_at_ms: 1_766_000_001_000,
        copies: {
          "group": {
            state: "delivered",
            updated_at_ms: 1_766_000_001_000,
            reason: "sensitive: stored; manual confirmation required",
          },
        },
      },
    ];
    renderPanel(detail, rows);
    expect(screen.getByText("已送达")).toBeInTheDocument();
    expect(screen.getByText("敏感内容已送达；等待对方在历史中手动放回剪贴板。")).toBeInTheDocument();
    expect(screen.queryByText(/manual confirmation/)).not.toBeInTheDocument();
    expect(screen.queryByText(/尝试 1 次/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("retries only the chosen recipient", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a7", preview: "retry" });
    const detail = makeDetail({ ...event, text: "retry" });
    const rows: DesktopDelivery[] = [
      { peer_id: "33333333333333333333333333333333", peer_name: "客厅电脑", state: "failed", retry_count: 2, updated_at_ms: 0, last_error: "offline" },
    ];
    const retry = vi.fn();
    renderPanel(detail, rows, { onRetryDelivery: retry });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledWith(event.id, rows[0].peer_id);
  });

  it("offers a recipient filter from a delivery ledger row", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a8", preview: "filter me" });
    const detail = makeDetail({ ...event, text: "filter me" });
    const rows: DesktopDelivery[] = [
      { peer_id: "44444444444444444444444444444444", peer_name: "客厅电脑", state: "delivered", updated_at_ms: 1_766_000_001_000, retry_count: 1 },
    ];
    const filter = vi.fn();
    renderPanel(detail, rows, { onFilterRecipient: filter });
    await user.click(screen.getByRole("button", { name: "客厅电脑" }));
    expect(filter).toHaveBeenCalledWith(rows[0].peer_id, "客厅电脑");
  });
});

describe("ClipDetailPanel details and actions", () => {
  it("shows sensitive and degraded badges and uses the manual share action", async () => {
    const detail = makeDetail({
      kind: 1,
      sensitive: true,
      sensitive_rule: "password_field",
      degraded_from: 1,
      text: "password = hidden",
    });
    const onShare = vi.fn();
    renderPanel(detail, [], { onShare });
    expect(screen.getByText(/敏感内容：默认只保存在本机/)).toBeInTheDocument();
    expect(screen.getAllByText(/格式已转换/).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: /确认发送/ }));
    expect(onShare).toHaveBeenCalledWith(detail.id);
  });

  it("lets a locally created clipboard record be sent again", async () => {
    const local = "11111111111111111111111111111111";
    const detail = makeDetail({ origin: local, text: "send me again" });
    const onShare = vi.fn();
    renderPanel(detail, [], { onShare, localDeviceId: local });
    await userEvent.click(screen.getByRole("button", { name: "再次发送" }));
    expect(onShare).toHaveBeenCalledWith(detail.id);
  });

  it("does not offer resend for content received from another device", () => {
    const local = "11111111111111111111111111111111";
    const remote = "22222222222222222222222222222222";
    const detail = makeDetail({ origin: remote, text: "from phone" });
    renderPanel(detail, [], { onShare: vi.fn(), localDeviceId: local });
    expect(screen.queryByRole("button", { name: "再次发送" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "确认发送" })).not.toBeInTheDocument();
  });

  it("keeps sensitive detail actions on two adaptive rows without stretching delete", () => {
    const detail = makeDetail({ sensitive: true, text: "password = hidden" });
    renderPanel(detail, [], { onShare: vi.fn() });
    const apply = screen.getByRole("button", { name: "放回剪贴板" });
    const actionRow = apply.parentElement!;
    const share = within(actionRow).getByRole("button", { name: "确认发送" });
    const pin = within(actionRow).getByRole("button", { name: "置顶" });
    const remove = within(actionRow).getByRole("button", { name: "删除这条记录" });

    for (const button of [apply, share, pin]) {
      expect(button).toHaveClass("whitespace-nowrap");
    }
    expect(actionRow).toHaveClass(
      "grid",
      "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]",
    );
    expect(apply).toHaveClass("col-span-full");
    expect(remove).toHaveClass("shrink-0");
    for (const button of [apply, share, pin, remove]) {
      expect(button.parentElement).toBe(actionRow);
    }
  });

  it("labels source devices with names", () => {
    const local = "11111111111111111111111111111111";
    const remote = "22222222222222222222222222222222";
    const event = makeEvent({ origin: remote, preview: "from phone" });
    const detail = makeDetail({ ...event, text: "from phone" });
    renderPanel(detail, [], {
      originLabels: { [local]: "书房电脑", [remote]: "书房手机" },
      localDeviceId: local,
    });
    expect(screen.getByText(/书房手机 · /)).toBeInTheDocument();
  });

  it("shows 本机 for the local source instead of a device name", () => {
    const local = "11111111111111111111111111111111";
    const event = makeEvent({ origin: local });
    renderPanel(makeDetail({ ...event, text: "local" }), [], {
      originLabels: { [local]: "书房电脑" },
      localDeviceId: local,
    });
    expect(screen.getByText(`本机 · ${local.slice(0, 8)}…${local.slice(-4)}`)).toBeInTheDocument();
  });

  it("asks before deleting the selected clipboard record from its detail pane", async () => {
    const user = userEvent.setup();
    const event = makeEvent({
      id: "019b3dc0-0000-7000-8000-0000000000b2",
      preview: "delete detail",
    });
    const detail = makeDetail({ ...event, text: "delete detail" });
    const onDelete = vi.fn();
    renderPanel(detail, [], { onDelete });

    const actionRow = screen.getByRole("button", { name: "放回剪贴板" }).parentElement!;
    await user.click(within(actionRow).getByRole("button", { name: "删除这条记录" }));
    expect(onDelete).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog", { name: "删除这条记录？" });
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(event.id));
  });
});
