import { useCallback, useEffect, useState } from 'react';
import { desktop, errorText } from '@/lib/bridge';
import { formatBytes, formatDateTime } from '@/lib/format';
import type { DesktopFileVersion, DesktopFolder, ToastTone } from '@/lib/types';
import { buttonGhost, buttonPrimary, buttonSecondary, panel } from '@/lib/ui';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/icon';
import { PageHeader } from '@/components/page-header';
import { ConfirmModal } from '@/components/confirm-modal';
import { t } from '@/i18n';
import { useTranslation } from 'react-i18next';

interface FoldersPageProps {
  onToast: (message: string, tone?: ToastTone) => void;
}

function modeLabel(folder: DesktopFolder): string {
  if (folder.mode === 'backup') {
    return folder.role === 'target'
      ? t('pages-folders-page:one-way-backup-receive-only')
      : t('pages-folders-page:one-way-backup-send-only');
  }
  return t('pages-folders-page:two-way-sync');
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case 'sent':
      return t('pages-folders-page:local-version');
    case 'received':
      return t('pages-folders-page:received-version');
    case 'overwritten':
      return t('pages-folders-page:back-up-before-overwrite');
    case 'deleted':
      return t('pages-folders-page:back-up-before-deleting');
    default:
      return reason || t('pages-folders-page:version');
  }
}

