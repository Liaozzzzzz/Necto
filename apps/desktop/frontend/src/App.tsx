import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, errorText, hasDesktopBridge } from "./lib/bridge";
import type {
  DesktopDelivery,
  DesktopDevice,
  DesktopNotification,
  DesktopSettings,
  DesktopStatus,
  HistoryDetail,
  HistoryEvent,
  HistorySection,
  PageKey,
  SettingsUpdate,
  ToastTone,
} from "./lib/types";
import { buttonPrimary, buttonSecondary } from "./lib/ui";
import { cn } from "./lib/cn";
import { Icon } from "./components/Icon";
import { Sidebar } from "./components/Sidebar";
import { Toast, type ToastState } from "./components/Toast";
import { WindowChromeOverlay, WindowControls } from "./components/WindowChrome";
import { OverviewPage } from "./pages/OverviewPage";
import { SendPage } from "./pages/SendPage";
import { HistoryHubPage } from "./pages/HistoryHubPage";
import { FoldersPage } from "./pages/FoldersPage";
import { DevicesPage } from "./pages/DevicesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ConnectionGate } from "./pages/ConnectionGate";

const HISTORY_LIMIT = 200;
const RECENT_LIMIT = 5;

function historySinceMs(range: "all" | "today" | "7d" | "30d"): number {
  if (range === "all") return 0;
  const now = new Date();
  if (range === "today") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.getTime();
  }
  const days = range === "7d" ? 7 : 30;
  return now.getTime() - days * 24 * 60 * 60 * 1000;
}

const pageTitles: Record<PageKey, string> = {
  overview: "本机总览",
  send: "主动发送",
  history: "历史",
  folders: "文件夹同步",
  devices: "设备",
  settings: "设置",
};

function TopBar({
  page,
  status,
  busy,
  refreshing,
  onTogglePause,
  onRefresh,
}: {
  page: PageKey;
  status: DesktopStatus | null;
  busy: string | null;
  refreshing: boolean;
  onTogglePause: () => void;
  onRefresh: () => void;
}) {
  let dot = "bg-faint";
  let label = "读取中";
  if (status) {
    if (status.paused) {
      dot = "bg-gold";
      label = "已暂停";
    } else if (!status.clipboard_enabled) {
      dot = "bg-faint";
      label = "监听已关闭";
    } else if (status.last_error) {
      dot = "bg-vermilion";
      label = "监听异常";
    } else if (status.clipboard_watching) {
      dot = "bg-moss";
      label = "正在监听";
    } else {
      label = "准备中";
    }
  }
  return (
    <header
      className="drag-region flex h-[66px] shrink-0 select-none items-center justify-between gap-5 border-b border-line/70 bg-paper/75 px-9 backdrop-blur-sm"
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        desktop.toggleMaximiseWindow();
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5 text-[12px]">
        <span className="font-semibold tracking-[0.16em] text-ink-soft">Necto</span>
        <span className="text-faint">/</span>
        <span className="truncate text-muted">{pageTitles[page]}</span>
        <span className="ml-2 hidden items-center gap-1.5 rounded-full border border-line bg-paper-raised px-2.5 py-0.5 text-[10px] text-muted sm:inline-flex">
          <span className={cn("size-1.5 rounded-full", dot)} />
          {label}
        </span>
      </div>
      <div className="no-drag flex shrink-0 items-center gap-2">
        <button
          type="button"
          className={buttonSecondary}
          disabled={!status || busy === "pause"}
          onClick={onTogglePause}
          title={status?.paused ? "恢复剪贴板监听" : "暂停剪贴板监听"}
        >
          <Icon name={status?.paused ? "play" : "pause"} size={13} />
          {status?.paused ? "恢复监听" : "暂停监听"}
        </button>
        <button
          type="button"
          aria-label="刷新状态"
          title="刷新状态"
          onClick={onRefresh}
          disabled={refreshing}
          className="grid size-[38px] place-items-center rounded-xl border border-line-strong bg-paper-raised text-muted transition hover:border-pine-700/40 hover:text-ink disabled:opacity-50"
        >
          <Icon name="refresh" size={16} className={refreshing ? "animate-spin" : ""} />
        </button>
        <WindowControls platform={status?.platform} trayAvailable={status?.tray_available} />
      </div>
    </header>
  );
}

