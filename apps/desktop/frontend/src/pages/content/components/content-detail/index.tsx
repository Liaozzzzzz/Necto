import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/icon";
import { cn } from "@/lib/cn";
import type { DeliveryOutcome } from "@/lib/types";
import { panel } from "@/lib/ui";
import { Tooltip } from "@/components/tooltip";

export type ContentDirection = "received" | "sent" | "local";

interface ContentDetailFrameProps {
  testId: string;
  eyebrowText: string;
  title: string;
  icon: IconName;
  iconClassName: string;
  /** When the content is a color value, show the same swatch the list row uses. */
  swatchColor?: string;
  closeLabel: string;
  onClose: () => void;
  /** Pin / delete utility buttons, rendered before the close button. */
  utilities?: ReactNode;
  /** Marker chips under the title (pinned / sensitive); direction and status live in Basic info. */
  chips?: ReactNode;
  /** The page's primary actions, in a dedicated bar at the end of the panel. */
  actions?: ReactNode;
  /** Side-sheet mode: fill the sheet, no card frame, body scrolls in place. */
  embedded?: boolean;
  /** Override the heading id so a surrounding dialog can reference the title. */
  titleId?: string;
  children: ReactNode;
}

/**
 * Content-first detail shell: identity lives in the header; the body carries
 * the content hero, the delivery ledger and quiet metadata; primary actions
 * close the panel in their own bar.
 */
export function ContentDetailFrame({
  testId,
  eyebrowText,
  title,
  icon,
  iconClassName,
  swatchColor,
  closeLabel,
  onClose,
  utilities,
  chips,
  actions,
  embedded = false,
  titleId: explicitTitleId,
  children,
}: ContentDetailFrameProps) {
  const { t } = useTranslation();
  const generatedId = useId();
  const titleId = explicitTitleId ?? generatedId;
  return (
    <aside
      className={
        embedded
          ? "flex h-full min-h-0 w-full flex-col overflow-hidden bg-paper-raised"
          : cn(panel, "overflow-hidden")
      }
      data-testid={testId}
      aria-labelledby={titleId}
    >
      <header className="border-b border-line px-5 pb-4 pt-3.5">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-caption font-semibold uppercase tracking-[0.16em] text-faint">
            {eyebrowText}
          </p>
          <div className="flex shrink-0 items-center gap-0.5">
            {utilities}
            <button
              type="button"
              aria-label={closeLabel}
              title={closeLabel}
              onClick={onClose}
              className="grid size-8 place-items-center rounded-full text-muted transition hover:bg-paper-deep hover:text-ink"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
        <div className="mt-2 flex items-center gap-3">
          {swatchColor ? (
            <span className="grid size-11 shrink-0 place-items-center rounded-[14px] border border-line/70 bg-paper-raised p-1">
              <span
                className="block size-full rounded-[8px] border border-line"
                style={{ backgroundColor: swatchColor }}
              />
            </span>
          ) : (
            <span
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-[14px]",
                iconClassName,
              )}
            >
              <Icon name={icon} size={20} />
            </span>
          )}
          <h2
            id={titleId}
            className="line-clamp-2 min-w-0 flex-1 break-all font-display text-heading font-semibold leading-[1.35] tracking-[-0.02em] text-ink"
            title={title}
          >
            {title}
          </h2>
        </div>
        {chips ? (
          <div
            className="mt-3 flex flex-wrap items-center gap-1.5"
            data-testid="content-detail-summary"
            aria-label={t("content-detail:summary")}
          >
            {chips}
          </div>
        ) : null}
      </header>
      <div className={cn("px-5 py-4", embedded && "min-h-0 flex-1 overflow-y-auto")}>
        {children}
      </div>
      {actions ? (
        <footer className="border-t border-line px-5 py-4">
          <div
            className="flex flex-wrap items-center gap-2"
            data-testid="content-detail-actions"
            role="group"
            aria-label={t("content-detail:actions")}
          >
            {actions}
          </div>
        </footer>
      ) : null}
    </aside>
  );
}

interface ContentDetailBadgeProps {
  toneClassName: string;
  icon?: IconName;
  dot?: boolean;
  pulsing?: boolean;
  children: ReactNode;
}

