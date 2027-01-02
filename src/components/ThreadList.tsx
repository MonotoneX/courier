import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import DOMPurify from "dompurify";
import {
  Archive,
  Check,
  ChevronDown,
  Cloud,
  Filter,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  queryKeys,
  useAccounts,
  useBulkThreadAction,
  useEmptyFolder,
  useFolders,
  useLoadMoreMessages,
  useOutbox,
  usePendingActions,
  useSchedulePendingThreadAction,
  useScheduledSends,
  useSearchRemoteMessages,
  useSearchThreads,
  useSettings,
  useThreads,
  useToggleStarred,
  useToggleUnread,
} from "@/lib/queries";
import {
  decodeHtmlEntities,
  formatSenderLabel,
  formatShortDate,
} from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OutboxQueueRows } from "@/components/OutboxQueueRows";
import type { ThreadSummary } from "@/types/courier";

function sanitizeHighlight(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ["mark"],
    ALLOWED_ATTR: [],
  });
}

function isInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    (el as HTMLElement).isContentEditable
  );
}

interface ThreadRowProps {
  thread: ThreadSummary;
  index: number;
  start: number;
  height: number;
  density: "compact" | "default" | "comfortable";
  isFocused: boolean;
  isMultiSelected: boolean;
  isMultiSelecting: boolean;
  showAccountStripe: boolean;
  onRowClick: (e: React.MouseEvent, thread: ThreadSummary) => void;
  onRowAuxClick: (e: React.MouseEvent, thread: ThreadSummary) => void;
  onRowDoubleClick: (e: React.MouseEvent, thread: ThreadSummary) => void;
  onRowKeyDown: (e: React.KeyboardEvent, thread: ThreadSummary) => void;
  onPrefetch: (accountId: string, threadId: string) => void;
  onArchive: (thread: ThreadSummary, isSelected: boolean) => void;
  onTrash: (thread: ThreadSummary, isSelected: boolean) => void;
  onToggleUnread: (thread: ThreadSummary) => void;
  onToggleStarred: (thread: ThreadSummary) => void;
}

