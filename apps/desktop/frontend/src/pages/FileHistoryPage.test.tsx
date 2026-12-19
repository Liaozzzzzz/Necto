import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FileHistoryPage } from "./FileHistoryPage";
import { makeFileHistoryResult, makeFileItem } from "../test/fixtures";
import type { FileHistoryItem, FileHistoryQuery, FileHistoryResult } from "../lib/types";

function installFileHistoryBridge(items: FileHistoryItem[]) {
  const GetFileHistory = vi.fn(async (query: FileHistoryQuery): Promise<FileHistoryResult> => {
    let list = [...items];
    if (query.direction !== "all") list = list.filter((item) => item.direction === query.direction);
    if (query.status === "active") list = list.filter((item) => ["waiting", "active"].includes(item.state));
    if (query.status === "failed") list = list.filter((item) => item.state === "failed");
    if (query.query.trim()) {
      const needle = query.query.toLowerCase();
      list = list.filter((item) =>
        `${item.name} ${item.error} ${item.local_path}`.toLowerCase().includes(needle),
      );
    }
    const page = list.slice(query.offset, query.offset + query.limit);
    return makeFileHistoryResult({
      items: page,
      total: list.length,
      has_more: query.offset + page.length < list.length,
      summary: { sent: 1, received: 2, active: 0, failed: 1 },
    });
  });
  const SendFiles = vi.fn(async (paths: string[]) =>
    paths.map((path, index) => ({
      path,
      name: path.split("/").pop() ?? path,
      transfer_id: `drop-${index}`,
    })),
  );
  const ChooseFilesToSend = vi.fn(async () => [
    { path: "/tmp/季度报告.pdf", name: "季度报告.pdf", transfer_id: "chosen-0" },
  ]);
  const CancelTransfer = vi.fn(async (_transferID: string) => true);
  const OnFileDrop = vi.fn();
  const OnFileDropOff = vi.fn();
  Object.defineProperty(window, "go", {
    configurable: true,
    value: { main: { DesktopApp: { GetFileHistory, SendFiles, ChooseFilesToSend, CancelTransfer } } },
  });
  Object.defineProperty(window, "runtime", {
    configurable: true,
    value: { EventsOn: vi.fn(() => vi.fn()), OnFileDrop, OnFileDropOff },
  });
  return { GetFileHistory, SendFiles, ChooseFilesToSend, CancelTransfer, OnFileDrop, OnFileDropOff };
}

afterEach(() => {
  Reflect.deleteProperty(window, "go");
  Reflect.deleteProperty(window, "runtime");
});

const sent = makeFileItem();
const failed = makeFileItem({
  transfer_id: "019b3dc0-0000-7000-8000-000000000100",
  direction: "in",
  state: "failed",
  name: "合同.docx",
  size_bytes: 512_000,
  bytes_done: 100_000,
  sender: "abcdef0123456789abcdef0123456789",
  sender_name: "设计室 Mac",
  error: "receiver reported failure: disk full",
  updated_at_ms: 1_766_000_010_000,
});
const received = makeFileItem({
  transfer_id: "019b3dc0-0000-7000-8000-000000000101",
  direction: "in",
  state: "done",
  name: "设计稿.zip",
  size_bytes: 4_096,
  bytes_done: 4_096,
  sender: "abcdef0123456789abcdef0123456789",
  sender_name: "设计室 Mac",
  local_path: "/Users/me/Downloads/设计稿.zip",
  updated_at_ms: 1_766_000_020_000,
});

