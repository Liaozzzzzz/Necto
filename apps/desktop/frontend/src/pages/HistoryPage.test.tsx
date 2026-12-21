import { render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import userEvent from "@testing-library/user-event";
import { HistoryPage } from "./HistoryPage";
import { makeDetail, makeEvent } from "../test/fixtures";
import type { DesktopDelivery } from "../lib/types";

function renderDetail(
  detail: ReturnType<typeof makeDetail>,
  deliveries: DesktopDelivery[] = [],
  onRetryDelivery = () => undefined,
  onFilterRecipient = () => undefined,
  recipientFilterName: string | null = null,
  extra: Partial<ComponentProps<typeof HistoryPage>> = {},
) {
  const noop = () => undefined;
  return render(
    <HistoryPage
      history={[detail]}
      selectedId={detail.id}
      detail={detail}
      deliveries={deliveries}
      detailLoading={false}
      loading={false}
      query=""
      pinnedOnly={false}
      recipientFilterName={recipientFilterName}
      onClearRecipientFilter={noop}
      onFilterRecipient={onFilterRecipient}
      busy={null}
      hasMore={false}
      loadingMore={false}
      onQueryChange={noop}
      onPinnedOnlyChange={noop}
      onSelect={noop}
      onApply={noop}
      onTogglePin={noop}
      onDelete={noop}
      onRetryDelivery={onRetryDelivery}
      onClear={async () => undefined}
      onLoadMore={noop}
      {...extra}
    />,
  );
}

describe("HistoryPage rich previews", () => {
  it("renders a PNG preview from the on-demand event content", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a3", kind: 3, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "iVBORw0KGgo=" });
    renderDetail(detail);
    const image = screen.getByRole("img", { name: "剪贴板图片预览" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
  });

  it("renders HTML only inside a scriptless, CSP-restricted sandbox and formats its source", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a4", kind: 1, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "PHA+aGVsbG8gPGI+cmljaDwvYj48L3A+" });
    renderDetail(detail);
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
    renderDetail(detail);
    expect(screen.getByText("{\\rtf1 hello}")).toBeInTheDocument();
  });
});

describe("HistoryPage filter layout", () => {
  it("puts the search and selects on the first row and the other actions below", () => {
    renderDetail(makeDetail({ text: "hello" }), [], undefined, undefined, null, {
      onKindFilterChange: vi.fn(),
      onTimeFilterChange: vi.fn(),
      onExcludeSensitiveChange: vi.fn(),
      originOptions: ["11111111111111111111111111111111"],
      onOriginFilterChange: vi.fn(),
    });
    const panel = screen.getByRole("region", { name: "剪贴板历史筛选" });
    expect(panel.children).toHaveLength(2);
    const filtersRow = panel.children[0] as HTMLElement;
    const actionsRow = panel.children[1] as HTMLElement;
    expect(within(filtersRow).getByRole("searchbox", { name: "搜索剪贴板历史" })).toBeInTheDocument();
    expect(within(filtersRow).getByRole("button", { name: "按类型筛选" })).toBeInTheDocument();
    expect(within(filtersRow).getByRole("button", { name: "按时间筛选" })).toBeInTheDocument();
    expect(within(filtersRow).getByRole("button", { name: "按来源设备筛选" })).toBeInTheDocument();
    expect(within(actionsRow).getByRole("button", { name: "仅看置顶" })).toBeInTheDocument();
    expect(within(actionsRow).getByLabelText("排除敏感条目")).toBeInTheDocument();
    expect(within(filtersRow).queryByRole("button", { name: "仅看置顶" })).not.toBeInTheDocument();
  });
});

describe("HistoryPage detail scrolling", () => {
  it("scrolls with the page instead of pinning the detail pane", () => {
    const detail = makeDetail({ text: "a tall detail" });
    renderDetail(detail);
    const pane = screen.getByRole("complementary");

    expect(pane).not.toHaveClass("sticky");
    expect(pane).not.toHaveClass("overflow-y-auto");
    expect(pane).toHaveClass("overflow-hidden");
  });
});


describe("HistoryPage delivery ledger", () => {
  it("shows per-recipient ClipAck state, attempts and failure reason", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a6", preview: "synced" });
    const detail = makeDetail({ ...event, text: "synced" });
    const rows: DesktopDelivery[] = [
      { peer_id: "11111111111111111111111111111111", peer_name: "客厅电脑", state: "acked", state_code: 2, attempts: 1, next_try_ms: 0, acked_at_ms: 1_766_000_001_000, expires_at_ms: 0 },
      { peer_id: "22222222222222222222222222222222", peer_name: "书房手机", state: "failed", state_code: 4, attempts: 3, next_try_ms: 0, acked_at_ms: 0, expires_at_ms: 0, reason: "", last_error: "no applier" },
    ];
    renderDetail(detail, rows);
    expect(screen.getByText("客厅电脑")).toBeInTheDocument();
    expect(screen.getByText("已确认")).toBeInTheDocument();
    expect(screen.getByText("尝试 3 次")).toBeInTheDocument();
    expect(screen.getByText("no applier")).toBeInTheDocument();
  });

  it("shows a stored sensitive receipt as received, without offering a retry", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a9", preview: "sensitive" });
    const detail = makeDetail({ ...event, text: "sensitive", sensitive: true });
    const rows: DesktopDelivery[] = [
      {
        peer_id: "55555555555555555555555555555555",
        peer_name: "客厅电脑",
        state: "stored",
        state_code: 5,
        attempts: 1,
        next_try_ms: 0,
        acked_at_ms: 1_766_000_001_000,
        expires_at_ms: 0,
        reason: "sensitive: stored; manual confirmation required",
      },
    ];
    renderDetail(detail, rows);
    expect(screen.getByText("已收到")).toBeInTheDocument();
    expect(screen.getByText("敏感内容已送达；等待对方在历史中手动放回剪贴板。")).toBeInTheDocument();
    expect(screen.queryByText(/manual confirmation/)).not.toBeInTheDocument();
    expect(screen.queryByText("尝试 1 次")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });
});


