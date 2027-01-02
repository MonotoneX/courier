import { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  Archive,
  FileText,
  Folder,
  Inbox,
  Mail,
  Menu,
  PenLine,
  Plus,
  Search,
  Send,
  SendHorizontal,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useAccounts, useContacts } from "@/lib/queries";
import { useUiStore, type OpenTab } from "@/store/uiStore";

const SEARCH_OPERATORS: Array<{
  op: string;
  desc: string;
  example: string;
}> = [
  {
    op: "from:",
    desc: "Filter by sender name or email address",
    example: "from:alice@example.com",
  },
  {
    op: "to:",
    desc: "Filter by To or Cc recipient address",
    example: "to:team@company.com",
  },
  {
    op: "subject:",
    desc: "Match text inside the email subject line",
    example: "subject:invoice",
  },
  {
    op: "is:unread",
    desc: "Show only unread conversations",
    example: "is:unread",
  },
  {
    op: "is:starred",
    desc: "Show only starred conversations",
    example: "is:starred",
  },
  {
    op: "has:attachment",
    desc: "Show only emails that include attachments",
    example: "has:attachment",
  },
  {
    op: "filename:",
    desc: "Match attachment file names or extensions",
    example: "filename:pdf",
  },
  {
    op: "after:",
    desc: "Show emails received on or after a date (YYYY-MM-DD)",
    example: "after:2026-12-01",
  },
  {
    op: "before:",
    desc: "Show emails received on or before a date (YYYY-MM-DD)",
    example: "before:2026-12-31",
  },
  {
    op: "in:",
    desc: "Limit results to a specific folder name or role",
    example: "in:sent",
  },
];

function isEditableElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    el.isContentEditable
  );
}

interface ActiveAddressFilter {
  op: "from:" | "to:";
  query: string;
  tokenStart: number;
  tokenEnd: number;
}

function getActiveAddressFilter(
  text: string,
  cursorPos: number | null,
): ActiveAddressFilter | null {
  const pos = cursorPos === null ? text.length : Math.min(Math.max(cursorPos, 0), text.length);
  let start = pos;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  let end = pos;
  while (end < text.length && !/\s/.test(text[end])) {
    end += 1;
  }
  const token = text.slice(start, end);
  const lower = token.toLowerCase();
  if (lower.startsWith("from:")) {
    return {
      op: "from:",
      query: token.slice(5),
      tokenStart: start,
      tokenEnd: end,
    };
  }
  if (lower.startsWith("to:")) {
    return {
      op: "to:",
      query: token.slice(3),
      tokenStart: start,
      tokenEnd: end,
    };
  }
  return null;
}

function MailboxTabIcon({ tab }: { tab: Extract<OpenTab, { kind: "mailbox" }> }) {
  if (tab.starredOnly) {
    return <Star className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />;
  }
  switch ((tab.selectedFolderRole || "").toLowerCase()) {
    case "inbox":
      return <Inbox className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    case "sent":
      return <Send className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    case "drafts":
      return <FileText className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    case "outbox":
      return <SendHorizontal className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    case "archive":
      return <Archive className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    case "trash":
      return <Trash2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
    default:
      return <Folder className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
  }
}