export function FoldersPage({ onToast }: FoldersPageProps) {
  const { t } = useTranslation();
  const [folders, setFolders] = useState<DesktopFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [trash, setTrash] = useState(false);
  const [versions, setVersions] = useState<DesktopFileVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<DesktopFileVersion | null>(null);

  const loadFolders = useCallback(async () => {
    try {
      setFolders(await desktop.getFolders());
      setError(null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  const loadVersions = useCallback(async (name: string, onlyTrash: boolean) => {
    setVersionsLoading(true);
    try {
      setVersions(await desktop.getFolderVersions(name, '', onlyTrash, 100));
      setError(null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setVersionsLoading(false);
    }
  }, []);

  async function syncNow() {
    setBusy('sync');
    try {
      await desktop.syncFoldersNow();
      onToast(t('pages-folders-page:folder-checking-started-changes-will-be-encrypted-and-synced-to'), 'success');
      await loadFolders();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function restore(version: DesktopFileVersion) {
    setBusy(version.id);
    try {
      await desktop.restoreFolderVersion(version.id);
      onToast(
        t('pages-folders-page:restored-the-restored-content-will-sync-to-other-devices', { 0: version.path }),
        'success',
      );
      if (active) await loadVersions(active, trash);
      await loadFolders();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function purge(version: DesktopFileVersion) {
    setBusy(version.id);
    try {
      await desktop.purgeFolderVersion(version.id);
      onToast(t('pages-folders-page:this-local-version-has-been-permanently-deleted'), 'success');
      setPurgeTarget(null);
      if (active) await loadVersions(active, trash);
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={t('common:folder-sync')}
        description={t('pages-folders-page:two-way-sync-or-one-way-backup-on-conflicts-a-copy-is-kept-overw')}
        actions={
          <>
            <button type="button" className={buttonSecondary} onClick={() => void loadFolders()} disabled={loading}>
              {t('pages-folders-page:refresh')}
            </button>
            <button
              type="button"
              className={buttonPrimary}
              onClick={() => void syncNow()}
              disabled={busy === 'sync' || folders.length === 0}
            >
              <Icon name="refresh" size={13} />
              {busy === 'sync' ? t('pages-folders-page:syncing') : t('pages-folders-page:sync-now')}
            </button>
          </>
        }
      />

      {error && (
        <div
          role="alert"
          className="mb-5 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-body text-danger"
        >
          {error}
        </div>
      )}

      {!loading && folders.length === 0 && (
        <div className={cn(panel, 'flex items-start gap-4 p-6')}>
          <span className="grid size-11 shrink-0 place-items-center rounded-[12px] bg-paper-deep text-muted">
            <Icon name="folder" size={20} />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-title font-semibold tracking-[-0.02em] text-ink">
              {t('pages-folders-page:empty-title')}
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-muted">
              {t('pages-folders-page:no-folders-configured-yet-in')}{' '}
              <code className="rounded-[5px] bg-paper-deep px-1.5 py-0.5 font-mono text-caption text-ink-soft">
                necto.toml
              </code>{' '}
              {t('pages-folders-page:add')}{' '}
              <code className="rounded-[5px] bg-paper-deep px-1.5 py-0.5 font-mono text-caption text-ink-soft">
                [[folders]]
              </code>{' '}
              {t('pages-folders-page:entries')} {t('pages-folders-page:including')}{' '}
              <code className="font-mono text-caption text-ink-soft">name</code>、
              <code className="font-mono text-caption text-ink-soft">path</code> {t('pages-folders-page:and')}{' '}
              <code className="font-mono text-caption text-ink-soft">mode</code>
              {t('pages-folders-page:backup-mode-also-requires-setting')}{' '}
              <code className="font-mono text-caption text-ink-soft">role</code>
              {t('pages-folders-page:restart-necto-to-view-the-status-versions-and-trash-here')}
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-4">
        {folders.map((folder) => {
          const isActive = active === folder.name;
          return (
            <div key={folder.folder_id} className={cn(panel, 'p-5')}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-title font-semibold tracking-[-0.02em] text-ink">{folder.name}</h2>
                    <span className="rounded-full bg-pine-100 px-2 py-0.5 text-caption font-medium text-pine-700">
                      {modeLabel(folder)}
                    </span>
                  </div>
                  <p className="mt-1.5 break-all font-mono text-caption text-muted">{folder.path}</p>
                  <p className="mt-2 text-caption text-muted">
                    {t('pages-folders-page:in-sync')} {folder.file_count} {t('pages-folders-page:files')}{' '}
                    {formatBytes(folder.sync_bytes)}
                    {folder.peer_count > 0
                      ? t('pages-folders-page:limited-to-devices', { count: folder.peer_count, 0: folder.peer_count })
                      : t('pages-folders-page:auto-syncs-to-devices-that-support-this-folder')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={cn(buttonSecondary, isActive && !trash && 'border-pine-700/40')}
                    onClick={() => {
                      setActive(folder.name);
                      setTrash(false);
                      void loadVersions(folder.name, false);
                    }}
                  >
                    {t('pages-folders-page:version-history')}
                  </button>
                  <button
                    type="button"
                    className={cn(buttonSecondary, isActive && trash && 'border-pine-700/40')}
                    onClick={() => {
                      setActive(folder.name);
                      setTrash(true);
                      void loadVersions(folder.name, true);
                    }}
                  >
                    {t('pages-folders-page:trash')}
                  </button>
                </div>
              </div>

              {isActive && (
                <div className="mt-5 border-t border-line pt-4">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-caption font-semibold uppercase tracking-[0.16em] text-muted">
                      {trash
                        ? t('pages-folders-page:trash-auto-cleared-on-expiry')
                        : t('pages-folders-page:local-version-history')}
                    </p>
                    <button
                      type="button"
                      className={buttonGhost}
                      onClick={() => void loadVersions(folder.name, trash)}
                      disabled={versionsLoading}
                    >
                      {versionsLoading ? t('pages-folders-page:loading') : t('pages-folders-page:refresh-list')}
                    </button>
                  </div>
                  {versions.length === 0 ? (
                    <p className="py-3 text-body text-muted">
                      {trash
                        ? t('pages-folders-page:the-trash-is-empty')
                        : t('pages-folders-page:no-archived-versions-yet-they-appear-here-after-a-file-is-first')}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[680px] text-left text-caption">
                        <thead className="text-caption uppercase tracking-[0.12em] text-faint">
                          <tr>
                            <th className="pb-2 pr-3 font-medium">{t('pages-folders-page:path')}</th>
                            <th className="pb-2 pr-3 font-medium">{t('pages-folders-page:reason')}</th>
                            <th className="pb-2 pr-3 font-medium">{t('common:size')}</th>
                            <th className="pb-2 pr-3 font-medium">{t('pages-folders-page:time')}</th>
                            {trash && <th className="pb-2 pr-3 font-medium">{t('pages-folders-page:expires')}</th>}
                            <th className="pb-2 font-medium text-right">{t('pages-folders-page:actions')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {versions.map((v) => (
                            <tr key={v.id} className="border-t border-line/70 align-top text-ink">
                              <td className="max-w-[280px] break-all py-2 pr-3 font-mono text-caption">{v.path}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{reasonLabel(v.reason)}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{formatBytes(v.size_bytes)}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{formatDateTime(v.created_at_ms)}</td>
                              {trash && (
                                <td className="whitespace-nowrap py-2 pr-3">
                                  {v.expires_at_ms ? formatDateTime(v.expires_at_ms) : '—'}
                                </td>
                              )}
                              <td className="whitespace-nowrap py-2 text-right">
                                <button
                                  type="button"
                                  className={buttonGhost}
                                  disabled={busy === v.id}
                                  onClick={() => void restore(v)}
                                >
                                  {t('pages-folders-page:restore')}
                                </button>
                                <button
                                  type="button"
                                  className={buttonGhost}
                                  disabled={busy === v.id}
                                  onClick={() => setPurgeTarget(v)}
                                >
                                  {t('pages-folders-page:delete-permanently')}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmModal
        open={purgeTarget !== null}
        title={t('pages-folders-page:delete-this-local-version-permanently')}
        description={t('pages-folders-page:this-permanently-deletes-this-local-version-of-this-action-cant', {
          0: purgeTarget?.path ?? t('pages-folders-page:this-file'),
        })}
        confirmLabel={t('pages-folders-page:delete-permanently')}
        danger
        busy={purgeTarget !== null && busy === purgeTarget.id}
        onConfirm={() => {
          if (purgeTarget) void purge(purgeTarget);
        }}
        onCancel={() => {
          if (busy === null) setPurgeTarget(null);
        }}
      />
    </div>
  );
}