describe("HistoryPage delivery retry", () => {
  it("retries only the chosen recipient", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a7", preview: "retry" });
    const detail = makeDetail({ ...event, text: "retry" });
    const rows: DesktopDelivery[] = [
      { peer_id: "33333333333333333333333333333333", peer_name: "客厅电脑", state: "failed", state_code: 4, attempts: 2, next_try_ms: 0, acked_at_ms: 0, expires_at_ms: 0, last_error: "offline" },
    ];
    const retry = vi.fn();
    renderDetail(detail, rows, retry);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledWith(event.id, rows[0].peer_id);
  });
});


describe("HistoryPage recipient filter", () => {
  it("offers a recipient filter from a delivery ledger row", async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a8", preview: "filter me" });
    const detail = makeDetail({ ...event, text: "filter me" });
    const rows: DesktopDelivery[] = [
      { peer_id: "44444444444444444444444444444444", peer_name: "客厅电脑", state: "acked", state_code: 2, attempts: 1, next_try_ms: 0, acked_at_ms: 1_766_000_001_000, expires_at_ms: 0 },
    ];
    const filter = vi.fn();
    renderDetail(detail, rows, () => undefined, filter);
    await user.click(screen.getByRole("button", { name: "客厅电脑" }));
    expect(filter).toHaveBeenCalledWith("44444444444444444444444444444444", "客厅电脑");
  });
});


