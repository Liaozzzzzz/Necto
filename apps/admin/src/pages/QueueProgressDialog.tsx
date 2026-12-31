import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { QueueDetail, QueueEvent, QueueItem, QueueRecipient } from "@necto/web-shared";
import { fetchQueueDetail } from "../lib/api";
import { formatDateTime, platformLabel, shortId } from "../lib/format";
import {
  fileRecipientOperations,
  isFileMessageType,
  presentFileOperation,
  presentQueueEvent,
  presentQueueItem,
  presentRecipientState,
  queueEventTypeLabel,
  queueItemLabel,
  type FileRecipientOperation,
} from "../lib/queue";
import { cn } from "../lib/cn";
import { StatusBadge } from "../components/Ui";
import { iconButton, textLink } from "../components/uiStyles";
import { Icon } from "../components/Icon";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; detail: QueueDetail };

interface QueueProgressDialogProps {
  item: QueueItem;
  onClose: () => void;
}

function FileOperation({
  operation,
  cancelled,
}: {
  operation: FileRecipientOperation;
  cancelled: boolean;
}) {
  const state = presentFileOperation(operation, cancelled);
  const step = operation.step;
  const at = step?.acked_at_ms ?? step?.delivered_at_ms ?? step?.sent_at_ms;
  return (
    <div
      className={cn(
        "rounded-xl border border-line/70 bg-paper px-3 py-2.5",
        operation.key === "cancel" && "col-span-2",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-ink-soft">
          <span
            className={cn(
              "grid size-5 place-items-center rounded-full",
              state.tone === "success" && "bg-moss-soft text-moss",
              state.tone === "danger" && "bg-danger-soft text-danger",
              state.tone === "warning" && "bg-gold-soft text-gold",
              state.tone === "neutral" && "bg-paper-deep text-muted",
              state.tone === "info" && "bg-info-soft text-info",
            )}
          >
            <Icon
              name={state.tone === "success" ? "check" : operation.key === "cancel" ? "close" : "clock"}
              size={11}
            />
          </span>
          {operation.label}
        </span>
        <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
      </div>
      {step && at ? (
        <p className="mt-2 text-caption leading-[1.5] text-muted">
          {step.acked_at_ms !== null
            ? `确认于 ${formatDateTime(step.acked_at_ms)}`
            : step.delivered_at_ms !== null
              ? `送达于 ${formatDateTime(step.delivered_at_ms)}`
              : `入队于 ${formatDateTime(step.sent_at_ms)}`}
        </p>
      ) : (
        <p className="mt-2 text-caption leading-[1.5] text-faint">正在等待接收设备确认。</p>
      )}
    </div>
  );
}

function RecipientRow({ recipient, file }: { recipient: QueueRecipient; file: boolean }) {
  const fileCancelled = recipient.steps.some((step) => step.message_type === 0x24);
  return (
    <li className="flex items-start gap-2.5 py-3">
      <span
        className="inline-grid size-8 flex-none place-items-center rounded-[9px] bg-paper-deep text-caption font-semibold text-ink-soft"
        aria-hidden="true"
      >
        {recipient.name.trim().slice(0, 1).toUpperCase() || "N"}
      </span>
      <div className="min-w-0 flex-1">
        <strong className="block truncate text-xs font-semibold leading-[1.35]">
          {recipient.name.trim() || "未命名设备"}
        </strong>
        <span className="mt-0.5 block text-caption leading-[1.5] text-muted">
          {platformLabel(recipient.platform)} ·{" "}
          <code title={recipient.device_id}>设备 {shortId(recipient.device_id, 10)}</code>
        </span>
        {file ? (
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            {fileRecipientOperations(recipient.steps).map((operation) => (
              <FileOperation
                key={operation.key}
                operation={operation}
                cancelled={fileCancelled}
              />
            ))}
          </div>
        ) : recipient.steps.length === 0 ? (
          <p className="mt-1.5 text-caption text-muted">暂无该设备的进度。</p>
        ) : (
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {recipient.steps.map((step, index) => {
              const state = presentRecipientState(step.state);
              return (
                <li
                  key={`${step.envelope_id}-${step.message_type}-${index}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption leading-[1.5]"
                >
                  <span className="font-semibold text-ink-soft">
                    {queueEventTypeLabel(step.message_type)}
                  </span>
                  <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                  {step.delivered_at_ms !== null ? (
                    <span className="text-muted">送达 {formatDateTime(step.delivered_at_ms)}</span>
                  ) : (
                    step.state === 0 && (
                      <span className="text-muted">入队 {formatDateTime(step.sent_at_ms)}</span>
                    )
                  )}
                  {step.acked_at_ms !== null && (
                    <span className="text-muted">确认 {formatDateTime(step.acked_at_ms)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </li>
  );
}

function logTime(event: QueueEvent): string | undefined {
  return event.at_ms > 0 ? new Date(event.at_ms).toISOString() : undefined;
}

export function QueueProgressDialog({ item, onClose }: QueueProgressDialogProps) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [showLog, setShowLog] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    fetchQueueDetail(item.envelope_id, controller.signal)
      .then((detail) => setLoad({ status: "ready", detail }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setLoad({
          status: "error",
          message: error instanceof Error ? error.message : "无法加载收件进度。",
        });
      });
    return () => controller.abort();
  }, [item.envelope_id, reload]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const displayed = load.status === "ready" ? load.detail.envelope : item;
  const presentation = presentQueueItem(displayed);

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center overflow-y-auto bg-pine-950/55 p-3 sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="queue-progress-title"
        className="relative my-auto w-full max-w-2xl rounded-[22px] border border-line bg-paper-raised p-5 shadow-[0_24px_80px_rgb(23_37_31/0.28)] sm:p-7"
      >
        <header className="mb-5 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="mb-1.5 font-mono text-caption font-semibold uppercase tracking-[0.15em] text-muted">
              DELIVERY · 投递进度
            </p>
            <h2
              id="queue-progress-title"
              className="font-display text-heading font-semibold leading-[1.25] tracking-[-0.025em] text-ink"
            >
              {queueItemLabel(displayed)}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-caption leading-[1.6] text-muted">
              <code title={displayed.msg_id}>{shortId(displayed.msg_id, 18)}</code>
              <span aria-hidden="true">·</span>
              <span>{formatDateTime(displayed.received_at_ms)} 入队</span>
              <span aria-hidden="true">·</span>
              <span>发件人 {displayed.sender_name.trim() || "未命名设备"}</span>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            className={iconButton}
            aria-label="关闭投递进度窗口"
            onClick={onClose}
          >
            <Icon name="close" size={17} />
          </button>
        </header>

        <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-paper px-4 py-3">
          <div>
            <p className="text-caption text-muted">投递进度</p>
            <p className="mt-0.5 font-display text-title font-semibold leading-[1.2] tracking-[-0.02em] tabular-nums text-ink">
              {presentation.received} / {displayed.recipient_count} 已送达
            </p>
          </div>
          <StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge>
        </div>

        {load.status === "loading" && (
          <div className="flex items-center gap-2 py-8 text-xs text-muted" role="status">
            <Icon name="spinner" size={16} className="animate-spin" />
            正在读取各设备的投递进度…
          </div>
        )}

        {load.status === "error" && (
          <div
            className="mt-4 flex items-start justify-between gap-3 rounded-[14px] border border-[#e9c2b9] bg-danger-soft px-4 py-3.5 text-xs text-danger"
            role="alert"
          >
            <p className="leading-[1.7]">{load.message}</p>
            <button type="button" className={cn(textLink, "shrink-0")} onClick={() => setReload((v) => v + 1)}>
              重试
            </button>
          </div>
        )}

        {load.status === "ready" && (
          <>
            <h3 className="mb-1 mt-5 text-xs font-semibold tracking-[0.01em] text-ink-soft">
              设备进度
            </h3>
            {load.detail.recipients.length === 0 ? (
              <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-xs leading-[1.7] text-muted">
                没有接收设备明细。这条消息没有接收成员。
              </p>
            ) : (
              <ul className="divide-y divide-line/65">
                {load.detail.recipients.map((recipient) => (
                  <RecipientRow
                    key={recipient.device_id}
                    recipient={recipient}
                    file={isFileMessageType(displayed.body_type)}
                  />
                ))}
              </ul>
            )}

            <div className="mt-4 border-t border-line pt-4">
              <button
                type="button"
                className={cn(textLink, "w-full justify-between")}
                aria-expanded={showLog}
                aria-controls="queue-progress-log"
                onClick={() => setShowLog((value) => !value)}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon name="audit" size={15} />
                  投递记录
                </span>
                <Icon
                  name="chevronDown"
                  size={16}
                  className={cn("transition-transform", showLog && "rotate-180")}
                />
              </button>
              {showLog && (
                <ol id="queue-progress-log" className="mt-3 space-y-3">
                  {load.detail.events.length === 0 ? (
                    <li className="text-xs text-muted">暂无投递记录。</li>
                  ) : (
                    load.detail.events.map((event, index) => {
                      const meta = presentQueueEvent(event.kind);
                      const fileOperation =
                        event.kind === "accepted" ||
                        event.kind === "completed" ||
                        event.kind === "cancelled";
                      return (
                        <li
                          key={`${event.kind}-${event.at_ms}-${event.message_type}-${event.device_id ?? ""}-${index}`}
                          className="flex items-start gap-2.5 text-caption leading-[1.6]"
                        >
                          <time
                            className="w-[118px] shrink-0 tabular-nums text-muted"
                            dateTime={logTime(event)}
                          >
                            {formatDateTime(event.at_ms)}
                          </time>
                          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          <div className="min-w-0 flex-1 text-muted">
                            {!fileOperation && (
                              <strong className="mr-1.5 font-semibold text-ink-soft">
                                {queueEventTypeLabel(event.message_type)}
                              </strong>
                            )}
                            {event.device_name && (
                              <strong className="mr-1.5 font-semibold text-ink-soft">
                                {event.device_name}
                              </strong>
                            )}
                            <span>{event.detail}</span>
                          </div>
                        </li>
                      );
                    })
                  )}
                </ol>
              )}
            </div>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}
