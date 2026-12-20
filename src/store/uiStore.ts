import { create } from "zustand";
import type { SendMailRequest } from "@/types/courier";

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
    } & MailboxTabState)
  | {
      id: string;
      kind: "thread";
      title: string;
      accountId: string;
      threadId: string;
    }
  | {
      id: string;
      kind: "compose";
      title: string;
      initial: Omit<ComposerState, "open">;
    }
  | {
      id: string;
      kind: "contacts";
      title: string;
    }
  | {
      id: string;
      kind: "settings";
      title: string;
    };

export type ComposerMode = "new" | "reply" | "replyAll" | "forward";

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
  accountId: string;
  threadId: string;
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

interface UiState {
  activeView: ActiveView;
  selectedAccountId: string | null;
  selectedFolderId: string | null;
  selectedFolderRole: string | null;
  starredOnly: boolean;
  unifiedFilterAccountId: string | null;
  selectedThread: SelectedThread | null;
  searchText: string;
  fuzzySearch: boolean;
  commandPaletteOpen: boolean;
  composerState: ComposerState;
  accountWizardOpen: boolean;
  toastMessage: ToastMessage | null;
  pendingUndoSend: PendingUndoSend | null;
  pendingUndoActions: PendingUndoAction[];
  hiddenThreadKeys: Record<string, true>;
  pinnedMailState: MailboxTabState;
  tabs: OpenTab[];
  activeTabId: string;