describe("HistoryPage history details", () => {
  it("shows sensitive and degraded badges and uses the manual share action", async () => {
    const detail = makeDetail({
      kind: 1,
      sensitive: true,
      sensitive_rule: "password_field",
      degraded_from: 1,
      text: "password = hidden",
    });
    const onShare = vi.fn();
    renderDetail(detail, [], undefined, undefined, null, { onShare });
    expect(screen.getByText(/敏感内容/)).toBeInTheDocument();
    expect(screen.getAllByText(/敏感 · 默认仅本机/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/格式已转换/).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: /确认发送/ }));
    expect(onShare).toHaveBeenCalledWith(detail.id);
  });

  it("keeps sensitive detail actions on two adaptive rows without stretching delete", () => {
    const detail = makeDetail({ sensitive: true, text: "password = hidden" });
    renderDetail(detail, [], undefined, undefined, null, { onShare: vi.fn() });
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

  it("emits type, time and exclude-sensitive filter changes", async () => {
    const user = userEvent.setup();
    const event = makeEvent();
    const onKindFilterChange = vi.fn();
    const onTimeFilterChange = vi.fn();
    const onExcludeSensitiveChange = vi.fn();
    renderDetail(makeDetail({ ...event, text: "hello" }), [], undefined, undefined, null, {
      onKindFilterChange, onTimeFilterChange, onExcludeSensitiveChange,
    });
    await user.click(screen.getByRole("button", { name: "按类型筛选" }));
    await user.click(await screen.findByRole("option", { name: "网页内容（HTML）" }));
    expect(onKindFilterChange).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole("button", { name: "按时间筛选" }));
    await user.click(await screen.findByRole("option", { name: "最近 7 天" }));
    expect(onTimeFilterChange).toHaveBeenCalledWith("7d");
    await userEvent.click(screen.getByLabelText("排除敏感条目"));
    expect(onExcludeSensitiveChange).toHaveBeenCalledWith(true);
  });

  it("labels source devices with names and can return to all sources", async () => {
    const user = userEvent.setup();
    const local = "11111111111111111111111111111111";
    const remote = "22222222222222222222222222222222";
    const event = makeEvent({ origin: remote, preview: "from phone" });
    const detail = makeDetail({ ...event, text: "from phone" });
    const onOriginFilterChange = vi.fn();
    renderDetail(detail, [], undefined, undefined, null, {
      originFilter: remote,
      originOptions: [local, remote],
      originLabels: { [local]: "书房电脑", [remote]: "书房手机" },
      localDeviceId: local,
      onOriginFilterChange,
    });

    expect(screen.getByText(/书房手机 · /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "按来源设备筛选" })).toHaveTextContent("书房手机");
    await user.click(screen.getByRole("button", { name: "按来源设备筛选" }));
    expect(await screen.findByRole("option", { name: /全部来源设备/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /书房电脑/ })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /全部来源设备/ }));
    expect(onOriginFilterChange).toHaveBeenCalledWith("");
  });

  it("shows 本机 for the local source instead of a device name", () => {
    const local = "11111111111111111111111111111111";
    const event = makeEvent({ origin: local });
    renderDetail(makeDetail({ ...event, text: "local" }), [], undefined, undefined, null, {
      originOptions: [local],
      originLabels: { [local]: "书房电脑" },
      localDeviceId: local,
    });
    expect(screen.getByText(`本机 · ${local.slice(0, 8)}…${local.slice(-4)}`)).toBeInTheDocument();
  });
});

describe("HistoryPage delete confirmation", () => {
  it("asks before deleting a clipboard history row", async () => {
    const user = userEvent.setup();
    const event = makeEvent({
      id: "019b3dc0-0000-7000-8000-0000000000b1",
      preview: "delete me",
    });
    const onDelete = vi.fn();
    renderDetail(makeDetail({ ...event, text: "delete me" }), [], undefined, undefined, null, {
      history: [event],
      selectedId: null,
      detail: null,
      onDelete,
    });

    await user.click(screen.getByRole("button", { name: "删除这条记录" }));
    expect(onDelete).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "删除这条记录？" });

    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "删除这条记录？" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除这条记录" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "删除这条记录？" })).getByRole("button", {
        name: "确认删除",
      }),
    );
    expect(onDelete).toHaveBeenCalledWith(event.id);
    expect(screen.queryByRole("dialog", { name: "删除这条记录？" })).not.toBeInTheDocument();
  });

  it("asks before deleting the selected clipboard record from its detail pane", async () => {
    const user = userEvent.setup();
    const event = makeEvent({
      id: "019b3dc0-0000-7000-8000-0000000000b2",
      preview: "delete detail",
    });
    const detail = makeDetail({ ...event, text: "delete detail" });
    const onDelete = vi.fn();
    renderDetail(detail, [], undefined, undefined, null, { onDelete });

    const actionRow = screen.getByRole("button", { name: "放回剪贴板" }).parentElement!;
    await user.click(within(actionRow).getByRole("button", { name: "删除这条记录" }));
    expect(onDelete).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog", { name: "删除这条记录？" });
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    expect(onDelete).toHaveBeenCalledWith(event.id);
  });
});