export function ContentDetailBadge({
  toneClassName,
  icon,
  dot = false,
  pulsing = false,
  children,
}: ContentDetailBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-caption font-semibold",
        toneClassName,
      )}
    >
      {icon ? <Icon name={icon} size={10} /> : null}
      {dot ? (
        <span
          className={cn(
            "size-1.5 rounded-full bg-current",
            pulsing && "animate-pulse-dot",
          )}
        />
      ) : null}
      {children}
    </span>
  );
}

const DIRECTION_META: Record<
  ContentDirection,
  {labelKey: string; icon: IconName; tone: string}
> = {
  received: {
    labelKey: "pages-content-page:direction-received",
    icon: "download",
    tone: "bg-info-soft text-info",
  },
  sent: {
    labelKey: "pages-content-page:direction-sent",
    icon: "upload",
    tone: "bg-vermilion-soft text-vermilion-dark",
  },
  local: {
    labelKey: "pages-content-page:direction-local",
    icon: "monitor",
    tone: "bg-paper-deep text-muted",
  },
};

export function ContentDetailDirectionBadge({ direction }: { direction: ContentDirection }) {
  const { t } = useTranslation();
  const meta = DIRECTION_META[direction];
  return (
    <ContentDetailBadge toneClassName={meta.tone} icon={meta.icon}>
      {t(meta.labelKey)}
    </ContentDetailBadge>
  );
}

interface ContentDetailSectionProps {
  title?: string;
  trailing?: ReactNode;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  children: ReactNode;
}

