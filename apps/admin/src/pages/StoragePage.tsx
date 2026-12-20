import type { ReactNode } from "react";
import type { DashboardData } from "../lib/types";
import { formatBytes, formatPercent, formatPercentLabel } from "../lib/format";
import { PageHeader, PanelHeading, StatusBadge } from "../components/Ui";
import { panel } from "../components/uiStyles";
import { Icon, type IconName } from "../components/Icon";

function CompositionCard({
  id,
  icon,
  tone,
  title,
  description,
  value,
  meta,
  foot,
}: {
  id: string;
  icon: IconName;
  tone: "vermilion" | "info" | "moss";
  title: string;
  description: string;
  value: string;
  meta: string;
  foot?: ReactNode;
}) {
  const toneClass = {
    vermilion: "bg-vermilion-soft text-vermilion-dark",
    info: "bg-info-soft text-info",
    moss: "bg-moss-soft text-moss",
  }[tone];
  return (
    <section className={panel} aria-labelledby={id}>
      <div className="flex items-start gap-3">
        <span className={`inline-grid size-[42px] flex-none place-items-center rounded-xl ${toneClass}`}>
          <Icon name={icon} size={21} />
        </span>
        <div>
          <h2 id={id} className="font-display text-xl font-semibold tracking-[-0.02em]">
            {title}
          </h2>
          <p className="mt-0.5 text-[11px] text-muted">{description}</p>
        </div>
      </div>
      <p className="mt-[22px] font-display text-[34px] font-semibold leading-[1.1] tracking-[-0.04em] tabular-nums max-[760px]:text-[30px]">
        {value}
      </p>
      <p className="mt-1 text-[11px] text-muted">{meta}</p>
      {foot && (
        <div className="mt-[19px] flex items-center gap-1.5 border-t border-line pt-[13px] text-[10px] text-muted">
          {foot}
        </div>
      )}
    </section>
  );
}

