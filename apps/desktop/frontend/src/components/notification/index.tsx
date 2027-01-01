import type { DesktopNotification } from '@/lib/types';
import { buttonPrimary } from '@/lib/ui';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface NotificationCardProps {
  notification: DesktopNotification;
  /** Total notifications in the queue, including the visible one. */
  queuedCount: number;
  draft: string;
  onDraftChange: (value: string) => void;
  busy: boolean;
  error: string | null;
  onReply: () => void;
  onDismiss: () => void;
}

/** Floating card that mirrors a phone notification and can reply to it. */
export function Notification({
  notification,
  queuedCount,
  draft,
  onDraftChange,
  busy,
  error,
  onReply,
  onDismiss,
}: NotificationCardProps) {
  const { t } = useTranslation();
  return (
    <div
      role="dialog"
      aria-label={t('components:notification-card.phone-notifications')}
      className="fixed bottom-5 right-5 z-[220] w-[362px] max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-paper-raised p-4 shadow-float"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-caption font-semibold tracking-[0.12em] text-faint">
            {t('components:notification-card.notification-phone-notifications')}
          </p>
          <p className="mt-1 truncate text-body font-semibold text-ink-soft">
            {notification.app_name}
            <span className="ml-1.5 text-caption font-normal text-faint">
              {t('components:notification-card.from')} {notification.origin_name || notification.origin.slice(0, 8)}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-lg px-2 py-1 text-caption text-muted transition hover:bg-paper-deep"
          onClick={onDismiss}
        >
          {t('common:close')}
        </button>
      </div>
      {notification.title && <p className="mt-3 text-body font-semibold text-ink">{notification.title}</p>}
      {notification.text && (
        <p className="mt-1 whitespace-pre-wrap break-words text-body leading-relaxed text-ink-soft">
          {notification.text}
        </p>
      )}
      {notification.replyable ? (
        <div className="mt-3 border-t border-line/60 pt-3">
          <textarea
            aria-label={t('components:notification-card.reply-to-this-notification')}
            className="min-h-[64px] w-full resize-y rounded-xl border border-line-strong bg-paper px-3 py-2 text-body text-ink outline-none focus:border-vermilion/60 focus:ring-2 focus:ring-vermilion/10"
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={t('components:notification-card.type-a-reply')}
            disabled={busy}
          />
          {error && (
            <p role="alert" className="mt-2 text-caption text-danger">
              {error}
            </p>
          )}
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-caption text-faint">
              {queuedCount > 1
                ? t('components:notification-card.more-notifications', { count: queuedCount - 1, 0: queuedCount - 1 })
                : t('components:notification-card.replies-are-sent-back-to-the-phone-encrypted')}
            </span>
            <button type="button" className={buttonPrimary} onClick={onReply} disabled={busy || !draft.trim()}>
              {busy ? t('common:sending') : t('components:notification-card.reply')}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex items-center justify-between border-t border-line/60 pt-3 text-caption text-faint">
          <span>
            {queuedCount > 1
              ? t('components:notification-card.more-notifications', { count: queuedCount - 1, 0: queuedCount - 1 })
              : t('components:notification-card.this-notification-doesnt-support-direct-replies')}
          </span>
          <span>{t('components:notification-card.from-phone-notification')}</span>
        </div>
      )}
    </div>
  );
}
