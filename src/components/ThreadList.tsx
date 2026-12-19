import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import DOMPurify from "dompurify";
import {
  Archive,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  queryKeys,
  useAccounts,
  useArchiveThread,
  useFolders,
  useLoadMoreMessages,
  useSearchThreads,
  useSettings,
  useThreads,
  useToggleStarred,
  useToggleUnread,
  useTrashThread,
} from "@/lib/queries";
import {
  decodeHtmlEntities,
  formatSenderLabel,
  formatShortDate,
} from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type { ThreadSummary } from "@/types/courier";

const SEARCH_OPERATORS = ["from:", "is:unread", "has:attachment"] as const;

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

export function ThreadList() {
  const activeView = useUiStore((s) => s.activeView);
  const selectedAccountId = useUiStore((s) => s.selectedAccountId);
  const selectedFolderId = useUiStore((s) => s.selectedFolderId);
  const selectedFolderRole = useUiStore((s) => s.selectedFolderRole);
  const starredOnly = useUiStore((s) => s.starredOnly);
  const selectedThread = useUiStore((s) => s.selectedThread);
  const searchText = useUiStore((s) => s.searchText);
  const fuzzySearch = useUiStore((s) => s.fuzzySearch);
  const composerOpen = useUiStore((s) => s.composerState.open);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const accountWizardOpen = useUiStore((s) => s.accountWizardOpen);

  const setSelectedThread = useUiStore((s) => s.setSelectedThread);
  const openThreadTab = useUiStore((s) => s.openThreadTab);
  const setSearchText = useUiStore((s) => s.setSearchText);
  const toggleFuzzySearch = useUiStore((s) => s.toggleFuzzySearch);
  const showToast = useUiStore((s) => s.showToast);
  const queryClient = useQueryClient();

  const [searchFocused, setSearchFocused] = useState(false);
  const [localLimit, setLocalLimit] = useState(100);
  const [reachedRemoteEnd, setReachedRemoteEnd] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(selectedAccountId);
  const loadMoreMessages = useLoadMoreMessages();

  // Reset pagination when switching folder/account
  useEffect(() => {
    setLocalLimit(100);
    setReachedRemoteEnd(false);
  }, [selectedAccountId, selectedFolderId, selectedFolderRole, starredOnly]);

  const isSearching = searchText.trim().length > 0;

  const threadsQuery = useThreads({
    accountId: selectedAccountId,
    folderId: selectedFolderId,
    folderRole: selectedFolderRole,
    starredOnly,
    limit: localLimit,
    offset: 0,
  });

  const searchQuery = useSearchThreads(
    {
      query: searchText.trim(),
      accountId: selectedAccountId,
      folderRole: selectedFolderRole,
      fuzzy: fuzzySearch,
      limit: 100,
    },
    isSearching,
  );

  const threads: ThreadSummary[] = isSearching
    ? (searchQuery.data ?? [])
    : (threadsQuery.data ?? []);
  const isLoading = isSearching ? searchQuery.isLoading : threadsQuery.isLoading;
  const activeError = isSearching ? searchQuery.error : threadsQuery.error;

  const toggleUnread = useToggleUnread();
  const toggleStarred = useToggleStarred();
  const archiveThread = useArchiveThread();
  const trashThread = useTrashThread();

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
        ? 116
        : 102) * scaleFactor,
  );

  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, settings.density, settings.uiFontSize, settings.uiScale, virtualizer]);

  // Keyboard navigation in thread list
  useEffect(() => {
    if (
      activeView !== "mail" ||
      composerOpen ||
      commandPaletteOpen ||
      accountWizardOpen
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isInputFocused()) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (threads.length === 0) return;

      const currentIndex = selectedThread
        ? threads.findIndex(
            (t) =>
              t.accountId === selectedThread.accountId &&
              t.threadId === selectedThread.threadId,
          )
        : -1;

      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIndex = Math.min(threads.length - 1, currentIndex + 1);
        const next = threads[nextIndex];
        if (next) {
          setSelectedThread({
            accountId: next.accountId,
            threadId: next.threadId,
          });
          virtualizer.scrollToIndex(nextIndex, { align: "auto" });
        }
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const prevIndex =
          currentIndex <= 0 ? 0 : Math.max(0, currentIndex - 1);
        const prev = threads[prevIndex];
        if (prev) {
          setSelectedThread({
            accountId: prev.accountId,
            threadId: prev.threadId,
          });
          virtualizer.scrollToIndex(prevIndex, { align: "auto" });
        }
      } else if (currentIndex >= 0) {
        const current = threads[currentIndex];
        if (!current) return;

        if (e.key === "e") {
          e.preventDefault();
          archiveThread.mutate(
            { accountId: current.accountId, threadId: current.threadId },
            {
              onSuccess: () => showToast("Thread archived"),
            },
          );
          const next = threads[currentIndex + 1] ?? threads[currentIndex - 1];
          setSelectedThread(
            next
              ? { accountId: next.accountId, threadId: next.threadId }
              : null,
          );
        } else if (e.key === "#") {
          e.preventDefault();
          trashThread.mutate(
            { accountId: current.accountId, threadId: current.threadId },
            {
              onSuccess: () => showToast("Moved to Trash"),
            },
          );
          const next = threads[currentIndex + 1] ?? threads[currentIndex - 1];
          setSelectedThread(
            next
              ? { accountId: next.accountId, threadId: next.threadId }
              : null,
          );
        } else if (e.key === "s") {
          e.preventDefault();
          toggleStarred.mutate({
            accountId: current.accountId,
            threadId: current.threadId,
            starred: !current.starred,
          });
        } else if (e.key === "u") {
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
    activeView,
    composerOpen,
    commandPaletteOpen,
    accountWizardOpen,
    threads,
    selectedThread,
    setSelectedThread,
    virtualizer,
    archiveThread,
    trashThread,
    toggleStarred,
    toggleUnread,
    showToast,
  ]);

  const insertOperator = (op: string) => {
    const trimmed = searchText.trimEnd();
    const next = trimmed ? `${trimmed} ${op}` : op;
    setSearchText(next);
    searchInputRef.current?.focus();
  };

  return (
    <section className="flex h-full w-[22rem] xl:w-[25rem] shrink-0 flex-col border-r border-border bg-bg">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <h2 className="truncate text-sm font-semibold tracking-tight text-fg">
          {headerTitle}
        </h2>
        <span className="ml-2 shrink-0 font-mono text-[0.7rem] text-fg-muted">
          {threads.length}
        </span>
      </div>

      {/* Search bar */}
      <div className="shrink-0 border-b border-border p-2.5">
        <div
          className={`flex items-center gap-1.5 rounded-md border bg-surface px-2 py-1.5 transition-colors ${
            searchFocused ? "border-accent" : "border-border"
          }`}
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search mail (/)"
            className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted focus:outline-none"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => setSearchText("")}
              className="rounded p-0.5 text-fg-muted hover:text-fg"
              title="Clear search"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleFuzzySearch}
            title="Toggle fuzzy search"
            className={`flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[0.65rem] font-medium transition-colors ${
              fuzzySearch
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border bg-bg text-fg-muted hover:border-border-strong hover:text-fg"
            }`}
          >
            <Sparkles className="h-2.5 w-2.5" />
            Fuzzy
          </button>
        </div>

        {(searchFocused || isSearching) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {SEARCH_OPERATORS.map((op) => (
              <button
                key={op}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertOperator(op);
                }}
                className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[0.65rem] text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
              >
                {op}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Virtualized thread rows */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          if (isSearching || starredOnly || loadMoreMessages.isPending) return;
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (distFromBottom > 180) return;

          if (threads.length >= localLimit) {
            setLocalLimit((prev) => prev + 100);
          } else if (!reachedRemoteEnd && accounts.length > 0) {
            loadMoreMessages.mutate(
              {
                accountId: selectedAccountId,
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
        }}
        className="flex-1 overflow-y-auto"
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
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <Mail className="mb-2 h-6 w-6 text-danger" />
            <p className="text-xs font-medium text-danger">
              Failed to load messages
            </p>
            <p className="mt-1 font-mono text-[0.75rem] text-fg-muted break-all">
              {String(activeError)}
            </p>
          </div>
        ) : threads.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <Mail className="mb-2 h-6 w-6 text-fg-muted/50" />
            <p className="text-xs font-medium text-fg">
              {isSearching ? "No matching messages" : "All caught up"}
            </p>
            <p className="mt-1 text-[0.75rem] text-fg-muted">
              {isSearching
                ? `Try toggling Fuzzy search or adjusting "${searchText.trim()}"`
                : "Messages in this mailbox will appear here."}
            </p>
          </div>
        ) : (
          <>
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

              const isSelected =
                selectedThread?.accountId === thread.accountId &&
                selectedThread?.threadId === thread.threadId;

              const paddingY =
                settings.density === "compact"
                  ? "py-1.5"
                  : settings.density === "comfortable"
                    ? "py-3.5"
                    : "py-2.5";

              return (
                <div
                  key={`${thread.accountId}:${thread.threadId}`}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onMouseEnter={() => {
                      void queryClient.prefetchQuery({
                        queryKey: queryKeys.threadMessages(
                          thread.accountId,
                          thread.threadId,
                        ),
                        queryFn: () =>
                          api.getThreadMessages(
                            thread.accountId,
                            thread.threadId,
                          ),
                        staleTime: 60_000,
                      });
                    }}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) {
                        openThreadTab({
                          accountId: thread.accountId,
                          threadId: thread.threadId,
                          title: decodeHtmlEntities(
                            thread.subject || "(No subject)",
                          ),
                        });
                        return;
                      }
                      setSelectedThread({
                        accountId: thread.accountId,
                        threadId: thread.threadId,
                      });
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        openThreadTab({
                          accountId: thread.accountId,
                          threadId: thread.threadId,
                          title: decodeHtmlEntities(
                            thread.subject || "(No subject)",
                          ),
                        });
                      }
                    }}
                    onDoubleClick={() => {
                      openThreadTab({
                        accountId: thread.accountId,
                        threadId: thread.threadId,
                        title: decodeHtmlEntities(
                          thread.subject || "(No subject)",
                        ),
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedThread({
                          accountId: thread.accountId,
                          threadId: thread.threadId,
                        });
                      }
                    }}
                    className={`group relative flex cursor-pointer flex-col gap-1 border-b border-border px-3.5 ${paddingY} transition-colors ${
                      isSelected
                        ? "bg-surface-2"
                        : "bg-bg hover:bg-surface"
                    }`}
                  >
                    {/* Left selection bar or subtle unified-inbox account stripe */}
                    {isSelected ? (
                      <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
                    ) : !selectedAccountId && accounts.length > 1 ? (
                      <span
                        className="absolute inset-y-2 left-0 w-0.5 rounded-r opacity-75"
                        style={{
                          backgroundColor: thread.accountColor || "#0070f3",
                        }}
                        title={thread.accountEmail}
                      />
                    ) : null}

                    {/* Row 1: unread dot + sender + count + attachment + date */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {thread.unread && (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full bg-accent"
                            title="Unread"
                          />
                        )}
                        <span
                          className={`truncate text-[0.875rem] leading-snug ${
                            thread.unread
                              ? "font-semibold text-fg"
                              : "font-medium text-fg/90"
                          }`}
                        >
                          {decodeHtmlEntities(
                            formatSenderLabel(thread.fromName, thread.fromEmail),
                          )}
                        </span>
                        {thread.messageCount > 1 && (
                          <span className="shrink-0 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[0.7rem] leading-none text-fg-muted">
                            {thread.messageCount}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {thread.hasAttachments && (
                          <Paperclip
                            className="h-3.5 w-3.5 text-sky-400"
                            aria-label="Has attachments"
                          />
                        )}
                        <span className="font-mono text-[0.75rem] tabular-nums text-fg-muted group-hover:hidden">
                          {formatShortDate(thread.lastMessageAt)}
                        </span>
                        {/* Quick hover actions */}
                        <div className="hidden items-center gap-0.5 group-hover:flex">
                          <button
                            type="button"
                            title="Archive (e)"
                            onClick={(e) => {
                              e.stopPropagation();
                              archiveThread.mutate(
                                {
                                  accountId: thread.accountId,
                                  threadId: thread.threadId,
                                },
                                {
                                  onSuccess: () => showToast("Thread archived"),
                                },
                              );
                            }}
                            className="rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Trash (#)"
                            onClick={(e) => {
                              e.stopPropagation();
                              trashThread.mutate(
                                {
                                  accountId: thread.accountId,
                                  threadId: thread.threadId,
                                },
                                {
                                  onSuccess: () => showToast("Moved to Trash"),
                                },
                              );
                            }}
                            className="rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title={
                              thread.unread ? "Mark read (u)" : "Mark unread (u)"
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleUnread.mutate({
                                accountId: thread.accountId,
                                threadId: thread.threadId,
                                unread: !thread.unread,
                              });
                            }}
                            className="rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg"
                          >
                            {thread.unread ? (
                              <MailOpen className="h-3.5 w-3.5" />
                            ) : (
                              <Mail className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Row 2: subject + star */}
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`truncate text-[0.85rem] leading-snug ${
                          thread.unread
                            ? "font-semibold text-fg"
                            : "font-medium text-fg/85"
                        }`}
                      >
                        {decodeHtmlEntities(thread.subject || "(No subject)")}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleStarred.mutate({
                            accountId: thread.accountId,
                            threadId: thread.threadId,
                            starred: !thread.starred,
                          });
                        }}
                        title={thread.starred ? "Unstar (s)" : "Star (s)"}
                        className={`shrink-0 rounded p-0.5 transition-colors ${
                          thread.starred
                            ? "text-amber-400"
                            : "text-fg-muted/40 hover:text-fg-muted"
                        }`}
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${
                            thread.starred ? "fill-amber-400" : ""
                          }`}
                        />
                      </button>
                    </div>

                    {/* Row 3: snippet or FTS5 highlight */}
                    {settings.density !== "compact" && (
                      <div className="courier-snippet truncate text-[0.8rem] leading-snug text-fg-muted">
                        {thread.highlight ? (
                          <span
                            dangerouslySetInnerHTML={{
                              __html: sanitizeHighlight(
                                decodeHtmlEntities(thread.highlight),
                              ),
                            }}
                          />
                        ) : (
                          decodeHtmlEntities(thread.snippet) || "\u00A0"
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            </div>

            {/* Bottom pagination / load older emails footer */}
            {!isSearching && !starredOnly && accounts.length > 0 && (
              <div className="flex items-center justify-center border-t border-border px-3 py-3 text-xs text-fg-muted">
                {loadMoreMessages.isPending ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    Loading older emails…
                  </span>
                ) : reachedRemoteEnd ? (
                  <span className="text-[0.75rem] text-fg-muted/70">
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
                          accountId: selectedAccountId,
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
