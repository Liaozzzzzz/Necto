import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { cn } from "@/lib/cn";
import type { HistoryPanelProps } from "@/lib/content";
import type {
  DesktopStatus,
  FileHistoryItem,
  HistoryEvent,
  ToastTone,
} from "@/lib/types";
import { ConfirmModal } from "@/components/confirm-modal";
import { Modal } from "@/components/modal";
import { TaskManagerModal } from "@/pages/content/components/task-manager-modal";
import { taskCategoryForClip, taskCategoryForFile, type TaskCategory } from "@/lib/tasks";
import { DetailPanel, type ContentDetailTarget, type DetailPanelData } from "@/pages/content/components/detail-panel";
import { DetailPanelContext } from "@/pages/content/components/detail-panel/context";
import { useHistoryData } from "@/hooks/useHistoryData";
import { ContentHeader } from "@/pages/content/components/content-header";
import { ContentTimeline, type ContentRow } from "@/pages/content/components/content-timeline";
import { ContentFilters, type ChipKey } from "@/pages/content/components/content-filters";
import { useFileHistory } from "@/pages/content/hooks/useFileHistory";
import { useContentSend } from "@/pages/content/hooks/useContentSend";
import { useTranslation } from "react-i18next";

/** The list column keeps at least this width, or the detail moves into a side sheet. */
const CONTENT_LIST_MIN_WIDTH = 520;
/** Inline detail column width: wide enough for the delivery table to stay readable. */
const CONTENT_DETAIL_WIDTH = 640;
const CONTENT_DETAIL_GAP = 16;
const INLINE_DETAIL_MIN_WIDTH = CONTENT_LIST_MIN_WIDTH + CONTENT_DETAIL_WIDTH + CONTENT_DETAIL_GAP;
const DETAIL_DRAWER_TITLE_ID = "content-detail-drawer-title";

const clipTs = (event: HistoryEvent) => event.received_at_ms || event.created_at_ms;
const fileTs = (item: FileHistoryItem) => item.updated_at_ms || item.created_at_ms;

/** One-shot commands issued from the global command palette. */
export type ContentCommandKind = "compose" | "clipboard" | "files" | "search";

