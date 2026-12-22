import { create } from "zustand";
import type { LocalAttachmentFile, SendMailRequest } from "@/types/courier";

export type ActiveView = "mail" | "contacts" | "settings";

export interface SelectedThread {
  accountId: string;
  threadId: string;
}

export interface MailboxTabState {
  selectedAccountId: string | null;
  selectedFolderId: string | null;
  selectedFolderRole: string | null;
  starredOnly: boolean;
  unifiedFilterAccountId: string | null;
  selectedThread: SelectedThread | null;
  searchText: string;
}

export type OpenTab =
  | ({
      id: string;
      kind: "mailbox";
      title: string;
      preview?: boolean;
    } & MailboxTabState)
  | {
      id: string;
      kind: "thread";
      title: string;
      accountId: string;
      threadId: string;
      preview?: boolean;
    }
  | {
      id: string;
      kind: "compose";
      title: string;
      initial: Omit<ComposerState, "open">;
      isDirty?: boolean;
      preview?: false;
    }
  | {
      id: string;
      kind: "contacts";
      title: string;
      preview?: boolean;
    }
  | {
      id: string;
      kind: "settings";
      title: string;
      preview?: boolean;
    };

export type ComposerMode = "new" | "reply" | "replyAll" | "forward" | "draft";

export interface ComposerState {
  open: boolean;
  mode: ComposerMode;
  accountId: string | null;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  inReplyTo: string | null;
  quotedHtml: string;
  draftId?: string | null;
  remoteDraftMessageId?: string | null;
  remoteDraftFolderId?: string | null;
  initialBodyHtml?: string;
  initialAttachments?: LocalAttachmentFile[];
}

export interface ToastMessage {
  id: string;
  text: string;
  tone?: "default" | "success" | "error";
}

export interface PendingUndoSend {
  id: string;
  req: SendMailRequest;
  expiresAt: number;
  totalSeconds: number;
  timerId: number;
}

export interface PendingUndoAction {
  id: string;
  kind: "archive" | "trash";
  label: string;
  threads: SelectedThread[];
  expiresAt: number;
  totalSeconds: number;
  timerId: number;
}

const initialComposerState: ComposerState = {
  open: false,
  mode: "new",
  accountId: null,
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  inReplyTo: null,
  quotedHtml: "",
};

const defaultPinnedMailState: MailboxTabState = {
  selectedAccountId: null,
  selectedFolderId: null,
  selectedFolderRole: "inbox",
  starredOnly: false,
  unifiedFilterAccountId: null,
  selectedThread: null,
  searchText: "",
};

function snapshotCurrentMailbox(state: UiState): {
  pinnedMailState: MailboxTabState;
  tabs: OpenTab[];
} {
  const current: MailboxTabState = {
    selectedAccountId: state.selectedAccountId,
    selectedFolderId: state.selectedFolderId,
    selectedFolderRole: state.selectedFolderRole,
    starredOnly: state.starredOnly,
    unifiedFilterAccountId: state.unifiedFilterAccountId,
    selectedThread: state.selectedThread,
    searchText: state.searchText,
  };

  if (state.activeTabId === "mail") {
    return { pinnedMailState: current, tabs: state.tabs };
  }

  const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
  if (activeTab?.kind === "mailbox") {
    return {
      pinnedMailState: state.pinnedMailState,
      tabs: state.tabs.map((t) =>
        t.id === state.activeTabId && t.kind === "mailbox"
          ? { ...t, ...current }
          : t,
      ),
    };
  }

  return { pinnedMailState: state.pinnedMailState, tabs: state.tabs };
}

function threadKey(accountId: string, threadId: string): string {
  return `${accountId}:${threadId}`;
}

function sameThread(a: SelectedThread, b: SelectedThread): boolean {
  return a.accountId === b.accountId && a.threadId === b.threadId;
}

function upsertPreviewTab(tabs: OpenTab[], nextTab: OpenTab): OpenTab[] {
  const previewIdx = tabs.findIndex((t) => t.preview === true);
  if (previewIdx === -1) {
    return [...tabs, nextTab];
  }
  const copy = [...tabs];
  copy[previewIdx] = nextTab;
  return copy;
}

