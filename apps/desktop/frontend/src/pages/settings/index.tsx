import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { errorText } from '@/lib/bridge';
import { cn } from '@/lib/cn';
import { usePreferences } from '@/preferences';
import type { DesktopSettings, DesktopStatus, SettingsUpdate, SpoolReport } from '@/lib/types';
import { Button } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { PageHeader } from '@/components/page-header';
import { AppearanceSection } from '@/pages/settings/components/appearance-section';
import { ClipboardSection } from '@/pages/settings/components/clipboard-section';
import { DataLocationSection } from '@/pages/settings/components/data-location-section';
import { FilesSection } from '@/pages/settings/components/files-section';
import { ProfileSection } from '@/pages/settings/components/profile-section';
import { RetentionSection } from '@/pages/settings/components/retention-section';
import { StorageSection } from '@/pages/settings/components/storage-section';
import { SyncPermissionsSection } from '@/pages/settings/components/sync-permissions-section';
import { ConnectionPrefs } from '@/pages/settings/components/connection-prefs';
import { draftFrom, type SettingsDraft } from '@/pages/settings/draft';

import '@/i18n';
import { useTranslation } from 'react-i18next';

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

type SettingsTab = 'general' | 'appearance' | 'data' | 'storage' | 'permissions' | 'network';

const SETTINGS_TABS: ReadonlyArray<{ key: SettingsTab; label: string; icon: IconName }> = [
  { key: 'general', label: 'pages-settings-page:tabs.general', icon: 'monitor' },
  { key: 'appearance', label: 'pages-settings-page:tabs.appearance', icon: 'palette' },
  { key: 'data', label: 'pages-settings-page:tabs.data', icon: 'folder' },
  { key: 'storage', label: 'pages-settings-page:tabs.storage', icon: 'database' },
  { key: 'permissions', label: 'pages-settings-page:tabs.permissions', icon: 'shield' },
  { key: 'network', label: 'pages-settings-page:tabs.network', icon: 'globe' },
];

