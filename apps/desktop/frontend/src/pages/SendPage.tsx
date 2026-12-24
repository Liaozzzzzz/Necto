import { useEffect, useRef, useState, type CSSProperties } from "react";
import { desktop, errorText } from "../lib/bridge";
import { cn } from "../lib/cn";
import type { CaptureResult, DesktopStatus, ToastTone } from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";

interface SendPageProps {
  status: DesktopStatus;
  draft: string;
  onDraftChange: (text: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
  onViewFileHistory: () => void;
}

function captureMessage(reason: string): { message: string; tone: ToastTone } {
  switch (reason) {
    case "sensitive":
      return { message: "系统将这条剪贴板内容标记为敏感，已跳过。", tone: "info" };
    case "blocked":
      return { message: "当前应用在排除列表中，这次内容已跳过。", tone: "info" };
    case "empty":
      return { message: "剪贴板中没有可发送的内容。", tone: "info" };
    case "too_large":
      return { message: "剪贴板内容过大，已跳过。", tone: "info" };
    case "changing":
      return { message: "剪贴板内容正在变化，请稍后重试。", tone: "info" };
    case "unavailable":
      return { message: "系统剪贴板暂时不可用。", tone: "danger" };
    default:
      return { message: "这次没有新的剪贴板内容可发送。", tone: "info" };
  }
}

function FormatChip({ children }: { children: string }) {
  return (
    <span className="rounded-full border border-line bg-paper px-2.5 py-1 text-[10.5px] font-medium text-muted">
      {children}
    </span>
  );
}

function SendSectionHeader({
  id,
  eyebrow: sectionEyebrow,
  title,
  icon,
  description,
}: {
  id: string;
  eyebrow: string;
  title: string;
  icon: IconName;
  description: string;
}) {
  return (
    <div className="flex items-start gap-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-pine-700">
        <Icon name={icon} size={18} />
      </span>
      <div className="min-w-0">
        <p className={eyebrow}>{sectionEyebrow}</p>
        <h2 id={id} className="mt-1 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">{title}</h2>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{description}</p>
      </div>
    </div>
  );
}

export function SendPage({
  status,
  draft,
  onDraftChange,
  onToast,
  onViewFileHistory,
}: SendPageProps) {
  const [busy, setBusy] = useState<"text" | "clipboard" | "files" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const sendFilesRef = useRef<(paths: string[]) => void>(() => undefined);
  const canSend = status.paired && !status.revoked;

  async function sendText() {
    if (!canSend || !draft.trim() || busy) return;
    setBusy("text");
    setError(null);
    setNotice(null);
    try {
      await desktop.sendText(draft);
      onDraftChange("");
      const message = status.online
        ? "已发送文字。"
        : "已读取文字并加入待发送内容，连接恢复后会自动补发。";
      setNotice(message);
      onToast(message, "success");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  }

  async function sendCurrentClipboard() {
    if (!canSend || busy) return;
    setBusy("clipboard");
    setError(null);
    setNotice(null);
    try {
      const result: CaptureResult = await desktop.captureCurrent();
      if (!result.captured) {
        const mapped = captureMessage(result.reason);
        onToast(mapped.message, mapped.tone);
        return;
      }
      if (result.event?.sensitive) {
        const message = "这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。";
        setNotice(message);
        onToast(message, "info");
        return;
      }
      const message = status.online
        ? "已发送当前剪贴板内容。"
        : "已读取当前剪贴板内容，并加入待发送内容。";
      setNotice(message);
      onToast(message, "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function chooseFiles() {
    if (!canSend || busy) return;
    setBusy("files");
    setError(null);
    setNotice(null);
    try {
      const sent = await desktop.chooseFilesToSend();
      if (sent.length > 0) {
        onToast(`已开始发送 ${sent.length} 个文件，可在文件历史查看进度。`, "success");
      }
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function sendDroppedFiles(paths: string[]) {
    if (!canSend || busy || paths.length === 0) return;
    setBusy("files");
    setError(null);
    setNotice(null);
    try {
      const sent = await desktop.sendFiles(paths);
      if (sent.length > 0) {
        onToast(`已开始发送 ${sent.length} 个文件，可在文件历史查看进度。`, "success");
      }
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }
  sendFilesRef.current = (paths) => void sendDroppedFiles(paths);

  useEffect(() => {
    return desktop.onFileDrop((paths) => sendFilesRef.current(paths));
  }, []);

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="SEND · 主动发送"
        title="主动发送"
        description="不用先复制或切换应用。把文字、带格式的剪贴板内容、图片或文件直接发给同一设备网络的其他设备。"
      />

      {!canSend ? (
        <div className="mb-5 flex items-start gap-2.5 rounded-2xl border border-gold/20 bg-gold-soft/55 px-4 py-3 text-[12px] text-ink-soft" role="status">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0 text-gold" />
          <span>完成配对后才能主动发送内容。</span>
        </div>
      ) : status.paused ? (
        <div className="mb-5 flex items-start gap-2.5 rounded-2xl border border-line bg-paper-deep/45 px-4 py-3 text-[12px] text-ink-soft" role="status">
          <Icon name="pause" size={15} className="mt-0.5 shrink-0 text-muted" />
          <span>剪贴板监听已暂停，主动发送仍然可以正常使用。</span>
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className={cn(panel, "flex flex-col p-6")} aria-labelledby="send-text-title">
          <SendSectionHeader
            id="send-text-title"
            eyebrow="TEXT · 文字"
            title="发送文字"
            icon="send"
            description="输入一段文字后直接发送。不需要写入系统剪贴板，发送记录仍会出现在剪贴板历史中。"
          />
          <div className="mt-5 flex items-center justify-between gap-3">
            <label htmlFor="send-text" className="block text-[11.5px] font-semibold text-ink-soft">
              要发送的文字
            </label>
            <span className="text-[10px] text-faint">可拖动右下角调整大小</span>
          </div>
          <textarea
            id="send-text"
            rows={3}
            value={draft}
            onChange={(event) => {
              onDraftChange(event.target.value);
              setNotice(null);
              setError(null);
            }}
            placeholder={canSend ? "输入要发送的文字…" : "完成配对后才能发送"}
            disabled={!canSend}
            className={cn(inputClass, "mt-2 min-h-[88px] max-h-[360px] resize-y leading-relaxed")}
          />
          {error ? (
            <p role="alert" className="mt-3 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2 text-[11.5px] text-danger">
              {error}
            </p>
          ) : notice ? (
            <p role="status" className="mt-3 text-[11.5px] text-moss">{notice}</p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[10.5px] leading-relaxed text-faint">
              也可以先在其他应用复制带格式的内容，再发送当前剪贴板。
            </p>
            <button
              type="button"
              className={buttonPrimary}
              disabled={!canSend || !draft.trim() || busy !== null}
              onClick={() => void sendText()}
            >
              <Icon name={busy === "text" ? "spinner" : "send"} size={15} className={busy === "text" ? "animate-spin" : ""} />
              {busy === "text" ? "正在发送…" : "发送文字"}
            </button>
          </div>
        </section>

        <section className={cn(panel, "p-5")} aria-labelledby="send-clipboard-title">
            <SendSectionHeader
              id="send-clipboard-title"
              eyebrow="CLIPBOARD · 剪贴板"
              title="发送当前剪贴板"
              icon="copy"
              description="会优先发送最完整的格式；内容过大或不支持时，自动退回可发送的下一层格式。"
            />
            <div className="mt-4 flex flex-wrap gap-1.5" aria-label="支持的剪贴板格式">
              <FormatChip>纯文字</FormatChip>
              <FormatChip>HTML</FormatChip>
              <FormatChip>RTF</FormatChip>
              <FormatChip>PNG 图片</FormatChip>
              <FormatChip>文件列表</FormatChip>
            </div>
            <button
              type="button"
              className={cn(buttonSecondary, "mt-4 w-full")}
              disabled={!canSend || busy !== null}
              onClick={() => void sendCurrentClipboard()}
            >
              <Icon name={busy === "clipboard" ? "spinner" : "copy"} size={15} className={busy === "clipboard" ? "animate-spin" : ""} />
              {busy === "clipboard" ? "正在读取剪贴板…" : "发送当前剪贴板"}
            </button>
            <p className="mt-2.5 text-[10.5px] leading-relaxed text-faint">
              系统标记为敏感的内容会被跳过；被识别为敏感的文字仅保存到本机历史，可在历史中确认发送。
            </p>
        </section>

        <section
          className={cn(panel, "p-6 xl:col-span-2")}
          style={{ "--wails-drop-target": "drop" } as CSSProperties}
          aria-labelledby="transfer-send-title"
        >
          <div>
            <p className={eyebrow}>DROP · 文件发送</p>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
              <h2 id="transfer-send-title" className="font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
                把文件拖进来，或者点这里选
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold text-vermilion-dark transition hover:text-vermilion"
                  onClick={onViewFileHistory}
                >
                  查看文件历史
                  <Icon name="arrowRight" size={13} />
                </button>
                <button
                  type="button"
                  className={buttonPrimary}
                  disabled={!canSend || busy !== null}
                  onClick={() => void chooseFiles()}
                >
                  <Icon name={busy === "files" ? "spinner" : "upload"} size={16} className={busy === "files" ? "animate-spin" : ""} />
                  {busy === "files" ? "正在发送…" : "选择文件"}
                </button>
              </div>
            </div>
            <p className="mt-2 max-w-[640px] text-[12px] leading-relaxed text-muted">
              支持文档、图片、压缩包等任意格式。文件会端到端加密后发送给同一设备网络的其他设备；接收方确认后保存到文件保存位置，重名会自动追加序号，不会覆盖原文件。
            </p>
          </div>
          <div
            className={cn(
              "mt-5 flex flex-col items-center justify-center rounded-2xl border border-dashed px-5 py-9 text-center transition",
              canSend
                ? "border-pine-700/35 bg-pine-100/25"
                : "border-line-strong bg-paper/50 opacity-60",
            )}
          >
            <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
              <Icon name="upload" size={22} />
            </span>
            <p className="mt-3 text-[13px] font-semibold text-ink-soft">
              {canSend ? "把文件拖到这个区域" : "配对后才能发送文件"}
            </p>
            <p className="mt-1 max-w-[380px] text-[11px] leading-relaxed text-muted">
              {canSend
                ? "支持一次拖入多个文件；也可以点击上方“选择文件”。"
                : "完成配对后才能主动发送文件。"}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
