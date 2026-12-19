import { create } from "zustand";
import type { SendMailRequest } from "@/types/courier";

export type ActiveView = "mail" | "contacts" | "settings";

export interface SelectedThread {
  accountId: string;
  threadId: string;
}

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

  setActiveView: (view: ActiveView) => void;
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

  setActiveView: (activeView) => set({ activeView }),

  selectUnifiedView: ({ folderRole = "inbox", starredOnly = false }) =>
    set({
      activeView: "mail",
      selectedAccountId: null,
      selectedFolderId: null,
      selectedFolderRole: starredOnly ? null : folderRole,
      starredOnly,
      selectedThread: null,
    }),

  selectAccountFolder: (accountId, folderId, folderRole) =>
    set({
      activeView: "mail",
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
    set({
      composerState: {
        ...initialComposerState,
        ...partial,
        open: true,
      },
    }),

  closeComposer: () => set({ composerState: initialComposerState }),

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
