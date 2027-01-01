import { useEffect, useState } from "react";
import type { DesktopStatus, PageKey } from "@/lib/types";
import { desktop } from "@/lib/bridge";
import { Logo } from "@/components/logo";
import { Icon, type IconName } from "@/components/icon";
import { cn } from "@/lib/cn";

import "@/i18n";
import { useTranslation } from "react-i18next";

const SIDEBAR_COLLAPSED_KEY = "necto.sidebar.collapsed";

function loadSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface NavigationItem {
  key: PageKey;
  label: string;
  description: string;
  icon: IconName;
}

const workspaceItems: NavigationItem[] = [
	{ key: "overview", label: "common:overview", description: "components:sidebar.today-recent-captures", icon: "overview" },
	{ key: "content", label: "common:content", description: "components:sidebar.clipboard-history-and-file-transfers", icon: "history" },
	{ key: "folders", label: "common:folder-sync", description: "components:sidebar.incremental-sync-versions-and-trash", icon: "folder" },
	{ key: "devices", label: "common:devices-connections", description: "components:sidebar.pairing-remote-access-and-connection-preferences", icon: "devices" },
];

const settingsItem: NavigationItem = {
  key: "settings",
  label: "common:settings",
  description: "components:sidebar.monitoring-launch-and-saving-preferences",
  icon: "settings",
};

/**
 * Pill navigation row on a white rail. The descriptive subtitle stays
 * available to screen readers (and as a tooltip) without crowding the label.
 */
function SidebarItem({
  item,
  active,
  collapsed,
  onNavigate,
}: {
  item: NavigationItem;
  active: boolean;
  collapsed: boolean;
  onNavigate: (page: PageKey) => void;
}) {
  const { t } = useTranslation();
  const description = t(item.description);
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      title={collapsed ? `${t(item.label)} · ${description}` : description}
      onClick={() => onNavigate(item.key)}
      className={cn(
        "group flex h-10 w-full items-center rounded-full text-left transition-colors",
        collapsed ? "justify-center px-0" : "gap-3 px-3.5",
        active
          ? "bg-vermilion-soft text-vermilion-dark"
          : "text-ink-soft hover:bg-paper hover:text-ink",
      )}
    >
      <Icon
        name={item.icon}
        size={17}
        className={cn(
          "shrink-0 transition-colors",
          active ? "text-vermilion" : "text-faint group-hover:text-ink-soft",
        )}
      />
      {/* 14px + semibold-when-active: Microsoft YaHei only ships Regular/Bold, so
          font-medium (500) silently renders as Regular on Windows. The larger
          size and bold active row keep the rail legible on both platforms. */}
      {collapsed ? (
        <span className="sr-only">{t(item.label)}</span>
      ) : (
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-body font-medium",
            active && "font-semibold",
          )}
        >
          {t(item.label)}
        </span>
      )}
      {active && !collapsed && (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-vermilion" />
      )}
      <span className="sr-only">{description}</span>
    </button>
  );
}

interface SidebarProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  status: DesktopStatus | null;
}

/**
 * White rail: brand on top, four workspace destinations, settings pinned above
 * a small identity footer. Selected rows take a pastel accent pill.
 */
export function Sidebar({ page, onNavigate, status }: SidebarProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(loadSidebarCollapsed);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // Private WebViews may refuse localStorage; the state still applies for
      // the current session.
    }
  }, [collapsed]);

  return (
    <aside
      data-testid="sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "relative flex h-full shrink-0 flex-col overflow-hidden border-r border-line bg-paper-raised text-ink transition-[width] duration-200 ease-out",
        collapsed ? "w-[72px]" : "w-[236px]",
      )}
    >
      <div
        className="drag-region h-10 shrink-0"
        onDoubleClick={() => desktop.toggleMaximiseWindow()}
      />
      <div
        className={cn(
          "relative pt-2",
          collapsed
            ? "flex flex-col items-center gap-2 px-2 pb-4"
            : "flex items-center justify-between px-5 pb-7",
        )}
      >
        <Logo compact={collapsed} size={collapsed ? 32 : 36} />
        <button
          type="button"
          aria-label={t(collapsed ? "components:sidebar.expand-sidebar" : "components:sidebar.collapse-sidebar")}
          title={t(collapsed ? "components:sidebar.expand-sidebar" : "components:sidebar.collapse-sidebar")}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((current) => !current)}
          className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-paper text-muted transition hover:border-line-strong hover:bg-paper-raised hover:text-ink"
        >
          <Icon
            name="chevronRight"
            size={14}
            className={cn("transition-transform", !collapsed && "rotate-180")}
          />
        </button>
      </div>

      <nav aria-label={t("components:sidebar.main-navigation")} className="relative flex min-h-0 flex-1 flex-col">
        <div className={cn("min-h-0 flex-1 overflow-y-auto pb-4", collapsed ? "px-2" : "px-3.5")}>
          {!collapsed && (
            <p className="px-3.5 pb-2 text-caption font-semibold uppercase tracking-[0.18em] text-faint">
              {t("components:sidebar.workspace")}</p>
          )}
          <div className="flex flex-col gap-1">
            {workspaceItems.map((item) => (
              <SidebarItem
                key={item.key}
                item={item}
                active={page === item.key}
                collapsed={collapsed}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        </div>

        <div
          role="group"
          aria-label={t("components:sidebar.preferences")}
          className={cn(
            "shrink-0 border-t border-line pb-2 pt-3",
            collapsed ? "px-2" : "px-3.5",
          )}
        >
          <SidebarItem
            item={settingsItem}
            active={page === settingsItem.key}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        </div>
      </nav>

      {!collapsed && (
        <div className="relative shrink-0 border-t border-line px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1 truncate text-body font-semibold text-ink-soft">
              {status?.device_name || t("common:this-device-2")}
            </span>
            <span className="shrink-0 font-mono text-caption text-faint">
              v{status?.version ?? "…"}
            </span>
          </div>
          <p className="mt-1 text-caption text-faint">{t("common:this-device-2")}</p>
        </div>
      )}
    </aside>
  );
}