/**
 * Settings is split into five vertical tabs beside the page title. Device-local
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
  const [tab, setTab] = useState<SettingsTab>('general');
  // Re-render the page when the language or theme changes, even when the page
  // is rendered directly (tests) rather than through the App shell.
  usePreferences();
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFrom(settings));
  const [saving, setSaving] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    setDraft(draftFrom(settings));
    setFormError('');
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
    draft.upload_policy !== (settings.upload_policy ?? 'eager') ||
    draft.auto_accept !== (settings.auto_accept ?? true) ||
    draft.catch_up_enabled !== (settings.catch_up_enabled ?? true) ||
    draft.file_retry_count !== (settings.file_retry_count ?? 5) ||
    draft.spool_max_mib !== Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024)) ||
    draft.spool_ttl_hours !== (settings.spool_ttl_hours ?? 24) ||
    draft.retain_days !== settings.retain_days ||
    draft.retain_items !== settings.retain_items;

  function reset() {
    setDraft(draftFrom(settings));
    setFormError('');
  }

  async function save() {
    if (saving || !dirty) return;
    setSaving(true);
    setFormError('');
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
        ...(draft.upload_policy !== (settings.upload_policy ?? 'eager') ? { upload_policy: draft.upload_policy } : {}),
        ...(draft.auto_accept !== (settings.auto_accept ?? true) ? { auto_accept: draft.auto_accept } : {}),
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
        ...(draft.retain_days !== settings.retain_days ? { retain_days: draft.retain_days } : {}),
        ...(draft.retain_items !== settings.retain_items ? { retain_items: draft.retain_items } : {}),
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
    setFormError('');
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
    general: draft.device_name !== settings.device_name || draft.autostart_enabled !== settings.autostart_enabled,
    data:
      draft.clipboard_enabled !== settings.clipboard_enabled ||
      draft.poll_interval_ms !== settings.poll_interval_ms ||
      draft.auto_apply_max_age_minutes !== settings.auto_apply_max_age_minutes ||
      draft.catch_up_enabled !== (settings.catch_up_enabled ?? true) ||
      draft.download_dir !== settings.download_dir ||
      draft.max_concurrent_incoming !== settings.max_concurrent_incoming ||
      draft.max_concurrent_outgoing !== settings.max_concurrent_outgoing ||
      draft.max_file_bytes_mib !== Math.round((settings.max_file_bytes ?? 128 * 1024 * 1024) / (1024 * 1024)) ||
      draft.upload_policy !== (settings.upload_policy ?? 'eager') ||
      draft.auto_accept !== (settings.auto_accept ?? true) ||
      draft.file_retry_count !== (settings.file_retry_count ?? 5) ||
      draft.retain_days !== settings.retain_days ||
      draft.retain_items !== settings.retain_items,
    storage:
      draft.spool_max_mib !== Math.round((settings.spool_max_bytes ?? 1024 * 1024 * 1024) / (1024 * 1024)) ||
      draft.spool_ttl_hours !== (settings.spool_ttl_hours ?? 24),
  };

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const order = SETTINGS_TABS.map((item) => item.key);
    const index = order.indexOf(tab);
    let next: SettingsTab | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      next = order[(index + 1) % order.length];
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      next = order[(index - 1 + order.length) % order.length];
    } else if (event.key === 'Home') {
      next = order[0];
    } else if (event.key === 'End') {
      next = order[order.length - 1];
    }
    if (!next) return;
    event.preventDefault();
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`settings-tab-${next}`)?.focus());
  }

  return (
    <div className="animate-fade-up">
      <PageHeader eyebrow={t('pages-settings-page:eyebrow')} title={t('common:settings')} />

      <div className="grid items-start gap-5 lg:grid-cols-[212px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-2">
          <div
            role="tablist"
            aria-label={t('pages-settings-page:tabs.nav-label')}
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
                    'flex h-10 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-left text-body font-medium transition-colors lg:w-full',
                    active ? 'bg-vermilion-soft text-vermilion-dark' : 'text-ink-soft hover:bg-paper hover:text-ink',
                  )}
                >
                  <Icon name={item.icon} size={15} className={active ? 'text-vermilion' : 'text-faint'} />
                  <span className="flex-1 truncate">{t(item.label)}</span>
                  {showDirty ? (
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-vermilion" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </aside>

        <div role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`} className="min-w-0">
          {formError && (
            <div
              className="mb-4 flex items-start gap-2.5 rounded-[14px] border border-danger/15 bg-danger-soft px-4 py-3 text-body text-danger"
              role="alert"
            >
              <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {tab === 'appearance' ? (
            <AppearanceSection />
          ) : tab === 'permissions' ? (
            status ? (
              <SyncPermissionsSection status={status} onRefreshStatus={onRefreshStatus} />
            ) : (
              <p className="rounded-[20px] border border-line bg-paper-raised p-6 text-body text-muted">
                {t('pages-settings-page:tabs.needs-status')}
              </p>
            )
          ) : tab === 'network' ? (
            status ? (
              <ConnectionPrefs
                status={status}
                onPauseReconnect={onPauseReconnect}
                onResumeReconnect={onResumeReconnect}
              />
            ) : (
              <p className="rounded-[20px] border border-line bg-paper-raised p-6 text-body text-muted">
                {t('pages-settings-page:tabs.needs-status')}
              </p>
            )
          ) : (
            <form
              id="settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              {tab === 'general' && (
                <ProfileSection
                  draft={draft}
                  setDraft={setDraft}
                  settings={settings}
                  status={status}
                  trayAvailable={trayAvailable}
                />
              )}
              {tab === 'data' && (
                <div className="space-y-5">
                  <ClipboardSection draft={draft} setDraft={setDraft} settings={settings} />
                  <FilesSection
                    draft={draft}
                    setDraft={setDraft}
                    settings={settings}
                    canChooseDirectory={Boolean(onChooseDirectory)}
                    choosingDirectory={choosingDirectory}
                    saving={saving}
                    onChooseDirectory={() => void chooseDirectory()}
                  />
                  <DataLocationSection settings={settings} />
                  <RetentionSection draft={draft} setDraft={setDraft} />
                </div>
              )}
              {tab === 'storage' && (
                <StorageSection
                  draft={draft}
                  setDraft={setDraft}
                  settings={settings}
                  saving={saving}
                  onCleanupStorage={onCleanupStorage}
                />
              )}
            </form>
          )}
          {(tab === 'general' || tab === 'data' || tab === 'storage' || dirty) && (
            <div
              className="mt-5 flex items-center justify-end gap-2 rounded-[20px] border border-line-strong/70 bg-paper-raised px-4 py-3"
              data-testid="settings-save-bar"
            >
              <span role="status" className="mr-auto text-caption text-faint">
                {dirty ? t('pages-settings-page:unsaved-changes') : t('pages-settings-page:all-settings-saved')}
              </span>
              <Button disabled={!dirty || saving} onClick={reset}>
                {t('pages-settings-page:reset')}
              </Button>
              <Button variant="primary" icon="check" loading={saving} disabled={!dirty} onClick={() => void save()}>
                {saving ? t('pages-settings-page:saving') : t('pages-settings-page:save-changes')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
