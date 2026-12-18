import type { QueueItem } from "@necto/web-shared";
import type { DashboardData } from "../lib/types";
import { bodyTypeLabel, formatBytes, formatDateTime, shortId } from "../lib/format";
import { PageHeader, PanelHeading, EmptyState, StatusBadge } from "../components/Ui";
import { panel } from "../components/uiStyles";
import { Icon } from "../components/Icon";

type QueueTone = "success" | "neutral" | "warning";

interface QueuePresentation {
  label: string;
  tone: QueueTone;
  /** Recipients that have received and persisted the envelope (delivered + acked). */
  received: number;
}

// The envelope row's own state only tracks expiry/all-acked. An envelope whose
// recipients all sent DeliveredAck is still state=0 until TTL, so the visible
// status has to be derived from the per-recipient delivery counts as well.
function presentQueueItem(item: QueueItem): QueuePresentation {
  const received = Math.min(item.recipient_count, item.delivered + item.acked);
  if (item.state === 1) return { label: "已过期", tone: "warning", received };
  if (item.state === 2) return { label: "全部确认", tone: "success", received };
  if (item.recipient_count === 0) return { label: "无收件成员", tone: "neutral", received: 0 };
  const handled = received + item.rejected;
  if (handled < item.recipient_count) {
    if (handled === 0) return { label: "等待投递", tone: "neutral", received };
    return { label: "投递中", tone: "neutral", received };
  }
  if (item.rejected > 0) return { label: "部分拒收", tone: "warning", received };
  if (item.acked === item.recipient_count) return { label: "全部确认", tone: "success", received };
  return { label: "全部送达", tone: "success", received };
}

const tableHead =
  "border-b border-line px-3 pb-2.5 text-left font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted";
const tableCell = "border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft";
const summaryLabel = "whitespace-nowrap text-[10px] text-muted";
const summaryValue =
  "font-display text-[25px] font-semibold leading-[1.2] tracking-[-0.02em] tabular-nums max-[560px]:text-[22px]";
const summaryItem =
  "flex min-w-[120px] flex-1 flex-col gap-0.5 border-r border-line px-5 py-[15px] last:border-r-0 max-[560px]:min-w-[104px] max-[560px]:px-[15px] max-[560px]:py-[13px]";

export function QueuePage({ data }: { data: DashboardData }) {
  const { queue, status } = data;
  const counts = status.queue;
  const summaries = [
    { label: "等待投递", value: counts.pending },
    { label: "已送达", value: counts.delivered },
    { label: "已确认", value: counts.acked },
    { label: "已拒收", value: counts.rejected },
    { label: "过期信封", value: counts.expired_envelopes },
  ];

  return (
    <>
      <PageHeader
        eyebrow="QUEUE · 队列"
        title={<>离线时，<em>队列替你等。</em></>}
        description="NAS 持久保存的是标准 Envelope：明文头用于路由，正文是只有 knot 成员能解开的密文。"
      />

      <section
        className="mb-5 flex overflow-x-auto rounded-2xl border border-line bg-paper-raised shadow-[0_8px_26px_rgb(23_37_31/0.04)]"
        aria-label="队列摘要"
      >
        {summaries.map((item) => (
          <div key={item.label} className={summaryItem}>
            <span className={summaryLabel}>{item.label}</span>
            <strong className={summaryValue}>{item.value}</strong>
          </div>
        ))}
      </section>

      <section className={panel} aria-labelledby="queue-table-title">
        <PanelHeading
          title="信封队列"
          description={`最近 ${data.queue.length} 封 · 不展示正文、文件名或明文大小`}
        />
        <div className="mb-3.5 flex items-center gap-2 rounded-[10px] border border-[#d7e0dd] bg-[#eef4f2] px-3 py-2.5 text-[11px] leading-[1.5] text-pine-700">
          <Icon name="lock" size={16} className="shrink-0" />
          <span>这一页只见信封元数据：发件人、类型、状态、密文长度与时间。收件进度以设备回传的“已送达”（DeliveredAck）为准；应用层“已确认”（ClipAck）尚未接入，当前保持为 0。</span>
        </div>
        {queue.length === 0 ? (
          <EmptyState
            icon="inbox"
            title="队列里没有信封"
            description="设备发送剪贴板或文件后，标准信封会先落到 NAS 的持久队列。即使收件设备离线，也会留在这里等它回来。"
          />
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[910px] border-collapse text-left text-xs">
              <caption className="sr-only">信封队列</caption>
              <thead>
                <tr>
                  <th scope="col" className={tableHead}>消息</th>
                  <th scope="col" className={tableHead}>发件人</th>
                  <th scope="col" className={tableHead}>收件进度</th>
                  <th scope="col" className={tableHead}>信封状态</th>
                  <th scope="col" className={tableHead}>接收时间</th>
                  <th scope="col" className={tableHead}>过期</th>
                  <th scope="col" className={tableHead}>密文字节</th>
                </tr>
              </thead>
              <tbody className="[&>tr:last-child>td]:border-b-0">
                {queue.map((item) => {
                  const counted = item.recipient_count > 0;
                  const presentation = presentQueueItem(item);
                  const progress = counted ? (presentation.received / item.recipient_count) * 100 : 0;
                  return (
                    <tr key={item.envelope_id} className="transition-colors hover:bg-paper/55">
                      <td className={tableCell}>
                        <div className="flex items-center gap-2.5">
                          <span className="inline-grid size-8 flex-none place-items-center rounded-[9px] bg-vermilion-soft text-vermilion-dark">
                            <Icon name="file" size={17} />
                          </span>
                          <div>
                            <strong className="block text-xs font-semibold leading-[1.35]">
                              {bodyTypeLabel(item.body_type)}
                            </strong>
                            <code
                              className="mt-0.5 block text-[10px] leading-[1.5] text-muted"
                              title={item.msg_id}
                            >
                              {shortId(item.msg_id, 16)}
                            </code>
                          </div>
                        </div>
                      </td>
                      <td className={tableCell}>
                        <strong className="block max-w-[180px] truncate text-xs font-semibold leading-[1.35]">
                          {item.sender_name.trim() || "未命名设备"}
                        </strong>
                        <code
                          className="mt-0.5 block text-[10px] leading-[1.5] text-muted"
                          title={item.sender}
                        >
                          设备 {shortId(item.sender, 10)}
                        </code>
                      </td>
                      <td className={tableCell}>
                        <div className="flex min-w-[115px] flex-col gap-[5px] text-[10px] text-muted">
                          <span>{presentation.received} / {item.recipient_count} 已送达</span>
                          <progress
                            className="h-1 [--progress-fill:var(--color-moss)]"
                            max={counted ? item.recipient_count : 1}
                            value={counted ? presentation.received : 0}
                            aria-label={`收件送达进度 ${Math.round(progress)}%`}
                          />
                          {!counted && <small className="text-[9px] text-faint">无收件成员</small>}
                          {item.rejected > 0 && (
                            <small className="text-[9px] text-vermilion-dark">
                              {item.rejected} 个拒收
                            </small>
                          )}
                        </div>
                      </td>
                      <td className={tableCell}>
                        <StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge>
                      </td>
                      <td className={tableCell}>{formatDateTime(item.received_at_ms)}</td>
                      <td className={tableCell}>
                        {item.expires_at_ms ? formatDateTime(item.expires_at_ms) : "未设置"}
                      </td>
                      <td className={tableCell}>{formatBytes(item.body_len)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
