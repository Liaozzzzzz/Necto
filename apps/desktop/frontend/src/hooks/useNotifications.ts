import { useCallback, useEffect, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import type { DesktopNotification, ToastTone } from "../lib/types";
import { t } from "../i18n";

interface UseNotificationsOptions {
  bridgeMissing: boolean;
  localReady: boolean;
  showToast: (message: string, tone?: ToastTone) => void;
}

/** Queue of mirrored phone notifications with reply and dismiss handling. */
export function useNotifications({ bridgeMissing, localReady, showToast }: UseNotificationsOptions) {
  const [notifications, setNotifications] = useState<DesktopNotification[]>([]);
  const [draft, setDraft] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (bridgeMissing || !localReady) return;
    let cancelled = false;
    void desktop
      .getPendingNotifications()
      .then((items) => {
        if (cancelled || items.length === 0) return;
        setNotifications((previous) => {
          const merged = [...previous];
          for (const item of items) {
            if (!merged.some((existing) => existing.id === item.id)) merged.push(item);
          }
          return merged.sort((a, b) => b.received_at_ms - a.received_at_ms);
        });
      })
      .catch(() => undefined);
    const offNotification = desktop.onNotification((notification) => {
      setNotifications((previous) => [
        notification,
        ...previous.filter((existing) => existing.id !== notification.id),
      ]);
    });
    return () => {
      cancelled = true;
      offNotification();
    };
  }, [bridgeMissing, localReady]);

  const active = notifications[0] ?? null;

  useEffect(() => {
    setDraft("");
    setError(null);
  }, [active?.id]);

  const dismiss = useCallback(() => {
    setNotifications((previous) => previous.slice(1));
  }, []);

  const reply = useCallback(async () => {
    if (!active || replyBusy || !draft.trim()) return;
    setReplyBusy(true);
    setError(null);
    try {
      await desktop.replyNotification(active.id, active.origin, draft.trim());
      setNotifications((previous) => previous.slice(1));
      showToast(t("hooks:use-notifications.reply-sent-back-to-the-phone"), "success");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setReplyBusy(false);
    }
  }, [active, draft, replyBusy, showToast]);

  return {
    active,
    queuedCount: notifications.length,
    draft,
    setDraft,
    busy: replyBusy,
    error,
    dismiss,
    reply,
  };
}
