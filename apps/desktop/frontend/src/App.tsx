import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, errorText, hasDesktopBridge } from "./lib/bridge";
import type {
  DesktopSettings,
  DesktopStatus,
  HistoryDetail,
  HistoryEvent,
  PageKey,
  SettingsUpdate,
  ToastTone,
} from "./lib/types";
import { buttonPrimary, buttonSecondary } from "./lib/ui";
import { cn } from "./lib/cn";
import { Icon } from "./components/Icon";
import { Sidebar } from "./components/Sidebar";
import { Toast, type ToastState } from "./components/Toast";
import { WindowTitleBar } from "./components/WindowTitleBar";
import { OverviewPage } from "./pages/OverviewPage";
import { HistoryPage } from "./pages/HistoryPage";
import { FileHistoryPage } from "./pages/FileHistoryPage";
import { DevicesPage } from "./pages/DevicesPage";
import { SettingsPage } from "./pages/SettingsPage";

const HISTORY_LIMIT = 200;
const RECENT_LIMIT = 5;

const pageTitles: Record<PageKey, string> = {
  overview: "本机总览",
  history: "剪贴板历史",
  files: "文件历史",
  devices: "设备",
  settings: "设置",
};

function captureReason(reason: string): { message: string; tone: ToastTone } {
  switch (reason) {
    case "sensitive":
      return { message: "系统把这个剪贴板条目标记为敏感，已跳过收录。", tone: "info" };
    case "empty":
      return { message: "剪贴板里没有可收录的文本。", tone: "info" };
    case "too_large":
      return { message: "剪贴板内容超过了允许捕获的大小，已跳过。", tone: "info" };
    case "changing":
      return { message: "剪贴板正在变化，请再试一次。", tone: "info" };
    case "paused":
      return { message: "当前处于暂停状态，没有读取新的剪贴板内容。", tone: "info" };
    case "unavailable":
      return { message: "当前系统剪贴板暂不可用。", tone: "danger" };
    case "unchanged":
      return { message: "剪贴板内容没有变化。", tone: "info" };
    default:
      return { message: "这次没有捕获到新的内容。", tone: "info" };
  }
}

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
    <header className="flex h-[66px] shrink-0 items-center justify-between gap-5 border-b border-line/70 bg-paper/75 px-9 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-2.5 text-[12px]">
        <span className="font-semibold tracking-[0.16em] text-ink-soft">NECTON</span>
        <span className="text-faint">/</span>
        <span className="truncate text-muted">{pageTitles[page]}</span>
        <span className="ml-2 hidden items-center gap-1.5 rounded-full border border-line bg-paper-raised px-2.5 py-0.5 text-[10px] text-muted sm:inline-flex">
          <span className={cn("size-1.5 rounded-full", dot)} />
          {label}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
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
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [recent, setRecent] = useState<HistoryEvent[]>([]);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [query, setQuery] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(() => !hasDesktopBridge());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [detailVersion, setDetailVersion] = useState(0);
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
  }, [page]);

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
        const [nextStatus, nextSettings, nextRecent] = await Promise.all([
          desktop.getStatus(),
          desktop.getSettings(),
          desktop.getHistory({ limit: RECENT_LIMIT }),
        ]);
        if (cancelled) return;
        setStatus(nextStatus);
        setSettings(nextSettings);
        setRecent(nextRecent);
        setGlobalError(null);
        setBridgeMissing(false);
      } catch (caught) {
        if (cancelled) return;
        const message = errorText(caught);
        if (message.includes("未连接到桌面后端")) {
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
    if (bridgeMissing) return;
    let cancelled = false;
    setHistoryLoading(true);
    desktop
      .getHistory({ query, pinned_only: pinnedOnly, limit: HISTORY_LIMIT })
      .then((items) => {
        if (cancelled) return;
        setHistory(items);
        setHasMore(items.length === HISTORY_LIMIT);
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
  }, [query, pinnedOnly, historyVersion, bridgeMissing]);

  useEffect(() => {
    if (!selectedId || bridgeMissing) {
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
  }, [selectedId, detailVersion, bridgeMissing]);

  useEffect(() => {
    if (bridgeMissing) return;
    const offStatus = desktop.onStatusChanged(() => {
      void refreshStatusOnly();
    });
    const offHistory = desktop.onHistoryChanged(() => {
      void refreshStatusOnly();
      void refreshRecentOnly();
      setHistoryVersion((value) => value + 1);
      if (selectedIdRef.current) setDetailVersion((value) => value + 1);
    });
    return () => {
      offStatus();
      offHistory();
    };
  }, [bridgeMissing, refreshRecentOnly, refreshStatusOnly]);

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

  function navigate(next: PageKey) {
    setPage(next);
  }

  function openEvent(id: string) {
    setQuery("");
    setPinnedOnly(false);
    setSelectedId(id);
    setPage("history");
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
      showToast(`已暂停 ${minutes} 分钟，届时会恢复监听。`, "success");
    } catch (caught) {
      showToast(errorText(caught), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function captureCurrent() {
    if (busy === "capture") return;
    setBusy("capture");
    try {
      const result = await desktop.captureCurrent();
      if (result.captured) {
        showToast("已把当前剪贴板收入本机历史。", "success");
        setGlobalError(null);
        if (result.event && page === "history") setSelectedId(result.event.id);
        void refreshStatusOnly();
        void refreshRecentOnly();
        setHistoryVersion((value) => value + 1);
      } else {
        const mapped = captureReason(result.reason);
        showToast(mapped.message, mapped.tone);
        void refreshStatusOnly();
      }
    } catch (caught) {
      showToast(errorText(caught), "danger");
      void refreshStatusOnly();
    } finally {
      setBusy(null);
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
    if (loadingMore || history.length === 0) return;
    setLoadingMore(true);
    try {
      const items = await desktop.getHistory({
        query,
        pinned_only: pinnedOnly,
        limit: HISTORY_LIMIT,
        before_ms: history[history.length - 1].received_at_ms,
      });
      setHistory((current) => [...current, ...items]);
      setHasMore(items.length === HISTORY_LIMIT);
    } catch (caught) {
      showToast(errorText(caught), "danger");
    } finally {
      setLoadingMore(false);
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
      <div className="relative z-10 flex h-full min-h-0 flex-col">
        <WindowTitleBar />
        <div className="min-h-0 flex-1">
          <FullScreenState
            title="需要在桌面应用中打开"
            description="这是 Necto 的 Wails 前端。请使用 `wails dev` 或已构建的 necto-desktop 启动；在普通浏览器里没有可用的本机后端，因此不会显示任何虚构数据。"
            action={{
              label: "重新检测",
              onClick: () => {
                if (!hasDesktopBridge()) {
                  showToast("仍然没有检测到 Wails 后端。", "danger");
                  return;
                }
                setBridgeMissing(false);
                reloadEverything();
              },
            }}
          />
        </div>
      </div>
    );
  }

  if (!loading && !status && fatalError) {
    return (
      <div className="relative z-10 flex h-full min-h-0 flex-col">
        <WindowTitleBar />
        <div className="min-h-0 flex-1">
          <FullScreenState
            title="Necto 暂时没有回声"
            description={fatalError}
            action={{ label: "再试一次", onClick: handleRefresh }}
          />
        </div>
      </div>
    );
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
          onNavigate={navigate}
          onTogglePause={() => void togglePause()}
          onPauseFor={(minutes) => void pauseFor(minutes)}
          onCapture={() => void captureCurrent()}
          onOpenEvent={openEvent}
        />
      );
    } else if (page === "history") {
      content = (
        <HistoryPage
          history={history}
          selectedId={selectedId}
          detail={detail}
          detailLoading={detailLoading}
          loading={historyLoading}
          query={query}
          pinnedOnly={pinnedOnly}
          busy={busy}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onQueryChange={setQuery}
          onPinnedOnlyChange={setPinnedOnly}
          onSelect={setSelectedId}
          onApply={(id) => void applyEvent(id)}
          onTogglePin={(event) => void togglePin(event)}
          onDelete={(id) => void deleteEvent(id)}
          onClear={clearHistory}
          onCapture={() => void captureCurrent()}
          onLoadMore={() => void loadMore()}
        />
      );
    } else if (page === "files") {
      content = (
        <FileHistoryPage
          downloadDir={settings.download_dir}
          canSend={status.paired}
          refreshToken={refreshNonce}
          onOpenSettings={() => navigate("settings")}
          onToast={showToast}
        />
      );
    } else if (page === "devices") {
      content = <DevicesPage status={status} onRefreshStatus={refreshStatusOnly} />;
    } else {
      content = (
        <SettingsPage
          settings={settings}
          trayAvailable={status.tray_available}
          onSave={saveSettings}
          onChooseDirectory={desktop.chooseDownloadDirectory}
        />
      );
    }
  }

  return (
    <div className="relative z-10 flex h-full min-h-0 flex-col">
      <WindowTitleBar platform={status?.platform} trayAvailable={status?.tray_available} />
      <div className="flex min-h-0 flex-1">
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
              ) : (
                <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                  <Icon name="spinner" size={24} className="animate-spin text-vermilion" />
                  <p className="mt-4 font-display text-[22px] font-semibold text-ink">正在整理线头…</p>
                  <p className="mt-1 text-[12px] text-muted">读取本机剪贴板历史与设置。</p>
                </div>
              )}
            </div>
          </main>
        </div>
      </div>
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
