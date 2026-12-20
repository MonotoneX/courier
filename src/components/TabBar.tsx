import {
  Archive,
  FileText,
  Folder,
  Inbox,
  Mail,
  PenLine,
  Plus,
  Send,
  Settings,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useUiStore, type OpenTab } from "@/store/uiStore";

function MailboxTabIcon({ tab }: { tab: Extract<OpenTab, { kind: "mailbox" }> }) {
  if (tab.starredOnly) {
    return <Star className="h-3.5 w-3.5 shrink-0 text-amber-500" />;
  }
  switch ((tab.selectedFolderRole || "").toLowerCase()) {
    case "inbox":
      return <Inbox className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
    case "sent":
      return <Send className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
    case "drafts":
      return <FileText className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
    case "archive":
      return <Archive className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
    case "trash":
      return <Trash2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
    default:
      return <Folder className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
  }
}

export function TabBar() {
  const tabs = useUiStore((s) => s.tabs);
  const activeTabId = useUiStore((s) => s.activeTabId);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const closeTab = useUiStore((s) => s.closeTab);
  const openComposer = useUiStore((s) => s.openComposer);

  return (
    <div className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2">
      {/* Pinned primary Mail tab (Zoho Mail style) */}
      <button
        type="button"
        onClick={() => setActiveTab("mail")}
        className={`flex h-7.5 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
          activeTabId === "mail"
            ? "bg-bg text-fg shadow-xs ring-1 ring-border-strong"
            : "text-fg-muted hover:bg-surface-2 hover:text-fg"
        }`}
      >
        <Inbox className="h-3.5 w-3.5 shrink-0" />
        <span>Mail</span>
      </button>

      {tabs.map((tab) => {
        const isActive = activeTabId === tab.id;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => setActiveTab(tab.id)}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                closeTab(tab.id);
              }
            }}
            className={`group flex h-7.5 max-w-[15rem] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
              isActive
                ? "bg-bg font-medium text-fg shadow-xs ring-1 ring-border-strong"
                : "text-fg-muted hover:bg-surface-2 hover:text-fg"
            }`}
          >
            {tab.kind === "contacts" ? (
              <Users className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
            ) : tab.kind === "settings" ? (
              <Settings className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
            ) : tab.kind === "compose" ? (
              <PenLine className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : tab.kind === "mailbox" ? (
              <MailboxTabIcon tab={tab} />
            ) : (
              <Mail className="h-3.5 w-3.5 shrink-0 text-accent" />
            )}
            <span className="truncate">{tab.title}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
              aria-label={`Close ${tab.title}`}
              className="ml-0.5 rounded p-0.5 text-fg-muted/70 opacity-70 transition-opacity hover:bg-surface-2 hover:text-fg group-hover:opacity-100"
            >
              <X className="h-3 w-3" />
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
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