export function StoragePage({ data }: { data: DashboardData }) {
  const { storage } = data.status;
  const percent = formatPercent(storage.used_bytes, storage.quota_bytes);
  const remaining = Math.max(0, storage.quota_bytes - storage.used_bytes);
  const warning = storage.quota_bytes > 0 && percent >= 90;
  const otherBytes = Math.max(0, storage.used_bytes - storage.chunk_bytes - storage.envelope_bytes);

  return (
    <>
      <PageHeader
        eyebrow="STORAGE · 存储"
        title="存储用量与清理规则"
        description="存储由密文数据块与消息信封构成。配额用完时 NAS 会拒绝新的写入，但不会自动删除已有数据。"
        actions={
          <StatusBadge tone={warning ? "danger" : "success"}>
            {warning ? "接近配额上限" : "配额正常"}
          </StatusBadge>
        }
      />

      {warning && (
        <div
          className="mb-[18px] flex items-start gap-2.5 rounded-[13px] border border-[#e5c9b2] bg-[#faebdc] px-4 py-3.5 text-xs leading-[1.6] text-[#88512c]"
          role="alert"
        >
          <Icon name="alert" size={20} className="mt-0.5 shrink-0" />
          <p>
            <strong className="mr-1">存储使用率已达到 90%。</strong>
            请清理过期消息或扩容；NAS 不会自动删除你的数据。
          </p>
        </div>
      )}

      <section
        className="relative mb-[18px] grid grid-cols-1 items-center gap-6 overflow-hidden rounded-[20px] border border-line bg-paper-raised p-5 shadow-card sm:p-6 xl:p-7 min-[761px]:grid-cols-[minmax(0,1fr)_auto]"
        aria-labelledby="storage-hero-title"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 top-0 size-72 rounded-full bg-vermilion/5 blur-3xl"
        />
        <div>
          <p className="mb-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.15em] text-muted">
            加密占用
          </p>
          <h2 id="storage-hero-title" className="font-display text-[23px] font-semibold tracking-[-0.025em]">
            已用存储
          </h2>
          <p className="mt-0.5 font-display text-[clamp(40px,5vw,62px)] font-semibold leading-[1.08] tracking-[-0.05em] tabular-nums max-[560px]:text-[45px]">
            {formatBytes(storage.used_bytes)}
          </p>
          <p className="mt-2 flex flex-wrap gap-1.5 text-xs text-muted">
            总配额 {storage.quota_bytes > 0 ? formatBytes(storage.quota_bytes) : "未设置"}
            <span aria-hidden="true">·</span>
            剩余 {formatBytes(remaining)}
          </p>
        </div>
        <div className="relative grid size-[180px] place-items-center max-[760px]:hidden" aria-hidden="true">
          <svg viewBox="0 0 180 180" width="180" height="180" className="absolute inset-0">
            <circle cx="90" cy="90" r="70" fill="none" stroke="var(--color-paper-deep)" strokeWidth="14" />
            <circle
              cx="90"
              cy="90"
              r="70"
              fill="none"
              stroke={warning ? "var(--color-danger)" : "var(--color-vermilion)"}
              strokeWidth="14"
              strokeLinecap="round"
              strokeDasharray={`${(percent / 100) * 439.823} 439.823`}
              transform="rotate(-90 90 90)"
            />
          </svg>
          <span className="relative z-10 font-display text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-ink-soft">
            {formatPercentLabel(storage.used_bytes, storage.quota_bytes)}
          </span>
        </div>
        <div className="col-span-full">
          <progress
            className="h-2.5"
            max={storage.quota_bytes > 0 ? storage.quota_bytes : 1}
            value={storage.quota_bytes > 0 ? storage.used_bytes : 0}
            aria-label={`存储使用 ${formatPercentLabel(storage.used_bytes, storage.quota_bytes)}`}
          />
          <div className="mt-2 flex justify-between gap-2.5 text-[10px] tabular-nums text-muted">
            <span>0 B</span>
            <span>{storage.quota_bytes > 0 ? formatBytes(storage.quota_bytes) : "未设置配额"}</span>
          </div>
        </div>
      </section>

      <div className="mb-[18px] grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-[17px]">
        <CompositionCard
          id="chunks-title"
          icon="storage"
          tone="vermilion"
          title="密文数据块"
          description="按密文哈希寻址，只保存加密后的数据块。"
          value={formatBytes(storage.chunk_bytes)}
          meta={`${storage.chunk_count.toLocaleString("zh-CN")} 个块`}
          foot={
            <>
              <span className="inline-block size-2 rounded-[2px] bg-vermilion" /> 共占已用空间的
              {storage.used_bytes > 0 ? ` ${formatPercentLabel(storage.chunk_bytes, storage.used_bytes)}` : " —"}
            </>
          }
        />
        <CompositionCard
          id="envelopes-title"
          icon="queue"
          tone="info"
          title="消息信封"
          description="明文头用于路由，正文为端到端密文。"
          value={formatBytes(storage.envelope_bytes)}
          meta={`${storage.envelope_count.toLocaleString("zh-CN")} 封信封`}
          foot={
            <>
              <span className="inline-block size-2 rounded-[2px] bg-[#4c7286]" /> 共占已用空间的
              {storage.used_bytes > 0 ? ` ${formatPercentLabel(storage.envelope_bytes, storage.used_bytes)}` : " —"}
            </>
          }
        />
        {otherBytes > 0 && (
          <CompositionCard
            id="other-title"
            icon="file"
            tone="moss"
            title="其他占用"
            description="未归入块与信封的已统计空间。"
            value={formatBytes(otherBytes)}
            meta="由存储层统计"
          />
        )}
      </div>

      <section className={panel} aria-labelledby="storage-notes-title">
        <PanelHeading title="配额与清理规则" description="配额限制与自动清理的说明。" />
        <div className="grid grid-cols-1 gap-[18px] md:grid-cols-2 xl:grid-cols-3 md:gap-6">
          <div className="border-t border-line pt-0.5">
            <span className="mb-2 mt-[11px] block font-mono text-[10px] tracking-[0.1em] text-vermilion">01</span>
            <h3 className="text-[13px] font-semibold">数据块先被引用，再写入</h3>
            <p className="mt-[5px] text-[11px] leading-[1.8] text-muted">
              每个数据块都有引用记录。无人引用的数据块会先进入保留期，再由系统自动清理，避免误删正在传输的数据。
            </p>
          </div>
          <div className="border-t border-line pt-0.5">
            <span className="mb-2 mt-[11px] block font-mono text-[10px] tracking-[0.1em] text-vermilion">02</span>
            <h3 className="text-[13px] font-semibold">存储不足时，只提醒不删除</h3>
            <p className="mt-[5px] text-[11px] leading-[1.8] text-muted">
              剩余空间低于阈值时，NAS 只会提醒管理员。是否清理、清理什么，由你决定。
            </p>
          </div>
          <div className="border-t border-line pt-0.5">
            <span className="mb-2 mt-[11px] block font-mono text-[10px] tracking-[0.1em] text-vermilion">03</span>
            <h3 className="text-[13px] font-semibold">配额可配置</h3>
            <p className="mt-[5px] text-[11px] leading-[1.8] text-muted">
              在 necto.toml 的{" "}
              <code className="rounded bg-paper-deep px-1 py-0.5 text-ink-soft">[storage] quota_bytes</code>{" "}
              中设置。默认值为 20 GiB。
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
