import { create } from "zustand";
import type { SendMailRequest } from "@/types/courier";

export type ActiveView = "mail" | "contacts" | "settings";

export interface SelectedThread {
  accountId: string;
  threadId: string;
}

export type OpenTab =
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

interface UiState {
  activeView: ActiveView;
  selectedAccountId: string | null;
  selectedFolderId: string | null;
  selectedFolderRole: string | null;
  starredOnly: boolean;
  selectedThread: SelectedThread | null;
  searchText: string;
  fuzzySearch: boolean;
  commandPaletteOpen: boolean;
  composerState: ComposerState;
  accountWizardOpen: boolean;
  toastMessage: ToastMessage | null;
  pendingUndoSend: PendingUndoSend | null;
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
  }) => void;
  selectAccountFolder: (
    accountId: string,
    folderId: string,
    folderRole: string,
  ) => void;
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
}

let toastTimer: number | null = null;

export const useUiStore = create<UiState>((set) => ({
  activeView: "mail",
  selectedAccountId: null,
  selectedFolderId: null,
  selectedFolderRole: "inbox",
  starredOnly: false,
  selectedThread: null,
  searchText: "",
  fuzzySearch: false,
  commandPaletteOpen: false,
  composerState: initialComposerState,
  accountWizardOpen: false,
  toastMessage: null,
  pendingUndoSend: null,
  tabs: [],
  activeTabId: "mail",

  setActiveView: (activeView) =>
    set((state) => {
      if (activeView === "mail") {
        return { activeView, activeTabId: "mail" };
      }
      const tabId = activeView;
      const exists = state.tabs.some((t) => t.id === tabId);
      const nextTabs: OpenTab[] = exists
        ? state.tabs
        : [
            ...state.tabs,
            {
              id: tabId,
              kind: activeView,
              title: activeView === "contacts" ? "Contacts" : "Settings",
            },
          ];
      return { activeView, tabs: nextTabs, activeTabId: tabId };
    }),

  openThreadTab: ({ accountId, threadId, title }) =>
    set((state) => {
      const id = `thread:${accountId}:${threadId}`;
      const exists = state.tabs.some((t) => t.id === id);
      const nextTabs: OpenTab[] = exists
        ? state.tabs
        : [
            ...state.tabs,
            {
              id,
              kind: "thread",
              title: title || "(No subject)",
              accountId,
              threadId,
            },
          ];
      return {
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
      if (tabId === "mail") {
        return { activeTabId: "mail", activeView: "mail" };
      }
      const tab = state.tabs.find((t) => t.id === tabId);
      if (!tab) return { activeTabId: "mail", activeView: "mail" };
      return {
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
      const idx = state.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;
      const nextTabs = state.tabs.filter((t) => t.id !== tabId);
      if (state.activeTabId !== tabId) {
        return { tabs: nextTabs };
      }
      const fallback = nextTabs[idx - 1] ?? nextTabs[0];
      if (!fallback) {
        return { tabs: nextTabs, activeTabId: "mail", activeView: "mail" };
      }
      return {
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

  cycleTab: () =>
    set((state) => {
      const allIds = ["mail", ...state.tabs.map((t) => t.id)];
      if (allIds.length <= 1) return state;
      const cur = allIds.indexOf(state.activeTabId);
      const nextId = allIds[(cur + 1) % allIds.length] ?? "mail";
      if (nextId === "mail") {
        return { activeTabId: "mail", activeView: "mail" };
      }
      const tab = state.tabs.find((t) => t.id === nextId);
      return {
        activeTabId: nextId,
        activeView:
          tab?.kind === "contacts"
            ? "contacts"
            : tab?.kind === "settings"
              ? "settings"
              : "mail",
      };
    }),

  selectUnifiedView: ({ folderRole = "inbox", starredOnly = false }) =>
    set({
      activeView: "mail",
      activeTabId: "mail",
      selectedAccountId: null,
      selectedFolderId: null,
      selectedFolderRole: starredOnly ? null : folderRole,
      starredOnly,
      selectedThread: null,
    }),

  selectAccountFolder: (accountId, folderId, folderRole) =>
    set({
      activeView: "mail",
      activeTabId: "mail",
      selectedAccountId: accountId,
      selectedFolderId: folderId,
      selectedFolderRole: folderRole,
      starredOnly: false,
      selectedThread: null,
    }),

  setSelectedThread: (selectedThread) => set({ selectedThread }),
  setSearchText: (searchText) => set({ searchText }),
  setFuzzySearch: (fuzzySearch) => set({ fuzzySearch }),
  toggleFuzzySearch: () => set((s) => ({ fuzzySearch: !s.fuzzySearch })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  openComposer: (partial) =>
    set((state) => {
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
        tabs: [...state.tabs, { id, kind: "compose", title, initial }],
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
    }, 3500);
  },

  clearToast: () => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toastMessage: null });
  },

  setPendingUndoSend: (pendingUndoSend) => set({ pendingUndoSend }),
}));