function promoteTabInList(tabs: OpenTab[], tabId: string): OpenTab[] {
  const target = tabs.find((t) => t.id === tabId);
  if (!target || !target.preview) return tabs;
  return tabs.map((t) => (t.id === tabId ? { ...t, preview: false } : t));
}

interface UiState {
  activeView: ActiveView;
  selectedAccountId: string | null;
  selectedFolderId: string | null;
  selectedFolderRole: string | null;
  starredOnly: boolean;
  unifiedFilterAccountId: string | null;
  selectedThread: SelectedThread | null;
  selectedThreads: SelectedThread[];
  selectionAnchor: SelectedThread | null;
  searchText: string;
  fuzzySearch: boolean;
  commandPaletteOpen: boolean;
  composerState: ComposerState;
  accountWizardOpen: boolean;
  mobileSidebarOpen: boolean;
  toastMessage: ToastMessage | null;
  pendingUndoSend: PendingUndoSend | null;
  pendingUndoActions: PendingUndoAction[];
  hiddenThreadKeys: Record<string, true>;
  pinnedMailState: MailboxTabState;
  tabs: OpenTab[];
  activeTabId: string;
  pendingCloseTabId: string | null;

  setActiveView: (view: ActiveView) => void;
  openThreadTab: (opts: {
    accountId: string;
    threadId: string;
    title: string;
  }) => void;
  updateTabTitle: (tabId: string, title: string) => void;
  setTabDirty: (tabId: string, isDirty: boolean) => void;
  pinTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  requestCloseTab: (tabId: string) => void;
  confirmCloseTab: () => void;
  cancelCloseTab: () => void;
  cycleTab: (delta?: number) => void;
  selectUnifiedView: (opts: {
    folderRole?: string | null;
    starredOnly?: boolean;
    label?: string;
  }) => void;
  selectAccountFolder: (
    accountId: string,
    folderId: string,
    folderRole: string,
    title?: string,
  ) => void;
  setUnifiedFilterAccountId: (accountId: string | null) => void;
  setSelectedThread: (thread: SelectedThread | null) => void;
  toggleThreadSelection: (thread: SelectedThread) => void;
  selectThreadRange: (
    orderedThreads: SelectedThread[],
    target: SelectedThread,
    additive?: boolean,
  ) => void;
  selectAllThreads: (orderedThreads: SelectedThread[]) => void;
  clearSelection: () => void;
  setSearchText: (text: string) => void;
  setFuzzySearch: (fuzzy: boolean) => void;
  toggleFuzzySearch: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  openComposer: (partial?: Partial<Omit<ComposerState, "open">>) => void;
  closeComposer: () => void;
  setAccountWizardOpen: (open: boolean) => void;
  setMobileSidebarOpen: (open: boolean) => void;
  toggleMobileSidebar: () => void;
  showToast: (text: string, tone?: "default" | "success" | "error") => void;
  clearToast: () => void;
  setPendingUndoSend: (pending: PendingUndoSend | null) => void;
  scheduleUndoAction: (opts: {
    kind: "archive" | "trash";
    label: string;
    accountId?: string;
    threadId?: string;
    threads?: SelectedThread[];
    durationSeconds?: number;
    onCommit: () => void;
  }) => void;
  cancelUndoAction: (actionId: string) => void;
}

