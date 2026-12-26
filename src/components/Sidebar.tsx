import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Command,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Inbox,
  Mail,
  Moon,
  Pencil,
  PenSquare,
  Plus,
  RefreshCw,
  Send,
  SendHorizontal,
  Settings,
  ShieldAlert,
  Star,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useCreateFolder,
  useDeleteFolder,
  useFolders,
  useOutbox,
  usePendingActions,
  useRenameFolder,
  useScheduledSends,
  useSettings,
  useSyncStatus,
  useTriggerSync,
  useUpdateSettings,
} from "@/lib/queries";
import { formatRelativeTime } from "@/lib/format";
import { useIsDarkTheme } from "@/lib/theme";
import { useUiStore } from "@/store/uiStore";
import type { Folder } from "@/types/courier";

function folderIcon(role: string) {
  switch (role.toLowerCase()) {
    case "inbox":
      return Inbox;
    case "sent":
      return Send;
    case "drafts":
      return FileText;
    case "outbox":
      return SendHorizontal;
    case "archive":
      return Archive;
    case "trash":
      return Trash2;
    case "spam":
    case "junk":
      return ShieldAlert;
    default:
      return FolderIcon;
  }
}

const UNIFIED_ITEMS = [
  { id: "inbox", label: "Inbox", role: "inbox", starredOnly: false, icon: Inbox },
  { id: "starred", label: "Starred", role: null, starredOnly: true, icon: Star },
  { id: "sent", label: "Sent", role: "sent", starredOnly: false, icon: Send },
  { id: "drafts", label: "Drafts", role: "drafts", starredOnly: false, icon: FileText },
  { id: "outbox", label: "Outbox", role: "outbox", starredOnly: false, icon: SendHorizontal },
  { id: "archive", label: "Archive", role: "archive", starredOnly: false, icon: Archive },
  { id: "spam", label: "Spam", role: "spam", starredOnly: false, icon: ShieldAlert },
  { id: "trash", label: "Trash", role: "trash", starredOnly: false, icon: Trash2 },
] as const;

