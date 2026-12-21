import {useState} from 'react';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {useAppToast} from '@/components';
import type {HistoryEntry} from '@/services/serialization';
import {errorText} from '@/utils';

export interface ClipboardHistoryActions {
  busy: string | null;
  copyEntry: (entry: HistoryEntry) => Promise<boolean>;
  deleteEntry: (entry: HistoryEntry) => Promise<boolean>;
  togglePin: (entry: HistoryEntry) => Promise<boolean>;
  clearText: () => Promise<boolean>;
}

/**
 * Shared mutating actions for the clipboard list and its detail page. Keeping
 * busy keys and toast feedback here means both views stay in sync without
 * duplicating the runtime calls.
 */
export function useClipboardHistoryActions(): ClipboardHistoryActions {
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<string | null>(null);

  const copyEntry = async (entry: HistoryEntry): Promise<boolean> => {
    if (busy !== null || (!entry.text && !entry.payloadBase64)) return false;
    setBusy(`copy:${entry.id}`);
    try {
      await runtime.copyHistoryEntry(entry);
      showToast('已复制到系统剪贴板。');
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
      showToast('已删除这条剪贴板记录。');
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
      showToast(wasPinned ? '已取消置顶。' : '已置顶。');
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const clearText = async (): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy('clear');
    try {
      const removed = await runtime.clearTextHistory();
      showToast(`已清空 ${removed} 条剪贴板记录；文件历史不受影响。`);
      return true;
    } catch (caught) {
      showToast(errorText(caught), 'danger');
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {busy, copyEntry, deleteEntry, togglePin, clearText};
}
