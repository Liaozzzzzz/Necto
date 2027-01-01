import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";

export type ContentDirection = "received" | "sent" | "local";

/** The single direction vocabulary shared by the list, tasks and dock. */
export function DirectionTag({
  direction,
  className,
  size = "sm",
}: {
  direction: ContentDirection;
  className?: string;
  /** "md" is used in front of task/content titles (same scale as the text). */
  size?: "sm" | "md";
}) {
  const { t } = useTranslation();
  const large = size === "md";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full font-semibold",
        large ? "gap-1.5 px-2.5 py-0.5 text-body" : "gap-1 px-2 py-0.5 text-caption",
        direction === "received"
          ? "bg-info-soft text-info"
          : direction === "sent"
            ? "bg-vermilion-soft text-vermilion-dark"
            : "bg-paper-deep text-muted",
        className,
      )}
    >
      {direction !== "local" && (
        <Icon name={direction === "received" ? "download" : "upload"} size={large ? 12 : 10} />
      )}
      {direction === "received"
        ? t("pages-content-page:direction-received")
        : direction === "sent"
          ? t("pages-content-page:direction-sent")
          : t("pages-content-page:direction-local")}
    </span>
  );
}