export function Sidebar() {
  const activeView = useUiStore((s) => s.activeView);
  const selectedAccountId = useUiStore((s) => s.selectedAccountId);
  const selectedFolderId = useUiStore((s) => s.selectedFolderId);
  const selectedFolderRole = useUiStore((s) => s.selectedFolderRole);
  const starredOnly = useUiStore((s) => s.starredOnly);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const selectUnifiedView = useUiStore((s) => s.selectUnifiedView);
  const selectAccountFolder = useUiStore((s) => s.selectAccountFolder);
  const openComposer = useUiStore((s) => s.openComposer);
  const setAccountWizardOpen = useUiStore((s) => s.setAccountWizardOpen);
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const mobileSidebarOpen = useUiStore((s) => s.mobileSidebarOpen);
  const setMobileSidebarOpen = useUiStore((s) => s.setMobileSidebarOpen);
  const showToast = useUiStore((s) => s.showToast);

  const { data: accounts = [] } = useAccounts();
  const { data: allFolders = [] } = useFolders(null);
  const { data: pendingActions = [] } = usePendingActions();
  const { data: scheduledSends = [] } = useScheduledSends();
  const { data: outboxItems = [] } = useOutbox();
  const { data: syncStatus } = useSyncStatus();
  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const updateSettings = useUpdateSettings();
  const triggerSync = useTriggerSync();
  const createFolder = useCreateFolder();
  const renameFolder = useRenameFolder();
  const deleteFolder = useDeleteFolder();
  const isDarkTheme = useIsDarkTheme(settings.theme);

  const handleCreateFolder = (accountId: string, accountLabel: string) => {
    const name = window.prompt(`New custom folder for ${accountLabel}:`);
    if (!name || !name.trim()) return;
    createFolder.mutate(
      { accountId, name: name.trim() },
      {
        onSuccess: (created) =>
          showToast(`Created folder "${created.name}"`, "success"),
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to create folder",
            "error",
          ),
      },
    );
  };

  const handleRenameFolder = (folder: Folder) => {
    const next = window.prompt(`Rename folder "${folder.name}" to:`, folder.name);
    if (!next || !next.trim() || next.trim() === folder.name) return;
    renameFolder.mutate(
      { folderId: folder.id, newName: next.trim() },
      {
        onSuccess: (updated) =>
          showToast(`Renamed folder to "${updated.name}"`, "success"),
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to rename folder",
            "error",
          ),
      },
    );
  };

  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<Folder | null>(
    null,
  );

  const handleDeleteFolder = (folder: Folder) => {
    setPendingDeleteFolder(folder);
  };

  const confirmDeleteFolder = () => {
    if (!pendingDeleteFolder) return;
    const folder = pendingDeleteFolder;
    setPendingDeleteFolder(null);
    deleteFolder.mutate(folder.id, {
      onSuccess: () => showToast(`Deleted folder "${folder.name}"`, "success"),
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to delete folder",
          "error",
        ),
    });
  };

  const toggleTheme = () => {
    const nextTheme = isDarkTheme ? "light" : "dark";
    updateSettings.mutate({ ...settings, theme: nextTheme });
    showToast(`Switched to ${nextTheme} mode`);
  };

  const [expandedAccounts, setExpandedAccounts] = useState<
    Record<string, boolean>
  >(() => {
    try {
      const saved = window.localStorage.getItem("courier:expandedAccounts");
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(
        "courier:expandedAccounts",
        JSON.stringify(expandedAccounts),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [expandedAccounts]);

  const anyAccountExpanded = accounts.some((a) => expandedAccounts[a.id]);

  const handleToggleAllAccounts = () => {
    if (anyAccountExpanded) {
      setExpandedAccounts({});
    } else {
      const next: Record<string, boolean> = {};
      for (const acc of accounts) {
        next[acc.id] = true;
      }
      setExpandedAccounts(next);
    }
  };

  const foldersByAccount = new Map<string, Folder[]>();
  let unifiedInboxUnread = 0;
  let unifiedDraftsCount = 0;
  let unifiedRemoteOutboxCount = 0;

  for (const f of allFolders) {
    const list = foldersByAccount.get(f.accountId) ?? [];
    list.push(f);
    foldersByAccount.set(f.accountId, list);
    if (f.role === "inbox") {
      unifiedInboxUnread += f.unreadCount;
    } else if (f.role === "drafts") {
      unifiedDraftsCount += f.totalCount;
    } else if (f.role === "outbox") {
      unifiedRemoteOutboxCount += f.totalCount;
    }
  }

  const unifiedOutboxCount =
    pendingActions.filter((a) => a.kind === "send").length +
    scheduledSends.length +
    outboxItems.length +
    unifiedRemoteOutboxCount;

  for (const list of foldersByAccount.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // Group accounts while preserving user-configured sortOrder
  const groupedAccounts = (() => {
    const hasAnyGroup = accounts.some((a) => a.groupName?.trim());
    if (!hasAnyGroup) {
      return [{ group: "", items: accounts }];
    }
    const order: string[] = [];
    const map = new Map<string, typeof accounts>();
    for (const acc of accounts) {
      const g = acc.groupName?.trim() || "";
      if (!map.has(g)) {
        order.push(g);
        map.set(g, []);
      }
      map.get(g)!.push(acc);
    }
    return order.map((group) => ({ group, items: map.get(group)! }));
  })();

  const handleSync = () => {
    triggerSync.mutate(null, {
      onSuccess: () => showToast("Sync started"),
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to trigger sync",
          "error",
        ),
    });
  };

  return (
    <>
      {/* Mobile/tablet backdrop when sidebar drawer is open */}
      {mobileSidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] lg:hidden"
        />
      )}

      <aside
        id="app-sidebar"
        aria-label="Mailbox navigation"
        className={`fixed inset-y-0 left-0 z-40 flex h-full w-64 max-w-[82vw] shrink-0 flex-col border-r border-border bg-surface select-none transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-56 lg:max-w-none lg:translate-x-0 xl:w-60 ${
          mobileSidebarOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
      >
      {/* Top header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex items-center gap-2">
          <div
            aria-hidden="true"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-fg text-bg"
          >
            <Mail className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-fg">
            Courier
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleTheme}
            title={isDarkTheme ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={isDarkTheme ? "Switch to light mode" : "Switch to dark mode"}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            {isDarkTheme ? (
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Command Palette (Ctrl+K)"
            aria-label="Open Command Palette"
            className="flex h-7 items-center gap-1 rounded-md border border-border bg-bg px-1.5 text-xs font-mono text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            <Command className="h-3 w-3" aria-hidden="true" />
            <span>K</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close navigation sidebar"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg text-fg-muted transition-colors hover:border-border-strong hover:text-fg lg:hidden"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Compose button */}
      <div className="p-3 pb-2">
        <button
          type="button"
          onClick={() => openComposer({ mode: "new" })}
          className="flex w-full items-center justify-between rounded-md bg-fg px-3 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 active:opacity-80"
        >
          <span className="flex items-center gap-2">
            <PenSquare className="h-3.5 w-3.5" aria-hidden="true" />
            Compose
          </span>
          <kbd className="rounded border border-bg/25 px-1.5 py-0.5 font-mono text-xs leading-none opacity-80">
            C
          </kbd>
        </button>
      </div>

      {/* Scrollable nav */}
      <div className="scroll-pane flex-1 overflow-y-auto px-2 py-1">
        {/* Unified mailboxes */}
        <div className="mb-3">
          <div className="px-2 pb-1.5 text-xs font-semibold uppercase tracking-widest text-fg-muted">
            Unified
          </div>
          <nav aria-label="Unified mailboxes" className="space-y-0.5">
            {UNIFIED_ITEMS.map((item) => {
              const Icon = item.icon;
              const isOutboxItem = item.id === "outbox";
              const isActive = isOutboxItem
                ? activeView === "outbox"
                : activeView === "mail" &&
                  selectedAccountId === null &&
                  selectedFolderId === null &&
                  (item.starredOnly
                    ? starredOnly
                    : !starredOnly && selectedFolderRole === item.role);

              const badge =
                item.id === "inbox" && unifiedInboxUnread > 0
                  ? unifiedInboxUnread
                  : item.id === "drafts" && unifiedDraftsCount > 0
                    ? unifiedDraftsCount
                    : isOutboxItem && unifiedOutboxCount > 0
                      ? unifiedOutboxCount
                      : null;

              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => {
                    if (isOutboxItem) {
                      setActiveView("outbox");
                    } else {
                      selectUnifiedView({
                        folderRole: item.role,
                        starredOnly: item.starredOnly,
                        label: item.label,
                      });
                    }
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs ${
                    isActive
                      ? "bg-surface-2 font-medium text-fg"
                      : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Icon
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isActive ? "text-fg" : "text-fg-muted"
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {badge !== null && (
                    <span
                      aria-label={
                        item.id === "inbox"
                          ? `${badge} unread`
                          : isOutboxItem
                            ? `${badge} outgoing`
                            : `${badge} drafts`
                      }
                      className={`ml-2 font-mono text-xs tabular-nums ${
                        item.id === "inbox" || isOutboxItem
                          ? "font-semibold text-accent"
                          : "text-fg-muted"
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Per-account trees */}
        <nav aria-label="Accounts" className="border-t border-border pt-3">
          <div className="flex items-center justify-between px-2 pb-1.5">
            <span className="text-xs font-semibold uppercase tracking-widest text-fg-muted">
              Accounts
            </span>
            {accounts.length > 0 && (
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setAccountWizardOpen(true)}
                  title="Add email account"
                  aria-label="Add email account"
                  className="flex items-center rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleToggleAllAccounts}
                  title={
                    anyAccountExpanded
                      ? "Collapse all accounts"
                      : "Expand all accounts"
                  }
                  aria-label={
                    anyAccountExpanded
                      ? "Collapse all accounts"
                      : "Expand all accounts"
                  }
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  {anyAccountExpanded ? (
                    <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            )}
          </div>

          {accounts.length === 0 ? (
            <button
              type="button"
              onClick={() => setAccountWizardOpen(true)}
              className="mt-1 flex w-full flex-col items-center gap-1 rounded-md border border-dashed border-border-strong px-3 py-4 text-center text-xs text-fg-muted transition-colors hover:border-fg-muted hover:text-fg"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Connect an account</span>
            </button>
          ) : (
            <div className="space-y-2.5">
              {groupedAccounts.map(({ group, items }) => (
                <div key={group || "__ungrouped"} className="space-y-1">
                  {group && (
                    <div className="flex items-center gap-2 px-2 pb-0.5 pt-1.5">
                      <span className="truncate text-xs font-medium text-fg/80">
                        {group}
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-px flex-1 bg-border/70"
                      />
                    </div>
                  )}
                  {items.map((account) => {
                    const folders = foldersByAccount.get(account.id) ?? [];
                    const isCollapsed = !(expandedAccounts[account.id] ?? false);
                    const inboxUnread =
                      folders.find((f) => f.role === "inbox")?.unreadCount ?? 0;

                    return (
                      <div key={account.id}>
                        <div className="group/acc flex items-center gap-0.5 rounded-md hover:bg-surface-2/60">
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            onClick={() =>
                              setExpandedAccounts((prev) => ({
                                ...prev,
                                [account.id]: !prev[account.id],
                              }))
                            }
                            className="flex min-w-0 flex-1 items-center justify-between px-2 py-1.5 text-xs text-fg"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {isCollapsed ? (
                                <ChevronRight className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden="true" />
                              )}
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor: account.color || "#0070f3",
                                }}
                              />
                              <span className="truncate font-medium">
                                {account.displayName || account.email}
                              </span>
                            </span>
                            {inboxUnread > 0 && isCollapsed && (
                              <span className="ml-1 font-mono text-xs tabular-nums text-accent">
                                {inboxUnread}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCreateFolder(
                                account.id,
                                account.displayName || account.email,
                              );
                            }}
                            title="New custom folder"
                            aria-label={`New custom folder for ${account.displayName || account.email}`}
                            className="mr-1 shrink-0 rounded p-1 text-fg-muted opacity-0 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100 group-hover/acc:opacity-100 group-focus-within/acc:opacity-100"
                          >
                            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        {!isCollapsed && folders.length > 0 && (
                          <div className="ml-3 mt-0.5 space-y-0.5 border-l border-border pl-2">
                            {folders.map((folder) => {
                              const Icon = folderIcon(folder.role);
                              const isActive =
                                activeView === "mail" &&
                                selectedAccountId === account.id &&
                                selectedFolderId === folder.id;
                              const isCustom = folder.role === "custom";

                              return (
                                <div
                                  key={folder.id}
                                  className={`group/fld flex items-center rounded-md ${
                                    isActive
                                      ? "bg-surface-2 font-medium text-fg"
                                      : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    aria-current={isActive ? "page" : undefined}
                                    onClick={() =>
                                      selectAccountFolder(
                                        account.id,
                                        folder.id,
                                        folder.role,
                                        `${account.displayName || account.email} · ${folder.name}`,
                                      )
                                    }
                                    className="flex min-w-0 flex-1 items-center justify-between px-2 py-1.5 text-xs"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      <span className="truncate">
                                        {folder.name}
                                      </span>
                                    </span>
                                    {folder.unreadCount > 0 && (
                                      <span
                                        className={`ml-2 font-mono text-xs tabular-nums text-fg-muted ${
                                          isCustom
                                            ? "group-hover/fld:hidden group-focus-within/fld:hidden"
                                            : ""
                                        }`}
                                      >
                                        {folder.unreadCount}
                                      </span>
                                    )}
                                  </button>
                                  {isCustom && (
                                    <div className="mr-1 hidden shrink-0 items-center gap-0.5 group-hover/fld:flex group-focus-within/fld:flex">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleRenameFolder(folder);
                                        }}
                                        title="Rename folder"
                                        aria-label={`Rename folder ${folder.name}`}
                                        className="rounded p-1 text-fg-muted hover:bg-bg hover:text-fg"
                                      >
                                        <Pencil className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleDeleteFolder(folder);
                                        }}
                                        title="Delete custom folder"
                                        aria-label={`Delete custom folder ${folder.name}`}
                                        className="rounded p-1 text-fg-muted hover:bg-bg hover:text-danger"
                                      >
                                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </nav>
      </div>

      {/* Bottom utility nav */}
      <div className="shrink-0 border-t border-border p-2 space-y-0.5">
        <button
          type="button"
          aria-current={activeView === "contacts" ? "page" : undefined}
          onClick={() => setActiveView("contacts")}
          className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs ${
            activeView === "contacts"
              ? "bg-surface-2 font-medium text-fg"
              : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
          }`}
        >
          <span className="flex items-center gap-2">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Contacts
          </span>
        </button>

        <button
          type="button"
          aria-current={activeView === "settings" ? "page" : undefined}
          onClick={() => setActiveView("settings")}
          className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs ${
            activeView === "settings"
              ? "bg-surface-2 font-medium text-fg"
              : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
          }`}
        >
          <span className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            Settings
          </span>
          <kbd className="font-mono text-xs text-fg-muted">Ctrl+,</kbd>
        </button>

        {/* Sync status bar */}
        <div className="mt-1.5 flex items-center justify-between rounded-md border border-border bg-bg px-2.5 py-1.5">
          <div className="min-w-0" role="status" aria-live="polite">
            <div className="flex items-center gap-1.5 text-xs text-fg-muted">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  syncStatus?.lastError
                    ? "bg-danger"
                    : syncStatus?.syncing
                      ? "bg-accent animate-pulse"
                      : "bg-emerald-500"
                }`}
              />
              <span className="truncate">
                {syncStatus?.syncing
                  ? "Syncing..."
                  : syncStatus?.lastError
                    ? "Sync error"
                    : `Synced ${formatRelativeTime(syncStatus?.lastSyncedAt ?? null)}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncStatus?.syncing || triggerSync.isPending}
            title={syncStatus?.lastError || "Sync Now"}
            aria-label="Sync all accounts now"
            className="rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${
                syncStatus?.syncing || triggerSync.isPending
                  ? "animate-spin text-accent"
                  : ""
              }`}
            />
          </button>
        </div>
      </div>
    </aside>
    <ConfirmDialog
      open={pendingDeleteFolder !== null}
      title={
        pendingDeleteFolder
          ? `Delete folder "${pendingDeleteFolder.name}"?`
          : "Delete folder?"
      }
      description="This custom folder will be permanently deleted from the server. This cannot be undone."
      confirmLabel="Delete Folder"
      tone="danger"
      onCancel={() => setPendingDeleteFolder(null)}
      onConfirm={confirmDeleteFolder}
    />
    </>
  );
}