  setActiveView: (view: ActiveView) => void;
  openThreadTab: (opts: {
    accountId: string;
    threadId: string;
    title: string;
  }) => void;
  updateTabTitle: (tabId: string, title: string) => void;
  setActiveTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  cycleTab: () => void;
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
  setSearchText: (text: string) => void;
  setFuzzySearch: (fuzzy: boolean) => void;
  toggleFuzzySearch: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  openComposer: (partial?: Partial<Omit<ComposerState, "open">>) => void;
  closeComposer: () => void;
  setAccountWizardOpen: (open: boolean) => void;
  showToast: (text: string, tone?: "default" | "success" | "error") => void;
  clearToast: () => void;
  setPendingUndoSend: (pending: PendingUndoSend | null) => void;
  scheduleUndoAction: (opts: {
    kind: "archive" | "trash";
    label: string;
    accountId: string;
    threadId: string;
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
  searchText: "",
  fuzzySearch: false,
  commandPaletteOpen: false,
  composerState: initialComposerState,
  accountWizardOpen: false,
  toastMessage: null,
  pendingUndoSend: null,
  pendingUndoActions: [],
  hiddenThreadKeys: {},
  pinnedMailState: defaultPinnedMailState,
  tabs: [],
  activeTabId: "mail",

  setActiveView: (activeView) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      if (activeView === "mail") {
        return {
          ...snapped,
          ...snapped.pinnedMailState,
          activeView: "mail",
          activeTabId: "mail",
        };
      }
      const tabId = activeView;
      const exists = snapped.tabs.some((t) => t.id === tabId);
      const nextTabs: OpenTab[] = exists
        ? snapped.tabs
        : [
            ...snapped.tabs,
            {
              id: tabId,
              kind: activeView,
              title: activeView === "contacts" ? "Contacts" : "Settings",
            },
          ];
      return {
        pinnedMailState: snapped.pinnedMailState,
        activeView,
        tabs: nextTabs,
        activeTabId: tabId,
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

  setActiveTab: (tabId) =>
    set((state) => {
      if (tabId === state.activeTabId) return state;
      const snapped = snapshotCurrentMailbox(state);
      if (tabId === "mail") {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: snapped.tabs,
          ...snapped.pinnedMailState,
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
      if (state.activeTabId !== tabId) {
        return { pinnedMailState: snapped.pinnedMailState, tabs: nextTabs };
      }
      const fallback = nextTabs[idx - 1] ?? nextTabs[0];
      if (!fallback) {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: nextTabs,
          ...snapped.pinnedMailState,
          activeTabId: "mail",
          activeView: "mail",
        };
      }
      if (fallback.kind === "mailbox") {
        return {
          pinnedMailState: snapped.pinnedMailState,
          tabs: nextTabs,
          selectedAccountId: fallback.selectedAccountId,
          selectedFolderId: fallback.selectedFolderId,
          selectedFolderRole: fallback.selectedFolderRole,
          starredOnly: fallback.starredOnly,
          unifiedFilterAccountId: fallback.unifiedFilterAccountId,
          selectedThread: fallback.selectedThread,
          searchText: fallback.searchText,
          activeTabId: fallback.id,
          activeView: "mail",
        };
      }
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: nextTabs,
        activeTabId: fallback.id,
        activeView:
          fallback.kind === "contacts"
            ? "contacts"
            : fallback.kind === "settings"
              ? "settings"
              : "mail",
      };
    }),

  cycleTab: () => {
    const state = get();
    const allIds = ["mail", ...state.tabs.map((t) => t.id)];
    if (allIds.length <= 1) return;
    const cur = allIds.indexOf(state.activeTabId);
    const nextId = allIds[(cur + 1) % allIds.length] ?? "mail";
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
          activeView: "mail",
          activeTabId: "mail",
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
          searchText: existing.searchText,
          activeView: "mail",
          activeTabId: existing.id,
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
        tabs: [...snapped.tabs, newTab],
        selectedAccountId: newTab.selectedAccountId,
        selectedFolderId: newTab.selectedFolderId,
        selectedFolderRole: newTab.selectedFolderRole,
        starredOnly: newTab.starredOnly,
        unifiedFilterAccountId: newTab.unifiedFilterAccountId,
        selectedThread: newTab.selectedThread,
        searchText: newTab.searchText,
        activeView: "mail",
        activeTabId: newTab.id,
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
          searchText: existing.searchText,
          activeView: "mail",
          activeTabId: existing.id,
        };
      }

      const newTab: Extract<OpenTab, { kind: "mailbox" }> = {
        id: tabId,
        kind: "mailbox",
        title: title || folderRole,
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
        tabs: [...snapped.tabs, newTab],
        selectedAccountId: newTab.selectedAccountId,
        selectedFolderId: newTab.selectedFolderId,
        selectedFolderRole: newTab.selectedFolderRole,
        starredOnly: newTab.starredOnly,
        unifiedFilterAccountId: newTab.unifiedFilterAccountId,
        selectedThread: newTab.selectedThread,
        searchText: newTab.searchText,
        activeView: "mail",
        activeTabId: newTab.id,
      };
    }),

  setUnifiedFilterAccountId: (unifiedFilterAccountId) =>
    set({ unifiedFilterAccountId }),
  setSelectedThread: (selectedThread) => set({ selectedThread }),
  setSearchText: (searchText) => set({ searchText }),
  setFuzzySearch: (fuzzySearch) => set({ fuzzySearch }),
  toggleFuzzySearch: () => set((s) => ({ fuzzySearch: !s.fuzzySearch })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  openComposer: (partial) =>
    set((state) => {
      const snapped = snapshotCurrentMailbox(state);
      const initial: Omit<ComposerState, "open"> = {
        mode: partial?.mode ?? "new",
        accountId: partial?.accountId ?? null,
        to: partial?.to ?? "",
        cc: partial?.cc ?? "",
        bcc: partial?.bcc ?? "",
        subject: partial?.subject ?? "",
        inReplyTo: partial?.inReplyTo ?? null,
        quotedHtml: partial?.quotedHtml ?? "",
      };
      const id = `compose:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const title =
        initial.subject.trim() ||
        (initial.mode === "reply" || initial.mode === "replyAll"
          ? "Reply"
          : initial.mode === "forward"
            ? "Forward"
            : "New Email");
      return {
        pinnedMailState: snapped.pinnedMailState,
        tabs: [...snapped.tabs, { id, kind: "compose", title, initial }],
        activeTabId: id,
        activeView: "mail",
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

  setAccountWizardOpen: (accountWizardOpen) => set({ accountWizardOpen }),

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
    durationSeconds = 5,
    onCommit,
  }) => {
    const id = `${kind}:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const key = threadKey(accountId, threadId);
    const expiresAt = Date.now() + durationSeconds * 1000;

    const timerId = window.setTimeout(() => {
      set((state) => ({
        pendingUndoActions: state.pendingUndoActions.filter((a) => a.id !== id),
      }));
      onCommit();
      // Keep key hidden briefly while mutation invalidates cache, then clear
      window.setTimeout(() => {
        set((state) => {
          const nextHidden = { ...state.hiddenThreadKeys };
          delete nextHidden[key];
          return { hiddenThreadKeys: nextHidden };
        });
      }, 1500);
    }, durationSeconds * 1000);

    set((state) => ({
      pendingUndoActions: [
        ...state.pendingUndoActions,
        {
          id,
          kind,
          label,
          accountId,
          threadId,
          expiresAt,
          totalSeconds: durationSeconds,
          timerId,
        },
      ],
      hiddenThreadKeys: { ...state.hiddenThreadKeys, [key]: true },
    }));
  },

  cancelUndoAction: (actionId) => {
    const action = get().pendingUndoActions.find((a) => a.id === actionId);
    if (!action) return;
    window.clearTimeout(action.timerId);
    const key = threadKey(action.accountId, action.threadId);
    set((state) => {
      const nextHidden = { ...state.hiddenThreadKeys };
      delete nextHidden[key];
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
