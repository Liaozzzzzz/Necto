import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { desktop, errorText } from '@/lib/bridge';
import type { DesktopDelivery, DesktopDevice, HistoryDetail, HistoryEvent, ToastTone } from '@/lib/types';
import type { HistoryPanelProps } from '@/lib/content';
import { t } from '@/i18n';

const HISTORY_LIMIT = 200;

export type HistoryTimeFilter = 'all' | 'today' | '7d' | '30d';

function historySinceMs(range: HistoryTimeFilter): number {
  if (range === 'all') return 0;
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.getTime();
  }
  const days = range === '7d' ? 7 : 30;
  return now.getTime() - days * 24 * 60 * 60 * 1000;
}

export interface UseHistoryDataOptions {
  bridgeMissing: boolean;
  localReady: boolean;
  refreshNonce: number;
  localDeviceId: string;
  recent: HistoryEvent[];
  setRecent: Dispatch<SetStateAction<HistoryEvent[]>>;
  showToast: (message: string, tone?: ToastTone) => void;
  refreshStatusOnly: () => Promise<void>;
  refreshRecentOnly: () => Promise<void>;
  setGlobalError: (message: string | null) => void;
}

/**
 * Clipboard history data hub: list, filters, pagination, detail, deliveries,
 * per-record actions and the Ctrl/⌘+1…9 quick-apply shortcuts. The returned
 * `historyProps` object feeds the unified content page's clipboard side.
 */