let toastTimer: number | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  activeView: "mail",
  selectedAccountId: null,
  selectedFolderId: null,
  selectedFolderRole: "inbox",
  starredOnly: false,
  unifiedFilterAccountId: null,
  selectedThread: null,
  selectedThreads: [],
  selectionAnchor: null,
  searchText: "",
  fuzzySearch: false,
  commandPaletteOpen: false,
  composerState: initialComposerState,
  accountWizardOpen: false,
  mobileSidebarOpen: false,
  toastMessage: null,
  pendingUndoSend: null,
  pendingUndoActions: [],
  hiddenThreadKeys: {},
  pinnedMailState: defaultPinnedMailState,
  tabs: [],
  activeTabId: "mail",
  pendingCloseTabId: null,

  setActiveView: (activeView) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      if (activeView === "mail") {
        return {
          ...snapped,
          ...snapped.pinnedMailState,
          selectedThreads: [],
          selectionAnchor: snapped.pinnedMailState.selectedThread,
          activeView: "mail",
          activeTabId: "mail",
          mobileSidebarOpen: false,
        };
      }
      const tabId = activeView;
      const exists = snapped.tabs.some((t) => t.id === tabId);
      const nextTabs: OpenTab[] = exists
        ? snapped.tabs
        : upsertPreviewTab(snapped.tabs, {
            id: tabId,
            kind: activeView,
            title: activeView === "contacts" ? "Contacts" : "Settings",
            preview: true,
          });
      return {
        pinnedMailState: snapped.pinnedMailState,
        activeView,
        tabs: nextTabs,
        activeTabId: tabId,
        mobileSidebarOpen: false,
      };
    }),

  openThreadTab: ({ accountId, threadId, title }) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      const id = `thread:${accountId}:${threadId}`;
      const exists = snapped.tabs.some((t) => t.id === id);
      const nextTabs: OpenTab[] = exists
        ? snapped.tabs
        : [
            ...snapped.tabs,
            {
              id,
              kind: "thread",
              title: title || "(No subject)",
              accountId,
              threadId,
            },
          ];
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: nextTabs,
        activeTabId: id,
        activeView: "mail",
      };
    }),

  updateTabTitle: (tabId, title) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)),
    })),

  setTabDirty: (tabId, isDirty) =>
    set((state) => {
      const target = state.tabs.find((t) => t.id === tabId);
      if (!target || target.kind !== "compose" || Boolean(target.isDirty) === isDirty) {
        return state;
      }
      return {
        tabs: state.tabs.map((t) =>
          t.id === tabId && t.kind === "compose" ? { ...t, isDirty } : t,
        ),
      };
    }),

  pinTab: (tabId) =>
    set((state) => {
      const nextTabs = promoteTabInList(state.tabs, tabId);
      if (nextTabs === state.tabs) return state;
      return { tabs: nextTabs };
    }),

  setActiveTab: (tabId) =>
    set((state) => {
      if (tabId === state.activeTabId) return state;
      const snapped = snapshotCurrentMailbox(state);
      if (tabId === "mail") {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          ...snapped.pinnedMailState,
          selectedThreads: [],
          selectionAnchor: snapped.pinnedMailState.selectedThread,
          activeTabId: "mail",
          activeView: "mail",
        };
      }
      const tab = snapped.tabs.find((t) => t.id === tabId);
      if (!tab) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          ...snapped.pinnedMailState,
          selectedThreads: [],
          selectionAnchor: snapped.pinnedMailState.selectedThread,
          activeTabId: "mail",
          activeView: "mail",
        };
      }
      if (tab.kind === "mailbox") {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          selectedAccountId: tab.selectedAccountId,
          selectedFolderId: tab.selectedFolderId,
          selectedFolderRole: tab.selectedFolderRole,
          starredOnly: tab.starredOnly,
          unifiedFilterAccountId: tab.unifiedFilterAccountId,
          selectedThread: tab.selectedThread,
          selectedThreads: [],
          selectionAnchor: tab.selectedThread,
          searchText: tab.searchText,
          activeTabId: tab.id,
          activeView: "mail",
        };
      }
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: snapped.tabs,
        activeTabId: tab.id,
        activeView:
          tab.kind === "contacts"
            ? "contacts"
            : tab.kind === "settings"
              ? "settings"
              : "mail",
      };
    }),

  closeTab: (tabId) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      const idx = snapped.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;
      const nextTabs = snapped.tabs.filter((t) => t.id !== tabId);
      const nextPendingCloseTabId =
        state.pendingCloseTabId === tabId ? null : state.pendingCloseTabId;
      if (state.activeTabId !== tabId) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: nextTabs,
          pendingCloseTabId: nextPendingCloseTabId,
        };
      }
      const fallback = nextTabs[idx - 1] ?? nextTabs[0];
      if (!fallback) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: nextTabs,
          pendingCloseTabId: nextPendingCloseTabId,
          ...snapped.pinnedMailState,
          selectedThreads: [],
          selectionAnchor: snapped.pinnedMailState.selectedThread,
          activeTabId: "mail",
          activeView: "mail",
        };
      }
      if (fallback.kind === "mailbox") {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: nextTabs,
          pendingCloseTabId: nextPendingCloseTabId,
          selectedAccountId: fallback.selectedAccountId,
          selectedFolderId: fallback.selectedFolderId,
          selectedFolderRole: fallback.selectedFolderRole,
          starredOnly: fallback.starredOnly,
          unifiedFilterAccountId: fallback.unifiedFilterAccountId,
          selectedThread: fallback.selectedThread,
          selectedThreads: [],
          selectionAnchor: fallback.selectedThread,
          searchText: fallback.searchText,
          activeTabId: fallback.id,
          activeView: "mail",
        };
      }
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: nextTabs,
        pendingCloseTabId: nextPendingCloseTabId,
        activeTabId: fallback.id,
        activeView:
          fallback.kind === "contacts"
            ? "contacts"
            : fallback.kind === "settings"
              ? "settings"
              : "mail",
      };
    }),

  requestCloseTab: (tabId) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.kind === "compose" && tab.isDirty) {
      set({ pendingCloseTabId: tabId });
      return;
    }
    state.closeTab(tabId);
  },

  confirmCloseTab: () => {
    const tabId = get().pendingCloseTabId;
    if (!tabId) return;
    get().closeTab(tabId);
  },

  cancelCloseTab: () => set({ pendingCloseTabId: null }),

  cycleTab: (delta = 1) => {
    const state = get();
    const allIds = ["mail", ...state.tabs.map((t) => t.id)];
    if (allIds.length <= 1) return;
    const cur = allIds.indexOf(state.activeTabId);
    const nextIdx = (cur + delta + allIds.length) % allIds.length;
    const nextId = allIds[nextIdx] ?? "mail";
    state.setActiveTab(nextId);
  },

  selectUnifiedView: ({ folderRole = "inbox", starredOnly = false, label }) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      const isPrimaryInbox = !starredOnly && (folderRole === "inbox" || !folderRole);
      if (isPrimaryInbox) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          ...snapped.pinnedMailState,
          selectedThreads: [],
          selectionAnchor: snapped.pinnedMailState.selectedThread,
          activeView: "mail",
          activeTabId: "mail",
          mobileSidebarOpen: false,
        };
      }

      const sectionKey = starredOnly ? "starred" : (folderRole ?? "inbox");
      const tabId = `mailbox:unified:${sectionKey}`;
      const existing = snapped.tabs.find(
        (t): t is Extract<OpenTab, { kind: "mailbox" }> =>
          t.id === tabId && t.kind === "mailbox",
      );
      if (existing) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          selectedAccountId: existing.selectedAccountId,
          selectedFolderId: existing.selectedFolderId,
          selectedFolderRole: existing.selectedFolderRole,
          starredOnly: existing.starredOnly,
          unifiedFilterAccountId: existing.unifiedFilterAccountId,
          selectedThread: existing.selectedThread,
          selectedThreads: [],
          selectionAnchor: existing.selectedThread,
          searchText: existing.searchText,
          activeView: "mail",
          activeTabId: existing.id,
          mobileSidebarOpen: false,
        };
      }

      const title =
        label ||
        (starredOnly
          ? "Starred"
          : `${sectionKey.charAt(0).toUpperCase()}${sectionKey.slice(1)}`);
      const newTab: Extract<OpenTab, { kind: "mailbox" }> = {
        id: tabId,
        kind: "mailbox",
        title,
        preview: true,
        selectedAccountId: null,
        selectedFolderId: null,
        selectedFolderRole: starredOnly ? null : folderRole,
        starredOnly,
        unifiedFilterAccountId: null,
        selectedThread: null,
        searchText: "",
      };

      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: upsertPreviewTab(snapped.tabs, newTab),
        selectedAccountId: newTab.selectedAccountId,
        selectedFolderId: newTab.selectedFolderId,
        selectedFolderRole: newTab.selectedFolderRole,
        starredOnly: newTab.starredOnly,
        unifiedFilterAccountId: newTab.unifiedFilterAccountId,
        selectedThread: newTab.selectedThread,
        selectedThreads: [],
        selectionAnchor: null,
        searchText: newTab.searchText,
        activeView: "mail",
        activeTabId: newTab.id,
        mobileSidebarOpen: false,
      };
    }),

  selectAccountFolder: (accountId, folderId, folderRole, title) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      const tabId = `mailbox:folder:${accountId}:${folderId}`;
      const existing = snapped.tabs.find(
        (t): t is Extract<OpenTab, { kind: "mailbox" }> =>
          t.id === tabId && t.kind === "mailbox",
      );
      if (existing) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          selectedAccountId: existing.selectedAccountId,
          selectedFolderId: existing.selectedFolderId,
          selectedFolderRole: existing.selectedFolderRole,
          starredOnly: existing.starredOnly,
          unifiedFilterAccountId: existing.unifiedFilterAccountId,
          selectedThread: existing.selectedThread,
          selectedThreads: [],
          selectionAnchor: existing.selectedThread,
          searchText: existing.searchText,
          activeView: "mail",
          activeTabId: existing.id,
          mobileSidebarOpen: false,
        };
      }

      const newTab: Extract<OpenTab, { kind: "mailbox" }> = {
        id: tabId,
        kind: "mailbox",
        title: title || folderRole,
        preview: true,
        selectedAccountId: accountId,
        selectedFolderId: folderId,
        selectedFolderRole: folderRole,
        starredOnly: false,
        unifiedFilterAccountId: null,
        selectedThread: null,
        searchText: "",
      };

      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: upsertPreviewTab(snapped.tabs, newTab),
        selectedAccountId: newTab.selectedAccountId,
        selectedFolderId: newTab.selectedFolderId,
        selectedFolderRole: newTab.selectedFolderRole,
        starredOnly: newTab.starredOnly,
        unifiedFilterAccountId: newTab.unifiedFilterAccountId,
        selectedThread: newTab.selectedThread,
        selectedThreads: [],
        selectionAnchor: null,
        searchText: newTab.searchText,
        activeView: "mail",
        activeTabId: newTab.id,
        mobileSidebarOpen: false,
      };
    }),

  setUnifiedFilterAccountId: (unifiedFilterAccountId) =>
    set((state) => ({
      unifiedFilterAccountId,
      selectedThreads: [],
      selectionAnchor: null,
      tabs: unifiedFilterAccountId
        ? promoteTabInList(state.tabs, state.activeTabId)
        : state.tabs,
    })),
  setSelectedThread: (selectedThread) =>
    set((state) => ({
      selectedThread,
      selectedThreads: [],
      selectionAnchor: selectedThread,
      tabs: selectedThread
        ? promoteTabInList(state.tabs, state.activeTabId)
        : state.tabs,
    })),
  toggleThreadSelection: (thread) =>
    set((state) => {
      const promotedTabs = promoteTabInList(state.tabs, state.activeTabId);
      const pool =
        state.selectedThreads.length > 0
          ? state.selectedThreads
          : state.selectedThread
            ? [state.selectedThread]
            : [];
      const exists = pool.some((t) => sameThread(t, thread));
      if (exists) {
        const next = pool.filter((t) => !sameThread(t, thread));
        if (next.length === 0) {
          return {
            tabs: promotedTabs,
            selectedThreads: [],
            selectedThread: null,
            selectionAnchor: null,
          };
        }
        if (next.length === 1) {
          return {
            tabs: promotedTabs,
            selectedThreads: [],
            selectedThread: next[0],
            selectionAnchor: next[0],
          };
        }
        const nextFocus =
          state.selectedThread && sameThread(state.selectedThread, thread)
            ? next[next.length - 1]
            : state.selectedThread;
        return {
          tabs: promotedTabs,
          selectedThreads: next,
          selectedThread: nextFocus,
          selectionAnchor: next[next.length - 1],
        };
      }

      const next = [...pool, thread];
      if (next.length === 1) {
        return {
          tabs: promotedTabs,
          selectedThreads: [],
          selectedThread: thread,
          selectionAnchor: thread,
        };
      }
      return {
        tabs: promotedTabs,
        selectedThreads: next,
        selectedThread: thread,
        selectionAnchor: thread,
      };
    }),
  selectThreadRange: (orderedThreads, target, additive = false) =>
    set((state) => {
      const anchor = state.selectionAnchor ?? state.selectedThread;
      if (!anchor) {
        return {
          selectedThreads: [],
          selectedThread: target,
          selectionAnchor: target,
        };
      }
      const anchorIdx = orderedThreads.findIndex((t) => sameThread(t, anchor));
      const targetIdx = orderedThreads.findIndex((t) => sameThread(t, target));
      if (anchorIdx === -1 || targetIdx === -1) {
        return {
          selectedThreads: [],
          selectedThread: target,
          selectionAnchor: target,
        };
      }
      const start = Math.min(anchorIdx, targetIdx);
      const end = Math.max(anchorIdx, targetIdx);
      const slice = orderedThreads.slice(start, end + 1);

      let next: SelectedThread[];
      if (additive) {
        const existing =
          state.selectedThreads.length > 0
            ? state.selectedThreads
            : state.selectedThread
              ? [state.selectedThread]
              : [];
        const seen = new Set(
          existing.map((t) => threadKey(t.accountId, t.threadId)),
        );
        next = [...existing];
        for (const item of slice) {
          const k = threadKey(item.accountId, item.threadId);
          if (!seen.has(k)) {
            seen.add(k);
            next.push(item);
          }
        }
      } else {
        next = slice;
      }

      if (next.length <= 1) {
        return {
          selectedThreads: [],
          selectedThread: next[0] ?? target,
          selectionAnchor: anchor,
        };
      }
      return {
        selectedThreads: next,
        selectedThread: target,
        selectionAnchor: anchor,
      };
    }),
  selectAllThreads: (orderedThreads) =>
    set((state) => {
      if (orderedThreads.length === 0) {
        return {
          selectedThreads: [],
          selectedThread: null,
          selectionAnchor: null,
        };
      }
      if (orderedThreads.length === 1) {
        return {
          selectedThreads: [],
          selectedThread: orderedThreads[0],
          selectionAnchor: orderedThreads[0],
        };
      }
      return {
        selectedThreads: orderedThreads,
        selectedThread: state.selectedThread ?? orderedThreads[0],
        selectionAnchor: state.selectionAnchor ?? orderedThreads[0],
      };
    }),
  clearSelection: () =>
    set({
      selectedThreads: [],
      selectedThread: null,
      selectionAnchor: null,
    }),
  setSearchText: (searchText) =>
    set((state) => ({
      searchText,
      selectedThreads: [],
      selectionAnchor: null,
      tabs: searchText.trim().length > 0
        ? promoteTabInList(state.tabs, state.activeTabId)
        : state.tabs,
    })),
  setFuzzySearch: (fuzzySearch) => set({ fuzzySearch }),
  toggleFuzzySearch: () => set((s) => ({ fuzzySearch: !s.fuzzySearch })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  openComposer: (partial) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      if (partial?.draftId) {
        const existingTab = snapped.tabs.find(
          (t) => t.kind === "compose" && t.initial.draftId === partial.draftId,
        );
        if (existingTab) {
          return {
            pinnedMailState: snapped.pinnedMailState,
            tabs: snapped.tabs,
            activeTabId: existingTab.id,
            activeView: "mail",
            mobileSidebarOpen: false,
          };
        }
      }
      const initial: Omit<ComposerState, "open"> = {
        mode: partial?.mode ?? "new",
        accountId: partial?.accountId ?? null,
        to: partial?.to ?? "",
        cc: partial?.cc ?? "",
        bcc: partial?.bcc ?? "",
        subject: partial?.subject ?? "",
        inReplyTo: partial?.inReplyTo ?? null,
        quotedHtml: partial?.quotedHtml ?? "",
        draftId: partial?.draftId ?? null,
        initialBodyHtml: partial?.initialBodyHtml,
        initialAttachments: partial?.initialAttachments,
      };
      const id = `compose:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const title =
        initial.subject.trim() ||
        (initial.mode === "reply" || initial.mode === "replyAll"
          ? "Reply"
          : initial.mode === "forward"
            ? "Forward"
            : initial.mode === "draft"
              ? "Draft"
              : "New Email");
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: [...snapped.tabs, { id, kind: "compose", title, initial }],
        activeTabId: id,
        activeView: "mail",
        mobileSidebarOpen: false,
      };
    }),

  closeComposer: () =>
    set((state) => {
      if (state.activeTabId.startsWith("compose:")) {
        const nextTabs = state.tabs.filter((t) => t.id !== state.activeTabId);
        return {
          tabs: nextTabs,
          ...state.pinnedMailState,
          activeTabId: "mail",
          activeView: "mail",
          composerState: initialComposerState,
        };
      }
      return { composerState: initialComposerState };
    }),

  setAccountWizardOpen: (accountWizardOpen) =>
    set({ accountWizardOpen, mobileSidebarOpen: false }),
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  toggleMobileSidebar: () =>
    set((s) => ({ mobileSidebarOpen: !s.mobileSidebarOpen })),

  showToast: (text, tone = "default") => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set({ toastMessage: { id, text, tone } });
    toastTimer = window.setTimeout(() => {
      set((s) => (s.toastMessage?.id === id ? { toastMessage: null } : s));
    }, 4500);
  },

  clearToast: () => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toastMessage: null });
  },

  setPendingUndoSend: (pendingUndoSend) => set({ pendingUndoSend }),

  scheduleUndoAction: ({
    kind,
    label,
    accountId,
    threadId,
    threads,
    durationSeconds = 5,
    onCommit,
  }) => {
    const targetThreads: SelectedThread[] =
      threads && threads.length > 0
        ? threads
        : accountId && threadId
          ? [{ accountId, threadId }]
          : [];
    if (targetThreads.length === 0) return;

    const id = `${kind}:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const keys = targetThreads.map((t) => threadKey(t.accountId, t.threadId));
    const expiresAt = Date.now() + durationSeconds * 1000;

    const timerId = window.setTimeout(() => {
      set((state) => ({
        pendingUndoActions: state.pendingUndoActions.filter((a) => a.id !== id),
      }));
      onCommit();
      // Keep keys hidden briefly while mutation invalidates cache, then clear
      window.setTimeout(() => {
        set((state) => {
          const nextHidden = { ...state.hiddenThreadKeys };
          for (const key of keys) {
            delete nextHidden[key];
          }
          return { hiddenThreadKeys: nextHidden };
        });
      }, 1500);
    }, durationSeconds * 1000);

    set((state) => {
      const nextHidden = { ...state.hiddenThreadKeys };
      for (const key of keys) {
        nextHidden[key] = true;
      }
      return {
        pendingUndoActions: [
          ...state.pendingUndoActions,
          {
            id,
            kind,
            label,
            threads: targetThreads,
            expiresAt,
            totalSeconds: durationSeconds,
            timerId,
          },
        ],
        hiddenThreadKeys: nextHidden,
      };
    });
  },

  cancelUndoAction: (actionId) => {
    const action = get().pendingUndoActions.find((a) => a.id === actionId);
    if (!action) return;
    window.clearTimeout(action.timerId);
    set((state) => {
      const nextHidden = { ...state.hiddenThreadKeys };
      for (const t of action.threads) {
        delete nextHidden[threadKey(t.accountId, t.threadId)];
      }
      return {
        pendingUndoActions: state.pendingUndoActions.filter(
          (a) => a.id !== actionId,
        ),
        hiddenThreadKeys: nextHidden,
      };
    });
    get().showToast("Action undone");
  },
}));
