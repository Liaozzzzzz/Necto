import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SendPage } from "./SendPage";
import { makeEvent, makeStatus } from "../test/fixtures";

function installSendBridge() {
  const SendText = vi.fn(async (text: string) =>
    makeEvent({ id: "019b3dc0-0000-7000-8000-000000000300", preview: text, size_bytes: text.length }),
  );
  const CaptureCurrentClipboard = vi.fn(async () => ({
    captured: true,
    reason: "captured",
    event: makeEvent({
      id: "019b3dc0-0000-7000-8000-000000000301",
      kind: 1,
      preview: "带格式的内容",
    }),
  }));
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
  let drop: ((x: number, y: number, paths: string[]) => void) | undefined;
  const OnFileDrop = vi.fn(
    (callback: (_x: number, _y: number, paths: string[]) => void) => {
      drop = callback;
    },
  );
  const OnFileDropOff = vi.fn();
  Object.defineProperty(window, "go", {
    configurable: true,
    value: {
      main: {
        DesktopApp: { SendText, CaptureCurrentClipboard, SendFiles, ChooseFilesToSend },
      },
    },
  });
  Object.defineProperty(window, "runtime", {
    configurable: true,
    value: { EventsOn: vi.fn(() => vi.fn()), OnFileDrop, OnFileDropOff },
  });
  return { SendText, CaptureCurrentClipboard, SendFiles, ChooseFilesToSend, OnFileDrop, OnFileDropOff, drop: () => drop };
}

afterEach(() => {
  Reflect.deleteProperty(window, "go");
  Reflect.deleteProperty(window, "runtime");
});

function renderPage(overrides: Parameters<typeof makeStatus>[0] = {}, draft = "") {
  const onDraftChange = vi.fn();
  const onToast = vi.fn();
  const onViewFileHistory = vi.fn();
  const status = makeStatus({ paired: true, online: true, sync_available: true, ...overrides });
  const view = render(
    <SendPage
      status={status}
      draft={draft}
      onDraftChange={onDraftChange}
      onToast={onToast}
      onViewFileHistory={onViewFileHistory}
    />,
  );
  return { ...view, onDraftChange, onToast, onViewFileHistory, status };
}

describe("SendPage", () => {
  it("offers text, rich clipboard and file formats in one place", () => {
    installSendBridge();
    renderPage();

    expect(screen.getByRole("heading", { name: "主动发送" })).toBeInTheDocument();
    const textarea = screen.getByLabelText("要发送的文字");
    expect(textarea).toHaveAttribute("placeholder", "输入要发送的文字…");
    expect(textarea).toHaveAttribute("rows", "3");
    expect(textarea.className).toContain("resize-y");
    expect(screen.getByRole("button", { name: "发送文字" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "发送当前剪贴板" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "选择文件" })).toBeEnabled();
    for (const label of ["纯文字", "HTML", "RTF", "PNG 图片", "文件列表"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByRole("heading", { name: "把文件拖进来，或者点这里选" })).toBeInTheDocument();
    expect(screen.getByText("把文件拖到这个区域")).toBeInTheDocument();
    expect(screen.getByText(/支持文档、图片、压缩包等任意格式/)).toBeInTheDocument();
  });

  it("sends composed text without touching the system clipboard", async () => {
    const bindings = installSendBridge();
    const user = userEvent.setup();
    const { onDraftChange, onToast } = renderPage({}, "一段要发送的文字");

    await user.click(screen.getByRole("button", { name: "发送文字" }));

    await waitFor(() => expect(bindings.SendText).toHaveBeenCalledWith("一段要发送的文字"));
    expect(onDraftChange).toHaveBeenCalledWith("");
    expect(bindings.CaptureCurrentClipboard).not.toHaveBeenCalled();
    expect(await screen.findByText("已发送文字。")).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith("已发送文字。", "success");
  });

  it("explains when queued text is waiting for a connection", async () => {
    const bindings = installSendBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage({ online: false }, "离线也要发送");

    await user.click(screen.getByRole("button", { name: "发送文字" }));

    await waitFor(() => expect(bindings.SendText).toHaveBeenCalledWith("离线也要发送"));
    expect(onToast).toHaveBeenCalledWith(
      "已读取文字并加入待发送内容，连接恢复后会自动补发。",
      "success",
    );
  });

  it("sends the richest current clipboard representation through the explicit action", async () => {
    const bindings = installSendBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole("button", { name: "发送当前剪贴板" }));

    await waitFor(() => expect(bindings.CaptureCurrentClipboard).toHaveBeenCalledTimes(1));
    expect(bindings.SendText).not.toHaveBeenCalled();
    expect(await screen.findByText("已发送当前剪贴板内容。")).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith("已发送当前剪贴板内容。", "success");
  });

  it("keeps a detected sensitive clipboard item local until the user confirms it in history", async () => {
    const bindings = installSendBridge();
    bindings.CaptureCurrentClipboard.mockResolvedValueOnce({
      captured: true,
      reason: "captured",
      event: makeEvent({ sensitive: true }),
    });
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole("button", { name: "发送当前剪贴板" }));

    const message = "这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。";
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith(message, "info");
  });

  it("opens the file chooser and accepts native file drops", async () => {
    const bindings = installSendBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole("button", { name: "选择文件" }));
    await waitFor(() => expect(bindings.ChooseFilesToSend).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith("已开始发送 1 个文件，可在文件历史查看进度。", "success"),
    );

    await waitFor(() => expect(bindings.drop()).toBeDefined());
    act(() => bindings.drop()?.(10, 20, ["/tmp/设计稿.zip"]));
    await waitFor(() => expect(bindings.SendFiles).toHaveBeenCalledWith(["/tmp/设计稿.zip"]));
  });

  it("disables every send control when the device is not paired", () => {
    installSendBridge();
    renderPage({ paired: false, online: false, sync_available: false });

    expect(screen.getByText("完成配对后才能主动发送内容。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送当前剪贴板" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择文件" })).toBeDisabled();
  });

  it("routes the file-history link to the existing history page", async () => {
    installSendBridge();
    const user = userEvent.setup();
    const { onViewFileHistory } = renderPage();

    await user.click(screen.getByRole("button", { name: /查看文件历史/ }));
    expect(onViewFileHistory).toHaveBeenCalledTimes(1);
  });
});
