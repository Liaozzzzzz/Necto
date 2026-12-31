import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { desktop, errorText } from "../../lib/bridge";
import { cn } from "../../lib/cn";
import {
  fileDeliveryCounts,
  fileIsInFlight,
  fileOutcome,
  outcomeMeta,
  outcomeTextClassName,
  type HistoryPanelProps,
} from "../../lib/content";
import { formatBytes, formatRelativeTime, shortDeviceId } from "../../lib/format";
import type {
  CaptureResult,
  DesktopStatus,
  FileHistoryItem,
  DesktopFileTarget,
  HistoryEvent,
  ToastTone,
} from "../../lib/types";
import { buttonGhost, buttonPrimary, buttonSecondary, inputClass, panel } from "../../lib/ui";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ModalShell } from "../../components/ModalShell";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/PageHeader";
import { ClampedTitle } from "../../components/ClampedTitle";
import { TaskManagerDialog } from "./TaskManagerDialog";
import {
  TASK_CATEGORY_LABEL_KEYS,
  TASK_TYPE_ICONS,
  TASK_TYPE_TONES,
  taskCategoryForClip,
  taskCategoryForFile,
  type TaskCategory,
} from "../../lib/tasks";
import { Select, type SelectOption } from "../../components/Select";
import { ContentDetailPanel } from "./ContentDetailPanel";
import { t } from "../../i18n";
import { useTranslation } from "react-i18next";

const FILES_PAGE_SIZE = 50;

/** The list column keeps at least this width, or the detail moves into a side sheet. */
const CONTENT_LIST_MIN_WIDTH = 520;
/** Inline detail column width: wide enough for the delivery table to stay readable. */
const CONTENT_DETAIL_WIDTH = 640;
const CONTENT_DETAIL_GAP = 16;
const INLINE_DETAIL_MIN_WIDTH = CONTENT_LIST_MIN_WIDTH + CONTENT_DETAIL_WIDTH + CONTENT_DETAIL_GAP;
const DETAIL_DRAWER_TITLE_ID = "content-detail-drawer-title";

function timeFilterOptions(labels: {
  all: string;
  today: string;
  week: string;
  month: string;
}): Array<SelectOption<"all" | "today" | "7d" | "30d">> {
  return [
    { value: "all", label: labels.all },
    { value: "today", label: labels.today },
    { value: "7d", label: labels.week },
    { value: "30d", label: labels.month },
  ];
}

/** One-shot commands issued from the global command palette. */
export type ContentCommandKind = "compose" | "clipboard" | "files" | "search";