describe("FileHistoryPage", () => {
  it("shows sent files, received files, saved paths and failure reasons", async () => {
    installFileHistoryBridge([received, failed, sent]);
    render(
      <FileHistoryPage
        canSend
        refreshToken={0}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByText("季度报告.pdf")).toBeInTheDocument();
    expect(screen.getByText("合同.docx")).toBeInTheDocument();
    expect(screen.getByText("设计稿.zip")).toBeInTheDocument();
    expect(screen.getByText("失败原因")).toBeInTheDocument();
    expect(screen.getByText(/disk full/)).toBeInTheDocument();
    expect(screen.getByText("/Users/me/Downloads/设计稿.zip")).toBeInTheDocument();
    expect(screen.queryByText("更改保存位置")).not.toBeInTheDocument();
    expect(screen.queryByText("新收到的文件保存到")).not.toBeInTheDocument();
    const summary = screen.getByLabelText("文件历史摘要");
    expect(within(summary).getByText("我发送的文件")).toBeInTheDocument();
    expect(within(summary).getByText("我收到的文件")).toBeInTheDocument();
    expect(within(summary).getByText("失败记录")).toBeInTheDocument();
  });

  it("filters by direction, state and search text", async () => {
    const { GetFileHistory } = installFileHistoryBridge([received, failed, sent]);
    const user = userEvent.setup();
    render(
      <FileHistoryPage
        canSend
        refreshToken={0}
        onToast={vi.fn()}
      />,
    );
    await screen.findByText("季度报告.pdf");

    await user.click(screen.getByRole("button", { name: "文件方向" }));
    await user.click(await screen.findByRole("option", { name: "我收到的" }));
    await waitFor(() =>
      expect(GetFileHistory).toHaveBeenLastCalledWith(expect.objectContaining({
        direction: "in", status: "all", offset: 0,
      })),
    );

    await user.click(screen.getByRole("button", { name: "文件状态" }));
    await user.click(await screen.findByRole("option", { name: /^失败/ }));
    await waitFor(() =>
      expect(GetFileHistory).toHaveBeenLastCalledWith(expect.objectContaining({
        direction: "in", status: "failed",
      })),
    );
    expect(await screen.findByText("合同.docx")).toBeInTheDocument();
    expect(screen.queryByText("设计稿.zip")).not.toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "搜索文件历史" }), "disk");
    await waitFor(() =>
      expect(GetFileHistory).toHaveBeenLastCalledWith(expect.objectContaining({
        query: "disk", direction: "in", status: "failed",
      })),
    );
    expect(screen.getByText(/筛选出 1 条/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /清除筛选/ }));
    await waitFor(() =>
      expect(GetFileHistory).toHaveBeenLastCalledWith(expect.objectContaining({
        query: "", direction: "all", status: "all", time_range: "all",
      })),
    );
    expect(await screen.findByText("设计稿.zip")).toBeInTheDocument();
  });

  it("explains the empty state instead of inventing file rows", async () => {
    installFileHistoryBridge([]);
    render(
      <FileHistoryPage
        canSend={false}
        refreshToken={0}
        onToast={vi.fn()}
      />,
    );
    expect(await screen.findByText("还没有文件投递记录。")).toBeInTheDocument();
    expect(screen.getByText("配对后才能发送文件")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择文件" })).toBeDisabled();
  });

  it("sends files from the file history page via chooser and native drop callback", async () => {
    let drop: ((x: number, y: number, paths: string[]) => void) | undefined;
    const bindings = installFileHistoryBridge([sent]);
    bindings.OnFileDrop.mockImplementation((callback: (_x: number, _y: number, paths: string[]) => void) => {
      drop = callback;
    });
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(
      <FileHistoryPage
        canSend
        refreshToken={0}
        onToast={onToast}
      />,
    );
    await screen.findByText("季度报告.pdf");

    await user.click(screen.getByRole("button", { name: "选择文件" }));
    await waitFor(() => expect(bindings.ChooseFilesToSend).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith("已开始投递 1 个文件，进度会出现在下方。", "success"),
    );

    await waitFor(() => expect(drop).toBeDefined());
    act(() => drop?.(10, 20, ["/tmp/设计稿.zip"]));
    await waitFor(() => expect(bindings.SendFiles).toHaveBeenCalledWith(["/tmp/设计稿.zip"]));
  });

  it("cancels an in-flight transfer from its row", async () => {
    const active = makeFileItem({
      transfer_id: "019b3dc0-0000-7000-8000-000000000102",
      direction: "in",
      state: "active",
      name: "大文件.bin",
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
    });
    const bindings = installFileHistoryBridge([active]);
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(
      <FileHistoryPage
        canSend
        refreshToken={0}
        onToast={onToast}
      />,
    );

    expect(await screen.findByText("大文件.bin")).toBeInTheDocument();
    expect(screen.getByText(/已传输 1\.0 MB \/ 8\.0 MB/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "取消传输 大文件.bin" }));
    await waitFor(() => expect(bindings.CancelTransfer).toHaveBeenCalledWith(active.transfer_id));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith("已取消 大文件.bin 的传输。", "success"),
    );
  });

  it("shows sender-side upload progress for an active outgoing transfer", async () => {
    const active = makeFileItem({
      transfer_id: "019b3dc0-0000-7000-8000-000000000103",
      direction: "out",
      state: "active",
      name: "上传中.bin",
      size_bytes: 8_388_608,
      bytes_done: 2_097_152,
    });
    installFileHistoryBridge([active]);
    render(<FileHistoryPage canSend refreshToken={0} onToast={vi.fn()} />);

    expect(await screen.findByText("上传中.bin")).toBeInTheDocument();
    expect(screen.getByText(/已传输 2\.0 MB \/ 8\.0 MB/)).toBeInTheDocument();
  });
});
