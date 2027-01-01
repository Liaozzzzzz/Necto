import { desktop } from "@/lib/bridge";
import type { DesktopStatus } from "@/lib/types";
import { buttonSecondary } from "@/lib/ui";
import { cn } from "@/lib/cn";
import { Icon } from "@/components/icon";
import { WindowControls } from "@/components/window-chrome";
import { t } from "@/i18n";
import { useTranslation } from "react-i18next";

interface AppHeaderProps {
  status: DesktopStatus | null;
  pauseBusy: boolean;
  refreshing: boolean;
  onTogglePause: () => void;
  onRefresh: () => void;
  /** Opens the global command palette (⌘K / Ctrl+K). */
  onOpenCommands: () => void;
}

function watchBadge(status: DesktopStatus | null): { dot: string; label: string; live?: boolean } {
  if (!status) return { dot: "bg-faint", label: t("components:top-bar.loading") };
  if (status.paused) return { dot: "bg-gold", label: t("common:paused") };
  if (!status.clipboard_enabled) return { dot: "bg-faint", label: t("common:watching-is-off") };
  if (status.last_error) return { dot: "bg-danger", label: t("common:watching-error") };
  if (status.clipboard_watching) return { dot: "bg-moss", label: t("components:top-bar.watching"), live: true };
  return { dot: "bg-faint", label: t("common:preparing") };
}

/**
 * Global top bar (56px): local device + watch state on the left, the command
 * palette trigger in the middle, pause/refresh/window controls on the right.
 * The whole bar is the window drag region.
 */
export function AppHeader({ status, pauseBusy, refreshing, onTogglePause, onRefresh, onOpenCommands }: AppHeaderProps) {
  const { t } = useTranslation();
  const badge = watchBadge(status);
  const commandKey = /windows/i.test(status?.platform ?? "") ? "Ctrl K" : "⌘ K";
  return (
    <header
      className="drag-region flex h-[56px] shrink-0 select-none items-center justify-between gap-4 border-b border-line bg-paper-raised/80 px-7 backdrop-blur-sm"
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        desktop.toggleMaximiseWindow();
      }}
    >
      <div className="flex min-w-0 shrink-0 items-center gap-2.5 text-caption">
        <span className="grid size-7 shrink-0 place-items-center rounded-[10px] bg-paper-deep text-ink-soft">
          <Icon name="monitor" size={14} />
        </span>
        <span className="max-w-[190px] truncate font-semibold text-ink-soft">
          {status?.device_name || "Necto"}
        </span>
        <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-paper px-2.5 py-1 text-caption font-medium text-ink-soft">
          <span
            className={cn(
              "size-1.5 rounded-full",
              badge.dot,
              badge.live && "animate-pulse-dot",
            )}
          />
          {badge.label}
        </span>
      </div>

      <div className="no-drag flex min-w-0 flex-1 justify-center px-2">
        <button
          type="button"
          onClick={onOpenCommands}
          aria-label={t("components:top-bar.open-command-palette")}
          aria-keyshortcuts="Meta+K Control+K"
          title={t("components:top-bar.open-command-palette")}
          className="no-drag group flex h-9 w-full max-w-[340px] items-center gap-2.5 rounded-full border border-line bg-paper px-3.5 text-left text-caption text-muted transition hover:border-line-strong hover:bg-paper-raised hover:text-ink-soft"
        >
          <Icon name="search" size={14} className="shrink-0 text-faint" />
          <span className="min-w-0 flex-1 truncate">
            {t("components:top-bar.search-or-run-a-command")}
          </span>
          <kbd className="shrink-0 rounded-md border border-line bg-paper-raised px-1.5 py-0.5 font-mono text-caption leading-none text-faint">
            {commandKey}
          </kbd>
        </button>
      </div>

      <div className="no-drag flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          className={buttonSecondary}
          disabled={!status || pauseBusy}
          onClick={onTogglePause}
          title={status?.paused ? t("components:top-bar.resume-clipboard-watching") : t("components:top-bar.pause-clipboard-monitoring")}
        >
          <Icon name={status?.paused ? "play" : "pause"} size={12} />
          {status?.paused ? t("components:top-bar.resume-watching") : t("components:top-bar.pause-watching")}
        </button>
        <button
          type="button"
          aria-label={t("components:top-bar.refresh-status")}
          title={t("components:top-bar.refresh-status")}
          onClick={onRefresh}
          disabled={refreshing}
          className="grid size-9 place-items-center rounded-full border border-line bg-paper-raised text-muted transition hover:border-line-strong hover:bg-paper hover:text-ink disabled:opacity-50"
        >
          <Icon name="refresh" size={15} className={refreshing ? "animate-spin" : ""} />
        </button>
        <WindowControls platform={status?.platform} trayAvailable={status?.tray_available} />
      </div>
    </header>
  );
}
