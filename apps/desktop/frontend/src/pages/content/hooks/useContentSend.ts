import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop, errorText } from '@/lib/bridge';
import type { CaptureResult, ToastTone } from '@/lib/types';

function captureMessage(reason: string, tr: (key: string) => string): { message: string; tone: ToastTone } {
  switch (reason) {
    case 'sensitive':
      return {
        message: tr('pages-clipboard-page:the-system-marked-this-clipboard-content-as-sensitive-so-it-was'),
        tone: 'info',
      };
    case 'blocked':
      return {
        message: tr('pages-clipboard-page:the-current-app-is-on-the-exclusion-list-so-this-content-was-ski'),
        tone: 'info',
      };
    case 'empty':
      return { message: tr('pages-clipboard-page:there-is-nothing-in-the-clipboard-to-send'), tone: 'info' };
    case 'too_large':
      return { message: tr('pages-clipboard-page:clipboard-content-is-too-large-and-was-skipped'), tone: 'info' };
    case 'changing':
      return {
        message: tr('pages-clipboard-page:clipboard-content-is-changing-please-try-again-shortly'),
        tone: 'info',
      };
    case 'unavailable':
      return { message: tr('pages-clipboard-page:the-system-clipboard-is-temporarily-unavailable'), tone: 'danger' };
    default:
      return { message: tr('pages-clipboard-page:there-is-no-new-clipboard-content-to-send-this-time'), tone: 'info' };
  }
}

export type SendBusy = 'text' | 'clipboard' | 'files' | null;

/** Sending text, the current clipboard, picked files and dropped files. */
export function useContentSend({
  canSend,
  draft,
  onDraftChange,
  onToast,
}: {
  canSend: boolean;
  draft: string;
  onDraftChange: (text: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
}) {
  const { t: tr } = useTranslation();
  const [showSendText, setShowSendText] = useState(false);
  const [sendBusy, setSendBusy] = useState<SendBusy>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  async function sendText() {
    if (!canSend || !draft.trim() || sendBusy) return;
    setSendBusy('text');
    setSendError(null);
    try {
      const event = await desktop.sendText(draft);
      if (event.sensitive) {
        onToast(tr('pages-clipboard-page:this-content-was-identified-as-sensitive-so-its-saved-only-in-lo'), 'info');
        return;
      }
      onDraftChange('');
      onToast(tr('pages-clipboard-page:saved-to-this-devices-history-and-queued-it-to-send'), 'success');
    } catch (caught) {
      setSendError(errorText(caught));
    } finally {
      setSendBusy(null);
    }
  }

  async function sendCurrentClipboard() {
    if (!canSend || sendBusy) return;
    setSendBusy('clipboard');
    setSendError(null);
    try {
      const result: CaptureResult = await desktop.captureCurrent();
      if (!result.captured) {
        const mapped = captureMessage(result.reason, tr);
        onToast(mapped.message, mapped.tone);
        return;
      }
      if (result.event?.sensitive) {
        onToast(tr('pages-clipboard-page:this-content-was-identified-as-sensitive-so-its-saved-only-in-lo'), 'info');
        return;
      }
      onToast(tr('pages-clipboard-page:saved-the-current-clipboard-content-and-queued-it-to-send'), 'success');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setSendBusy(null);
    }
  }

  async function chooseFiles() {
    if (!canSend || sendBusy) return;
    setSendBusy('files');
    try {
      const sent = await desktop.chooseFilesToSend();
      if (sent.length > 0) {
        onToast(
          tr('pages-files-page:started-sending-files-check-file-history-for-progress', {
            count: sent.length,
            0: sent.length,
          }),
          'success',
        );
      }
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setSendBusy(null);
    }
  }

  function toggleComposer() {
    if (showSendText) {
      setShowSendText(false);
      return;
    }
    setShowSendText(true);
    window.setTimeout(() => composerRef.current?.focus(), 40);
  }

  const dropRef = useRef<(paths: string[]) => void>(() => undefined);
  dropRef.current = async (paths: string[]) => {
    if (!canSend || paths.length === 0) return;
    try {
      const sent = await desktop.sendFiles(paths);
      if (sent.length > 0) {
        onToast(
          tr('pages-files-page:started-sending-files-check-file-history-for-progress', {
            count: sent.length,
            0: sent.length,
          }),
          'success',
        );
      }
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    }
  };
  useEffect(() => desktop.onFileDrop((paths) => void dropRef.current(paths)), []);

  return {
    showSendText,
    setShowSendText,
    sendBusy,
    sendError,
    setSendError,
    composerRef,
    sendText,
    sendCurrentClipboard,
    chooseFiles,
    toggleComposer,
  };
}
