import { useCallback, useEffect, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { formatBytes, formatDateTime } from "../lib/format";
import type { DesktopFileVersion, DesktopFolder, ToastTone } from "../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary, panel } from "../lib/ui";
import { cn } from "../lib/cn";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { ConfirmDialog } from "../components/ConfirmDialog";

interface FoldersPageProps {
  onToast: (message: string, tone?: ToastTone) => void;
}

function modeLabel(folder: DesktopFolder): string {
  if (folder.mode === "backup") {
    return folder.role === "target" ? "单向备份 · 仅接收" : "单向备份 · 仅发送";
  }
  return "双向同步";
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case "sent":
      return "本机版本";
    case "received":
      return "接收版本";
    case "overwritten":
      return "覆盖前备份";
    case "deleted":
      return "删除前备份";
    default:
      return reason || "版本";
  }
}

export function FoldersPage({ onToast }: FoldersPageProps) {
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
      setVersions(await desktop.getFolderVersions(name, "", onlyTrash, 100));
      setError(null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setVersionsLoading(false);
    }
  }, []);

  async function syncNow() {
    setBusy("sync");
    try {
      await desktop.syncFoldersNow();
      onToast("已开始检查文件夹，变化会加密同步到其他设备。", "success");
      await loadFolders();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function restore(version: DesktopFileVersion) {
    setBusy(version.id);
    try {
      await desktop.restoreFolderVersion(version.id);
      onToast(`已恢复 ${version.path}，恢复后的内容会同步到其他设备。`, "success");
      if (active) await loadVersions(active, trash);
      await loadFolders();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function purge(version: DesktopFileVersion) {
    setBusy(version.id);
    try {
      await desktop.purgeFolderVersion(version.id);
      onToast("已彻底删除这个本地版本。", "success");
      setPurgeTarget(null);
      if (active) await loadVersions(active, trash);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="文件夹同步"
        title="文件夹"
        description="双向同步会在已配对且支持文件夹同步的桌面设备之间进行；发生冲突时会保留一份带设备名与日期的副本。被覆盖或删除的文件会先保存到版本历史或回收站。"
        actions={
          <>
            <button type="button" className={buttonSecondary} onClick={() => void loadFolders()} disabled={loading}>
              刷新
            </button>
            <button
              type="button"
              className={buttonPrimary}
              onClick={() => void syncNow()}
              disabled={busy === "sync" || folders.length === 0}
            >
              <Icon name="refresh" size={13} />
              {busy === "sync" ? "同步中…" : "立即同步"}
            </button>
          </>
        }
      />

      {error && (
        <div role="alert" className="mb-5 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      {!loading && folders.length === 0 && (
        <div className={cn(panel, "p-6 text-[13px] leading-relaxed text-muted")}>
          还没有配置文件夹。请在 <code className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[11px]">necto.toml</code> 中添加{" "}
          <code className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[11px]">[[folders]]</code> 配置项{" "}
          （包含 <code>name</code>、<code>path</code> 和 <code>mode</code>；备份模式还需设置{" "}
          <code>role</code>），重启 Necto 后即可在这里查看状态、版本与回收站。
        </div>
      )}

      <div className="grid gap-4">
        {folders.map((folder) => {
          const isActive = active === folder.name;
          return (
            <div key={folder.folder_id} className={cn(panel, "p-5")}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-ink">{folder.name}</h2>
                    <span className="rounded-full bg-pine-100 px-2 py-0.5 text-[10.5px] font-medium text-pine-700">
                      {modeLabel(folder)}
                    </span>
                  </div>
                  <p className="mt-1.5 break-all font-mono text-[11px] text-muted">{folder.path}</p>
                  <p className="mt-2 text-[11.5px] text-muted">
                    已纳入同步 {folder.file_count} 个文件 · {formatBytes(folder.sync_bytes)}
                    {folder.peer_count > 0 ? ` · 仅限 ${folder.peer_count} 台设备` : " · 自动同步到支持此文件夹的设备"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={cn(buttonSecondary, isActive && !trash && "border-pine-700/40")}
                    onClick={() => {
                      setActive(folder.name);
                      setTrash(false);
                      void loadVersions(folder.name, false);
                    }}
                  >
                    版本历史
                  </button>
                  <button
                    type="button"
                    className={cn(buttonSecondary, isActive && trash && "border-pine-700/40")}
                    onClick={() => {
                      setActive(folder.name);
                      setTrash(true);
                      void loadVersions(folder.name, true);
                    }}
                  >
                    回收站
                  </button>
                </div>
              </div>

              {isActive && (
                <div className="mt-5 border-t border-line pt-4">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
                      {trash ? "回收站（到期自动清理）" : "本地版本历史"}
                    </p>
                    <button
                      type="button"
                      className={buttonGhost}
                      onClick={() => void loadVersions(folder.name, trash)}
                      disabled={versionsLoading}
                    >
                      {versionsLoading ? "读取中…" : "刷新列表"}
                    </button>
                  </div>
                  {versions.length === 0 ? (
                    <p className="py-3 text-[12px] text-muted">
                      {trash ? "回收站为空。" : "还没有归档版本。文件首次发送或被其他设备的更新覆盖后会出现在这里。"}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[680px] text-left text-[11.5px]">
                        <thead className="text-[10px] uppercase tracking-[0.12em] text-faint">
                          <tr>
                            <th className="pb-2 pr-3 font-medium">路径</th>
                            <th className="pb-2 pr-3 font-medium">原因</th>
                            <th className="pb-2 pr-3 font-medium">大小</th>
                            <th className="pb-2 pr-3 font-medium">时间</th>
                            {trash && <th className="pb-2 pr-3 font-medium">到期</th>}
                            <th className="pb-2 font-medium text-right">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {versions.map((v) => (
                            <tr key={v.id} className="border-t border-line/70 align-top text-ink">
                              <td className="max-w-[280px] break-all py-2 pr-3 font-mono text-[10.5px]">{v.path}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{reasonLabel(v.reason)}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{formatBytes(v.size_bytes)}</td>
                              <td className="whitespace-nowrap py-2 pr-3">{formatDateTime(v.created_at_ms)}</td>
                              {trash && (
                                <td className="whitespace-nowrap py-2 pr-3">{v.expires_at_ms ? formatDateTime(v.expires_at_ms) : "—"}</td>
                              )}
                              <td className="whitespace-nowrap py-2 text-right">
                                <button
                                  type="button"
                                  className={buttonGhost}
                                  disabled={busy === v.id}
                                  onClick={() => void restore(v)}
                                >
                                  恢复
                                </button>
                                <button
                                  type="button"
                                  className={buttonGhost}
                                  disabled={busy === v.id}
                                  onClick={() => setPurgeTarget(v)}
                                >
                                  彻底删除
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

      <ConfirmDialog
        open={purgeTarget !== null}
        title="彻底删除这个本地版本？"
        description={`将彻底删除 ${purgeTarget?.path ?? "这个文件"} 的这个本地版本，此操作无法撤销。`}
        confirmLabel="彻底删除"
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
