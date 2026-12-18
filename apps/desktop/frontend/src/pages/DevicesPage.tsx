import { formatDateTime, platformLabel, shortDeviceId } from "../lib/format";
import { cn } from "../lib/cn";
import type { DesktopStatus } from "../lib/types";
import { eyebrow, panel } from "../lib/ui";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";

interface DevicesPageProps {
  status: DesktopStatus;
}

function upcomingRow(title: string, description: string) {
  return (
    <li className="flex items-start gap-3 border-b border-line/60 py-3.5 last:border-b-0">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-line-strong bg-paper text-faint">
        <Icon name="clock" size={11} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-medium text-ink-soft">{title}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{description}</p>
      </div>
      <span className="mt-0.5 shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[10px] text-muted">
        未接入
      </span>
    </li>
  );
}

export function DevicesPage({ status }: DevicesPageProps) {
  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="DEVICES · 设备"
        title={
          <>
            这一根绳上，<em className="not-italic text-vermilion">暂时只有你。</em>
          </>
        }
        description="这里会显示已配对和在线设备。设备协议、SAS 配对与传输引擎尚未接入，因此当前没有可显示的远端设备。"
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <section className={cn(panel, "relative overflow-hidden p-6")}>
          <div className="absolute -right-10 -top-12 size-48 rounded-full bg-pine-100/70 blur-2xl" />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <p className={eyebrow}>THIS DEVICE · 当前设备</p>
              <h2 className="mt-1.5 font-display text-[27px] font-semibold tracking-[-0.03em] text-ink">
                {status.device_name}
              </h2>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-moss-soft px-3 py-1 text-[10.5px] font-semibold text-moss">
              <span className="size-1.5 rounded-full bg-moss" />
              本机运行中
            </span>
          </div>

          <div className="relative mt-6 flex items-center gap-4 rounded-2xl border border-line/70 bg-paper/75 p-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-pine-900 text-paper shadow-card">
              <Icon name="monitor" size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-ink-soft">
                {platformLabel(status.platform)} · 桌面端
              </p>
              <p className="mt-1 break-all font-mono text-[10.5px] text-faint" title={status.device_id}>
                设备 ID {shortDeviceId(status.device_id)}
              </p>
            </div>
          </div>

          <dl className="relative mt-5 grid grid-cols-2 gap-x-5 gap-y-4 text-[12px]">
            <div>
              <dt className="text-[10.5px] text-faint">配对状态</dt>
              <dd className="mt-1 inline-flex items-center gap-1.5 font-medium text-ink-soft">
                <Icon name="shield" size={13} className="text-gold" />
                未配对
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">在线状态</dt>
              <dd className="mt-1 font-medium text-ink-soft">仅本机</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">本机历史</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.history_count} 条</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">最近捕获</dt>
              <dd className="mt-1 font-medium text-ink-soft">
                {status.last_capture_ms ? formatDateTime(status.last_capture_ms) : "尚未捕获"}
              </dd>
            </div>
          </dl>
        </section>

        <section className={cn(panel, "p-6")}>
          <p className={eyebrow}>LINK · 连接</p>
          <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">连接尚未建立</h2>
          <div className="mt-5 space-y-3">
            <div className="flex items-center justify-between rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <span className="text-muted">Hub 地址</span>
              <span className="max-w-[220px] truncate font-mono text-[11px] text-ink-soft" title={status.hub_url || undefined}>
                {status.hub_url || (status.hub_enabled ? "未配置" : "已禁用")}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <span className="text-muted">传输状态</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-faint">
                <span className="size-1.5 rounded-full bg-faint" />
                未接入
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <span className="text-muted">远端设备</span>
              <span className="font-medium text-ink-soft">0 台</span>
            </div>
          </div>
          <p className="mt-4 text-[11px] leading-relaxed text-faint">
            当前不会显示虚构设备或假在线状态。已有的剪贴板历史仍完整保存在本机。
          </p>
        </section>
      </div>

      <section className={cn(panel, "mt-5 overflow-hidden")}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>PEERS · 其他设备</p>
            <h2 className="mt-1 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
              还没有其他设备
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-[10.5px] text-muted">
            <Icon name="shield" size={12} />
            同步引擎尚未接入
          </span>
        </div>
        <div className="grid gap-6 px-6 py-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
            <span className="grid size-14 place-items-center rounded-2xl bg-paper-deep text-muted">
              <Icon name="devices" size={25} />
            </span>
            <p className="mt-4 font-display text-[20px] font-semibold tracking-[-0.02em] text-ink">
              等下一次版本，把线接上。
            </p>
            <p className="mt-1.5 max-w-[300px] text-[11.5px] leading-relaxed text-muted">
              配对、密钥轮换、设备发现和文件投递都会在这里出现。现在这里只保留一个诚实的位置。
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-ink-soft">还缺哪些拼图</p>
            <ul className="mt-2">
              {upcomingRow("设备身份与 SAS 配对", "生成设备密钥、二维码与 6 位校验码，建立互信。")}
              {upcomingRow("发现与加密传输", "mDNS、QUIC 连接池，以及到 NAS 的存储转发通道。")}
              {upcomingRow("同步引擎与文件投递", "ClipPut 的加密发送、确认与跨设备历史合并。")}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
