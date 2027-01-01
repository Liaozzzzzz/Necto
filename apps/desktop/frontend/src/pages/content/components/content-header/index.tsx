import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { PageHeader } from '@/components/page-header';
import { cn } from '@/lib/cn';
import { buttonGhost, buttonPrimary, buttonSecondary, inputClass } from '@/lib/ui';

export type SendBusy = 'text' | 'clipboard' | 'files' | null;

interface ContentHeaderProps {
  canSend: boolean;
  paused: boolean;
  showSendText: boolean;
  sendBusy: SendBusy;
  draft: string;
  onDraftChange: (text: string) => void;
  sendError: string | null;
  onSendErrorChange: (error: string | null) => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  onToggleComposer: () => void;
  onCloseComposer: () => void;
  onSendText: () => void;
  onSendClipboard: () => void;
  onChooseFiles: () => void;
  onOpenTaskManager: () => void;
}

/** Page heading, send actions, clipboard-watching notice, text composer and the task-manager entry. */
export function ContentHeader({
  canSend,
  paused,
  showSendText,
  sendBusy,
  draft,
  onDraftChange,
  sendError,
  onSendErrorChange,
  composerRef,
  onToggleComposer,
  onCloseComposer,
  onSendText,
  onSendClipboard,
  onChooseFiles,
  onOpenTaskManager,
}: ContentHeaderProps) {
  const { t: tr } = useTranslation();
  return (
    <>
      <PageHeader
        eyebrow={tr('pages-content-page:eyebrow')}
        title={tr('common:content')}
        actions={
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className={showSendText ? buttonSecondary : buttonPrimary}
                disabled={!canSend || sendBusy !== null}
                onClick={onToggleComposer}
                aria-expanded={showSendText}
              >
                <Icon name="send" size={15} />
                {tr('pages-content-page:send-text')}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={!canSend || sendBusy !== null}
                onClick={onSendClipboard}
              >
                <Icon
                  name={sendBusy === 'clipboard' ? 'spinner' : 'copy'}
                  size={15}
                  className={sendBusy === 'clipboard' ? 'animate-spin' : ''}
                />
                {tr('pages-clipboard-page:send-current-clipboard')}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={!canSend || sendBusy !== null}
                onClick={onChooseFiles}
              >
                <Icon
                  name={sendBusy === 'files' ? 'spinner' : 'upload'}
                  size={15}
                  className={sendBusy === 'files' ? 'animate-spin' : ''}
                />
                {tr('pages-files-page:choose-files')}
              </button>
            </div>
            <p className="inline-flex items-center gap-1.5 text-caption text-faint">
              <Icon name="upload" size={12} />
              {tr('pages-content-page:drop-files-anywhere-to-send')}
            </p>
          </div>
        }
      />

      {!canSend ? (
        <div
          className="mb-4 flex shrink-0 items-start gap-2.5 rounded-[14px] border border-gold/20 bg-gold-soft/70 px-4 py-3 text-body text-ink-soft"
          role="status"
        >
          <Icon name="alert" size={16} className="mt-0.5 shrink-0 text-gold" />
          <span>{tr('common:no-devices-can-receive-content-yet-connect-a-device-on-the-devic')}</span>
        </div>
      ) : paused ? (
        <div
          className="mb-4 flex shrink-0 items-start gap-2.5 rounded-[14px] border border-line bg-paper-deep/45 px-4 py-3 text-body text-ink-soft"
          role="status"
        >
          <Icon name="pause" size={15} className="mt-0.5 shrink-0 text-muted" />
          <span>{tr('pages-clipboard-page:clipboard-watching-is-paused-you-can-still-send-content-manually')}</span>
        </div>
      ) : null}

      {showSendText && (
        <Card className="mb-3 shrink-0" bodyClassName="p-4" aria-label={tr('pages-content-page:send')}>
          <textarea
            ref={composerRef}
            rows={3}
            value={draft}
            onChange={(event) => {
              onDraftChange(event.target.value);
              onSendErrorChange(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                onSendText();
              }
            }}
            placeholder={
              canSend
                ? tr('pages-clipboard-page:enter-text-to-send')
                : tr('pages-clipboard-page:no-devices-can-receive-content-yet')
            }
            disabled={!canSend}
            className={cn(inputClass, 'min-h-[84px] max-h-[320px] resize-y leading-relaxed')}
            aria-label={tr('pages-clipboard-page:text-to-send')}
            aria-keyshortcuts="Meta+Enter Control+Enter"
          />
          {sendError ? (
            <p
              role="alert"
              className="mt-2.5 rounded-[12px] border border-danger/15 bg-danger-soft px-3 py-2 text-caption text-danger"
            >
              {sendError}
            </p>
          ) : null}
          <div className="mt-2.5 flex items-center justify-between gap-3">
            <p className="text-caption text-faint">
              <kbd className="mr-1 rounded border border-line bg-paper px-1 font-mono text-caption">⌘↵</kbd>
              {tr('pages-content-page:send')}
            </p>
            <div className="flex items-center gap-2">
              <button type="button" className={buttonGhost} onClick={onCloseComposer}>
                {tr('common:close')}
              </button>
              <button
                type="button"
                className={buttonPrimary}
                disabled={!canSend || !draft.trim() || sendBusy !== null}
                onClick={onSendText}
                aria-keyshortcuts="Meta+Enter Control+Enter"
              >
                <Icon
                  name={sendBusy === 'text' ? 'spinner' : 'send'}
                  size={15}
                  className={sendBusy === 'text' ? 'animate-spin' : ''}
                />
                {sendBusy === 'text' ? tr('common:sending') : tr('pages-content-page:send')}
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card className="mb-3 overflow-hidden" bodyClassName="p-0" hoverable>
        <button
          type="button"
          onClick={onOpenTaskManager}
          className="flex w-full items-center gap-3 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vermilion/30"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-[12px] bg-vermilion-soft text-vermilion-dark">
            <Icon name="sync" size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body font-semibold text-ink">{tr('pages-content-page:task-manager')}</span>
            <span className="mt-0.5 block text-caption text-muted">
              {tr('pages-content-page:task-manager-entry-description')}
            </span>
          </span>
          <Icon name="chevronRight" size={14} className="shrink-0 text-faint" />
        </button>
      </Card>
    </>
  );
}
