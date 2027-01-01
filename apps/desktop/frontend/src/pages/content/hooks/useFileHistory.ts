import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop, errorText } from '@/lib/bridge';
import type { DesktopFileTarget, FileHistoryItem, ToastTone } from '@/lib/types';

const PAGE_SIZE = 50;

export type FileTimeRange = 'all' | 'today' | '7d' | '30d';

/** File-history list, paging and the per-file operations used by the content page. */
export function useFileHistory({
  query,
  timeRange,
  refreshToken,
  onToast,
  onFileDeleted,
}: {
  query: string;
  timeRange: FileTimeRange;
  refreshToken: number;
  onToast: (message: string, tone?: ToastTone) => void;
  onFileDeleted: (item: FileHistoryItem) => void;
}) {
  const { t: tr } = useTranslation();
  const [items, setItems] = useState<FileHistoryItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FileHistoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const sequence = useRef(0);
  const queryRef = useRef({ query, timeRange });
  queryRef.current = { query, timeRange };

  const load = useCallback(async (offset: number) => {
    const { query, timeRange } = queryRef.current;
    const mine = ++sequence.current;
    try {
      const next = await desktop.getFileHistory({
        query,
        direction: 'all',
        status: 'all',
        time_range: timeRange,
        limit: PAGE_SIZE,
        offset,
      });
      if (mine !== sequence.current) return;
      setItems((current) => (offset === 0 ? next.items : [...current, ...next.items]));
      setHasMore(next.has_more);
      setError(false);
    } catch {
      if (mine === sequence.current) setError(true);
    }
  }, []);

  function reload() {
    void load(0);
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, query, refreshToken]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- reload is a stable wrapper around the memoized load
  useEffect(() => desktop.onTransferChanged(reload), []);

  async function loadMore() {
    setLoadingMore(true);
    try {
      await load(items.length);
    } finally {
      setLoadingMore(false);
    }
  }

  async function cancelAll(item: FileHistoryItem) {
    setBusy(`cancel:${item.transfer_id}`);
    try {
      const ids = item.transfer_ids?.length ? item.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const id of ids) {
        try {
          if (await desktop.cancelTransfer(id)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) onToast(tr('pages-content-page:transfer-canceled'), 'success');
      reload();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function cancelTarget(item: FileHistoryItem, target: DesktopFileTarget) {
    setBusy(`target:${item.transfer_id}:${target.peer_id}`);
    try {
      const ids = target.transfer_ids?.length ? target.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const id of ids) {
        try {
          if (await desktop.cancelFileTarget(id, target.peer_id)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) onToast(tr('pages-file-history-page:canceled-this-recipient'), 'success');
      reload();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function retryTarget(item: FileHistoryItem, target: DesktopFileTarget) {
    setBusy(`retry:${item.transfer_id}:${target.peer_id}`);
    try {
      const ids = target.transfer_ids?.length
        ? target.transfer_ids
        : item.transfer_ids?.length
          ? item.transfer_ids
          : [item.transfer_id];
      let retried = 0;
      let lastError: unknown = null;
      for (const id of ids) {
        try {
          await desktop.retryFileTarget(id, target.peer_id);
          retried += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (retried === 0 && lastError) throw lastError;
      if (retried > 0) {
        onToast(
          tr('pages-file-history-page:retried-recipient', {
            0: target.peer_name || target.peer_id.slice(0, 8),
          }),
          'success',
        );
      }
      reload();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function copyPath(item: FileHistoryItem) {
    if (!item.local_path) return;
    try {
      await navigator.clipboard.writeText(item.local_path);
      onToast(tr('pages-file-history-page:copied-file-path'), 'success');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    }
  }

  async function runFileAction(key: string, action: () => Promise<void>) {
    setBusy(key);
    try {
      await action();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  function openFile(item: FileHistoryItem) {
    return runFileAction(`open:${item.transfer_id}`, () => desktop.openLocalFile(item.transfer_id));
  }

  function revealFile(item: FileHistoryItem) {
    return runFileAction(`reveal:${item.transfer_id}`, () => desktop.revealLocalFile(item.transfer_id));
  }

  async function togglePin(item: FileHistoryItem) {
    setBusy(`pin:${item.transfer_id}`);
    try {
      await desktop.setFilePinned(item.transfer_id, !item.pinned);
      reload();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function deleteConfirmed() {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    try {
      await desktop.deleteFileItem(target.transfer_id);
      onFileDeleted(target);
      reload();
      onToast(tr('pages-content-page:file-record-deleted'), 'success');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }

  return {
    items,
    hasMore,
    loadingMore,
    error,
    busy,
    pendingDelete,
    setPendingDelete,
    deleting,
    loadMore,
    cancelAll,
    cancelTarget,
    retryTarget,
    copyPath,
    openFile,
    revealFile,
    togglePin,
    deleteConfirmed,
  };
}