interface ContentViewProps {
  status: DesktopStatus;
  draft: string;
  onDraftChange: (text: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
  history: HistoryPanelProps;
  refreshToken: number;
  /** Effective outgoing-file retry budget for task details. */
  fileRetryCount?: number;
  /** Set when another view requests opening one clipboard record. */
  clipFocus?: { id: string; token: number } | null;
  /** A fresh token runs the command once (open composer / send clipboard / pick files). */
  command?: { kind: ContentCommandKind; token: number } | null;
  /** Called once the one-shot command has been consumed so a remount does not replay it. */
  onCommandHandled?: () => void;
}

/**
 * The content page merges clipboard records and file transfers into a single
 * time-ordered list — mirroring the mobile app's content tab — and shows a
 * per-entry detail panel (text/image/HTML previews and delivery ledger for
 * clipboard items; progress, per-recipient targets and saved paths for
 * transfers). Sending text/files lives on the same page.
 */
export interface ContentPageProps extends Omit<ContentViewProps, "history"> {
  recent: HistoryEvent[];
  setRecent: Dispatch<SetStateAction<HistoryEvent[]>>;
  bridgeMissing: boolean;
  localReady: boolean;
  refreshStatusOnly: () => Promise<void>;
  refreshRecentOnly: () => Promise<void>;
  setGlobalError: (message: string | null) => void;
}

/**
 * Content route. The clipboard history data hook lives here (not in App), so
 * the page owns its filters, pagination, selected detail and actions. App only
 * passes the shared app-level status/services this hook needs.
 */
export function ContentPage(props: ContentPageProps) {
  const historyData = useHistoryData({
    bridgeMissing: props.bridgeMissing,
    localReady: props.localReady,
    refreshNonce: props.refreshToken,
    localDeviceId: props.status.device_id,
    recent: props.recent,
    setRecent: props.setRecent,
    showToast: props.onToast,
    refreshStatusOnly: props.refreshStatusOnly,
    refreshRecentOnly: props.refreshRecentOnly,
    setGlobalError: props.setGlobalError,
  });
  return <ContentView {...props} history={historyData.historyProps} />;
}

export function ContentView({ status, draft, onDraftChange, onToast, history, refreshToken, fileRetryCount, clipFocus, command, onCommandHandled }: ContentViewProps) {
  const { t: tr } = useTranslation();
  const [chip, setChip] = useState<ChipKey>("all");
  const [search, setSearch] = useState("");
  const [taskManagerOpen, setTaskManagerOpen] = useState(false);

  const [fileQuery, setFileQuery] = useState("");
  const [detailTarget, setDetailTarget] = useState<ContentDetailTarget | null>(null);
  const [pendingClipDelete, setPendingClipDelete] = useState<HistoryEvent | null>(null);
  const [deletingClip, setDeletingClip] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  // Measured list/detail container width; null until the browser can measure it
  // (tests and the first render treat the page as wide enough for inline detail).
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = layoutRef.current;
    if (!node) return;
    const measure = () => setLayoutWidth(node.clientWidth > 0 ? node.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const canSend = status.paired;
  const {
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
  } = useContentSend({ canSend, draft, onDraftChange, onToast });
  // Origin/recipient filters only narrow clipboard records; transfers hide.
  const showFiles = !history.recipientFilterName && !history.originFilter;

  // Categories are applied after fetching: link/color are derived from clip
  // text and file rows use the same taxonomy as the mobile content tab.
  useEffect(() => {
    history.onKindFilterChange?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chip]);

  // Deep link: notifications/overview opening one clipboard record.
  useEffect(() => {
    if (clipFocus) {
      setChip("all");
      setSearch("");
      history.onQueryChange("");
      history.onPinnedOnlyChange(false);
      history.onClearRecipientFilter();
      history.onSelect(clipFocus.id);
      setDetailTarget({ kind: "clip", id: clipFocus.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipFocus?.token]);

  // Clipboard selection also travels through useHistoryData (the overview and
  // notifications can open a record). Keep one detail target in sync with it.
  useEffect(() => {
    if (history.selectedId) {
      setDetailTarget((current) =>
        current?.kind === "clip" && current.id === history.selectedId
          ? current
          : { kind: "clip", id: history.selectedId! },
      );
    } else {
      setDetailTarget((current) => (current?.kind === "clip" ? null : current));
    }
  }, [history.selectedId]);

  const activeTimeRange = history.timeFilter ?? "all";
  const {
    items: fileItems,
    hasMore: fileHasMore,
    loadingMore: filesLoadingMore,
    error: filesError,
    busy: fileBusy,
    pendingDelete: pendingFileDelete,
    setPendingDelete: setPendingFileDelete,
    deleting: deletingFile,
    loadMore: loadMoreFiles,
    cancelAll: cancelFile,
    cancelTarget: cancelFileTarget,
    retryTarget: retryFileTarget,
    copyPath: copyFilePath,
    openFile,
    revealFile,
    togglePin: toggleFilePin,
    deleteConfirmed: deleteFileConfirmed,
  } = useFileHistory({
    query: fileQuery,
    timeRange: activeTimeRange,
    refreshToken,
    onToast,
    onFileDeleted: (file) =>
      setDetailTarget((current) =>
        current?.kind === "file" &&
        (current.id === file.transfer_id || file.transfer_ids?.includes(current.id))
          ? null
          : current,
      ),
  });

  // Debounced unified search feeds both sources.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const value = search.trim();
      history.onQueryChange(value);
      setFileQuery(value);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const timeline = useMemo(() => {
    const rows: ContentRow[] = [];
    for (const event of history.history) {
      if (chip !== "all" && taskCategoryForClip(event) !== chip) continue;
      if (history.pinnedOnly && !event.pinned) continue;
      rows.push({ key: `clip:${event.id}`, ts: clipTs(event), type: "clip", event });
    }
    if (showFiles) {
      for (const item of fileItems) {
        if (chip !== "all" && taskCategoryForFile(item) !== chip) continue;
        if (history.pinnedOnly && !item.pinned) continue;
        rows.push({ key: `file:${item.transfer_id}`, ts: fileTs(item), type: "file", item });
      }
    }
    return rows.sort((left, right) => right.ts - left.ts);
  }, [chip, fileItems, history.history, history.pinnedOnly, showFiles]);

  // Match the mobile content tab: chip counts come from all currently loaded
  // entries before the category filter, and zero-count categories stay hidden
  // unless they are the active one. Other PC filters/search still narrow the
  // base set because clipboard and file history already arrive filtered.
  const categoryCounts = useMemo(() => {
    const counts: Record<TaskCategory, number> = {
      text: 0, link: 0, html: 0, rtf: 0, image: 0, file: 0, color: 0,
    };
    let total = 0;
    for (const event of history.history) {
      if (history.pinnedOnly && !event.pinned) continue;
      counts[taskCategoryForClip(event)] += 1;
      total += 1;
    }
    if (showFiles) {
      for (const item of fileItems) {
        if (history.pinnedOnly && !item.pinned) continue;
        counts[taskCategoryForFile(item)] += 1;
        total += 1;
      }
    }
    return { total, counts };
  }, [fileItems, history.history, history.pinnedOnly, showFiles]);

  // One selection for both content kinds. The representative transfer_id
  // changes as group copies update, so a file target matches any copy id.
  const selectedFile = detailTarget?.kind === "file"
    ? fileItems.find((item) =>
        item.transfer_id === detailTarget.id || item.transfer_ids?.includes(detailTarget.id),
      ) ?? null
    : null;
  const showClipDetail = detailTarget?.kind === "clip";

  // Keyboard shortcuts: "/" focuses the content search from anywhere on the
  // page, and Escape closes the open detail panel or clears a search. Shortcuts
  // do nothing while a dialog is open (the dialog owns Escape) or while the
  // user is typing in a field.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (event.key === "Escape") {
        if (typing && target === searchRef.current) {
          if (search) setSearch("");
          else target.blur();
          return;
        }
        if (typing) return;
        if (showClipDetail) {
          history.onCloseDetail?.();
          setDetailTarget(null);
        } else if (detailTarget?.kind === "file") {
          setDetailTarget(null);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detailTarget, history.onCloseDetail, search, showClipDetail]);

  function selectClip(event: HistoryEvent) {
    setDetailTarget({ kind: "clip", id: event.id });
    history.onSelect(event.id);
  }

  function selectFile(item: FileHistoryItem) {
    if (showClipDetail) history.onCloseDetail?.();
    setDetailTarget({ kind: "file", id: item.transfer_id });
  }

  async function deleteClipConfirmed() {
    if (!pendingClipDelete || deletingClip) return;
    setDeletingClip(true);
    try {
      await history.onDelete(pendingClipDelete.id);
    } finally {
      setDeletingClip(false);
      setPendingClipDelete(null);
    }
  }

  async function clearUnpinned() {
    setClearing(true);
    try {
      await history.onClear();
      // Clearing removes the records that many filters were narrowing to;
      // return the view to the same defaults as the explicit reset button.
      clearFilters();
    } finally {
      setClearing(false);
      setConfirmClear(false);
    }
  }

  // Commands from the global ⌘K palette: open + focus the composer, send the
  // current clipboard, or open the file picker.
  useEffect(() => {
    if (!command) return;
    if (command.kind === "compose") {
      setShowSendText(true);
      window.setTimeout(() => composerRef.current?.focus(), 60);
    } else if (command.kind === "search") {
      window.setTimeout(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      }, 60);
    } else if (command.kind === "clipboard") {
      void sendCurrentClipboard();
    } else {
      void chooseFiles();
    }
    // Consume the token so navigating away and back does not replay the command.
    onCommandHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.token]);

  const filtering =
    chip !== "all" ||
    search.trim().length > 0 ||
    history.pinnedOnly ||
    Boolean(history.excludeSensitive) ||
    Boolean(history.recipientFilterName) ||
    Boolean(history.originFilter) ||
    (history.timeFilter ?? "all") !== "all";
  const busyAny = history.busy !== null || fileBusy !== null;

  function clearFilters() {
    setChip("all");
    setSearch("");
    history.onQueryChange("");
    history.onPinnedOnlyChange(false);
    history.onExcludeSensitiveChange?.(false);
    history.onClearRecipientFilter();
    history.onOriginFilterChange?.("");
    history.onTimeFilterChange?.("all");
  }
  const detailOpen = showClipDetail || selectedFile !== null;
  // When the measured layout cannot fit the list minimum plus the wide detail
  // column, the detail becomes a right-side sheet instead of squeezing both.
  const detailInline = detailOpen && (layoutWidth === null || layoutWidth >= INLINE_DETAIL_MIN_WIDTH);
  const detailDrawer = detailOpen && !detailInline;

  function closeDetail() {
    history.onCloseDetail?.();
    setDetailTarget(null);
  }

  // The detail receives only the selected target. Its data and operations are
  // provided once through DetailPanelContext instead of a long prop list.
  const detailChrome = detailDrawer
    ? { embedded: true, titleId: DETAIL_DRAWER_TITLE_ID }
    : { embedded: false };
  const detailPanelData: DetailPanelData | null = showClipDetail
    ? {
        kind: "clip",
        ...detailChrome,
        detail: history.detail,
        detailLoading: history.detailLoading,
        deliveries: history.deliveries,
        localDeviceId: history.localDeviceId,
        originLabels: history.originLabels,
        onClose: closeDetail,
        onApply: history.onApply,
        onShare: history.onShare,
        onTogglePin: history.onTogglePin,
        onDelete: history.onDelete,
        onRetryDelivery: history.onRetryDelivery,
        onFilterRecipient: history.onFilterRecipient,
      }
    : selectedFile
      ? {
          kind: "file",
          ...detailChrome,
          item: selectedFile,
          onClose: closeDetail,
          onCancel: (item) => cancelFile(item),
          onCancelTarget: (item, target) => cancelFileTarget(item, target),
          onRetryTarget: (item, target) => retryFileTarget(item, target),
          onCopyPath: (item) => copyFilePath(item),
          onOpenFile: (item) => openFile(item),
          onRevealFile: (item) => revealFile(item),
          onTogglePin: (item) => toggleFilePin(item),
          onDelete: (item) => setPendingFileDelete(item),
        }
      : null;

  function renderDetailPanel() {
    if (!detailTarget || !detailPanelData) return null;
    return (
      <DetailPanelContext.Provider value={detailPanelData}>
        <DetailPanel target={detailTarget} />
      </DetailPanelContext.Provider>
    );
  }

  return (
    <div
      className="animate-fade-up"
      style={{ "--wails-drop-target": "drop" } as CSSProperties}
                              >
      <ContentHeader
        canSend={canSend}
        paused={Boolean(status.paused)}
        showSendText={showSendText}
        sendBusy={sendBusy}
        draft={draft}
        onDraftChange={onDraftChange}
        sendError={sendError}
        onSendErrorChange={setSendError}
        composerRef={composerRef}
        onToggleComposer={toggleComposer}
        onCloseComposer={() => setShowSendText(false)}
        onSendText={() => void sendText()}
        onSendClipboard={() => void sendCurrentClipboard()}
        onChooseFiles={() => void chooseFiles()}
        onOpenTaskManager={() => setTaskManagerOpen(true)}
      />

      <ContentFilters
        search={search}
        onSearchChange={setSearch}
        searchRef={searchRef}
        history={history}
        chip={chip}
        onChipChange={setChip}
        counts={categoryCounts}
        filtering={filtering}
        onClearFilters={clearFilters}
        isEmpty={timeline.length === 0}
        onClearUnpinned={() => setConfirmClear(true)}
      />

      <div
        ref={layoutRef}
        className={cn(
          "grid items-start gap-4",
          detailInline && "grid-cols-[minmax(520px,1fr)_640px]",
        )}
      >
      <ContentTimeline
        history={history}
        timeline={timeline}
        detailTarget={detailTarget}
        filtering={filtering}
        filesError={filesError}
        fileHasMore={fileHasMore}
        filesLoadingMore={filesLoadingMore}
        showFiles={showFiles}
        busyAny={busyAny}
        fileBusy={fileBusy}
        onClearFilters={clearFilters}
        onLoadMoreFiles={() => void loadMoreFiles()}
        onSelectClip={selectClip}
        onSelectFile={selectFile}
        onCancelFile={(item) => void cancelFile(item)}
        onToggleFilePin={(item) => void toggleFilePin(item)}
        onDeleteClip={setPendingClipDelete}
        onDeleteFile={setPendingFileDelete}
      />

      {detailInline ? renderDetailPanel() : null}
      </div>

      {detailDrawer ? (
        <Modal
          open
          placement="right"
          labelledBy={DETAIL_DRAWER_TITLE_ID}
          onDismiss={closeDetail}
        >
          {renderDetailPanel()}
        </Modal>
      ) : null}

      <ConfirmModal
        open={confirmClear}
        title={tr("pages-history-page:clear-unpinned-records")}
        description={tr("pages-history-page:all-unpinned-clipboard-history-on-this-device-will-be-deleted-pi")}
        confirmLabel={tr("pages-history-page:clear-unpinned")}
        danger
        busy={clearing}
        onConfirm={() => void clearUnpinned()}
        onCancel={() => setConfirmClear(false)}
      />
      <ConfirmModal
        open={pendingClipDelete !== null}
        title={tr("pages-history-page:delete-this-record-2")}
        description={tr("pages-history-page:deleting-removes-the-item-from-this-devices-clipboard-history-an")}
        confirmLabel={tr("pages-history-page:confirm-deletion")}
        danger
        busy={deletingClip}
        onConfirm={() => void deleteClipConfirmed()}
        onCancel={() => setPendingClipDelete(null)}
      />
      <ConfirmModal
        open={pendingFileDelete !== null}
        title={tr("pages-file-history-page:delete-this-record-title", { 0: pendingFileDelete?.name || "" })}
        description={tr("pages-file-history-page:deleting-only-removes-this-devices-record")}
        confirmLabel={tr("pages-file-history-page:confirm-delete")}
        danger
        busy={deletingFile}
        onConfirm={() => void deleteFileConfirmed()}
        onCancel={() => setPendingFileDelete(null)}
      />
      <TaskManagerModal
        open={taskManagerOpen}
        onClose={() => setTaskManagerOpen(false)}
        retryLimit={fileRetryCount ?? 5}
      />
    </div>
  );
}