function FullScreenState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: { label: string; onClick: () => void };
}) {
  return (
    <div className="grid h-full place-items-center bg-paper px-8">
      <div className="max-w-[460px] rounded-[26px] border border-line bg-paper-raised p-8 text-center shadow-card">
        <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-vermilion-soft text-vermilion-dark">
          <Icon name="alert" size={25} />
        </span>
        <h1 className="mt-5 font-display text-[30px] font-semibold tracking-[-0.035em] text-ink">{title}</h1>
        <p className="mt-2.5 text-[13px] leading-relaxed text-muted">{description}</p>
        <button type="button" className={cn(buttonPrimary, "mt-6")} onClick={action.onClick}>
          {action.label}
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<PageKey>("overview");
  const [historySection, setHistorySection] = useState<HistorySection>("clipboard");
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [recent, setRecent] = useState<HistoryEvent[]>([]);
  const [pinnedQuick, setPinnedQuick] = useState<HistoryEvent[]>([]);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [devices, setDevices] = useState<DesktopDevice[]>([]);
  const [knownOrigins, setKnownOrigins] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [kindFilter, setKindFilter] = useState<number | null>(null);
  const [originFilter, setOriginFilter] = useState("");
  const [timeFilter, setTimeFilter] = useState<"all" | "today" | "7d" | "30d">("all");
  const [excludeSensitive, setExcludeSensitive] = useState(false);
  const [recipientFilter, setRecipientFilter] = useState<{ peerID: string; peerName: string } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [deliveries, setDeliveries] = useState<DesktopDelivery[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<DesktopNotification[]>([]);
  const [notificationDraft, setNotificationDraft] = useState("");
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(() => !hasDesktopBridge());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [detailVersion, setDetailVersion] = useState(0);
  const [sendDraft, setSendDraft] = useState("");
  const mainRef = useRef<HTMLElement | null>(null);
  const selectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const showToast = useCallback((message: string, tone: ToastTone = "info") => {
    setToast({ id: Date.now() + Math.random(), message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [page, historySection]);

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

  useEffect(() => {
    if (!status?.paused || !status.paused_until_ms) return;
    const delay = Math.max(0, status.paused_until_ms - Date.now()) + 250;
    const timer = window.setTimeout(() => {
      void refreshStatusOnly();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [status?.paused, status?.paused_until_ms, refreshStatusOnly]);

  useEffect(() => {
    // A LAN-only join can flip status.paired through the status event before
    // the connection gate's onConnected callback triggers a full reload.
    // Without this, status is paired while settings stays null and the shell
    // is stuck on "正在载入…". Retry the settings load once a paired status
    // exists without content; a real error is surfaced by the load itself.
    if (status?.paired && !settings && !loading && !fatalError) {
      reloadEverything();
    }
  }, [status?.paired, settings, loading, fatalError]);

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
        // An unpaired desktop is only a connection entry. Do not read settings,
        // history or subscribe to anything else until the server is connected.
        if (!nextStatus.paired) {
          setSettings(null);
          setRecent([]);
          setDevices([]);
          setKnownOrigins([]);
          setGlobalError(null);
          setBridgeMissing(false);
          return;
        }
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
        if (message.includes("未连接到本机服务")) {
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

  useEffect(() => {
    if (bridgeMissing || !status?.paired) return;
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
  }, [bridgeMissing, status?.paired]);

  useEffect(() => {
    if (!status?.paired) return;
    const seen = new Set<string>();
    for (const item of history) if (item.origin) seen.add(item.origin);
    for (const item of recent) if (item.origin) seen.add(item.origin);
    if (originFilter) seen.add(originFilter);
    if (seen.size === 0) return;
    setKnownOrigins((current) => {
      const missing = [...seen].filter((origin) => !current.includes(origin));
      return missing.length === 0 ? current : [...current, ...missing];
    });
  }, [status?.paired, history, recent, originFilter]);

  useEffect(() => {
    if (bridgeMissing || !status?.paired) return;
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
  }, [query, pinnedOnly, kindFilter, originFilter, timeFilter, excludeSensitive, historyVersion, bridgeMissing, status?.paired, recipientFilter]);

  useEffect(() => {
    if (!selectedId || bridgeMissing || !status?.paired) {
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
  }, [selectedId, detailVersion, bridgeMissing, status?.paired]);

  useEffect(() => {
    if (!selectedId || bridgeMissing || !status?.paired) {
      setDeliveries([]);
      return;
    }
    let cancelled = false;
    desktop.getEventDeliveries(selectedId)
      .then((next) => { if (!cancelled) setDeliveries(next); })
      .catch(() => { if (!cancelled) setDeliveries([]); });
    return () => { cancelled = true; };
  }, [selectedId, detailVersion, bridgeMissing, status?.paired]);

  useEffect(() => {
    if (bridgeMissing) return;
    return desktop.onStatusChanged(() => {
      void refreshStatusOnly();
    });
  }, [bridgeMissing, refreshStatusOnly]);

  useEffect(() => {
    if (bridgeMissing || !status?.paired) return;
    const offHistory = desktop.onHistoryChanged(() => {
      void refreshStatusOnly();
      void refreshRecentOnly();
      setHistoryVersion((value) => value + 1);
      if (selectedIdRef.current) setDetailVersion((value) => value + 1);
    });
    return offHistory;
  }, [bridgeMissing, status?.paired, refreshRecentOnly, refreshStatusOnly]);

  useEffect(() => {
    if (bridgeMissing || !status?.paired) return;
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
  }, [bridgeMissing, status?.paired]);

  const activeNotification = notifications[0] ?? null;

  useEffect(() => {
    setNotificationDraft("");
    setNotificationError(null);
  }, [activeNotification?.id]);

  useEffect(() => {
    if (bridgeMissing || !status?.paired) return;
    let cancelled = false;
    desktop
      .getHistory({ query: "", pinned_only: true, limit: 9 })
      .then((items) => {
        if (!cancelled) setPinnedQuick(items.slice(0, 9));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridgeMissing, status?.paired, historyVersion]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key < "1" || event.key > "9") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      const entry = pinnedQuick[Number(event.key) - 1];
      if (!entry) return;
      event.preventDefault();
      void applyEvent(entry.id);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pinnedQuick, busy]);

  function dismissNotification() {
    setNotifications((previous) => previous.slice(1));
  }

  async function replyNotification() {
    if (!activeNotification || notificationBusy || !notificationDraft.trim()) return;
    setNotificationBusy(true);
    setNotificationError(null);
    try {
      await desktop.replyNotification(
        activeNotification.id,
        activeNotification.origin,
        notificationDraft.trim(),
      );
      setNotifications((previous) => previous.slice(1));
      showToast("已把回复发回手机。", "success");
    } catch (caught) {
      setNotificationError(errorText(caught));
    } finally {
      setNotificationBusy(false);
    }
  }

  function reloadEverything() {
    setGlobalError(null);
    setRefreshNonce((value) => value + 1);
    setHistoryVersion((value) => value + 1);
    if (selectedIdRef.current) setDetailVersion((value) => value + 1);
  }

  function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    reloadEverything();
  }

  function navigate(next: PageKey, section?: HistorySection) {
    if (next === "history" && section) setHistorySection(section);
    setPage(next);
  }

  function openEvent(id: string) {
    setQuery("");
    setPinnedOnly(false);
    setRecipientFilter(null);
    setSelectedId(id);
    setHistorySection("clipboard");
    setPage("history");
  }

  function filterHistoryByRecipient(peerID: string, peerName: string) {
    setRecipientFilter({ peerID, peerName });
    setQuery("");
    setPinnedOnly(false);
  }

  async function togglePause() {
    if (!status || busy === "pause") return;
    setBusy("pause");
    try {
      const next = await desktop.setPaused(!status.paused);
      setStatus(next);
      showToast(next.paused ? "剪贴板监听已暂停。" : "剪贴板监听已恢复。", "success");
    } catch (caught) {
      showToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function pauseFor(minutes: number) {
    if (busy === "pause") return;
    setBusy("pause");
    try {
      const next = await desktop.pauseFor(minutes);
      setStatus(next);
      showToast(`已暂停剪贴板监听 ${minutes} 分钟，届时会自动恢复。`, "success");
    } catch (caught) {
      showToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function pauseReconnect(minutes: number): Promise<DesktopStatus> {
    try {
      const next = await desktop.pauseReconnect(minutes);
      setStatus(next);
      showToast(`已暂停自动重连 ${minutes} 分钟。`, "success");
      return next;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, "danger");
      throw new Error(message);
    }
  }

  async function resumeReconnect(): Promise<DesktopStatus> {
    try {
      const next = await desktop.resumeReconnect();
      setStatus(next);
      showToast("已恢复自动重连。", "success");
      return next;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, "danger");
      throw new Error(message);
    }
  }

  async function applyEvent(id: string) {
    const key = `apply:${id}`;
    if (busy === key) return;
    setBusy(key);
    try {
      const updated = await desktop.applyEvent(id);
      setDetail((current) =>
        current && current.id === id ? { ...current, ...updated, text: current.text } : current,
      );
      setHistory((items) => items.map((item) => (item.id === id ? updated : item)));
      showToast("已放回系统剪贴板，切换到其他应用后粘贴即可。", "success");
    } catch (caught) {
      showToast(errorText(caught), "danger");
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
      showToast("已重新发送到该设备，等待对方确认。", "success");
      setDetailVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), "danger");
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
      showToast(updated.pinned ? "已置顶，这条内容不会被自动清理。" : "已取消置顶。", "success");
      void refreshStatusOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), "danger");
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
      showToast("已删除这条记录。", "success");
      void refreshStatusOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), "danger");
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
        result.removed > 0 ? `已清空 ${result.removed} 条未置顶记录。` : "没有需要清空的未置顶记录。",
        "success",
      );
      void refreshStatusOnly();
      void refreshRecentOnly();
      setHistoryVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), "danger");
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
      showToast(errorText(caught), "danger");
    } finally {
      setLoadingMore(false);
    }
  }

  async function shareEvent(id: string) {
    setBusy(`share:${id}`);
    try {
      await desktop.shareEvent(id);
      showToast("已发送这条敏感记录；仅本次发送，不会自动发送以后的内容。", "success");
      setHistoryVersion((value) => value + 1);
      setDetailVersion((value) => value + 1);
    } catch (caught) {
      showToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function saveSettings(input: SettingsUpdate): Promise<DesktopSettings> {
    try {
      const updated = await desktop.updateSettings(input);
      setSettings(updated);
      await refreshStatusOnly();
      showToast("设置已保存并立即生效。", "success");
      return updated;
    } catch (caught) {
      const message = errorText(caught);
      showToast(message, "danger");
      throw new Error(message);
    }
  }

  if (bridgeMissing) {
    return (
      <div className="relative z-10 h-full min-h-0">
        <WindowChromeOverlay />
        <FullScreenState
          title="需要在桌面应用中打开"
          description="请从 Necto 桌面应用打开。浏览器中无法访问本机剪贴板、设置和同步功能。"
          action={{
            label: "重新检测",
            onClick: () => {
              if (!hasDesktopBridge()) {
                showToast("仍无法连接本机服务。请确认 Necto 正在运行，然后重试。", "danger");
                return;
              }
              setBridgeMissing(false);
              reloadEverything();
            },
          }}
        />
      </div>
    );
  }

  if (!loading && !status && fatalError) {
    return (
      <div className="relative z-10 h-full min-h-0">
        <WindowChromeOverlay />
        <FullScreenState
          title="无法连接本机服务"
          description={fatalError}
          action={{ label: "再试一次", onClick: handleRefresh }}
        />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="relative z-10 grid h-full min-h-0 place-items-center bg-paper px-8">
        <WindowChromeOverlay />
        <div className="flex flex-col items-center text-center">
          <Icon name="spinner" size={24} className="animate-spin text-vermilion" />
          <p className="mt-4 font-display text-[22px] font-semibold text-ink">正在载入…</p>
          <p className="mt-1 text-[12px] text-muted">正在读取本机状态。</p>
        </div>
      </div>
    );
  }

  if (!status.paired) {
    return <ConnectionGate status={status} onConnected={reloadEverything} />;
  }

  const contentReady = status && settings;
  let content = null;
  if (contentReady) {
    if (page === "overview") {
      content = (
        <OverviewPage
          status={status}
          recent={recent}
          busy={busy}
          onNavigate={(next) => navigate(next, next === "history" ? "clipboard" : undefined)}
          onTogglePause={() => void togglePause()}
          onPauseFor={(minutes) => void pauseFor(minutes)}
          onOpenEvent={openEvent}
        />
      );
    } else if (page === "send") {
      content = (
        <SendPage
          status={status}
          draft={sendDraft}
          onDraftChange={setSendDraft}
          onToast={showToast}
          onViewFileHistory={() => navigate("history", "files")}
        />
      );
    } else if (page === "history") {
      content = (
        <HistoryHubPage
          section={historySection}
          onSectionChange={setHistorySection}
          clipboard={{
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
            onApply: (id) => void applyEvent(id),
            onTogglePin: (event) => void togglePin(event),
            onDelete: deleteEvent,
            onRetryDelivery: (eventID, peerID) => void retryDelivery(eventID, peerID),
            onShare: (id) => void shareEvent(id),
            kindFilter,
            onKindFilterChange: setKindFilter,
            originFilter,
            originOptions: Array.from(new Set([originFilter, ...knownOrigins].filter(Boolean))),
            originLabels: Object.fromEntries(devices.map((device) => [device.device_id, device.name])),
            localDeviceId: status.device_id,
            onOriginFilterChange: setOriginFilter,
            timeFilter,
            onTimeFilterChange: setTimeFilter,
            excludeSensitive,
            onExcludeSensitiveChange: setExcludeSensitive,
            onClear: clearHistory,
            onLoadMore: () => void loadMore(),
          }}
          files={{
            refreshToken: refreshNonce,
            onToast: showToast,
          }}
        />
      );
    } else if (page === "folders") {
      content = <FoldersPage onToast={showToast} />;
    } else if (page === "devices") {
      content = <DevicesPage status={status} onRefreshStatus={refreshStatusOnly} onToast={showToast} />;
    } else {
      content = (
        <SettingsPage
          settings={settings}
          status={status}
          trayAvailable={status.tray_available}
          onSave={saveSettings}
          onChooseDirectory={desktop.chooseDownloadDirectory}
          onPauseReconnect={pauseReconnect}
          onResumeReconnect={resumeReconnect}
        />
      );
    }
  }

  return (
    <div className="relative z-10 flex h-full min-h-0">
      <Sidebar page={page} onNavigate={navigate} status={status} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          page={page}
          status={status}
          busy={busy}
          refreshing={refreshing}
          onTogglePause={() => void togglePause()}
          onRefresh={handleRefresh}
        />
        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto px-9 py-7">
          <div className="mx-auto w-full max-w-[1130px]">
            {globalError && (
              <div
                role="alert"
                className="mb-5 flex items-start justify-between gap-4 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-[12px] text-danger"
              >
                <div className="flex items-start gap-2.5">
                  <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                  <span className="break-words">{globalError}</span>
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:bg-danger/10"
                  onClick={handleRefresh}
                >
                  重试
                </button>
              </div>
            )}
            {contentReady ? (
              content
            ) : fatalError ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                <Icon name="alert" size={24} className="text-danger" />
                <p className="mt-4 font-display text-[20px] font-semibold text-ink">加载失败</p>
                <p className="mt-1 max-w-[540px] text-[12px] leading-relaxed text-muted">{fatalError}</p>
                <button type="button" className={cn(buttonSecondary, "mt-4")} onClick={handleRefresh}>
                  重试
                </button>
              </div>
            ) : (
              <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                <Icon name="spinner" size={24} className="animate-spin text-vermilion" />
                <p className="mt-4 font-display text-[22px] font-semibold text-ink">正在载入…</p>
                <p className="mt-1 text-[12px] text-muted">读取本机剪贴板历史与设置。</p>
              </div>
            )}
          </div>
        </main>
      </div>
      {activeNotification && (
        <div
          role="dialog"
          aria-label="手机通知"
          className="fixed bottom-5 right-5 z-[220] w-[362px] max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-paper-raised p-4 shadow-float"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-[0.12em] text-faint">
                NOTIFICATION · 手机通知
              </p>
              <p className="mt-1 truncate text-[12px] font-semibold text-ink-soft">
                {activeNotification.app_name}
                <span className="ml-1.5 text-[10px] font-normal text-faint">
                  来自 {activeNotification.origin_name || activeNotification.origin.slice(0, 8)}
                </span>
              </p>
            </div>
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-muted transition hover:bg-paper-deep"
              onClick={dismissNotification}
            >
              关闭
            </button>
          </div>
          {activeNotification.title && (
            <p className="mt-3 text-[13px] font-semibold text-ink">{activeNotification.title}</p>
          )}
          {activeNotification.text && (
            <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink-soft">
              {activeNotification.text}
            </p>
          )}
          {activeNotification.replyable ? (
            <div className="mt-3 border-t border-line/60 pt-3">
              <textarea
                aria-label="回复这条通知"
                className="min-h-[64px] w-full resize-y rounded-xl border border-line-strong bg-paper px-3 py-2 text-[12px] text-ink outline-none focus:border-vermilion/60 focus:ring-2 focus:ring-vermilion/10"
                value={notificationDraft}
                onChange={(event) => setNotificationDraft(event.target.value)}
                placeholder="输入回复内容…"
                disabled={notificationBusy}
              />
              {notificationError && (
                <p role="alert" className="mt-2 text-[11px] text-danger">{notificationError}</p>
              )}
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-[10px] text-faint">
                  {notifications.length > 1 ? `还有 ${notifications.length - 1} 条通知` : "回复会加密发回手机"}
                </span>
                <button
                  type="button"
                  className={buttonPrimary}
                  onClick={() => void replyNotification()}
                  disabled={notificationBusy || !notificationDraft.trim()}
                >
                  {notificationBusy ? "正在发送…" : "回复"}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex items-center justify-between border-t border-line/60 pt-3 text-[10px] text-faint">
              <span>{notifications.length > 1 ? `还有 ${notifications.length - 1} 条通知` : "此通知不支持直接回复"}</span>
              <span>来自手机通知</span>
            </div>
          )}
        </div>
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
