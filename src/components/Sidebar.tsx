import { useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronRight,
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
  Settings,
  ShieldAlert,
  Star,
  Sun,
  Trash2,
  Users,
} from "lucide-react";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useCreateFolder,
  useDeleteFolder,
  useFolders,
  useRenameFolder,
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
  { id: "archive", label: "Archive", role: "archive", starredOnly: false, icon: Archive },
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
  const showToast = useUiStore((s) => s.showToast);

  const { data: accounts = [] } = useAccounts();
  const { data: allFolders = [] } = useFolders(null);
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

  const handleDeleteFolder = (folder: Folder) => {
    if (
      !window.confirm(
        `Delete custom folder "${folder.name}" from the server? This cannot be undone.`,
      )
    ) {
      return;
    }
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

  const [collapsedAccounts, setCollapsedAccounts] = useState<
    Record<string, boolean>
  >({});

  const foldersByAccount = new Map<string, Folder[]>();
  let unifiedInboxUnread = 0;
  let unifiedDraftsCount = 0;

  for (const f of allFolders) {
    const list = foldersByAccount.get(f.accountId) ?? [];
    list.push(f);
    foldersByAccount.set(f.accountId, list);
    if (f.role === "inbox") {
      unifiedInboxUnread += f.unreadCount;
    } else if (f.role === "drafts") {
      unifiedDraftsCount += f.totalCount;
    }
  }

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
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-border bg-surface select-none">
      {/* Top header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-fg text-bg">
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
            className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-bg text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            {isDarkTheme ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Command Palette (Ctrl+K)"
            className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5 text-[0.7rem] font-mono text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            <Command className="h-3 w-3" />
            <span>K</span>
          </button>
        </div>
      </div>

      {/* Compose button */}
      <div className="p-3 pb-2">
        <button
          type="button"
          onClick={() => openComposer({ mode: "new" })}
          className="flex w-full items-center justify-between rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg transition-opacity hover:opacity-90 active:opacity-80"
        >
          <span className="flex items-center gap-2">
            <PenSquare className="h-3.5 w-3.5" />
            Compose
          </span>
          <kbd className="rounded border border-bg/20 px-1 py-0.5 font-mono text-[0.65rem] opacity-75">
            C
          </kbd>
        </button>
      </div>

      {/* Scrollable nav */}
      <div className="flex-1 overflow-y-auto px-2 py-1">
        {/* Unified mailboxes */}
        <div className="mb-4">
          <div className="px-2 pb-1 text-xs font-medium uppercase tracking-wider text-fg-muted">
            Unified
          </div>
          <nav className="space-y-0.5">
            {UNIFIED_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive =
                activeView === "mail" &&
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
                    : null;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    selectUnifiedView({
                      folderRole: item.role,
                      starredOnly: item.starredOnly,
                      label: item.label,
                    })
                  }
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors ${
                    isActive
                      ? "bg-surface-2 font-medium text-fg"
                      : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isActive ? "text-fg" : "text-fg-muted"
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {badge !== null && (
                    <span
                      className={`ml-2 font-mono text-[0.7rem] ${
                        item.id === "inbox"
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
        <div>
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-xs font-medium uppercase tracking-wider text-fg-muted">
              Accounts
            </span>
          </div>

          {accounts.length === 0 ? (
            <button
              type="button"
              onClick={() => setAccountWizardOpen(true)}
              className="mt-1 flex w-full flex-col items-center gap-1 rounded-md border border-dashed border-border-strong px-3 py-4 text-center text-xs text-fg-muted transition-colors hover:border-fg-muted hover:text-fg"
            >
              <Plus className="h-4 w-4" />
              <span>Connect an account</span>
            </button>
          ) : (
            <div className="space-y-2.5">
              {groupedAccounts.map(({ group, items }) => (
                <div key={group || "__ungrouped"} className="space-y-1">
                  {group && (
                    <div className="px-2 pt-1 text-[0.72rem] font-semibold uppercase tracking-wider text-fg-muted/85">
                      {group}
                    </div>
                  )}
                  {items.map((account) => {
                    const folders = foldersByAccount.get(account.id) ?? [];
                    const isCollapsed = collapsedAccounts[account.id] ?? false;
                    const inboxUnread =
                      folders.find((f) => f.role === "inbox")?.unreadCount ?? 0;

                    return (
                      <div key={account.id}>
                        <div className="group/acc flex items-center gap-0.5 rounded-md transition-colors hover:bg-surface-2/60">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedAccounts((prev) => ({
                                ...prev,
                                [account.id]: !prev[account.id],
                              }))
                            }
                            className="flex min-w-0 flex-1 items-center justify-between px-2 py-1.5 text-xs text-fg"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {isCollapsed ? (
                                <ChevronRight className="h-3 w-3 shrink-0 text-fg-muted" />
                              ) : (
                                <ChevronDown className="h-3 w-3 shrink-0 text-fg-muted" />
                              )}
                              <span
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
                              <span className="ml-1 font-mono text-xs text-accent">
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
                            className="mr-1 shrink-0 rounded p-1 text-fg-muted opacity-0 transition-opacity hover:bg-surface-2 hover:text-fg group-hover/acc:opacity-100"
                          >
                            <FolderPlus className="h-3.5 w-3.5" />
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
                                  className={`group/fld flex items-center rounded-md transition-colors ${
                                    isActive
                                      ? "bg-surface-2 font-medium text-fg"
                                      : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      selectAccountFolder(
                                        account.id,
                                        folder.id,
                                        folder.role,
                                        `${account.displayName || account.email} · ${folder.name}`,
                                      )
                                    }
                                    className="flex min-w-0 flex-1 items-center justify-between px-2 py-1 text-xs"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <Icon className="h-3.5 w-3.5 shrink-0" />
                                      <span className="truncate">
                                        {folder.name}
                                      </span>
                                    </span>
                                    {folder.unreadCount > 0 && (
                                      <span className="ml-2 font-mono text-xs text-fg-muted group-hover/fld:hidden">
                                        {folder.unreadCount}
                                      </span>
                                    )}
                                  </button>
                                  {isCustom && (
                                    <div className="mr-1 hidden shrink-0 items-center gap-0.5 group-hover/fld:flex">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleRenameFolder(folder);
                                        }}
                                        title="Rename folder"
                                        className="rounded p-0.5 text-fg-muted hover:bg-bg hover:text-fg"
                                      >
                                        <Pencil className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleDeleteFolder(folder);
                                        }}
                                        title="Delete custom folder"
                                        className="rounded p-0.5 text-fg-muted hover:bg-bg hover:text-danger"
                                      >
                                        <Trash2 className="h-3 w-3" />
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
        </div>
      </div>

      {/* Bottom utility nav */}
      <div className="shrink-0 border-t border-border p-2 space-y-0.5">
        <button
          type="button"
          onClick={() => setActiveView("contacts")}
          className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors ${
            activeView === "contacts"
              ? "bg-surface-2 font-medium text-fg"
              : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
          }`}
        >
          <span className="flex items-center gap-2">
            <Users className="h-3.5 w-3.5" />
            Contacts
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveView("settings")}
          className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors ${
            activeView === "settings"
              ? "bg-surface-2 font-medium text-fg"
              : "text-fg-muted hover:bg-surface-2/60 hover:text-fg"
          }`}
        >
          <span className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5" />
            Settings
          </span>
          <kbd className="font-mono text-[0.65rem] text-fg-muted">Ctrl+,</kbd>
        </button>

        {/* Sync status bar */}
        <div className="mt-1.5 flex items-center justify-between rounded-md border border-border bg-bg px-2 py-1.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[0.7rem] text-fg-muted">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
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
            className="rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3 w-3 ${
                syncStatus?.syncing || triggerSync.isPending
                  ? "animate-spin text-accent"
                  : ""
              }`}
            />
          </button>
        </div>
      </div>
    </aside>
  );
}