export function useHistoryData({
  bridgeMissing,
  localReady,
  refreshNonce,
  localDeviceId,
  recent,
  setRecent,
  showToast,
  refreshStatusOnly,
  refreshRecentOnly,
  setGlobalError,
}: UseHistoryDataOptions) {
  const [devices, setDevices] = useState<DesktopDevice[]>([]);
  const [knownOrigins, setKnownOrigins] = useState<string[]>([]);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [kindFilter, setKindFilter] = useState<number | null>(null);
  const [originFilter, setOriginFilter] = useState('');
  const [timeFilter, setTimeFilter] = useState<HistoryTimeFilter>('all');
  const [excludeSensitive, setExcludeSensitive] = useState(false);
  const [recipientFilter, setRecipientFilter] = useState<{ peerID: string; peerName: string } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [deliveries, setDeliveries] = useState<DesktopDelivery[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [detailVersion, setDetailVersion] = useState(0);
  const [pinnedQuick, setPinnedQuick] = useState<HistoryEvent[]>([]);
  const selectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // Device names power the origin labels in the history filters.
  useEffect(() => {
    if (bridgeMissing || !localReady) return;
    let cancelled = false;
    async function loadDevices() {
      try {
        const next = await desktop.getDevices();
        if (!cancelled) setDevices(next);
      } catch {
        // Device names are a best-effort label; history falls back to a short id.
      }
    }
    void loadDevices();
    const offDevices = desktop.onDevicesChanged(() => {
      void loadDevices();
    });
    return () => {
      cancelled = true;
      offDevices();
    };
  }, [bridgeMissing, localReady]);

  useEffect(() => {
    if (!localReady) return;
    const seen = new Set<string>();
    for (const item of history) if (item.origin) seen.add(item.origin);
    for (const item of recent) if (item.origin) seen.add(item.origin);
    if (originFilter) seen.add(originFilter);
    if (seen.size === 0) return;
    setKnownOrigins((current) => {
      const missing = [...seen].filter((origin) => !current.includes(origin));
      return missing.length === 0 ? current : [...current, ...missing];
    });
  }, [localReady, history, recent, originFilter]);

  useEffect(() => {
    if (bridgeMissing || !localReady) return;
    let cancelled = false;
    setHistoryLoading(true);
    const sinceMs = historySinceMs(timeFilter);
    const request = recipientFilter
      ? desktop.getHistorySentTo(recipientFilter.peerID, HISTORY_LIMIT)
      : desktop.getHistory({
          query,
          pinned_only: pinnedOnly,
          limit: HISTORY_LIMIT,
          kind: kindFilter,
          origin: originFilter,
          since_ms: sinceMs,
          exclude_sensitive: excludeSensitive,
        });
    request
      .then((items) => {
        if (cancelled) return;
        let next = items;
        if (recipientFilter) {
          if (pinnedOnly) next = next.filter((item) => item.pinned);
          if (query.trim()) {
            const needle = query.trim().toLowerCase();
            next = next.filter((item) => item.preview.toLowerCase().includes(needle));
          }
          if (kindFilter !== null) next = next.filter((item) => item.kind === kindFilter);
          if (originFilter) next = next.filter((item) => item.origin === originFilter);
          if (sinceMs) next = next.filter((item) => item.received_at_ms >= sinceMs);
          if (excludeSensitive) next = next.filter((item) => !item.sensitive);
          next = next.slice(0, HISTORY_LIMIT);
        }
        setHistory(next);
        setHasMore(!recipientFilter && items.length === HISTORY_LIMIT);
        setGlobalError(null);
      })
      .catch((caught) => {
        if (!cancelled) setGlobalError(errorText(caught));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    query,
    pinnedOnly,
    kindFilter,
    originFilter,
    timeFilter,
    excludeSensitive,
    historyVersion,
    refreshNonce,
    bridgeMissing,
    localReady,
    recipientFilter,
    setGlobalError,
  ]);

  useEffect(() => {
    if (!selectedId || bridgeMissing || !localReady) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    desktop
      .getEvent(selectedId)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((caught) => {
        if (cancelled) return;
        setDetail(null);
        setGlobalError(errorText(caught));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, detailVersion, refreshNonce, bridgeMissing, localReady, setGlobalError]);

  useEffect(() => {
    if (!selectedId || bridgeMissing || !localReady) {
      setDeliveries([]);
      return;
    }
    let cancelled = false;
    desktop
      .getEventDeliveries(selectedId)
      .then((next) => {
        if (!cancelled) setDeliveries(next);
      })
      .catch(() => {
        if (!cancelled) setDeliveries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, detailVersion, refreshNonce, bridgeMissing, localReady]);

  useEffect(() => {
    if (bridgeMissing || !localReady) return;
    const offHistory = desktop.onHistoryChanged(() => {
      void refreshStatusOnly();
      void refreshRecentOnly();
      setHistoryVersion((value) => value + 1);
      if (selectedIdRef.current) setDetailVersion((value) => value + 1);
    });
    return offHistory;
  }, [bridgeMissing, localReady, refreshRecentOnly, refreshStatusOnly]);

  useEffect(() => {
    if (bridgeMissing || !localReady) return;
    let cancelled = false;
    void desktop
      .getHistory({ query: '', pinned_only: true, limit: 9 })
      .then((items) => {
        if (!cancelled) setPinnedQuick(items.slice(0, 9));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridgeMissing, localReady, historyVersion, refreshNonce]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key < '1' || event.key > '9') return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const entry = pinnedQuick[Number(event.key) - 1];
      if (!entry) return;
      event.preventDefault();
      void applyEvent(entry.id);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyEvent is defined below; adding it would recreate the listener every render
  }, [pinnedQuick, busy]);

  async function applyEvent(id: string) {
    const key = `apply:${id}`;
    if (busy === key) return;
    setBusy(key);
    try {
      const updated = await desktop.applyEvent(id);
      setDetail((current) => (current && current.id === id ? { ...current, ...updated, text: current.text } : current));
      setHistory((items) => items.map((item) => (item.id === id ? updated : item)));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function retryDelivery(eventID: string, peerID: string) {
    const key = `retry:${eventID}:${peerID}`;
    if (busy === key) return;
    setBusy(key);
    try {
      await desktop.retryEventDelivery(eventID, peerID);
      showToast(t('hooks:use-history-data.resent-to-the-device-waiting-for-confirmation'), 'success');
      setDetailVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function togglePin(event: HistoryEvent) {
    const key = `pin:${event.id}`;
    if (busy === key) return;
    setBusy(key);
    try {
      const updated = await desktop.setPinned(event.id, !event.pinned);
      setHistory((items) => items.map((item) => (item.id === event.id ? updated : item)));
      setDetail((current) =>
        current && current.id === event.id ? { ...current, ...updated, text: current.text } : current,
      );
      setRecent((items) => items.map((item) => (item.id === event.id ? updated : item)));
      showToast(
        updated.pinned
          ? t('hooks:use-history-data.pinned-this-content-wont-be-cleaned-up-automatically')
          : t('hooks:use-history-data.unpinned'),
        'success',
      );
      void refreshStatusOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function deleteEvent(id: string) {
    const key = `delete:${id}`;
    if (busy === key) return;
    setBusy(key);
    try {
      await desktop.deleteEvent(id);
      setHistory((items) => items.filter((item) => item.id !== id));
      setRecent((items) => items.filter((item) => item.id !== id));
      if (selectedIdRef.current === id) {
        setSelectedId(null);
        setDetail(null);
      }
      showToast(t('hooks:use-history-data.this-record-was-deleted'), 'success');
      void refreshStatusOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function clearHistory() {
    try {
      const result = await desktop.clearHistory();
      if (selectedIdRef.current && detail && !detail.pinned) {
        setSelectedId(null);
        setDetail(null);
      }
      showToast(
        result.removed > 0
          ? t('hooks:use-history-data.cleared-unpinned-records', { count: result.removed, 0: result.removed })
          : t('hooks:use-history-data.there-are-no-unpinned-records-to-clear'),
        'success',
      );
      void refreshStatusOnly();
      void refreshRecentOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  }

  async function loadMore() {
    if (loadingMore || history.length === 0 || recipientFilter) return;
    setLoadingMore(true);
    try {
      const items = await desktop.getHistory({
        query,
        pinned_only: pinnedOnly,
        limit: HISTORY_LIMIT,
        before_ms: history[history.length - 1].received_at_ms,
        kind: kindFilter,
        origin: originFilter,
        since_ms: historySinceMs(timeFilter),
        exclude_sensitive: excludeSensitive,
      });
      setHistory((current) => [...current, ...items]);
      setHasMore(items.length === HISTORY_LIMIT);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setLoadingMore(false);
    }
  }

  async function shareEvent(id: string) {
    setBusy(`share:${id}`);
    try {
      await desktop.shareEvent(id);
      const event = history.find((candidate) => candidate.id === id);
      showToast(
        t(
          event?.sensitive
            ? 'hooks:use-history-data.this-sensitive-record-was-sent-once-future-content-wont-be-sent'
            : 'hooks:use-history-data.sent-this-record-again',
        ),
        'success',
      );
      setHistoryVersion((value) => value + 1);
      setDetailVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  }

  function filterHistoryByRecipient(peerID: string, peerName: string) {
    setRecipientFilter({ peerID, peerName });
    setQuery('');
    setPinnedOnly(false);
  }

  const historyProps: HistoryPanelProps = {
    history,
    selectedId,
    detail,
    deliveries,
    detailLoading,
    loading: historyLoading,
    query,
    pinnedOnly,
    busy,
    hasMore,
    loadingMore,
    onQueryChange: setQuery,
    onPinnedOnlyChange: setPinnedOnly,
    recipientFilterName: recipientFilter?.peerName ?? null,
    onClearRecipientFilter: () => setRecipientFilter(null),
    onFilterRecipient: filterHistoryByRecipient,
    onSelect: setSelectedId,
    onCloseDetail: () => setSelectedId(null),
    onApply: (id) => applyEvent(id),
    onTogglePin: (event) => togglePin(event),
    onDelete: deleteEvent,
    onRetryDelivery: (eventID, peerID) => retryDelivery(eventID, peerID),
    onShare: (id) => shareEvent(id),
    kindFilter,
    onKindFilterChange: setKindFilter,
    originFilter,
    originOptions: Array.from(new Set([originFilter, ...knownOrigins].filter(Boolean))),
    originLabels: Object.fromEntries(devices.map((device) => [device.device_id, device.name])),
    localDeviceId,
    onOriginFilterChange: setOriginFilter,
    timeFilter,
    onTimeFilterChange: setTimeFilter,
    excludeSensitive,
    onExcludeSensitiveChange: setExcludeSensitive,
    onClear: clearHistory,
    onLoadMore: () => void loadMore(),
  };

  return { historyProps };
}
