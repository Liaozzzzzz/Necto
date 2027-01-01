import { useState } from 'react';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { shareLocalFile } from '@/services/share';
import { useToast } from '@/components';
import type { HistoryEntry } from '@/services/serialization';
import { errorText } from '@/utils';
import { t } from '@/i18n';

export interface ClipboardHistoryActions {
  busy: string | null;
  copyEntry: (entry: HistoryEntry) => Promise<boolean>;
  copyPath: (entry: HistoryEntry) => Promise<boolean>;
  shareEntry: (entry: HistoryEntry) => Promise<boolean>;
  confirmSendEntry: (entry: HistoryEntry) => Promise<boolean>;
  resendEntry: (entry: HistoryEntry) => Promise<boolean>;
  deleteEntry: (entry: HistoryEntry) => Promise<boolean>;
  togglePin: (entry: HistoryEntry) => Promise<boolean>;
  clearUnpinned: () => Promise<boolean>;
}

/**
 * Shared mutating actions for the content list and its detail page. Keeping
 * busy keys and toast feedback here means both views stay in sync without
 * duplicating the runtime calls.
 */
export function useClipboardHistoryActions(): ClipboardHistoryActions {
  const { showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const copyEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null || (!entry.text && !entry.payloadBase64)) return false;
    setBusy(`copy:${entry.id}`);
    try {
      await runtime.copyHistoryEntry(entry);
      showToast(t('hooks:use-clipboard-history-actions.copied-to-the-system-clipboard'));
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const copyPath = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null || !entry.path) return false;
    setBusy(`path:${entry.id}`);
    try {
      await runtime.copyToClipboard(entry.path);
      showToast(t('hooks:use-clipboard-history-actions.copied-the-files-save-path'));
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const shareEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(`share:${entry.id}`);
    try {
      await shareLocalFile(entry.path ?? '');
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const deleteEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(`delete:${entry.id}`);
    try {
      await runtime.removeHistoryEntry(entry.id);
      showToast(
        entry.kind === 'file'
          ? t('hooks:use-clipboard-history-actions.file-record-deleted-the-file-saved-on-this-device-wont-be-delete')
          : t('hooks:use-clipboard-history-actions.clipboard-record-deleted'),
      );
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const confirmSendEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(`confirm-send:${entry.id}`);
    try {
      await runtime.confirmSendHistoryEntry(entry.id);
      showToast(t('hooks:use-clipboard-history-actions.sent-this-sensitive-record-once'));
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const resendEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(`resend:${entry.id}`);
    try {
      await runtime.confirmSendHistoryEntry(entry.id);
      showToast(t('hooks:use-clipboard-history-actions.sent-this-record-again'));
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const togglePin = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null) return false;
    const wasPinned = entry.pinned === true;
    setBusy(`pin:${entry.id}`);
    try {
      await runtime.toggleHistoryPin(entry.id);
      if (entry.kind === 'file') {
        showToast(
          wasPinned
            ? t('hooks:use-clipboard-history-actions.file-record-unpinned')
            : t('hooks:use-clipboard-history-actions.file-record-pinned'),
        );
      } else {
        showToast(
          wasPinned
            ? t('hooks:use-clipboard-history-actions.unpinned')
            : t('hooks:use-clipboard-history-actions.pinned'),
        );
      }
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const clearUnpinned = async (): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy('clear');
    try {
      const removed = await runtime.clearUnpinnedHistory();
      showToast(t('hooks:use-clipboard-history-actions.cleared-unpinned-records', { count: removed, 0: removed }));
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {
    busy,
    copyEntry,
    copyPath,
    shareEntry,
    confirmSendEntry,
    resendEntry,
    deleteEntry,
    togglePin,
    clearUnpinned,
  };
}