const ThreadRow = memo(function ThreadRow({
  thread,
  index,
  start,
  height,
  density,
  isFocused,
  isMultiSelected,
  isMultiSelecting,
  showAccountStripe,
  onRowClick,
  onRowAuxClick,
  onRowDoubleClick,
  onRowKeyDown,
  onPrefetch,
  onArchive,
  onTrash,
  onToggleUnread,
  onToggleStarred,
}: ThreadRowProps) {
  const prefetchTimerRef = useRef<number | null>(null);
  const isSelected = isMultiSelecting ? isMultiSelected : isFocused;

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current !== null) {
        window.clearTimeout(prefetchTimerRef.current);
      }
    };
  }, []);

  const paddingY =
    density === "compact"
      ? "py-1.5"
      : density === "comfortable"
        ? "py-3"
        : "py-2";

  const senderLabel = useMemo(
    () => decodeHtmlEntities(formatSenderLabel(thread.fromName, thread.fromEmail)),
    [thread.fromName, thread.fromEmail],
  );
  const subjectLabel = useMemo(
    () => decodeHtmlEntities(thread.subject || "(No subject)"),
    [thread.subject],
  );
  const dateLabel = useMemo(
    () => formatShortDate(thread.lastMessageAt),
    [thread.lastMessageAt],
  );
  const snippetHtml = useMemo(
    () =>
      thread.highlight
        ? sanitizeHighlight(decodeHtmlEntities(thread.highlight))
        : null,
    [thread.highlight],
  );
  const snippetText = useMemo(
    () =>
      thread.highlight ? null : decodeHtmlEntities(thread.snippet) || "\u00A0",
    [thread.highlight, thread.snippet],
  );

  return (
    <div
      data-index={index}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: `${height}px`,
        transform: `translate3d(0, ${start}px, 0)`,
        contain: "strict",
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-selected={isSelected}
        onMouseEnter={() => {
          if (prefetchTimerRef.current !== null) {
            window.clearTimeout(prefetchTimerRef.current);
          }
          prefetchTimerRef.current = window.setTimeout(() => {
            prefetchTimerRef.current = null;
            onPrefetch(thread.accountId, thread.threadId);
          }, 150);
        }}
        onMouseLeave={() => {
          if (prefetchTimerRef.current !== null) {
            window.clearTimeout(prefetchTimerRef.current);
            prefetchTimerRef.current = null;
          }
        }}
        onClick={(e) => onRowClick(e, thread)}
        onAuxClick={(e) => onRowAuxClick(e, thread)}
        onDoubleClick={(e) => onRowDoubleClick(e, thread)}
        onKeyDown={(e) => onRowKeyDown(e, thread)}
        className={`group relative flex h-full cursor-pointer select-none flex-col justify-center gap-1 overflow-hidden border-b border-border px-3.5 ${paddingY} ${
          isMultiSelected
            ? isFocused
              ? "bg-accent/15"
              : "bg-accent/10"
            : isSelected
              ? "bg-surface-2"
              : "bg-bg hover:bg-surface"
        }`}
      >
        {/* Left selection bar or subtle unified-inbox account stripe */}
        {isSelected ? (
          <span
            className={`absolute inset-y-0 left-0 bg-accent ${
              isMultiSelected ? "w-1" : "w-0.5"
            }`}
          />
        ) : showAccountStripe ? (
          <span
            className="absolute inset-y-2 left-0 w-0.5 rounded-r opacity-75"
            style={{
              backgroundColor: thread.accountColor || "#0070f3",
            }}
            title={thread.accountEmail}
          />
        ) : null}

        {/* Row 1: unread dot + sender + count + attachment + date */}
        <div className="flex h-6 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {thread.unread && (
              <>
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-accent"
                  title="Unread"
                />
                <span className="sr-only">Unread</span>
              </>
            )}
            <span
              className={`truncate text-sm leading-snug ${
                thread.unread
                  ? "font-semibold text-fg"
                  : "font-medium text-fg/90"
              }`}
            >
              {senderLabel}
            </span>
            {thread.messageCount > 1 && (
              <span
                aria-label={`${thread.messageCount} messages`}
                className="shrink-0 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs leading-none tabular-nums text-fg-muted"
              >
                {thread.messageCount}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {thread.hasAttachments && (
              <Paperclip
                className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400"
                aria-label="Has attachments"
              />
            )}
            <span
              className={`font-mono text-xs tabular-nums text-fg-muted ${
                isMultiSelecting
                  ? ""
                  : "group-hover:hidden group-focus-within:hidden"
              }`}
            >
              {dateLabel}
            </span>
            {/* Quick hover/focus actions (hidden while multi-selecting) */}
            {!isMultiSelecting && (
              <div className="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex">
                <button
                  type="button"
                  title="Archive (e)"
                  aria-label="Archive conversation"
                  onClick={(e) => {
                    e.stopPropagation();
                    onArchive(thread, isSelected);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg"
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title="Trash (#)"
                  aria-label="Move conversation to Trash"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTrash(thread, isSelected);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-fg-muted hover:bg-surface-2 hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title={thread.unread ? "Mark read (u)" : "Mark unread (u)"}
                  aria-label={
                    thread.unread
                      ? "Mark conversation as read"
                      : "Mark conversation as unread"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleUnread(thread);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg"
                >
                  {thread.unread ? (
                    <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: subject + star */}
        <div className="flex items-center justify-between gap-2">
          <span
            className={`truncate text-xs leading-snug ${
              thread.unread
                ? "font-semibold text-fg"
                : "font-medium text-fg/85"
            }`}
          >
            {subjectLabel}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleStarred(thread);
            }}
            title={thread.starred ? "Unstar (s)" : "Star (s)"}
            aria-label={
              thread.starred ? "Unstar conversation" : "Star conversation"
            }
            aria-pressed={thread.starred}
            className={`shrink-0 rounded p-0.5 ${
              thread.starred
                ? "text-amber-500 dark:text-amber-400"
                : "text-fg-muted/70 hover:text-fg"
            }`}
          >
            <Star
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${
                thread.starred ? "fill-amber-400" : ""
              }`}
            />
          </button>
        </div>

        {/* Row 3: snippet or FTS5 highlight */}
        {density !== "compact" && (
          <div className="courier-snippet truncate text-xs leading-normal text-fg-muted">
            {snippetHtml !== null ? (
              <span dangerouslySetInnerHTML={{ __html: snippetHtml }} />
            ) : (
              snippetText
            )}
          </div>
        )}
      </div>
    </div>
  );
});

export function ThreadList() {
  const activeView = useUiStore((s) => s.activeView);
  const activeTabId = useUiStore((s) => s.activeTabId);
  const tabs = useUiStore((s) => s.tabs);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const isMailWorkspace =
    activeTabId === "mail" || activeTab?.kind === "mailbox";
  const selectedAccountId = useUiStore((s) => s.selectedAccountId);
  const selectedFolderId = useUiStore((s) => s.selectedFolderId);
  const selectedFolderRole = useUiStore((s) => s.selectedFolderRole);
  const starredOnly = useUiStore((s) => s.starredOnly);
  const unifiedFilterAccountId = useUiStore((s) => s.unifiedFilterAccountId);
  const selectedThread = useUiStore((s) => s.selectedThread);
  const selectedThreads = useUiStore((s) => s.selectedThreads);
  const searchText = useUiStore((s) => s.searchText);
  const fuzzySearch = useUiStore((s) => s.fuzzySearch);
  const composerOpen = useUiStore((s) => s.composerState.open);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const accountWizardOpen = useUiStore((s) => s.accountWizardOpen);
  const hiddenThreadKeys = useUiStore((s) => s.hiddenThreadKeys);

  const setUnifiedFilterAccountId = useUiStore(
    (s) => s.setUnifiedFilterAccountId,
  );
  const setSelectedThread = useUiStore((s) => s.setSelectedThread);
  const toggleThreadSelection = useUiStore((s) => s.toggleThreadSelection);
  const selectThreadRange = useUiStore((s) => s.selectThreadRange);
  const selectAllThreads = useUiStore((s) => s.selectAllThreads);
  const clearSelection = useUiStore((s) => s.clearSelection);
  const openThreadTab = useUiStore((s) => s.openThreadTab);
  const showToast = useUiStore((s) => s.showToast);
  const queryClient = useQueryClient();

  const [localLimit, setLocalLimit] = useState(100);
  const [reachedRemoteEnd, setReachedRemoteEnd] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollCheckRafRef = useRef<number | null>(null);
  const scrollIdleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (scrollCheckRafRef.current !== null) {
        window.cancelAnimationFrame(scrollCheckRafRef.current);
      }
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
    };
  }, []);

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(selectedAccountId);
  const { data: pendingActions = [] } = usePendingActions();
  const { data: scheduledSends = [] } = useScheduledSends();
  const { data: outboxItems = [] } = useOutbox();
  const schedulePendingThreadAction = useSchedulePendingThreadAction();
  const loadMoreMessages = useLoadMoreMessages();

  // Reset pagination when switching folder/account/filter
  useEffect(() => {
    setLocalLimit(100);
    setReachedRemoteEnd(false);
  }, [
    selectedAccountId,
    unifiedFilterAccountId,
    selectedFolderId,
    selectedFolderRole,
    starredOnly,
  ]);

  const effectiveAccountId = selectedAccountId ?? unifiedFilterAccountId;
  const isSearching = searchText.trim().length > 0;
  const selectedFolderObj = selectedFolderId
    ? folders.find((f) => f.id === selectedFolderId)
    : undefined;
  const isOutboxView =
    !starredOnly &&
    (selectedFolderRole === "outbox" || selectedFolderObj?.role === "outbox");
  const localOutboxCount = useMemo(() => {
    if (!isOutboxView || isSearching) return 0;
    const pendingCount = pendingActions.filter(
      (a) =>
        a.kind === "send" &&
        (!effectiveAccountId || a.accountId === effectiveAccountId),
    ).length;
    const scheduledCount = effectiveAccountId
      ? scheduledSends.filter((s) => s.accountId === effectiveAccountId).length
      : scheduledSends.length;
    const queuedCount = effectiveAccountId
      ? outboxItems.filter((o) => o.accountId === effectiveAccountId).length
      : outboxItems.length;
    return pendingCount + scheduledCount + queuedCount;
  }, [
    isOutboxView,
    isSearching,
    effectiveAccountId,
    pendingActions,
    scheduledSends,
    outboxItems,
  ]);

  const threadsQuery = useThreads({
    accountId: effectiveAccountId,
    folderId: selectedFolderId,
    folderRole: selectedFolderRole,
    starredOnly,
    limit: localLimit,
    offset: 0,
  });

  const [debouncedSearch, setDebouncedSearch] = useState(searchText.trim());

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 160);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const searchQuery = useSearchThreads(
    {
      query: debouncedSearch,
      accountId: effectiveAccountId,
      folderId: selectedFolderId,
      folderRole: selectedFolderRole,
      fuzzy: fuzzySearch,
      limit: 100,
    },
    debouncedSearch.length > 0,
  );
  const searchRemoteMessages = useSearchRemoteMessages();
  const [remoteSearchedQuery, setRemoteSearchedQuery] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setRemoteSearchedQuery(null);
  }, [debouncedSearch, effectiveAccountId]);

  const handleSearchServerHistory = useCallback(() => {
    const q = debouncedSearch.trim();
    if (!q || searchRemoteMessages.isPending) return;
    searchRemoteMessages.mutate(
      {
        query: q,
        accountId: effectiveAccountId,
        folderId: null,
        folderRole: null,
        fuzzy: fuzzySearch,
        limit: 50,
      },
      {
        onSuccess: (added) => {
          setRemoteSearchedQuery(q);
          if (added > 0) {
            showToast(
              `Found ${added} older email${added === 1 ? "" : "s"} on server`,
              "success",
            );
          } else {
            showToast("No older matching emails found on server");
          }
        },
        onError: (err) =>
          showToast(
            err instanceof Error
              ? err.message
              : "Failed to search older emails on server",
            "error",
          ),
      },
    );
  }, [
    debouncedSearch,
    effectiveAccountId,
    fuzzySearch,
    searchRemoteMessages,
    showToast,
  ]);

  const pendingHiddenKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const action of pendingActions) {
      if (action.kind === "archive" || action.kind === "trash") {
        for (const t of action.threads) {
          keys.add(`${t.accountId}:${t.threadId}`);
        }
      }
    }
    return keys;
  }, [pendingActions]);

  const rawThreads: ThreadSummary[] = isSearching
    ? (searchQuery.data ?? [])
    : (threadsQuery.data ?? []);
  const threads = useMemo(
    () =>
      rawThreads.filter((t) => {
        const key = `${t.accountId}:${t.threadId}`;
        return !hiddenThreadKeys[key] && !pendingHiddenKeys.has(key);
      }),
    [rawThreads, hiddenThreadKeys, pendingHiddenKeys],
  );
  const isLoading = isSearching ? searchQuery.isLoading : threadsQuery.isLoading;
  const activeError = isSearching ? searchQuery.error : threadsQuery.error;

  const toggleUnread = useToggleUnread();
  const toggleStarred = useToggleStarred();
  const bulkThreadAction = useBulkThreadAction();
  const emptyFolder = useEmptyFolder();
  const [confirmEmptyOpen, setConfirmEmptyOpen] = useState(false);

  const isMultiSelecting = selectedThreads.length > 1;
  const selectedKeySet = useMemo(
    () => new Set(selectedThreads.map((t) => `${t.accountId}:${t.threadId}`)),
    [selectedThreads],
  );
  const orderedThreadRefs = useMemo(
    () =>
      threads.map((t) => ({
        accountId: t.accountId,
        threadId: t.threadId,
      })),
    [threads],
  );
  const selectedThreadSummaries = useMemo(
    () =>
      isMultiSelecting
        ? threads.filter((t) =>
            selectedKeySet.has(`${t.accountId}:${t.threadId}`),
          )
        : [],
    [isMultiSelecting, threads, selectedKeySet],
  );
  const anySelectedUnread = selectedThreadSummaries.some((t) => t.unread);
  const allSelectedStarred =
    selectedThreadSummaries.length > 0 &&
    selectedThreadSummaries.every((t) => t.starred);

  const runBulkArchive = useCallback(
    (targets: Array<{ accountId: string; threadId: string }>) => {
      if (targets.length === 0) return;
      schedulePendingThreadAction.mutate(
        {
          kind: "archive",
          label: `${targets.length} conversations archived`,
          threads: targets,
        },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
      clearSelection();
    },
    [schedulePendingThreadAction, clearSelection, showToast],
  );

  const runBulkTrash = useCallback(
    (targets: Array<{ accountId: string; threadId: string }>) => {
      if (targets.length === 0) return;
      schedulePendingThreadAction.mutate(
        {
          kind: "trash",
          label: `${targets.length} conversations moved to Trash`,
          threads: targets,
        },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
      clearSelection();
    },
    [schedulePendingThreadAction, clearSelection, showToast],
  );

  const runBulkUnread = useCallback(
    (
      targets: Array<{ accountId: string; threadId: string }>,
      unread: boolean,
    ) => {
      if (targets.length === 0) return;
      bulkThreadAction.mutate(
        { threads: targets, action: unread ? "mark_unread" : "mark_read" },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
    },
    [bulkThreadAction, showToast],
  );

  const runBulkStarred = useCallback(
    (
      targets: Array<{ accountId: string; threadId: string }>,
      starred: boolean,
    ) => {
      if (targets.length === 0) return;
      bulkThreadAction.mutate(
        { threads: targets, action: starred ? "star" : "unstar" },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
    },
    [bulkThreadAction, showToast],
  );

  const headerTitle = useMemo(() => {
    if (isSearching) return "Search Results";
    if (starredOnly) return "Starred";
    if (selectedAccountId && selectedFolderId) {
      const acc = accounts.find((a) => a.id === selectedAccountId);
      const fld = folders.find((f) => f.id === selectedFolderId);
      return `${acc?.displayName || acc?.email || "Account"} · ${fld?.name || "Folder"}`;
    }
    const role = selectedFolderRole || "inbox";
    return `Unified ${role.charAt(0).toUpperCase()}${role.slice(1)}`;
  }, [
    isSearching,
    starredOnly,
    selectedAccountId,
    selectedFolderId,
    selectedFolderRole,
    accounts,
    folders,
  ]);

  const scaleFactor = (settings.uiFontSize * settings.uiScale * 1.25) / 16;
  const rowHeight = Math.round(
    (settings.density === "compact"
      ? 68
      : settings.density === "comfortable"
        ? 106
        : 92) * scaleFactor,
  );

  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => rowHeight,
    overscan: 6,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, settings.density, settings.uiFontSize, settings.uiScale, virtualizer]);

  const prefetchEnabled = settings.prefetchEmails ?? true;

  const handleRowPrefetch = useCallback(
    (accountId: string, threadId: string) => {
      if (!prefetchEnabled) return;
      void queryClient.prefetchQuery({
        queryKey: queryKeys.threadMessages(accountId, threadId),
        queryFn: () => api.getThreadMessages(accountId, threadId),
        staleTime: 60_000,
      });
    },
    [queryClient, prefetchEnabled],
  );

  const handleRowClick = useCallback(
    (e: React.MouseEvent, thread: ThreadSummary) => {
      const ref = { accountId: thread.accountId, threadId: thread.threadId };
      if (e.shiftKey) {
        e.preventDefault();
        selectThreadRange(orderedThreadRefs, ref, e.ctrlKey || e.metaKey);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        toggleThreadSelection(ref);
        return;
      }
      setSelectedThread(ref);
    },
    [orderedThreadRefs, selectThreadRange, toggleThreadSelection, setSelectedThread],
  );

  const handleRowAuxClick = useCallback(
    (e: React.MouseEvent, thread: ThreadSummary) => {
      if (e.button === 1) {
        e.preventDefault();
        openThreadTab({
          accountId: thread.accountId,
          threadId: thread.threadId,
          title: decodeHtmlEntities(thread.subject || "(No subject)"),
        });
      }
    },
    [openThreadTab],
  );

  const handleRowDoubleClick = useCallback(
    (e: React.MouseEvent, thread: ThreadSummary) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      openThreadTab({
        accountId: thread.accountId,
        threadId: thread.threadId,
        title: decodeHtmlEntities(thread.subject || "(No subject)"),
      });
    },
    [openThreadTab],
  );

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent, thread: ThreadSummary) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setSelectedThread({
          accountId: thread.accountId,
          threadId: thread.threadId,
        });
      }
    },
    [setSelectedThread],
  );

  const handleRowArchive = useCallback(
    (thread: ThreadSummary, isSelected: boolean) => {
      const target = {
        accountId: thread.accountId,
        threadId: thread.threadId,
      };
      schedulePendingThreadAction.mutate(
        {
          kind: "archive",
          label: "Thread archived",
          threads: [target],
        },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
      if (isSelected) {
        setSelectedThread(null);
      }
    },
    [schedulePendingThreadAction, setSelectedThread, showToast],
  );

  const handleRowTrash = useCallback(
    (thread: ThreadSummary, isSelected: boolean) => {
      const target = {
        accountId: thread.accountId,
        threadId: thread.threadId,
      };
      schedulePendingThreadAction.mutate(
        {
          kind: "trash",
          label: "Moved to Trash",
          threads: [target],
        },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
      if (isSelected) {
        setSelectedThread(null);
      }
    },
    [schedulePendingThreadAction, setSelectedThread, showToast],
  );

  const handleRowToggleUnread = useCallback(
    (thread: ThreadSummary) => {
      toggleUnread.mutate({
        accountId: thread.accountId,
        threadId: thread.threadId,
        unread: !thread.unread,
      });
    },
    [toggleUnread],
  );

  const handleRowToggleStarred = useCallback(
    (thread: ThreadSummary) => {
      toggleStarred.mutate({
        accountId: thread.accountId,
        threadId: thread.threadId,
        starred: !thread.starred,
      });
    },
    [toggleStarred],
  );

  // Keyboard navigation in thread list
  useEffect(() => {
    if (
      !isMailWorkspace ||
      activeView !== "mail" ||
      composerOpen ||
      commandPaletteOpen ||
      accountWizardOpen
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (threads.length > 0) {
          e.preventDefault();
          selectAllThreads(orderedThreadRefs);
        }
        return;
      }

      if (e.key === "Escape" && isMultiSelecting) {
        e.preventDefault();
        clearSelection();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (threads.length === 0) return;

      const currentIndex = selectedThread
        ? threads.findIndex(
            (t) =>
              t.accountId === selectedThread.accountId &&
              t.threadId === selectedThread.threadId,
          )
        : -1;

      const keyLower = e.key.toLowerCase();

      if (keyLower === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIndex = Math.min(threads.length - 1, currentIndex + 1);
        const next = threads[nextIndex];
        if (next) {
          const ref = { accountId: next.accountId, threadId: next.threadId };
          if (e.shiftKey) {
            selectThreadRange(orderedThreadRefs, ref, false);
          } else {
            setSelectedThread(ref);
          }
          virtualizer.scrollToIndex(nextIndex, { align: "auto" });
        }
      } else if (keyLower === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const prevIndex =
          currentIndex <= 0 ? 0 : Math.max(0, currentIndex - 1);
        const prev = threads[prevIndex];
        if (prev) {
          const ref = { accountId: prev.accountId, threadId: prev.threadId };
          if (e.shiftKey) {
            selectThreadRange(orderedThreadRefs, ref, false);
          } else {
            setSelectedThread(ref);
          }
          virtualizer.scrollToIndex(prevIndex, { align: "auto" });
        }
      } else if (isMultiSelecting) {
        if (e.key === "e") {
          e.preventDefault();
          runBulkArchive(selectedThreads);
        } else if (e.key === "#" || e.key === "Delete") {
          e.preventDefault();
          runBulkTrash(selectedThreads);
        } else if (e.key.toLowerCase() === "s") {
          e.preventDefault();
          runBulkStarred(selectedThreads, !allSelectedStarred);
        } else if (e.key.toLowerCase() === "u") {
          e.preventDefault();
          runBulkUnread(selectedThreads, !anySelectedUnread);
        }
      } else if (currentIndex >= 0) {
        const current = threads[currentIndex];
        if (!current) return;

        if (e.key.toLowerCase() === "e") {
          e.preventDefault();
          const target = {
            accountId: current.accountId,
            threadId: current.threadId,
          };
          schedulePendingThreadAction.mutate(
            {
              kind: "archive",
              label: "Thread archived",
              threads: [target],
            },
            {
              onError: (err) =>
                showToast(
                  err instanceof Error ? err.message : String(err),
                  "error",
                ),
            },
          );
          const next = threads[currentIndex + 1] ?? threads[currentIndex - 1];
          setSelectedThread(
            next
              ? { accountId: next.accountId, threadId: next.threadId }
              : null,
          );
        } else if (e.key === "#" || e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          const target = {
            accountId: current.accountId,
            threadId: current.threadId,
          };
          schedulePendingThreadAction.mutate(
            {
              kind: "trash",
              label: "Moved to Trash",
              threads: [target],
            },
            {
              onError: (err) =>
                showToast(
                  err instanceof Error ? err.message : String(err),
                  "error",
                ),
            },
          );
          const next = threads[currentIndex + 1] ?? threads[currentIndex - 1];
          setSelectedThread(
            next
              ? { accountId: next.accountId, threadId: next.threadId }
              : null,
          );
        } else if (e.key.toLowerCase() === "s") {
          e.preventDefault();
          toggleStarred.mutate({
            accountId: current.accountId,
            threadId: current.threadId,
            starred: !current.starred,
          });
        } else if (e.key.toLowerCase() === "u") {
          e.preventDefault();
          toggleUnread.mutate({
            accountId: current.accountId,
            threadId: current.threadId,
            unread: !current.unread,
          });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isMailWorkspace,
    activeView,
    composerOpen,
    commandPaletteOpen,
    accountWizardOpen,
    threads,
    orderedThreadRefs,
    selectedThread,
    selectedThreads,
    isMultiSelecting,
    anySelectedUnread,
    allSelectedStarred,
    setSelectedThread,
    selectThreadRange,
    selectAllThreads,
    clearSelection,
    virtualizer,
    toggleStarred,
    toggleUnread,
    schedulePendingThreadAction,
    showToast,
    runBulkArchive,
    runBulkTrash,
    runBulkStarred,
    runBulkUnread,
  ]);

  const hideOnMobile = Boolean(selectedThread);
  const activeFilterAcc = !selectedAccountId
    ? (accounts.find((a) => a.id === unifiedFilterAccountId) ?? null)
    : null;

  return (
    <section
      aria-label={headerTitle}
      className={`${
        hideOnMobile ? "hidden md:flex" : "flex"
      } h-full w-full shrink-0 flex-col bg-bg md:w-[19rem] md:border-r md:border-border lg:w-[21rem] xl:w-[24rem]`}
    >
      {/* Header / Contextual Bulk Action Bar */}
      {isMultiSelecting ? (
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={clearSelection}
              title="Clear selection (Esc)"
              aria-label="Clear selection"
              className="rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="truncate text-xs font-semibold tabular-nums text-fg">
              {selectedThreads.length} selected
            </span>
            {selectedThreads.length < threads.length && (
              <button
                type="button"
                onClick={() => selectAllThreads(orderedThreadRefs)}
                title="Select all loaded (Ctrl+A)"
                className="rounded border border-border bg-surface px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
              >
                All
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => runBulkArchive(selectedThreads)}
              title="Archive selected (e)"
              aria-label="Archive selected conversations"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => runBulkTrash(selectedThreads)}
              title="Move selected to Trash (# / Del)"
              aria-label="Move selected conversations to Trash"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => runBulkUnread(selectedThreads, !anySelectedUnread)}
              title={
                anySelectedUnread
                  ? "Mark selected as read (u)"
                  : "Mark selected as unread (u)"
              }
              aria-label={
                anySelectedUnread
                  ? "Mark selected conversations as read"
                  : "Mark selected conversations as unread"
              }
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              {anySelectedUnread ? (
                <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                runBulkStarred(selectedThreads, !allSelectedStarred)
              }
              title={
                allSelectedStarred ? "Unstar selected (s)" : "Star selected (s)"
              }
              aria-label={
                allSelectedStarred
                  ? "Unstar selected conversations"
                  : "Star selected conversations"
              }
              aria-pressed={allSelectedStarred}
              className={`rounded-md p-1.5 transition-colors hover:bg-surface-2 ${
                allSelectedStarred
                  ? "text-amber-500 dark:text-amber-400"
                  : "text-fg-muted hover:text-fg"
              }`}
            >
              <Star
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${
                  allSelectedStarred ? "fill-amber-400" : ""
                }`}
              />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <h2 className="min-w-0 truncate text-sm font-semibold tracking-tight text-fg">
            {headerTitle}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            {/* Compact inline account filter pill for Unified views */}
            {!selectedAccountId && accounts.length > 1 && (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Filter mailbox by account"
                    title={
                      activeFilterAcc
                        ? `Filtered to ${activeFilterAcc.displayName || activeFilterAcc.email}`
                        : `All accounts (${accounts.length})`
                    }
                    className={`flex max-w-[9.5rem] items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors ${
                      activeFilterAcc
                        ? "bg-accent/15 text-fg hover:bg-accent/20"
                        : "bg-surface-2/70 text-fg-muted hover:bg-surface-2 hover:text-fg"
                    }`}
                  >
                    {activeFilterAcc ? (
                      <>
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: activeFilterAcc.color || "#0070f3",
                          }}
                        />
                        <span className="truncate font-medium">
                          {activeFilterAcc.displayName || activeFilterAcc.email}
                        </span>
                      </>
                    ) : (
                      <>
                        <Filter
                          className="h-3 w-3 shrink-0 text-fg-muted"
                          aria-hidden="true"
                        />
                        <span className="truncate tabular-nums">
                          All ({accounts.length})
                        </span>
                      </>
                    )}
                    <ChevronDown
                      className="h-3 w-3 shrink-0 opacity-70"
                      aria-hidden="true"
                    />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side="bottom"
                    align="end"
                    sideOffset={6}
                    className="z-50 max-h-72 min-w-[15rem] max-w-[20rem] overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 shadow-2xl"
                  >
                    <DropdownMenu.Item
                      onSelect={() => setUnifiedFilterAccountId(null)}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs text-fg outline-none hover:bg-surface-2 focus:bg-surface-2"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <Filter className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
                        All accounts ({accounts.length})
                      </span>
                      {unifiedFilterAccountId === null && (
                        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      )}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 h-px bg-border" />
                    {accounts.map((acc) => {
                      const selected = unifiedFilterAccountId === acc.id;
                      return (
                        <DropdownMenu.Item
                          key={acc.id}
                          onSelect={() => setUnifiedFilterAccountId(acc.id)}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs outline-none hover:bg-surface-2 focus:bg-surface-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: acc.color || "#0070f3" }}
                            />
                            <div className="min-w-0">
                              <div className="truncate font-medium text-fg">
                                {acc.displayName || acc.email}
                              </div>
                              <div className="truncate font-mono text-xs text-fg-muted">
                                {acc.email}
                              </div>
                            </div>
                          </div>
                          {selected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          )}
                        </DropdownMenu.Item>
                      );
                    })}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
            {(selectedFolderRole === "trash" || selectedFolderRole === "spam") &&
              threads.length > 0 &&
              !isSearching && (
                <button
                  type="button"
                  onClick={() => setConfirmEmptyOpen(true)}
                  disabled={emptyFolder.isPending}
                  className="rounded-md border border-border bg-surface px-2 py-0.5 text-xs font-medium text-danger transition-colors hover:border-danger/50 hover:bg-danger/10 disabled:opacity-50"
                >
                  {selectedFolderRole === "trash" ? "Empty Trash" : "Empty Spam"}
                </button>
              )}
            <span
              aria-label={`${threads.length + localOutboxCount} conversations`}
              className="shrink-0 font-mono text-xs tabular-nums text-fg-muted"
            >
              {threads.length + localOutboxCount}
            </span>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmEmptyOpen}
        title={
          selectedFolderRole === "trash"
            ? "Empty Trash?"
            : "Empty Spam?"
        }
        description="All messages in this folder will be permanently deleted from Courier and your mail server. This cannot be undone."
        confirmLabel={
          selectedFolderRole === "trash" ? "Empty Trash" : "Empty Spam"
        }
        tone="danger"
        onCancel={() => setConfirmEmptyOpen(false)}
        onConfirm={() => {
          setConfirmEmptyOpen(false);
          emptyFolder.mutate(
            {
              accountId: effectiveAccountId,
              folderId: selectedFolderId,
              folderRole: selectedFolderRole,
            },
            {
              onSuccess: (count) => {
                setSelectedThread(null);
                showToast(
                  count > 0
                    ? `Permanently deleted ${count} message${count === 1 ? "" : "s"}`
                    : "Folder emptied",
                );
              },
              onError: (err) =>
                showToast(
                  err instanceof Error ? err.message : "Failed to empty folder",
                  "error",
                ),
            },
          );
        }}
      />

      {/* Virtualized thread rows */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.classList.contains("is-scrolling")) {
            el.classList.add("is-scrolling");
          }
          if (scrollIdleTimerRef.current !== null) {
            window.clearTimeout(scrollIdleTimerRef.current);
          }
          scrollIdleTimerRef.current = window.setTimeout(() => {
            scrollIdleTimerRef.current = null;
            el.classList.remove("is-scrolling");
          }, 120);

          if (isSearching || starredOnly || loadMoreMessages.isPending) return;
          if (scrollCheckRafRef.current !== null) return;
          scrollCheckRafRef.current = window.requestAnimationFrame(() => {
            scrollCheckRafRef.current = null;
            const node = scrollContainerRef.current;
            if (!node) return;
            const distFromBottom =
              node.scrollHeight - node.scrollTop - node.clientHeight;
            if (distFromBottom > 180) return;

            if (rawThreads.length >= localLimit) {
              setLocalLimit((prev) => prev + 100);
            } else if (!reachedRemoteEnd && accounts.length > 0) {
              loadMoreMessages.mutate(
                {
                  accountId: effectiveAccountId,
                  folderId: selectedFolderId,
                  folderRole: selectedFolderRole,
                },
                {
                  onSuccess: (added) => {
                    if (added === 0) {
                      setReachedRemoteEnd(true);
                    } else {
                      setLocalLimit((prev) => prev + added);
                    }
                  },
                },
              );
            }
          });
        }}
        className="scroll-pane flex-1 overflow-y-auto"
      >
        {isLoading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-16 animate-pulse rounded-md border border-border bg-surface"
              />
            ))}
          </div>
        ) : activeError ? (
          <div role="alert" className="flex h-full flex-col items-center justify-center p-6 text-center">
            <Mail className="mb-2 h-6 w-6 text-danger" aria-hidden="true" />
            <p className="text-xs font-medium text-danger">
              Failed to load messages
            </p>
            <p className="mt-1 max-w-xs break-words font-mono text-xs leading-relaxed text-fg-muted">
              {String(activeError)}
            </p>
          </div>
        ) : threads.length === 0 && localOutboxCount === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <Mail className="mb-2 h-6 w-6 text-fg-muted/60" aria-hidden="true" />
            <p className="text-sm font-medium text-fg">
              {isSearching
                ? "No matching messages"
                : isOutboxView
                  ? "Outbox is empty"
                  : "All caught up"}
            </p>
            <p className="mt-1 max-w-xs text-xs leading-relaxed text-fg-muted">
              {isSearching
                ? `Try toggling Fuzzy search or adjusting "${searchText.trim()}"`
                : isOutboxView
                  ? "Scheduled emails, undo-send countdowns, and offline retries will appear here."
                  : "Messages in this mailbox will appear here."}
            </p>
            {isSearching && accounts.length > 0 && (
              <div className="mt-3 flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  disabled={searchRemoteMessages.isPending}
                  onClick={handleSearchServerHistory}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-2 disabled:opacity-50"
                >
                  {searchRemoteMessages.isPending ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                      Searching server history…
                    </>
                  ) : (
                    <>
                      <Cloud className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
                      Search older emails on server
                    </>
                  )}
                </button>
                {remoteSearchedQuery === debouncedSearch &&
                  !searchRemoteMessages.isPending && (
                    <span className="text-[11px] text-fg-muted">
                      No additional matches found on server
                    </span>
                  )}
              </div>
            )}
            {!isSearching && !starredOnly && accounts.length > 0 && !reachedRemoteEnd && (
              <button
                type="button"
                disabled={loadMoreMessages.isPending}
                onClick={() => {
                  loadMoreMessages.mutate(
                    {
                      accountId: effectiveAccountId,
                      folderId: selectedFolderId,
                      folderRole: selectedFolderRole,
                    },
                    {
                      onSuccess: (added) => {
                        if (added === 0) {
                          setReachedRemoteEnd(true);
                        } else {
                          setLocalLimit((prev) => prev + added);
                        }
                      },
                    },
                  );
                }}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
              >
                {loadMoreMessages.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    Loading older emails…
                  </>
                ) : (
                  "Load older emails"
                )}
              </button>
            )}
          </div>
        ) : (
          <>
            {isOutboxView && !isSearching && (
              <OutboxQueueRows
                accountId={effectiveAccountId}
                showAccountStripe={!selectedAccountId && accounts.length > 1}
              />
            )}

            {threads.length > 0 && (
              <div
                style={{
                  height: `${virtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {virtualizer.getVirtualItems().map((vRow) => {
                  const thread = threads[vRow.index];
                  if (!thread) return null;

                  const rowKey = `${thread.accountId}:${thread.threadId}`;
                  const isFocused =
                    selectedThread?.accountId === thread.accountId &&
                    selectedThread?.threadId === thread.threadId;
                  const isMultiSelected =
                    isMultiSelecting && selectedKeySet.has(rowKey);

                  return (
                    <ThreadRow
                      key={rowKey}
                      thread={thread}
                      index={vRow.index}
                      start={vRow.start}
                      height={rowHeight}
                      density={settings.density}
                      isFocused={isFocused}
                      isMultiSelected={isMultiSelected}
                      isMultiSelecting={isMultiSelecting}
                      showAccountStripe={!selectedAccountId && accounts.length > 1}
                      onRowClick={handleRowClick}
                      onRowAuxClick={handleRowAuxClick}
                      onRowDoubleClick={handleRowDoubleClick}
                      onRowKeyDown={handleRowKeyDown}
                      onPrefetch={handleRowPrefetch}
                      onArchive={handleRowArchive}
                      onTrash={handleRowTrash}
                      onToggleUnread={handleRowToggleUnread}
                      onToggleStarred={handleRowToggleStarred}
                    />
                  );
                })}
              </div>
            )}

            {/* Bottom pagination / load older emails footer */}
            {threads.length > 0 && isSearching && accounts.length > 0 && (
              <div className="flex flex-col items-center justify-center gap-1 border-t border-border px-3 py-3 text-xs text-fg-muted">
                <button
                  type="button"
                  disabled={searchRemoteMessages.isPending}
                  onClick={handleSearchServerHistory}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
                >
                  {searchRemoteMessages.isPending ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                      Searching server history…
                    </>
                  ) : (
                    <>
                      <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                      Search older emails on server
                    </>
                  )}
                </button>
                {remoteSearchedQuery === debouncedSearch &&
                  !searchRemoteMessages.isPending && (
                    <span className="text-[11px] text-fg-muted">
                      Server history checked for “{debouncedSearch}”
                    </span>
                  )}
              </div>
            )}
            {threads.length > 0 && !isSearching && !starredOnly && accounts.length > 0 && (
              <div className="flex items-center justify-center border-t border-border px-3 py-3 text-xs text-fg-muted">
                {loadMoreMessages.isPending ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    Loading older emails…
                  </span>
                ) : reachedRemoteEnd ? (
                  <span className="text-xs text-fg-muted">
                    End of mailbox
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (threads.length >= localLimit) {
                        setLocalLimit((prev) => prev + 100);
                        return;
                      }
                      loadMoreMessages.mutate(
                        {
                          accountId: effectiveAccountId,
                          folderId: selectedFolderId,
                          folderRole: selectedFolderRole,
                        },
                        {
                          onSuccess: (added) => {
                            if (added === 0) {
                              setReachedRemoteEnd(true);
                            } else {
                              setLocalLimit((prev) => prev + added);
                            }
                          },
                        },
                      );
                    }}
                    className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
                  >
                    Load older emails
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
