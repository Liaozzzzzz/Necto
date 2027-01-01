import { useCallback, useEffect, useState } from 'react';
import { desktop, errorText, hasDesktopBridge } from '@/lib/bridge';
import type { DesktopSettings, DesktopStatus, HistoryEvent, SettingsUpdate, ToastTone } from '@/lib/types';
import { t } from '@/i18n';

const RECENT_LIMIT = 5;

interface UseStatusOptions {
  showToast: (message: string, tone?: ToastTone) => void;
}

/**
 * Owns the core local runtime reads: status, settings and the recent list,
 * plus pause/resume, reconnect pauses, saving settings and full reloads.
 */
export function useStatus({ showToast }: UseStatusOptions) {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [recent, setRecent] = useState<HistoryEvent[]>([]);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(() => !hasDesktopBridge());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const refreshStatusOnly = useCallback(async () => {
    try {
      const next = await desktop.getStatus();
      setStatus(next);
    } catch (caught) {
      setGlobalError(errorText(caught));
    }
  }, []);

  const refreshRecentOnly = useCallback(async () => {
    try {
      setRecent(await desktop.getHistory({ limit: RECENT_LIMIT }));
    } catch (caught) {
      setGlobalError(errorText(caught));
    }
  }, []);

  const reloadEverything = useCallback(() => {
    setGlobalError(null);
    setRefreshNonce((value) => value + 1);
  }, []);

  // The pause countdown ends on its own; re-read the status right after it.
  useEffect(() => {
    if (!status?.paused || !status.paused_until_ms) return;
    const delay = Math.max(0, status.paused_until_ms - Date.now()) + 250;
    const timer = window.setTimeout(() => {
      void refreshStatusOnly();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [status?.paused, status?.paused_until_ms, refreshStatusOnly]);

  useEffect(() => {
    // If a status event arrives before the local settings read finishes (or
    // the local runtime was recreated by an access change), retry the local
    // load. Access groups never decide whether the shell can be shown.
    if (status && !settings && !loading && !fatalError) {
      reloadEverything();
    }
  }, [status, settings, loading, fatalError, reloadEverything]);

  useEffect(() => {
    if (!hasDesktopBridge()) {
      setBridgeMissing(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function loadInitial() {
      setLoading(true);
      setFatalError(null);
      try {
        const nextStatus = await desktop.getStatus();
        if (cancelled) return;
        setStatus(nextStatus);
        const [nextSettings, nextRecent] = await Promise.all([
          desktop.getSettings(),
          desktop.getHistory({ limit: RECENT_LIMIT }),
        ]);
        if (cancelled) return;
        setSettings(nextSettings);
        setRecent(nextRecent);
        setGlobalError(null);
        setBridgeMissing(false);
      } catch (caught) {
        if (cancelled) return;
        const message = errorText(caught);
        if (message.includes('未连接到本机服务')) {
          setBridgeMissing(true);
        } else {
          setFatalError(message);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [refreshNonce]);

  const localReady = Boolean(status && status.local_ready !== false);

  useEffect(() => {
    if (bridgeMissing) return;
    return desktop.onStatusChanged(() => {
      void refreshStatusOnly();
    });
  }, [bridgeMissing, refreshStatusOnly]);

  function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    reloadEverything();
  }

  function retryBridge() {
    if (!hasDesktopBridge()) {
      showToast(t('hooks:use-status.still-unable-to-connect-to-the-local-service-make-sure-necto-is'), 'danger');
      return;
    }
    setBridgeMissing(false);
    reloadEverything();
  }

  async function togglePause() {
    if (!status || pauseBusy) return;
    setPauseBusy(true);
    try {
      const next = await desktop.setPaused(!status.paused);
      setStatus(next);
      showToast(
        next.paused
          ? t('hooks:use-status.clipboard-watching-is-paused')
          : t('hooks:use-status.clipboard-watching-resumed'),
        'success',
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setPauseBusy(false);
    }
  }

  async function pauseFor(minutes: number) {
    if (pauseBusy) return;
    setPauseBusy(true);
    try {
      const next = await desktop.pauseFor(minutes);
      setStatus(next);
      showToast(
        t('hooks:use-status.clipboard-monitoring-paused-for-minutes-it-will-resume-automatic', {
          count: minutes,
          0: minutes,
        }),
        'success',
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setPauseBusy(false);
    }
  }

  async function pauseReconnect(minutes: number): Promise<DesktopStatus> {
    try {
      const next = await desktop.pauseReconnect(minutes);
      setStatus(next);
      showToast(
        t('hooks:use-status.automatic-reconnect-paused-for-minutes', { count: minutes, 0: minutes }),
        'success',
      );
      return next;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, 'danger');
      throw new Error(message);
    }
  }

  async function resumeReconnect(): Promise<DesktopStatus> {
    try {
      const next = await desktop.resumeReconnect();
      setStatus(next);
      showToast(t('hooks:use-status.automatic-reconnect-resumed'), 'success');
      return next;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, 'danger');
      throw new Error(message);
    }
  }

  async function saveSettings(input: SettingsUpdate): Promise<DesktopSettings> {
    try {
      const updated = await desktop.updateSettings(input);
      setSettings(updated);
      await refreshStatusOnly();
      showToast(t('hooks:use-status.settings-saved-and-applied-immediately'), 'success');
      return updated;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, 'danger');
      throw new Error(message);
    }
  }

  return {
    status,
    settings,
    recent,
    setRecent,
    localReady,
    bridgeMissing,
    loading,
    refreshing,
    fatalError,
    globalError,
    setGlobalError,
    pauseBusy,
    refreshNonce,
    refreshStatusOnly,
    refreshRecentOnly,
    reloadEverything,
    handleRefresh,
    retryBridge,
    togglePause,
    pauseFor,
    pauseReconnect,
    resumeReconnect,
    saveSettings,
  };
}