export function ContentDetailSection({
  title,
  trailing,
  ariaLabel,
  testId,
  className,
  children,
}: ContentDetailSectionProps) {
  return (
    <section
      className={cn("mt-5 first:mt-0", className)}
      aria-label={ariaLabel ?? title}
      data-testid={testId}
    >
      {title || trailing ? (
        <div className="mb-2 flex items-center justify-between gap-2">
          {title ? (
            <p className="text-caption font-semibold uppercase tracking-[0.16em] text-faint">{title}</p>
          ) : <span />}
          {trailing}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function ContentDetailCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-[16px] border border-line/70 bg-paper",
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface ContentDetailMetaItem {
  label: string;
  value: ReactNode;
  title?: string;
  wide?: boolean;
}

/** Quiet secondary metadata: a flat definition grid, visually last. */
export function ContentDetailMeta({items}: {items: ContentDetailMetaItem[]}) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-[16px] border border-line/60 bg-paper px-4 py-3.5 text-body">
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className={cn(item.wide && "col-span-2")}>
          <dt className="text-caption font-medium text-faint">{item.label}</dt>
          <dd className="mt-0.5 break-all text-ink" title={item.title}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface ContentDetailNoticeProps {
  tone: "danger" | "gold" | "muted";
  icon?: IconName;
  className?: string;
  children: ReactNode;
}

const NOTICE_TONES = {
  danger: "border-danger/15 bg-danger-soft text-danger",
  gold: "border-gold/20 bg-gold-soft text-gold",
  muted: "border-line/70 bg-paper text-muted",
} as const;

export function ContentDetailNotice({
  tone,
  icon,
  className,
  children,
}: ContentDetailNoticeProps) {
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2 rounded-[16px] border px-3 py-2 text-body leading-relaxed",
        NOTICE_TONES[tone],
        className,
      )}
    >
      {icon ? <Icon name={icon} size={13} className="mt-0.5 shrink-0" /> : null}
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

/** Segment color for one recipient's outcome on the delivery track. */
export function deliverySegmentClassName(state: DeliveryOutcome | undefined): string {
  switch (state) {
    case "delivered":
      return "bg-moss";
    case "pending":
    case "sending":
    case "partial_delivered":
      return "bg-gold";
    case "failed":
    case "rejected":
    case "declined":
    case "cancelled":
    case "expired":
    case "partial_expired":
      return "bg-danger";
    default:
      return "bg-line-strong";
  }
}

export interface DeliveryTrackSegment {
  key: string;
  /** Accessible per-segment description, e.g. "客厅电脑 · 已送达". */
  label: string;
  state: DeliveryOutcome | undefined;
  active?: boolean;
}

/**
 * Part-to-whole delivery overview: one segment per recipient, colored by
 * outcome. The aggregate count next to it carries the exact numbers, so the
 * track never relies on color alone.
 */
export function DeliveryTrack({
  segments,
  summaryLabel,
}: {
  segments: DeliveryTrackSegment[];
  summaryLabel: string;
}) {
  if (segments.length === 0) return null;
  return (
    <div
      className="flex gap-[3px]"
      role="img"
      aria-label={summaryLabel}
      data-testid="delivery-track"
    >
      {segments.map((segment) => (
        <span
          key={segment.key}
          title={segment.label}
          className={cn(
            "h-1.5 min-w-0 flex-1 rounded-full",
            deliverySegmentClassName(segment.state),
            segment.active && "animate-pulse",
          )}
        />
      ))}
    </div>
  );
}

/**
 * One recipient table for both clipboard deliveries and file targets. A real
 * table shares its column tracks across every row, so the header labels line
 * up with the badges and values underneath them.
 */
export function ContentDetailPeerList({children}: {children: ReactNode}) {
  const { t } = useTranslation();
  return (
    <div className="mt-2.5 overflow-hidden rounded-[16px] border border-line/70 bg-paper">
      <table
        className="w-full table-auto border-collapse text-left text-body"
        aria-label={t("content-detail:delivery-status")}
      >
        <colgroup>
          <col className="w-[11rem]" />
          <col className="w-[8.5rem]" />
          <col className="w-[8.5rem]" />
          <col className="w-[3.75rem]" />
        </colgroup>
        <thead>
          <tr className="bg-paper-deep text-caption text-muted">
            <th scope="col" className="px-3.5 py-1.5 font-semibold">
              {t("content-detail:recipient")}
            </th>
            <th scope="col" className="px-1 py-1.5 font-semibold">
              {t("content-detail:status")}
            </th>
            <th scope="col" className="px-1 py-1.5 font-semibold">
              {t("content-detail:time")}
            </th>
            <th scope="col" className="px-1 py-1.5 font-semibold">
              {t("content-detail:action")}
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

interface ContentDetailPeerRowProps {
  name: ReactNode;
  nameTitle?: string;
  /** First letter of the recipient name, shown as a small avatar. */
  avatarText: string;
  /** Last change time for this recipient; "—" when it is unknown. */
  time?: ReactNode;
  status: ReactNode;
  action?: ReactNode;
  testId?: string;
}

export function ContentDetailPeerRow({
  name,
  nameTitle,
  avatarText,
  time,
  status,
  action,
  testId,
}: ContentDetailPeerRowProps) {
  return (
    <tr data-testid={testId} className="border-t border-line/60 align-middle">
      <th scope="row" className="px-3.5 py-2.5 font-normal">
        <span className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="grid size-6 shrink-0 place-items-center rounded-full bg-paper-deep text-caption font-semibold text-muted"
          >
            {avatarText}
          </span>
          <span className="min-w-0 truncate text-body font-medium text-ink-soft" title={nameTitle}>
            {name}
          </span>
        </span>
      </th>
      <td className="px-1 py-2.5 align-middle">{status}</td>
      <td className="whitespace-nowrap px-1 py-2.5 align-middle text-caption tabular-nums leading-snug text-faint">
        {time ?? "—"}
      </td>
      <td className="px-1 py-2.5 align-middle">
        {action ?? <span className="text-caption text-faint" aria-hidden="true">-</span>}
      </td>
    </tr>
  );
}

/** Small utility icon button used in the detail header (pin / delete). */
export function ContentDetailUtility({
  label,
  tooltip,
  icon,
  onClick,
  disabled,
  tone = "neutral",
  active = false,
}: {
  /** Accessible name; may include the affected file name. */
  label: string;
  /** Short hover text: only the action name. */
  tooltip?: string;
  icon: IconName;
  onClick: () => void;
  disabled?: boolean;
  tone?: "neutral" | "danger";
  active?: boolean;
}) {
  return (
    <Tooltip content={tooltip ?? label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "grid size-8 place-items-center rounded-full outline-none transition-[color,background-color,transform] duration-150 ease-out active:scale-90 focus-visible:ring-2 focus-visible:ring-vermilion/30 disabled:pointer-events-none disabled:opacity-40",
          tone === "danger"
            ? "text-faint hover:bg-danger-soft hover:text-danger"
            : active
              ? "text-gold hover:bg-paper-deep"
              : "text-muted hover:bg-paper-deep hover:text-ink",
        )}
      >
        <Icon name={icon} size={14} />
      </button>
    </Tooltip>
  );
}