export function TabBar() {
  const tabs = useUiStore((s) => s.tabs);
  const activeTabId = useUiStore((s) => s.activeTabId);
  const mobileSidebarOpen = useUiStore((s) => s.mobileSidebarOpen);
  const searchText = useUiStore((s) => s.searchText);
  const fuzzySearch = useUiStore((s) => s.fuzzySearch);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const pinTab = useUiStore((s) => s.pinTab);
  const requestCloseTab = useUiStore((s) => s.requestCloseTab);
  const openComposer = useUiStore((s) => s.openComposer);
  const toggleMobileSidebar = useUiStore((s) => s.toggleMobileSidebar);
  const setSearchText = useUiStore((s) => s.setSearchText);
  const toggleFuzzySearch = useUiStore((s) => s.toggleFuzzySearch);

  const [searchFocused, setSearchFocused] = useState(false);
  const [searchCursor, setSearchCursor] = useState<number | null>(null);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const { data: contacts = [] } = useContacts("");
  const { data: accounts = [] } = useAccounts();

  const activeAddressFilter = useMemo(
    () => (searchFocused ? getActiveAddressFilter(searchText, searchCursor) : null),
    [searchFocused, searchText, searchCursor],
  );

  const addressSuggestions = useMemo(() => {
    if (!activeAddressFilter) return [];
    const seen = new Set<string>();
    const pool: Array<{ email: string; name: string; company: string }> = [];

    for (const c of contacts) {
      const email = c.email.trim();
      const key = email.toLowerCase();
      if (!email || seen.has(key)) continue;
      seen.add(key);
      pool.push({
        email,
        name: c.name.trim(),
        company: c.company.trim(),
      });
    }
    for (const acc of accounts) {
      const email = acc.email.trim();
      const key = email.toLowerCase();
      if (!email || seen.has(key)) continue;
      seen.add(key);
      pool.push({
        email,
        name: acc.displayName.trim(),
        company: "",
      });
    }

    const q = activeAddressFilter.query.trim().toLowerCase();
    const filtered = q
      ? pool.filter(
          (item) =>
            item.email.toLowerCase().includes(q) ||
            item.name.toLowerCase().includes(q) ||
            item.company.toLowerCase().includes(q),
        )
      : pool;

    if (q) {
      filtered.sort((a, b) => {
        const score = (item: { email: string; name: string }) => {
          const emailL = item.email.toLowerCase();
          const nameL = item.name.toLowerCase();
          if (emailL.startsWith(q)) return 0;
          if (nameL.startsWith(q)) return 1;
          if (emailL.includes(q)) return 2;
          return 3;
        };
        const diff = score(a) - score(b);
        return diff !== 0 ? diff : a.email.localeCompare(b.email);
      });
    }

    return filtered.slice(0, 12);
  }, [activeAddressFilter, contacts, accounts]);

  useEffect(() => {
    setActiveSuggestionIdx(0);
  }, [activeAddressFilter?.op, activeAddressFilter?.query]);

  // Focus global search bar on "/" when no input or modal is active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== "/") return;
      if (isEditableElement(document.activeElement)) return;
      const store = useUiStore.getState();
      if (store.commandPaletteOpen || store.accountWizardOpen) return;
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const ensureMailTabForSearch = () => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTabId !== "mail" && activeTab?.kind !== "mailbox") {
      setActiveTab("mail");
    }
  };

  const handleSearchChange = (value: string, cursor: number | null = null) => {
    if (value.trim().length > 0) {
      ensureMailTabForSearch();
    }
    setSearchText(value);
    setSearchCursor(cursor ?? value.length);
  };

  const insertOperator = (op: string) => {
    ensureMailTabForSearch();
    const trimmed = searchText.trimEnd();
    const next = trimmed ? `${trimmed} ${op}` : op;
    setSearchText(next);
    setSearchCursor(next.length);
    requestAnimationFrame(() => {
      const el = searchInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
      }
    });
  };

  const applyAddressSuggestion = (email: string) => {
    if (!activeAddressFilter) return;
    ensureMailTabForSearch();
    const before = searchText.slice(0, activeAddressFilter.tokenStart);
    const after = searchText.slice(activeAddressFilter.tokenEnd);
    const inserted = `${activeAddressFilter.op}${email}`;
    const spacer = after.startsWith(" ") ? "" : " ";
    const next = `${before}${inserted}${spacer}${after}`;
    const nextCursor = before.length + inserted.length + 1;
    setSearchText(next);
    setSearchCursor(nextCursor);
    requestAnimationFrame(() => {
      const el = searchInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleCloseWindow = async () => {
    const dirtyCompose = tabs.find(
      (t) => t.kind === "compose" && t.isDirty,
    );
    if (dirtyCompose) {
      setActiveTab(dirtyCompose.id);
      requestCloseTab(dirtyCompose.id);
      return;
    }
    try {
      await getCurrentWindow().close();
    } catch {
      window.close();
    }
  };

  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-2.5">
      {/* Responsive sidebar drawer button (< lg) */}
      <button
        type="button"
        onClick={toggleMobileSidebar}
        aria-label="Toggle navigation sidebar"
        aria-expanded={mobileSidebarOpen}
        aria-controls="app-sidebar"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:hidden"
      >
        <Menu className="h-4 w-4" aria-hidden="true" />
      </button>

      {/* Global Search Bar (left of tabs) */}
      <div
        className="relative w-48 shrink-0 sm:w-64 md:w-72 lg:w-80"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setSearchFocused(false);
          }
        }}
      >
        <div
          className={`flex h-8 items-center gap-1.5 rounded-md border bg-bg px-2 transition-colors ${
            searchFocused
              ? "border-accent ring-2 ring-accent/30"
              : "border-border hover:border-border-strong"
          }`}
        >
          <Search
            className="h-3.5 w-3.5 shrink-0 text-fg-muted"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Search mail"
            value={searchText}
            onChange={(e) =>
              handleSearchChange(e.target.value, e.target.selectionStart)
            }
            onFocus={(e) => {
              setSearchFocused(true);
              setSearchCursor(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) =>
              setSearchCursor(
                e.currentTarget.selectionStart ?? e.currentTarget.value.length,
              )
            }
            onKeyUp={(e) => {
              if (
                e.key === "ArrowDown" ||
                e.key === "ArrowUp" ||
                e.key === "Enter" ||
                e.key === "Tab"
              ) {
                return;
              }
              setSearchCursor(
                e.currentTarget.selectionStart ?? e.currentTarget.value.length,
              );
            }}
            onKeyDown={(e) => {
              if (activeAddressFilter && addressSuggestions.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveSuggestionIdx((idx) =>
                    (idx + 1) % addressSuggestions.length,
                  );
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveSuggestionIdx((idx) =>
                    (idx - 1 + addressSuggestions.length) %
                    addressSuggestions.length,
                  );
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  const chosen =
                    addressSuggestions[activeSuggestionIdx] ??
                    addressSuggestions[0];
                  if (chosen) {
                    e.preventDefault();
                    applyAddressSuggestion(chosen.email);
                    return;
                  }
                }
              }
              if (e.key === "Escape") {
                if (searchText) {
                  setSearchText("");
                  setSearchCursor(0);
                } else {
                  setSearchFocused(false);
                  searchInputRef.current?.blur();
                }
              }
            }}
            placeholder="Search mail (/)"
            className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted focus:outline-none"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => setSearchText("")}
              className="rounded p-0.5 text-fg-muted hover:text-fg"
              title="Clear search"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleFuzzySearch}
            title="Toggle fuzzy search"
            aria-label="Toggle fuzzy search"
            aria-pressed={fuzzySearch}
            className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
              fuzzySearch
                ? "bg-accent/20 text-accent"
                : "bg-surface-2/70 text-fg-muted hover:bg-surface-2 hover:text-fg"
            }`}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span className="hidden sm:inline">Fuzzy</span>
          </button>
        </div>

        {/* Floating search operator & saved-contact suggestions when focused */}
        {searchFocused && (
            <div className="absolute left-0 top-full z-50 mt-1.5 w-[min(25rem,90vw)] rounded-lg border border-border-strong bg-surface p-2.5">
              {activeAddressFilter && (
                <div className="mb-2.5 border-b border-border pb-2">
                  <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-fg-muted">
                    <span>
                      {activeAddressFilter.op === "from:"
                        ? "Saved senders (from:)"
                        : "Saved recipients (to:)"}
                    </span>
                    {addressSuggestions.length > 0 && (
                      <span className="font-mono text-[11px] opacity-75">
                        ↑↓ Enter
                      </span>
                    )}
                  </div>
                  {addressSuggestions.length > 0 ? (
                    <div
                      role="listbox"
                      aria-label="Saved email suggestions"
                      className="max-h-52 space-y-0.5 overflow-y-auto"
                    >
                      {addressSuggestions.map((item, idx) => {
                        const isSelected = idx === activeSuggestionIdx;
                        return (
                          <button
                            key={item.email.toLowerCase()}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onMouseEnter={() => setActiveSuggestionIdx(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              applyAddressSuggestion(item.email);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                              isSelected
                                ? "bg-surface-2 text-fg"
                                : "text-fg-muted hover:bg-surface-2/70 hover:text-fg"
                            }`}
                          >
                            <span className="min-w-0 truncate font-medium text-fg">
                              {item.name || item.email}
                            </span>
                            <span className="shrink-0 truncate font-mono text-[11px] text-fg-muted">
                              {item.email}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-1 py-1 text-xs text-fg-muted">
                      {activeAddressFilter.query.trim()
                        ? `No saved emails matching "${activeAddressFilter.query.trim()}" — partial search still applies.`
                        : "No saved contacts yet."}
                    </div>
                  )}
                </div>
              )}
              <div className="mb-1.5 text-xs font-medium text-fg-muted">
                Search operators
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {SEARCH_OPERATORS.map(({ op, desc, example }) => (
                  <Tooltip.Root key={op}>
                    <Tooltip.Trigger asChild>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          insertOperator(op);
                        }}
                        className="rounded border border-border bg-bg px-2 py-0.5 font-mono text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
                      >
                        {op}
                      </button>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content
                        side="bottom"
                        align="start"
                        sideOffset={6}
                        className="z-[60] max-w-xs rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs shadow-xl"
                      >
                        <div className="font-semibold text-fg">{op}</div>
                        <div className="mt-0.5 leading-relaxed text-fg-muted">
                          {desc}
                        </div>
                        <div className="mt-1 font-mono text-xs text-accent">
                          e.g. {example}
                        </div>
                        <Tooltip.Arrow className="fill-border-strong" />
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                ))}
              </div>
            </div>
        )}
      </div>

      <div className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />

      {/* Open tabs */}
      <div
        role="tablist"
        aria-label="Open tabs"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {/* Pinned primary Mail tab (Zoho Mail style) */}
        <button
          type="button"
          role="tab"
          aria-selected={activeTabId === "mail"}
          onClick={() => setActiveTab("mail")}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
            activeTabId === "mail"
              ? "bg-surface-2 text-fg"
              : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
          }`}
        >
          <Inbox className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Mail</span>
        </button>

        {tabs.map((tab) => {
          const isActive = activeTabId === tab.id;
          return (
            <div
              key={tab.id}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  requestCloseTab(tab.id);
                }
              }}
              className={`group flex h-8 max-w-[14rem] shrink-0 items-center rounded-md transition-colors ${
                isActive
                  ? "bg-surface-2 font-medium text-fg"
                  : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                onDoubleClick={() => pinTab(tab.id)}
                title={
                  tab.preview
                    ? `${tab.title} (preview — double-click to keep open)`
                    : tab.title
                }
                className="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pl-2.5 pr-1 text-xs"
              >
                {tab.kind === "contacts" ? (
                  <Users className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                ) : tab.kind === "settings" ? (
                  <Settings className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                ) : tab.kind === "compose" ? (
                  <PenLine className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : tab.kind === "mailbox" ? (
                  <MailboxTabIcon tab={tab} />
                ) : (
                  <Mail className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                )}
                <span
                  className={`truncate ${tab.preview ? "italic pr-1" : ""}`}
                >
                  {tab.title}
                </span>
              </button>
              <button
                type="button"
                onClick={() => requestCloseTab(tab.id)}
                aria-label={`Close ${tab.title}`}
                className="mr-1 rounded p-1 text-fg-muted/80 opacity-75 transition-opacity hover:bg-surface-2 hover:text-fg group-hover:opacity-100 focus-visible:opacity-100"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          );
        })}

        {/* Quick "+" New Compose Tab button (Zoho Mail style) */}
        <button
          type="button"
          onClick={() => openComposer({ mode: "new" })}
          title="New email tab (C)"
          aria-label="New email tab"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Close UI / Window button */}
      <button
        type="button"
        onClick={() => void handleCloseWindow()}
        title="Close window"
        aria-label="Close window"
        className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg transition-colors hover:bg-border-strong"
      >
        <X className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />
      </button>
    </div>
  );
}
