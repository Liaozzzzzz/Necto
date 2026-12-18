import type { DashboardData, PageKey } from "../lib/types";
import { formatBytes, formatPercentLabel, formatUptime } from "../lib/format";
import { cn } from "../lib/cn";
import { Icon, type IconName } from "../components/Icon";
import { AuditTable, PageHeader, PanelHeading, StatusBadge } from "../components/Ui";
import {
  buttonLight,
  eyebrowLight,
  panel,
  textLink,
} from "../components/uiStyles";

interface OverviewPageProps {
  data: DashboardData;
  onNavigate: (page: PageKey) => void;
}

const metricTones = {
  pine: { marker: "bg-[#41715f]", text: "text-[#41715f]" },
  vermilion: { marker: "bg-vermilion", text: "text-vermilion" },
  gold: { marker: "bg-gold", text: "text-gold" },
  moss: { marker: "bg-[#738b60]", text: "text-[#738b60]" },
} as const;

function MetricCard({
  icon,
  label,
  value,
  unit,
  hint,
  tone,
}: {
  icon: IconName;
  label: string;
  value: string;
  unit?: string;
  hint: string;
  tone: keyof typeof metricTones;
}) {
  const colors = metricTones[tone];
  return (
    <article className="relative min-h-[160px] overflow-hidden rounded-[18px] border border-line bg-paper-raised px-5 pb-[18px] pt-[19px] shadow-[0_8px_26px_rgb(23_37_31/0.04)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_16px_36px_rgb(23_37_31/0.07)] max-[560px]:min-h-[142px] max-[560px]:p-4 max-[390px]:min-h-0">
      <span className={cn("absolute left-5 top-0 h-[3px] w-8 rounded-b", colors.marker)} aria-hidden="true" />
      <span
        className={cn("absolute -right-[50px] -top-[50px] size-[132px] rounded-full border border-current opacity-[.08]", colors.text)}
        aria-hidden="true"
      />
      <div className="relative flex items-center justify-between gap-3">
        <span className="text-[11px] font-medium tracking-[0.02em] text-muted">{label}</span>
        <span className={cn("inline-grid size-8 place-items-center rounded-[10px] bg-paper", colors.text)}>
          <Icon name={icon} size={20} />
        </span>
      </div>
      <p className="relative mt-[13px] font-display text-[clamp(29px,2.8vw,39px)] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums text-ink max-[560px]:text-[27px]">
        {value}
        {unit && (
          <span className="ml-1.5 font-sans text-[11px] font-medium tracking-normal text-muted max-[560px]:mt-0.5 max-[560px]:block max-[390px]:ml-[5px] max-[390px]:inline">
            {unit}
          </span>
        )}
      </p>
      <p className="relative mt-[11px] text-[10px] leading-[1.55] text-muted max-[560px]:text-[9px]">{hint}</p>
    </article>
  );
}

