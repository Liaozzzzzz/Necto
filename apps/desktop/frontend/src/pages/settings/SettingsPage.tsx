import { useEffect, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { errorText } from "../../lib/bridge";
import { cn } from "../../lib/cn";
import { usePreferences } from "../../preferences";
import type { DesktopSettings, DesktopStatus, SettingsUpdate, SpoolReport } from "../../lib/types";
import { buttonPrimary, buttonSecondary } from "../../lib/ui";
import { Icon, type IconName } from "../../components/Icon";
import { PageHeader } from "../../components/PageHeader";
import { AppearanceSection } from "./AppearanceSection";
import { ClipboardSection } from "./ClipboardSection";
import { DataLocationSection } from "./DataLocationSection";
import { FilesSection } from "./FilesSection";
import { ProfileSection } from "./ProfileSection";
import { RetentionSection } from "./RetentionSection";
import { SyncPermissionsSection } from "./SyncPermissionsSection";
import { SystemSection } from "./SystemSection";
import { ConnectionPrefs } from "./ConnectionPrefs";
import { draftFrom, type SettingsDraft } from "./draft";

import "../../i18n";
import { useTranslation } from "react-i18next";

interface SettingsPageProps {
  settings: DesktopSettings;
  trayAvailable?: boolean;
  onSave: (input: SettingsUpdate) => Promise<DesktopSettings>;
  onChooseDirectory?: () => Promise<string>;
  status?: DesktopStatus;
  onRefreshStatus?: () => void | Promise<void>;
  onPauseReconnect?: (minutes: number) => Promise<DesktopStatus>;
  onResumeReconnect?: () => Promise<DesktopStatus>;
  onCleanupStorage?: () => Promise<SpoolReport>;
}

type SettingsTab = "general" | "appearance" | "clipboard" | "files" | "sync" | "connection";

const SETTINGS_TABS: ReadonlyArray<{ key: SettingsTab; label: string; icon: IconName }> = [
  { key: "general", label: "pages-settings-page:tabs.general", icon: "monitor" },
  { key: "appearance", label: "pages-settings-page:tabs.appearance", icon: "palette" },
  { key: "clipboard", label: "pages-settings-page:tabs.clipboard", icon: "copy" },
  { key: "files", label: "pages-settings-page:tabs.files", icon: "folder" },
  { key: "sync", label: "pages-settings-page:tabs.sync", icon: "shield" },
  { key: "connection", label: "pages-settings-page:tabs.connection", icon: "globe" },
];

/**
 * Settings is split into six vertical tabs beside the page title. Device-local
 * appearance and the LAN / reconnect controls live here too, so the devices
 * page only manages devices and pairing.
 */
export function SettingsPage({
  settings,
  trayAvailable = true,
  onSave,
  onChooseDirectory,
  status,
  onRefreshStatus,
  onPauseReconnect,
  onResumeReconnect,
  onCleanupStorage,
}: SettingsPageProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<SettingsTab>("general");
  // Re-render the page when the language or theme changes, even when the page
  // is rendered directly (tests) rather than through the App shell.
  usePreferences();
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFrom(settings));
  const [saving, setSaving] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    setDraft(draftFrom(settings));
    setFormError("");
  }, [settings]);

  const dirty =
    draft.device_name !== settings.device_name ||
    draft.clipboard_enabled !== settings.clipboard_enabled ||
    draft.poll_interval_ms !== settings.poll_interval_ms ||
    draft.autostart_enabled !== settings.autostart_enabled ||
    draft.download_dir !== settings.download_dir ||
    draft.auto_apply_max_age_minutes !== settings.auto_apply_max_age_minutes ||
    draft.max_concurrent_incoming !== settings.max_concurrent_incoming ||
    draft.max_concurrent_outgoing !== settings.max_concurrent_outgoing ||
    draft.max_file_bytes_mib !== Math.round((settings.max_file_bytes ?? 128 * 1024 * 1024) / (1024 * 1024)) ||
    draft.upload_policy !== (settings.upload_policy ?? "eager") ||
    draft.auto_accept !== (settings.auto_accept ?? true) ||
    draft.catch_up_enabled !== (settings.catch_up_enabled ?? true) ||
    draft.file_retry_count !== (settings.file_retry_count ?? 5) ||
    draft.spool_max_mib !== Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024)) ||
    draft.spool_ttl_hours !== (settings.spool_ttl_hours ?? 24);

  function reset() {
    setDraft(draftFrom(settings));
    setFormError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setFormError("");
    try {
      await onSave({
        device_name: draft.device_name,
        clipboard_enabled: draft.clipboard_enabled,
        poll_interval_ms: draft.poll_interval_ms,
        autostart_enabled: draft.autostart_enabled,
        download_dir: draft.download_dir,
        auto_apply_max_age_minutes: draft.auto_apply_max_age_minutes,
        max_concurrent_incoming: draft.max_concurrent_incoming,
        ...(draft.max_concurrent_outgoing !== settings.max_concurrent_outgoing
          ? { max_concurrent_outgoing: draft.max_concurrent_outgoing }
          : {}),
        ...(draft.max_file_bytes_mib !== Math.round((settings.max_file_bytes ?? 128 * 1024 * 1024) / (1024 * 1024))
          ? { max_file_bytes: draft.max_file_bytes_mib * 1024 * 1024 }
          : {}),
        ...(draft.upload_policy !== (settings.upload_policy ?? "eager")
          ? { upload_policy: draft.upload_policy }
          : {}),
        ...(draft.auto_accept !== (settings.auto_accept ?? true)
          ? { auto_accept: draft.auto_accept }
          : {}),
        catch_up_enabled: draft.catch_up_enabled,
        ...(draft.file_retry_count !== (settings.file_retry_count ?? 5)
          ? { file_retry_count: draft.file_retry_count }
          : {}),
        ...(draft.spool_max_mib !== Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024))
          ? { spool_max_bytes: draft.spool_max_mib * 1024 * 1024 }
          : {}),
        ...(draft.spool_ttl_hours !== (settings.spool_ttl_hours ?? 24)
          ? { spool_ttl_hours: draft.spool_ttl_hours }
          : {}),
      });
    } catch (caught) {
      setFormError(errorText(caught));
    } finally {
      setSaving(false);
    }
  }

  async function chooseDirectory() {
    if (!onChooseDirectory || choosingDirectory) return;
    setChoosingDirectory(true);
    setFormError("");
    try {
      const selected = await onChooseDirectory();
      if (selected) {
        setDraft((current) => ({ ...current, download_dir: selected }));
      }
    } catch (caught) {
      setFormError(errorText(caught));
    } finally {
      setChoosingDirectory(false);
    }
  }

  const draftDirty: Partial<Record<SettingsTab, boolean>> = {
    general:
      draft.device_name !== settings.device_name ||
      draft.autostart_enabled !== settings.autostart_enabled,
    clipboard:
      draft.clipboard_enabled !== settings.clipboard_enabled ||
      draft.poll_interval_ms !== settings.poll_interval_ms ||
      draft.auto_apply_max_age_minutes !== settings.auto_apply_max_age_minutes ||
      draft.catch_up_enabled !== (settings.catch_up_enabled ?? true),
    files:
      draft.download_dir !== settings.download_dir ||
      draft.max_concurrent_incoming !== settings.max_concurrent_incoming ||
      draft.max_concurrent_outgoing !== settings.max_concurrent_outgoing ||
      draft.max_file_bytes_mib !== Math.round((settings.max_file_bytes ?? 128 * 1024 * 1024) / (1024 * 1024)) ||
      draft.upload_policy !== (settings.upload_policy ?? "eager") ||
      draft.auto_accept !== (settings.auto_accept ?? true) ||
      draft.file_retry_count !== (settings.file_retry_count ?? 5) ||
      draft.spool_max_mib !== Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024)) ||
      draft.spool_ttl_hours !== (settings.spool_ttl_hours ?? 24),
  };

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const order = SETTINGS_TABS.map((item) => item.key);
    const index = order.indexOf(tab);
    let next: SettingsTab | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      next = order[(index + 1) % order.length];
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      next = order[(index - 1 + order.length) % order.length];
    } else if (event.key === "Home") {
      next = order[0];
    } else if (event.key === "End") {
      next = order[order.length - 1];
    }
    if (!next) return;
    event.preventDefault();
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`settings-tab-${next}`)?.focus());
  }

  return (
    <div className="animate-fade-up">
      <PageHeader
        title={t("common:settings")}
        description={t("pages-settings-page:monitoring-launch-and-background-file-receiving-and-local-data-p")}
        actions={
          dirty ? (
            <>
              <button type="button" className={buttonSecondary} disabled={saving} onClick={reset}>
                {t("pages-settings-page:reset")}</button>
              <button
                type="submit"
                form="settings-form"
                className={buttonPrimary}
                disabled={saving}
              >
                <Icon name={saving ? "spinner" : "check"} size={15} className={saving ? "animate-spin" : ""} />
                {saving ? t("pages-settings-page:saving") : t("pages-settings-page:save-changes")}
              </button>
            </>
          ) : undefined
        }
      />

      <div className="grid items-start gap-5 lg:grid-cols-[212px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-2">
          <div
            role="tablist"
            aria-label={t("pages-settings-page:tabs.nav-label")}
            aria-orientation="vertical"
            className="flex gap-1 overflow-x-auto rounded-[20px] border border-line bg-paper-raised p-2 shadow-card lg:flex-col lg:overflow-visible"
          >
            {SETTINGS_TABS.map((item) => {
              const active = tab === item.key;
              const showDirty = Boolean(draftDirty[item.key]);
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  id={`settings-tab-${item.key}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${item.key}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setTab(item.key)}
                  onKeyDown={onTabKeyDown}
                  className={cn(
                    "flex h-10 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-left text-[12.5px] font-medium transition-colors lg:w-full",
                    active
                      ? "bg-vermilion-soft text-vermilion-dark"
                      : "text-ink-soft hover:bg-paper hover:text-ink",
                  )}
                >
                  <Icon name={item.icon} size={15} className={active ? "text-vermilion" : "text-faint"} />
                  <span className="flex-1 truncate">{t(item.label)}</span>
                  {showDirty ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-vermilion"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          {dirty && (
            <p className="mt-3 hidden rounded-[14px] border border-vermilion/15 bg-vermilion-soft/70 px-3 py-2.5 text-[11px] leading-relaxed text-vermilion-dark lg:block">
              {t("pages-settings-page:you-have-unsaved-changes-saving-applies-them-immediately-device")}
            </p>
          )}
        </aside>

        <div
          role="tabpanel"
          id={`settings-panel-${tab}`}
          aria-labelledby={`settings-tab-${tab}`}
          className="min-w-0"
        >
          {formError && (
            <div className="mb-4 flex items-start gap-2.5 rounded-[14px] border border-danger/15 bg-danger-soft px-4 py-3 text-[12.5px] text-danger" role="alert">
              <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {tab === "appearance" ? (
            <AppearanceSection />
          ) : tab === "connection" ? (
            status ? (
              <ConnectionPrefs
                status={status}
                onPauseReconnect={onPauseReconnect}
                onResumeReconnect={onResumeReconnect}
              />
            ) : (
              <p className="rounded-[20px] border border-line bg-paper-raised p-6 text-[12.5px] text-muted">
                {t("pages-settings-page:tabs.needs-status")}
              </p>
            )
          ) : (
            <form id="settings-form" onSubmit={(event) => void save(event)}>
              {tab === "general" && (
                <div className="space-y-5">
                  <ProfileSection draft={draft} setDraft={setDraft} />
                  <SystemSection draft={draft} setDraft={setDraft} settings={settings} trayAvailable={trayAvailable} />
                </div>
              )}
              {tab === "clipboard" && (
                <div className="space-y-5">
                  <ClipboardSection draft={draft} setDraft={setDraft} settings={settings} />
                </div>
              )}
              {tab === "files" && (
                <div className="space-y-5">
                  <FilesSection
                    draft={draft}
                    setDraft={setDraft}
                    settings={settings}
                    canChooseDirectory={Boolean(onChooseDirectory)}
                    choosingDirectory={choosingDirectory}
                    saving={saving}
                    onChooseDirectory={() => void chooseDirectory()}
                    onCleanupStorage={onCleanupStorage}
                  />
                  <DataLocationSection settings={settings} />
                  <RetentionSection settings={settings} />
                </div>
              )}
              {tab === "sync" && status && (
                <SyncPermissionsSection status={status} onRefreshStatus={onRefreshStatus} />
              )}

              <div
                className="mt-5 flex items-center justify-end gap-2 rounded-[20px] border border-line-strong/70 bg-paper-raised px-4 py-3"
                data-testid="settings-save-bar"
              >
                <span className="mr-auto text-[11.5px] text-faint">
                  {dirty ? t("pages-settings-page:unsaved-changes") : t("pages-settings-page:all-settings-saved")}
                </span>
                <button type="button" className={buttonSecondary} disabled={!dirty || saving} onClick={reset}>
                  {t("pages-settings-page:reset")}</button>
                <button type="submit" className={buttonPrimary} disabled={!dirty || saving}>
                  <Icon name={saving ? "spinner" : "check"} size={15} className={saving ? "animate-spin" : ""} />
                  {saving ? t("pages-settings-page:saving") : t("pages-settings-page:save-changes")}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
