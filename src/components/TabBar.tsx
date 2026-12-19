import { Inbox, Mail, Settings, Users, X } from "lucide-react";
import { useUiStore } from "@/store/uiStore";

export function TabBar() {
  const tabs = useUiStore((s) => s.tabs);
  const activeTabId = useUiStore((s) => s.activeTabId);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const closeTab = useUiStore((s) => s.closeTab);

  // Only show the tab strip when there are extra tabs open (or always show for fast switching)
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-surface px-2">
      {/* Pinned primary Mail tab */}
      <button
        type="button"
        onClick={() => setActiveTab("mail")}
        className={`flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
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
            className={`group flex h-7 max-w-[14rem] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
              isActive
                ? "bg-bg font-medium text-fg shadow-xs ring-1 ring-border-strong"
                : "text-fg-muted hover:bg-surface-2 hover:text-fg"
            }`}
          >
            {tab.kind === "contacts" ? (
              <Users className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
            ) : tab.kind === "settings" ? (
              <Settings className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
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
    </div>
  );
}