export function OverviewPage({ data, onNavigate }: OverviewPageProps) {
  const { status, audit } = data;
  const { queue, storage, devices } = status;
  const recentAudit = audit.slice(0, 5);

  return (
    <>
      <PageHeader
        eyebrow="OVERVIEW · 总览"
        title={<>结绳的脉搏，<em>一目了然。</em></>}
        description="NAS 常驻在线，负责队列、存储与投递。这里只展示元数据——正文始终以密文停留。"
        actions={
          <div className="flex flex-col items-end gap-1.5 text-[11px] text-muted max-[760px]:flex-row max-[760px]:items-center">
            <StatusBadge tone="success">服务运行中</StatusBadge>
            <span>已运行 {formatUptime(status.uptime_ms)}</span>
          </div>
        }
      />

      <section
        className="mb-5 grid grid-cols-2 gap-[15px] min-[1180px]:grid-cols-4 max-[560px]:gap-2.5 max-[390px]:grid-cols-1"
        aria-label="关键指标"
      >
        <MetricCard
          icon="queue"
          label="等待投递"
          value={queue.pending.toLocaleString("zh-CN")}
          unit="条"
          hint={queue.pending > 0 ? "设备上线后会按序领取" : "队列清空，所有等待都已落定"}
          tone="vermilion"
        />
        <MetricCard
          icon="devices"
          label="在线设备"
          value={devices.online.toLocaleString("zh-CN")}
          unit={`/ ${devices.active} 活跃`}
          hint={devices.total > 0 ? `共 ${devices.total} 个成员，含 ${devices.web} 个 Web 成员` : "还没有设备加入这个 knot"}
          tone="pine"
        />
        <MetricCard
          icon="storage"
          label="已用存储"
          value={formatBytes(storage.used_bytes)}
          hint={`总配额 ${formatBytes(storage.quota_bytes)} · ${formatPercentLabel(storage.used_bytes, storage.quota_bytes)}`}
          tone="gold"
        />
        <MetricCard
          icon="audit"
          label="近 24 小时活动"
          value={status.audit.last_24h.toLocaleString("zh-CN")}
          unit="条"
          hint="仅保留动作与对象，不记录正文或令牌"
          tone="moss"
        />
      </section>

      <div className="mb-5 grid grid-cols-1 gap-5 min-[1180px]:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)]">
        <section className={panel} aria-labelledby="storage-overview-title">
          <PanelHeading
            title="存储配额"
            description="密文块与信封共用这一份额度。"
            action={
              <button type="button" className={textLink} onClick={() => onNavigate("storage")}>
                存储详情 <Icon name="arrowRight" size={15} />
              </button>
            }
          />
          <div className="mb-[15px] flex items-baseline gap-2">
            <strong className="font-display text-[34px] font-semibold leading-[1.1] tracking-[-0.035em]">
              {formatBytes(storage.used_bytes)}
            </strong>
            <span className="text-[11px] text-muted">of {formatBytes(storage.quota_bytes)}</span>
          </div>
          <progress
            className="h-[7px]"
            max={storage.quota_bytes > 0 ? storage.quota_bytes : 1}
            value={storage.quota_bytes > 0 ? storage.used_bytes : 0}
            aria-label={`存储配额使用 ${formatPercentLabel(storage.used_bytes, storage.quota_bytes)}`}
          />
          <div className="mt-2 flex justify-between gap-2.5 text-[10px] tabular-nums text-muted">
            <span>{formatPercentLabel(storage.used_bytes, storage.quota_bytes)} 已用</span>
            <span>剩余 {formatBytes(Math.max(0, storage.quota_bytes - storage.used_bytes))}</span>
          </div>
          <dl className="mt-6 flex flex-col gap-2.5 border-t border-line pt-[19px]">
            <div className="flex items-center justify-between gap-3 text-xs">
              <dt className="flex items-center gap-2 text-muted">
                <span className="inline-block size-2 rounded-[2px] bg-vermilion" />
                密文块
              </dt>
              <dd className="font-semibold tabular-nums text-ink-soft">
                {formatBytes(storage.chunk_bytes)}{" "}
                <small className="ml-1 font-normal text-faint">{storage.chunk_count} 块</small>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 text-xs">
              <dt className="flex items-center gap-2 text-muted">
                <span className="inline-block size-2 rounded-[2px] bg-[#4c7286]" />
                信封
              </dt>
              <dd className="font-semibold tabular-nums text-ink-soft">
                {formatBytes(storage.envelope_bytes)}{" "}
                <small className="ml-1 font-normal text-faint">{storage.envelope_count} 封</small>
              </dd>
            </div>
          </dl>
        </section>

        <section className={panel} aria-labelledby="recent-activity-title">
          <div className="mb-4">
            <PanelHeading
              title="最近活动"
              description="谁在什么时候做了什么。"
              action={
                <button type="button" className={textLink} onClick={() => onNavigate("audit")}>
                  全部审计 <Icon name="arrowRight" size={15} />
                </button>
              }
            />
          </div>
          <AuditTable entries={recentAudit} compact caption="最近五条审计记录" />
        </section>
      </div>

      <section
        className="relative flex flex-wrap items-center gap-[22px] overflow-hidden rounded-[20px] bg-linear-to-br from-pine-900 via-[#1b4236] to-[#15372d] px-7 py-[25px] text-paper shadow-[0_18px_42px_rgb(13_32_26/0.15)] max-[960px]:items-start max-[760px]:p-[22px] max-[560px]:flex-col max-[560px]:gap-4"
        aria-labelledby="boundary-title"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 top-1/2 size-64 -translate-y-1/2 rounded-full bg-vermilion/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 right-[22%] size-[210px] rounded-full border border-paper/10"
        />
        <span className="relative inline-grid size-[50px] flex-none place-items-center rounded-[15px] border border-paper/10 bg-paper/5 text-[#ebb08c] max-[760px]:size-[42px]">
          <Icon name="shield" size={24} />
        </span>
        <div className="relative z-10 flex-1">
          <p className={cn(eyebrowLight, "mb-1 text-[8px]")}>TWO KEYS, TWO BOUNDARIES</p>
          <h2 id="boundary-title" className="font-display text-[22px] font-semibold tracking-[-0.02em] max-[560px]:text-xl">
            账号登录只够查看，不够发送。
          </h2>
          <p className="mt-1.5 max-w-[680px] text-xs leading-[1.65] text-paper/65 [&_code]:mx-0.5 [&_code]:rounded [&_code]:bg-paper/10 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[#efc59d]">
            管理台登录只能解锁只读面板。要把内容送进 knot，浏览器还必须成为
            <code>platform = web</code> 的成员，并持有由可信设备封装的 <code>knot_key</code>。
          </p>
        </div>
        <button
          type="button"
          className={cn(buttonLight, "relative z-10 flex-none max-[960px]:ml-[72px] max-[760px]:ml-0")}
          onClick={() => onNavigate("send")}
        >
          查看发送边界 <Icon name="arrowRight" size={17} />
        </button>
      </section>
    </>
  );
}