interface ContentPageProps {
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

/** The same category chips as the mobile content tab: clipboard and file rows share one taxonomy. */
type ChipKey = "all" | TaskCategory;

const CHIPS: Array<{ key: ChipKey; label: string }> = [
  { key: "all", label: "pages-content-page:chip-all" },
  { key: "text", label: TASK_CATEGORY_LABEL_KEYS.text },
  { key: "link", label: TASK_CATEGORY_LABEL_KEYS.link },
  { key: "html", label: TASK_CATEGORY_LABEL_KEYS.html },
  { key: "rtf", label: TASK_CATEGORY_LABEL_KEYS.rtf },
  { key: "image", label: TASK_CATEGORY_LABEL_KEYS.image },
  { key: "file", label: TASK_CATEGORY_LABEL_KEYS.file },
  { key: "color", label: TASK_CATEGORY_LABEL_KEYS.color },
];

const clipTs = (event: HistoryEvent) => event.received_at_ms || event.created_at_ms;
const fileTs = (item: FileHistoryItem) => item.updated_at_ms || item.created_at_ms;

function captureMessage(reason: string): { message: string; tone: ToastTone } {
  switch (reason) {
    case "sensitive":
      return { message: t("pages-clipboard-page:the-system-marked-this-clipboard-content-as-sensitive-so-it-was"), tone: "info" };
    case "blocked":
      return { message: t("pages-clipboard-page:the-current-app-is-on-the-exclusion-list-so-this-content-was-ski"), tone: "info" };
    case "empty":
      return { message: t("pages-clipboard-page:there-is-nothing-in-the-clipboard-to-send"), tone: "info" };
    case "too_large":
      return { message: t("pages-clipboard-page:clipboard-content-is-too-large-and-was-skipped"), tone: "info" };
    case "changing":
      return { message: t("pages-clipboard-page:clipboard-content-is-changing-please-try-again-shortly"), tone: "info" };
    case "unavailable":
      return { message: t("pages-clipboard-page:the-system-clipboard-is-temporarily-unavailable"), tone: "danger" };
    default:
      return { message: t("pages-clipboard-page:there-is-no-new-clipboard-content-to-send-this-time"), tone: "info" };
  }
}

/**
 * The content page merges clipboard records and file transfers into a single
 * time-ordered list — mirroring the mobile app's content tab — and shows a
 * per-entry detail panel (text/image/HTML previews and delivery ledger for
 * clipboard items; progress, per-recipient targets and saved paths for
 * transfers). Sending text/files lives on the same page.
 */
export function ContentPage({ status, draft, onDraftChange, onToast, history, refreshToken, fileRetryCount, clipFocus, command, onCommandHandled }: ContentPageProps) {
  const { t: tr } = useTranslation();
  const [chip, setChip] = useState<ChipKey>("all");
  const [search, setSearch] = useState("");
  const [showSendText, setShowSendText] = useState(false);
  const [taskManagerOpen, setTaskManagerOpen] = useState(false);
  const [sendBusy, setSendBusy] = useState<"text" | "clipboard" | "files" | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const [fileItems, setFileItems] = useState<FileHistoryItem[]>([]);
  const [fileHasMore, setFileHasMore] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const [filesLoadingMore, setFilesLoadingMore] = useState(false);
  const [filesError, setFilesError] = useState(false);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{ transferId: string; url: string | null } | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = useState(false);
  const [pendingFileDelete, setPendingFileDelete] = useState<FileHistoryItem | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);
  const [pendingClipDelete, setPendingClipDelete] = useState<HistoryEvent | null>(null);
  const [deletingClip, setDeletingClip] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const fileSequence = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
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
      setSelectedFileId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipFocus?.token]);

  const loadFiles = useCallback(async (query: string, timeRange: "all" | "today" | "7d" | "30d", offset: number) => {
    const sequence = ++fileSequence.current;
    try {
      const next = await desktop.getFileHistory({
        query,
        direction: "all",
        status: "all",
        time_range: timeRange,
        limit: FILES_PAGE_SIZE,
        offset,
      });
      if (sequence !== fileSequence.current) return;
      setFileItems((current) => (offset === 0 ? next.items : [...current, ...next.items]));
      setFileHasMore(next.has_more);
      setFilesError(false);
    } catch {
      if (sequence === fileSequence.current) setFilesError(true);
    }
  }, []);

  const reloadFilesRef = useRef(() => undefined);
  const activeTimeRange = history.timeFilter ?? "all";
  reloadFilesRef.current = () => void loadFiles(fileQuery, activeTimeRange, 0);

  useEffect(() => {
    void loadFiles(fileQuery, activeTimeRange, 0);
  }, [activeTimeRange, fileQuery, loadFiles, refreshToken]);

  useEffect(() => {
    return desktop.onTransferChanged(() => reloadFilesRef.current());
  }, []);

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
    type Row =
      | { key: string; ts: number; type: "clip"; event: HistoryEvent }
      | { key: string; ts: number; type: "file"; item: FileHistoryItem };
    const rows: Row[] = [];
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

  const countForChip = (key: ChipKey): number =>
    key === "all" ? categoryCounts.total : categoryCounts.counts[key];
  const visibleChips = CHIPS.filter(
    (item) => item.key === "all" || item.key === chip || countForChip(item.key) > 0,
  );

  // The representative transfer_id changes as group copies update; keep the
  // selected logical item open by matching any of its copy ids.
  const selectedFile = selectedFileId
    ? fileItems.find((item) =>
        item.transfer_id === selectedFileId || item.transfer_ids?.includes(selectedFileId),
      ) ?? null
    : null;
  // Clipboard selection wins the panel (App-level hook state); the two are
  // mutually exclusive because selecting one clears the other.
  const showClipDetail = history.selectedId !== null;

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
        if (showClipDetail) history.onCloseDetail?.();
        else if (selectedFileId !== null) setSelectedFileId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [history.onCloseDetail, search, selectedFileId, showClipDetail]);

  const previewFileId =
    selectedFile &&
    !showClipDetail &&
    selectedFile.direction === "in" &&
    selectedFile.receive_state === "received" &&
    selectedFile.local_path &&
    (/^image\//i.test(selectedFile.mime ?? "") ||
      /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(selectedFile.local_path))
      ? selectedFile.transfer_id
      : null;

  // Image files can be previewed from their saved path only after the
  // transfer finished. Read a bounded data URL on demand; a missing or
  // unsupported preview simply leaves the regular file card in place.
  useEffect(() => {
    let current = true;
    if (!previewFileId) {
      setFilePreview(null);
      setFilePreviewLoading(false);
      return;
    }
    setFilePreview(null);
    setFilePreviewLoading(true);
    void desktop
      .getLocalFilePreview(previewFileId)
      .then((url) => {
        if (current) setFilePreview({ transferId: previewFileId, url: url || null });
      })
      .catch(() => {
        if (current) setFilePreview(null);
      })
      .finally(() => {
        if (current) setFilePreviewLoading(false);
      });
    return () => {
      current = false;
    };
  }, [previewFileId, selectedFile?.updated_at_ms]);
  // Never paint the previous file's image under a newly selected record while
  // its own preview is still loading.
  const selectedFilePreview =
    filePreview?.transferId === previewFileId ? filePreview.url : null;

  function selectClip(event: HistoryEvent) {
    setSelectedFileId(null);
    history.onSelect(event.id);
  }

  function selectFile(item: FileHistoryItem) {
    if (showClipDetail) history.onCloseDetail?.();
    setSelectedFileId(item.transfer_id);
  }

  async function cancelFile(item: FileHistoryItem) {
    setFileBusy(`cancel:${item.transfer_id}`);
    try {
      // One logical item has one transfer copy per group. Cancel every copy,
      // mirroring the mobile app's item-level cancel; otherwise another
      // recipient copy keeps running and the item never settles.
      const ids = item.transfer_ids?.length ? item.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const transferID of ids) {
        try {
          if (await desktop.cancelTransfer(transferID)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) {
        onToast(tr("pages-content-page:transfer-canceled"), "success");
      }
      reloadFilesRef.current();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function cancelFileTarget(item: FileHistoryItem, target: DesktopFileTarget) {
    setFileBusy(`target:${item.transfer_id}:${target.peer_id}`);
    try {
      // The target owns the copy ids for this recipient (one per group).
      const ids = target.transfer_ids?.length ? target.transfer_ids : [item.transfer_id];
      let canceled = 0;
      let lastError: unknown = null;
      for (const transferID of ids) {
        try {
          if (await desktop.cancelFileTarget(transferID, target.peer_id)) canceled += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (canceled === 0 && lastError) throw lastError;
      if (canceled > 0) {
        onToast(tr("pages-file-history-page:canceled-this-recipient"), "success");
      }
      reloadFilesRef.current();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function retryFileTarget(item: FileHistoryItem, target: DesktopFileTarget) {
    const key = `${item.transfer_id}:${target.peer_id}`;
    setFileBusy(`retry:${key}`);
    try {
      // A logical item can have one failed copy per group for this recipient.
      // Retry each copy, while successful copies simply report not-active and
      // stay untouched.
      const ids = target.transfer_ids?.length
        ? target.transfer_ids
        : item.transfer_ids?.length
          ? item.transfer_ids
          : [item.transfer_id];
      let retried = 0;
      let lastError: unknown = null;
      for (const transferID of ids) {
        try {
          await desktop.retryFileTarget(transferID, target.peer_id);
          retried += 1;
        } catch (caught) {
          lastError = caught;
        }
      }
      if (retried === 0 && lastError) throw lastError;
      if (retried > 0) {
        onToast(
          tr("pages-file-history-page:retried-recipient", {
            0: target.peer_name || target.peer_id.slice(0, 8),
          }),
          "success",
        );
      }
      reloadFilesRef.current();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function copyFilePath(item: FileHistoryItem) {
    if (!item.local_path) return;
    try {
      await navigator.clipboard.writeText(item.local_path);
      onToast(tr("pages-file-history-page:copied-file-path"), "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    }
  }

  async function openFile(item: FileHistoryItem) {
    setFileBusy(`open:${item.transfer_id}`);
    try {
      await desktop.openLocalFile(item.transfer_id);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function revealFile(item: FileHistoryItem) {
    setFileBusy(`reveal:${item.transfer_id}`);
    try {
      await desktop.revealLocalFile(item.transfer_id);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function toggleFilePin(item: FileHistoryItem) {
    setFileBusy(`pin:${item.transfer_id}`);
    try {
      await desktop.setFilePinned(item.transfer_id, !item.pinned);
      reloadFilesRef.current();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setFileBusy(null);
    }
  }

  async function deleteFileConfirmed() {
    if (!pendingFileDelete || deletingFile) return;
    setDeletingFile(true);
    try {
      await desktop.deleteFileItem(pendingFileDelete.transfer_id);
      if (selectedFileId === pendingFileDelete.transfer_id) setSelectedFileId(null);
      reloadFilesRef.current();
      onToast(tr("pages-content-page:file-record-deleted"), "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setDeletingFile(false);
      setPendingFileDelete(null);
    }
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

  async function sendText() {
    if (!canSend || !draft.trim() || sendBusy) return;
    setSendBusy("text");
    setSendError(null);
    try {
      const event = await desktop.sendText(draft);
      if (event.sensitive) {
        onToast(tr("pages-clipboard-page:this-content-was-identified-as-sensitive-so-its-saved-only-in-lo"), "info");
        return;
      }
      onDraftChange("");
      onToast(tr("pages-clipboard-page:saved-to-this-devices-history-and-queued-it-to-send"), "success");
    } catch (caught) {
      setSendError(errorText(caught));
    } finally {
      setSendBusy(null);
    }
  }

  async function sendCurrentClipboard() {
    if (!canSend || sendBusy) return;
    setSendBusy("clipboard");
    setSendError(null);
    try {
      const result: CaptureResult = await desktop.captureCurrent();
      if (!result.captured) {
        const mapped = captureMessage(result.reason);
        onToast(mapped.message, mapped.tone);
        return;
      }
      if (result.event?.sensitive) {
        onToast(tr("pages-clipboard-page:this-content-was-identified-as-sensitive-so-its-saved-only-in-lo"), "info");
        return;
      }
      onToast(tr("pages-clipboard-page:saved-the-current-clipboard-content-and-queued-it-to-send"), "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setSendBusy(null);
    }
  }

  async function chooseFiles() {
    if (!canSend || sendBusy) return;
    setSendBusy("files");
    try {
      const sent = await desktop.chooseFilesToSend();
      if (sent.length > 0) {
        onToast(tr("pages-files-page:started-sending-files-check-file-history-for-progress", { count: sent.length, 0: sent.length }), "success");
      }
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setSendBusy(null);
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

  function toggleComposer() {
    if (showSendText) {
      setShowSendText(false);
      return;
    }
    setShowSendText(true);
    window.setTimeout(() => composerRef.current?.focus(), 40);
  }

  const sendDropRef = useRef<(paths: string[]) => void>(() => undefined);
  sendDropRef.current = async (paths: string[]) => {
    if (!canSend || paths.length === 0) return;
    try {
      const sent = await desktop.sendFiles(paths);
      if (sent.length > 0) {
        onToast(tr("pages-files-page:started-sending-files-check-file-history-for-progress", { count: sent.length, 0: sent.length }), "success");
      }
    } catch (caught) {
      onToast(errorText(caught), "danger");
    }
  };
  useEffect(() => {
    return desktop.onFileDrop((paths) => void sendDropRef.current(paths));
  }, []);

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
  const originSelectOptions: Array<SelectOption<string>> = [
    { value: "", label: tr("pages-history-page:all-source-devices") },
    ...(history.originOptions ?? []).map((origin) => {
      const name = history.originLabels?.[origin];
      const local = origin === history.localDeviceId;
      return {
        value: origin,
        label: name || (local ? tr("common:this-device") : shortDeviceId(origin)),
        hint: name
          ? `${local ? tr("pages-history-page:this-device-2") : ""}${shortDeviceId(origin)}`
          : undefined,
      };
    }),
  ];

  const detailOpen = showClipDetail || selectedFile !== null;
  // When the measured layout cannot fit the list minimum plus the wide detail
  // column, the detail becomes a right-side sheet instead of squeezing both.
  const detailInline = detailOpen && (layoutWidth === null || layoutWidth >= INLINE_DETAIL_MIN_WIDTH);
  const detailDrawer = detailOpen && !detailInline;

  function closeDetail() {
    if (showClipDetail) history.onCloseDetail?.();
    else setSelectedFileId(null);
  }

  function renderDetailPanel(embedded: boolean, titleId?: string) {
    if (showClipDetail) {
      return (
        <ContentDetailPanel
          kind="clip"
          embedded={embedded}
          titleId={titleId}
          detail={history.detail}
          detailLoading={history.detailLoading}
          deliveries={history.deliveries}
          busy={history.busy}
          localDeviceId={history.localDeviceId}
          originLabels={history.originLabels}
          onClose={() => history.onCloseDetail?.()}
          onApply={history.onApply}
          onShare={history.onShare}
          onTogglePin={history.onTogglePin}
          onDelete={history.onDelete}
          onRetryDelivery={history.onRetryDelivery}
          onFilterRecipient={history.onFilterRecipient}
        />
      );
    }
    if (selectedFile) {
      return (
        <ContentDetailPanel
          kind="file"
          embedded={embedded}
          titleId={titleId}
          item={selectedFile}
          cancelling={fileBusy === `cancel:${selectedFile.transfer_id}`}
          cancellingTarget={fileBusy?.startsWith("target:") ? fileBusy.slice(7) : null}
          pinning={fileBusy === `pin:${selectedFile.transfer_id}`}
          deleting={deletingFile && pendingFileDelete?.transfer_id === selectedFile.transfer_id}
          retryingTarget={fileBusy?.startsWith("retry:") ? fileBusy.slice(6) : null}
          openingFile={fileBusy === `open:${selectedFile.transfer_id}`}
          revealingFile={fileBusy === `reveal:${selectedFile.transfer_id}`}
          preview={selectedFilePreview}
          previewLoading={filePreviewLoading}
          onClose={() => setSelectedFileId(null)}
          onCancel={(item) => void cancelFile(item)}
          onCancelTarget={(item, target) => void cancelFileTarget(item, target)}
          onRetryTarget={(item, target) => void retryFileTarget(item, target)}
          onCopyPath={(item) => void copyFilePath(item)}
          onOpenFile={(item) => void openFile(item)}
          onRevealFile={(item) => void revealFile(item)}
          onTogglePin={(item) => void toggleFilePin(item)}
          onDelete={(item) => setPendingFileDelete(item)}
        />
      );
    }
    return null;
  }

  return (
    <div
      className="animate-fade-up"
      style={{ "--wails-drop-target": "drop" } as CSSProperties}
                              >
      <PageHeader
        title={tr("common:content")}
        description={tr("pages-content-page:clipboard-records-and-file-transfers-in-one-timeline")}
        actions={
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className={showSendText ? buttonSecondary : buttonPrimary}
                disabled={!canSend || sendBusy !== null}
                onClick={toggleComposer}
                aria-expanded={showSendText}
              >
                <Icon name="send" size={15} />
                {tr("pages-content-page:send-text")}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={!canSend || sendBusy !== null}
                onClick={() => void sendCurrentClipboard()}
              >
                <Icon name={sendBusy === "clipboard" ? "spinner" : "copy"} size={15} className={sendBusy === "clipboard" ? "animate-spin" : ""} />
                {tr("pages-clipboard-page:send-current-clipboard")}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={!canSend || sendBusy !== null}
                onClick={() => void chooseFiles()}
              >
                <Icon name={sendBusy === "files" ? "spinner" : "upload"} size={15} className={sendBusy === "files" ? "animate-spin" : ""} />
                {tr("pages-files-page:choose-files")}
              </button>
            </div>
            <p className="inline-flex items-center gap-1.5 text-[11px] text-faint">
              <Icon name="upload" size={12} />
              {tr("pages-content-page:drop-files-anywhere-to-send")}
            </p>
          </div>
        }
      />

      {!canSend ? (
        <div className="mb-4 flex shrink-0 items-start gap-2.5 rounded-[14px] border border-gold/20 bg-gold-soft/70 px-4 py-3 text-[12.5px] text-ink-soft" role="status">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0 text-gold" />
          <span>{tr("common:no-devices-can-receive-content-yet-connect-a-device-on-the-devic")}</span>
        </div>
      ) : status.paused ? (
        <div className="mb-4 flex shrink-0 items-start gap-2.5 rounded-[14px] border border-line bg-paper-deep/45 px-4 py-3 text-[12.5px] text-ink-soft" role="status">
          <Icon name="pause" size={15} className="mt-0.5 shrink-0 text-muted" />
          <span>{tr("pages-clipboard-page:clipboard-watching-is-paused-you-can-still-send-content-manually")}</span>
        </div>
      ) : null}

      {showSendText && (
        <section className={cn(panel, "mb-3 shrink-0 p-4")} aria-label={tr("pages-content-page:send")}>
          <textarea
            ref={composerRef}
            rows={3}
            value={draft}
            onChange={(event) => { onDraftChange(event.target.value); setSendError(null); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void sendText();
              }
            }}
            placeholder={canSend ? tr("pages-clipboard-page:enter-text-to-send") : tr("pages-clipboard-page:no-devices-can-receive-content-yet")}
            disabled={!canSend}
            className={cn(inputClass, "min-h-[84px] max-h-[320px] resize-y leading-relaxed")}
            aria-label={tr("pages-clipboard-page:text-to-send")}
            aria-keyshortcuts="Meta+Enter Control+Enter"
          />
          {sendError ? (
            <p role="alert" className="mt-2.5 rounded-[12px] border border-danger/15 bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {sendError}
            </p>
          ) : null}
          <div className="mt-2.5 flex items-center justify-between gap-3">
            <p className="text-[11px] text-faint">
              <kbd className="mr-1 rounded border border-line bg-paper px-1 font-mono text-[10px]">⌘↵</kbd>
              {tr("pages-content-page:send")}
            </p>
            <div className="flex items-center gap-2">
              <button type="button" className={buttonGhost} onClick={() => setShowSendText(false)}>
                {tr("common:close")}
              </button>
              <button
                type="button"
                className={buttonPrimary}
                disabled={!canSend || !draft.trim() || sendBusy !== null}
                onClick={() => void sendText()}
                aria-keyshortcuts="Meta+Enter Control+Enter"
              >
                <Icon name={sendBusy === "text" ? "spinner" : "send"} size={15} className={sendBusy === "text" ? "animate-spin" : ""} />
                {sendBusy === "text" ? tr("common:sending") : tr("pages-content-page:send")}
              </button>
            </div>
          </div>
        </section>
      )}

      <button
        type="button"
        onClick={() => setTaskManagerOpen(true)}
        className={cn(panel, "mb-3 flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-paper")}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-[12px] bg-vermilion-soft text-vermilion-dark">
          <Icon name="sync" size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-ink">{tr("pages-content-page:task-manager")}</span>
          <span className="mt-0.5 block text-[11.5px] text-muted">
            {tr("pages-content-page:task-manager-entry-description")}
          </span>
        </span>
        <Icon name="chevronRight" size={14} className="shrink-0 text-faint" />
      </button>

      <section
        className={cn(panel, "mb-3 p-3.5")}
        aria-label={tr("pages-content-page:filters")}
      >
        {/* One row at every desktop width: the search field takes what is left
            and the filter controls shrink (their labels truncate) instead of
            wrapping the search bar onto a second line. */}
        <div className="flex flex-nowrap items-center gap-2.5">
          <label className="relative min-w-[140px] flex-[1_1_200px] max-w-[430px]">
            <span className="sr-only">{tr("pages-content-page:search-content")}</span>
            <Icon name="search" size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tr("pages-content-page:search-clipboard-text-and-file-names")}
              className={cn(
                inputClass,
                "h-9 py-0 pl-9 pr-10 text-[12.5px] [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
              )}
              aria-label={tr("pages-content-page:search-content")}
            />
            {search ? (
              <button
                type="button"
                aria-label={tr("common:clear-search")}
                title={tr("common:clear-search")}
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-faint transition hover:bg-paper-deep hover:text-ink"
              >
                <Icon name="close" size={12} />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] leading-none text-faint"
              >
                /
              </kbd>
            )}
          </label>
          <div className="flex min-w-0 flex-auto flex-nowrap items-center gap-2.5">
            {history.onTimeFilterChange && (
              <Select
                label={tr("pages-history-page:filter-by-time")}
                value={history.timeFilter ?? "all"}
                options={timeFilterOptions({
                  all: tr("common:all-time"),
                  today: tr("common:today"),
                  week: tr("common:last-7-days"),
                  month: tr("common:last-30-days"),
                })}
                onChange={history.onTimeFilterChange}
                className="min-w-0 flex-[0_1_128px]"
              />
            )}
            {history.onOriginFilterChange && (history.originOptions?.length ?? 0) > 0 && (
              <Select
                label={tr("pages-history-page:filter-by-source-device")}
                value={history.originFilter ?? ""}
                options={originSelectOptions}
                onChange={history.onOriginFilterChange}
                className="min-w-0 flex-[0_1_196px]"
              />
            )}
            {history.onExcludeSensitiveChange && (
              <label className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-line bg-paper-raised px-3 py-2 text-[11.5px] text-muted">
                <input
                  type="checkbox"
                  checked={Boolean(history.excludeSensitive)}
                  onChange={(event) => history.onExcludeSensitiveChange?.(event.target.checked)}
                />
                {tr("pages-history-page:exclude-sensitive-entries")}</label>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-3" role="group" aria-label={tr("pages-content-page:category")}>
          {visibleChips.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setChip(item.key)}
              aria-current={chip === item.key ? "true" : undefined}
              className={cn(
                "rounded-full border px-3 py-1.5 text-[11.5px] font-medium transition",
                chip === item.key
                  ? "border-vermilion/45 bg-vermilion-soft text-vermilion-dark"
                  : "border-line bg-paper text-muted hover:text-ink",
              )}
            >
              {tr(item.label)} {countForChip(item.key)}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={history.pinnedOnly}
            onClick={() => history.onPinnedOnlyChange(!history.pinnedOnly)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-medium transition",
              history.pinnedOnly
                ? "border-gold/50 bg-gold-soft text-ink"
                : "border-line bg-paper text-muted hover:text-ink",
            )}
          >
            <Icon name={history.pinnedOnly ? "pinFilled" : "pin"} size={12} className={history.pinnedOnly ? "text-gold" : ""} />
            {tr("pages-history-page:pinned-only")}</button>
          <button
            type="button"
            className={cn(buttonGhost, "ml-1", !filtering && "invisible")}
            onClick={clearFilters}
            aria-hidden={!filtering}
            tabIndex={filtering ? undefined : -1}
          >
            <Icon name="close" size={12} />
            {tr("common:clear-filters")}</button>
          <button
            type="button"
            className={cn(buttonGhost, "ml-auto text-danger hover:bg-danger-soft hover:text-danger")}
            disabled={timeline.length === 0 && !filtering}
            onClick={() => setConfirmClear(true)}
          >
            <Icon name="trash" size={13} />
            {tr("pages-history-page:clear-unpinned")}</button>
        </div>
      </section>

      <div
        ref={layoutRef}
        className={cn(
          "grid items-start gap-4",
          detailInline && "grid-cols-[minmax(520px,1fr)_640px]",
        )}
      >
      <section className={cn(panel, "min-h-[480px] overflow-hidden")} aria-label={tr("pages-content-page:timeline")}>
          <div className="flex min-h-[67px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <h2 className="font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">
                {filtering ? tr("common:filter-results") : tr("pages-content-page:recent-content")}
              </h2>
              {history.recipientFilterName && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-moss/30 bg-moss-soft px-2.5 py-1 text-[11px] text-moss">
                  {tr("pages-history-page:only-sent-to")}{" "}{history.recipientFilterName}
                  <button
                    type="button"
                    className="underline decoration-dotted underline-offset-2"
                    onClick={history.onClearRecipientFilter}
                  >
                    {tr("pages-history-page:clear")}</button>
                </span>
              )}
            </div>
            <span className="shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-faint">
              {filtering
                ? tr("pages-history-page:matches", { count: timeline.length, 0: timeline.length })
                : tr("pages-content-page:entries-total", { count: timeline.length, 0: timeline.length })}
            </span>
          </div>

          {timeline.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-7 py-16 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-paper-deep text-muted">
                <Icon name={filtering ? "search" : "history"} size={21} />
              </span>
              <p className="mt-4 font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
                {filtering ? tr("pages-history-page:no-matches-found") : tr("pages-content-page:no-content-yet")}
              </p>
              <p className="mt-2 max-w-[400px] text-[12.5px] leading-relaxed text-muted">
                {filtering
                  ? tr("pages-content-page:try-a-different-category-or-clear-the-filters")
                  : tr("pages-content-page:copied-text-and-file-transfers-appear-here-in-one-timeline")}
              </p>
              {filtering && (
                <button type="button" onClick={clearFilters} className={cn(buttonSecondary, "mt-4")}>
                  <Icon name="close" size={13} />
                  {tr("common:clear-search-and-filters")}
                </button>
              )}
              {filesError && (
                <p className="mt-2 text-[11.5px] text-danger">{tr("pages-content-page:cant-read-file-records")}</p>
              )}
            </div>
          ) : (
            <>
              <ul className="divide-y divide-line/60">
                {timeline.map((row) => {
                  const clipSelected = row.type === "clip" && history.selectedId === row.event.id;
                  const fileSelected = row.type === "file" && selectedFileId !== null &&
                    (selectedFileId === row.item.transfer_id || row.item.transfer_ids?.includes(selectedFileId));
                  const pinned = row.type === "clip" ? row.event.pinned : row.item.pinned;
                  const direction: "received" | "sent" | "local" =
                    row.type === "file"
                      ? (row.item.direction === "in" ? "received" : "sent")
                      : row.event.origin && row.event.origin !== history.localDeviceId
                        ? "received"
                        : row.event.sent_to_device
                          ? "sent"
                          : "local";
                  const directionSource = direction !== "received"
                    ? ""
                    : row.type === "file"
                      ? row.item.sender_name?.trim() ||
                        history.originLabels?.[row.item.sender] ||
                        tr("common:unknown-device")
                      : history.originLabels?.[row.event.origin ?? ""] || tr("common:other-device");
                  const outgoingRecipients = row.type === "file" && direction === "sent"
                    ? (row.item.targets?.length ?? Object.keys(row.item.delivery_peers ?? {}).length)
                    : 0;
                  const directionLabel = direction === "received"
                    ? tr("common:from", {0: directionSource})
                    : direction === "sent"
                      ? outgoingRecipients > 1
                        ? tr("pages-content-page:sent-to-device-count", {0: outgoingRecipients})
                        : tr("pages-content-page:direction-sent")
                      : tr("pages-content-page:direction-local");
                  const rowCategory =
                    row.type === "clip" ? taskCategoryForClip(row.event) : taskCategoryForFile(row.item);
                  const rowColor =
                    rowCategory === "color" && row.type === "clip" ? row.event.preview.trim() : "";
                  const fileStatus = row.type === "file" ? fileOutcome(row.item) : undefined;
                  const rowStatus = row.type === "file"
                    ? fileStatus
                    : direction === "received"
                      ? "received"
                      : direction === "sent"
                        ? row.event.delivery_state
                        : undefined;
                  const rowStatusLabel = rowStatus
                    ? row.type === "file" && awaitingConfirmation(row.item)
                      ? tr("pages-file-history-page:waiting-for-confirmation")
                      : outcomeMeta(rowStatus).label
                    : "";
                  const fileCounts = row.type === "file" ? fileDeliveryCounts(row.item) : undefined;
                  const clipCounts = row.type === "clip" && direction === "sent" &&
                    (row.event.delivery_total ?? 0) > 1 &&
                    (row.event.delivery_delivered ?? 0) > 0 &&
                    (row.event.delivery_delivered ?? 0) < (row.event.delivery_total ?? 0)
                    ? {delivered: row.event.delivery_delivered ?? 0, total: row.event.delivery_total ?? 0}
                    : undefined;
                  const rowCounts = row.type === "file" ? fileCounts : clipCounts;
                  const rowCountText = rowCounts
                    ? `${rowCounts.delivered}/${rowCounts.total}`
                    : "";
                  const rowStatusAriaLabel = rowCounts
                    ? rowStatus === "partial_delivered"
                      ? tr("pages-file-history-page:delivered-count", {
                          0: rowCounts.delivered, 1: rowCounts.total,
                        })
                      : `${rowStatusLabel}，${tr("pages-file-history-page:delivered-count", {
                          0: rowCounts.delivered, 1: rowCounts.total,
                        })}`
                    : rowStatusLabel;
                  const rowStatusInFlight = row.type === "file"
                    ? fileIsInFlight(row.item)
                    : rowStatus === "pending" || rowStatus === "sending";
                  return (
                    <li
                      key={row.key}
                      className={cn(
                        "group relative flex items-start gap-1 pl-1 pr-2 transition-colors",
                        clipSelected || fileSelected ? "bg-vermilion-soft/45" : "hover:bg-paper",
                      )}
                    >
                      {(clipSelected || fileSelected) && (
                        <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-vermilion" />
                      )}
                      <button
                        type="button"
                        onClick={() => (row.type === "clip" ? selectClip(row.event) : selectFile(row.item))}
                        className="min-w-0 flex-1 rounded-lg px-3 py-3.5 text-left focus-visible:bg-paper"
                        aria-pressed={clipSelected || fileSelected}
                      >
                        <span className="flex items-start gap-2.5">
                          <span
                            className={cn(
                              "mt-0.5 grid size-9 shrink-0 place-items-center rounded-[9px]",
                              rowColor
                                ? "border border-line/70 bg-paper-raised p-1"
                                : TASK_TYPE_TONES[rowCategory],
                            )}
                          >
                            {rowColor ? (
                              <span
                                className="block size-full rounded-[6px] border border-line"
                                style={{backgroundColor: rowColor}}
                              />
                            ) : (
                              <Icon name={TASK_TYPE_ICONS[rowCategory]} size={16} />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "flex min-w-0 items-center gap-2",
                                row.type === "clip" ? "pr-[122px]" : "pr-[92px]",
                              )}
                              data-testid={`content-title-line-${row.key}`}
                            >
                              <span className="min-w-0 flex-1">
                                <ClampedTitle
                                  text={
                                    row.type === "clip"
                                      ? row.event.preview || tr("common:empty-content")
                                      : row.item.name || tr("pages-file-history-page:unnamed-file")
                                  }
                                  textClassName="text-[13px] leading-[21px] text-ink-soft"
                                />
                              </span>
                            </span>
                            <span
                              className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-faint"
                              data-testid={`content-meta-line-${row.key}`}
                            >
                              <span>{tr(TASK_CATEGORY_LABEL_KEYS[rowCategory])}</span>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span>{formatBytes(row.type === "clip" ? row.event.size_bytes : row.item.size_bytes)}</span>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span>{formatRelativeTime(row.ts)}</span>
                              <span className="size-0.5 rounded-full bg-faint/70" />
                              <span className="inline-flex min-w-0 items-center gap-1">
                                {direction !== "local" && (
                                  <Icon name={direction === "received" ? "download" : "upload"} size={10} />
                                )}
                                {directionLabel}
                              </span>
                              {row.type === "clip" && row.event.sensitive && (
                                <span className="inline-flex items-center gap-1 text-danger">
                                  <Icon name="shield" size={10} /> {tr("common:sensitive")}
                                </span>
                              )}
                              {pinned && (
                                <span className="inline-flex items-center gap-1 text-gold">
                                  <Icon name="pinFilled" size={10} /> {tr("common:pinned")}
                                </span>
                              )}
                              {rowStatus && (
                                <>
                                  <span className="size-0.5 rounded-full bg-faint/70" />
                                  <span
                                    className={cn(
                                      "inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold",
                                      outcomeTextClassName(rowStatus),
                                    )}
                                    aria-label={rowStatusAriaLabel}
                                    data-testid={`content-row-status-${row.key}`}
                                  >
                                    <span className={cn("size-1.5 rounded-full bg-current", rowStatusInFlight && "animate-pulse-dot")} />
                                    {rowStatusLabel}
                                    {rowCountText ? <span className="tabular-nums">{rowCountText}</span> : null}
                                  </span>
                                </>
                              )}
                            </span>
                          </span>
                        </span>
                      </button>
                      <div
                        className="pointer-events-none absolute right-2 top-3 z-10 flex items-center gap-0.5 opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                        data-testid={`content-row-actions-${row.key}`}
                      >
                        {row.type === "clip" && (
                          <button
                            type="button"
                            aria-label={tr("pages-content-page:apply-to-local-clipboard")}
                            title={tr("pages-content-page:apply-to-local-clipboard")}
                            disabled={busyAny}
                            onClick={() => history.onApply(row.event.id)}
                            className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                          >
                            <Icon
                              name={history.busy === `apply:${row.event.id}` ? "spinner" : "copy"}
                              size={14}
                              className={history.busy === `apply:${row.event.id}` ? "animate-spin" : ""}
                            />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={pinned ? tr("common:unpin") : tr("common:pin")}
                          title={pinned ? tr("common:unpin") : tr("common:pin")}
                          disabled={busyAny}
                          onClick={() => (row.type === "clip" ? history.onTogglePin(row.event) : void toggleFilePin(row.item))}
                          className={cn(
                            "grid size-7 place-items-center rounded-lg transition hover:bg-paper-deep",
                            pinned ? "text-gold" : "text-faint hover:text-ink-soft",
                          )}
                        >
                          <Icon name={pinned ? "pinFilled" : "pin"} size={14} />
                        </button>
                        {row.type === "clip" ? (
                          <button
                            type="button"
                            aria-label={tr("pages-history-page:delete-this-record")}
                            title={tr("pages-history-page:delete-this-record")}
                            disabled={busyAny}
                            onClick={() => setPendingClipDelete(row.event)}
                            className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger"
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        ) : fileIsInFlight(row.item) ? (
                          <button
                            type="button"
                            aria-label={row.item.direction === "in" ? tr("pages-file-history-page:decline-transfer") : tr("pages-file-history-page:cancel-transfer")}
                            title={row.item.direction === "in" ? tr("pages-file-history-page:decline-transfer") : tr("pages-file-history-page:cancel-transfer")}
                            disabled={fileBusy === `cancel:${row.item.transfer_id}`}
                            onClick={() => void cancelFile(row.item)}
                            className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                          >
                            <Icon name={fileBusy === `cancel:${row.item.transfer_id}` ? "spinner" : "close"} size={14} className={fileBusy === `cancel:${row.item.transfer_id}` ? "animate-spin" : ""} />
                          </button>
                        ) : row.type === "file" ? (
                          <button
                            type="button"
                            aria-label={tr("pages-file-history-page:delete-record")}
                            title={tr("pages-file-history-page:delete-record")}
                            disabled={fileBusy !== null}
                            onClick={() => setPendingFileDelete(row.item)}
                            className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-danger-soft hover:text-danger"
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={tr("pages-content-page:open-details")}
                          title={tr("pages-content-page:open-details")}
                          onClick={() => (row.type === "clip" ? selectClip(row.event) : selectFile(row.item))}
                          className="grid size-7 place-items-center rounded-lg text-faint transition hover:bg-paper-deep hover:text-ink"
                        >
                          <Icon name="chevronRight" size={14} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {(history.hasMore || fileHasMore) && (
                <div className="border-t border-line/60 px-5 py-4 text-center">
                  <button
                    type="button"
                    className={buttonGhost}
                    disabled={history.loadingMore || filesLoadingMore}
                    onClick={() => {
                      if (history.hasMore) history.onLoadMore();
                      if (showFiles && fileHasMore) {
                        setFilesLoadingMore(true);
                        void loadFiles(fileQuery, activeTimeRange, fileItems.length).finally(() => setFilesLoadingMore(false));
                      }
                    }}
                  >
                    {history.loadingMore || filesLoadingMore ? tr("common:loading") : tr("common:load-earlier-records")}
                  </button>
                </div>
              )}
            </>
          )}
      </section>

      {detailInline ? renderDetailPanel(false) : null}
      </div>

      {detailDrawer ? (
        <ModalShell
          open
          placement="right"
          labelledBy={DETAIL_DRAWER_TITLE_ID}
          onDismiss={closeDetail}
        >
          {renderDetailPanel(true, DETAIL_DRAWER_TITLE_ID)}
        </ModalShell>
      ) : null}

      <ConfirmDialog
        open={confirmClear}
        title={tr("pages-history-page:clear-unpinned-records")}
        description={tr("pages-history-page:all-unpinned-clipboard-history-on-this-device-will-be-deleted-pi")}
        confirmLabel={tr("pages-history-page:clear-unpinned")}
        danger
        busy={clearing}
        onConfirm={() => void clearUnpinned()}
        onCancel={() => setConfirmClear(false)}
      />
      <ConfirmDialog
        open={pendingClipDelete !== null}
        title={tr("pages-history-page:delete-this-record-2")}
        description={tr("pages-history-page:deleting-removes-the-item-from-this-devices-clipboard-history-an")}
        confirmLabel={tr("pages-history-page:confirm-deletion")}
        danger
        busy={deletingClip}
        onConfirm={() => void deleteClipConfirmed()}
        onCancel={() => setPendingClipDelete(null)}
      />
      <ConfirmDialog
        open={pendingFileDelete !== null}
        title={tr("pages-file-history-page:delete-this-record-title", { 0: pendingFileDelete?.name || "" })}
        description={tr("pages-file-history-page:deleting-only-removes-this-devices-record")}
        confirmLabel={tr("pages-file-history-page:confirm-delete")}
        danger
        busy={deletingFile}
        onConfirm={() => void deleteFileConfirmed()}
        onCancel={() => setPendingFileDelete(null)}
      />
      <TaskManagerDialog
        open={taskManagerOpen}
        onClose={() => setTaskManagerOpen(false)}
        retryLimit={fileRetryCount ?? 5}
      />
    </div>
  );
}

/** Mirrors FileRow's "waiting for confirmation" corner case. */
function awaitingConfirmation(item: FileHistoryItem): boolean {
  return (
    item.direction === "out" &&
    item.delivery_state === "sending" &&
    item.size_bytes > 0 &&
    item.bytes_done >= item.size_bytes
  );
}
