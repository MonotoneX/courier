import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { TabBar } from "@/components/TabBar";
import { ThreadList } from "@/components/ThreadList";
import { ThreadView } from "@/components/ThreadView";
import { ContactsView } from "@/components/ContactsView";
import { SettingsView } from "@/components/SettingsView";
import { ComposerTab } from "@/components/ComposerModal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AccountWizard } from "@/components/AccountWizard";
import { CommandPalette } from "@/components/CommandPalette";
import {
  DEFAULT_SETTINGS,
  useSettings,
  useTauriSyncEvents,
} from "@/lib/queries";
import { useUiStore } from "@/store/uiStore";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable
  );
}

function UndoSendBanner() {
  const pendingUndoSend = useUiStore((s) => s.pendingUndoSend);
  const setPendingUndoSend = useUiStore((s) => s.setPendingUndoSend);
  const openComposer = useUiStore((s) => s.openComposer);
  const showToast = useUiStore((s) => s.showToast);

  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (!pendingUndoSend) return;

    const update = () => {
      const remaining = Math.max(
        0,
        Math.ceil((pendingUndoSend.expiresAt - Date.now()) / 1000),
      );
      setSecondsLeft(remaining);
    };

    update();
    const interval = window.setInterval(update, 200);
    return () => window.clearInterval(interval);
  }, [pendingUndoSend]);

  if (!pendingUndoSend) return null;

  const handleUndo = () => {
    window.clearTimeout(pendingUndoSend.timerId);
    const { req } = pendingUndoSend;
    setPendingUndoSend(null);
    openComposer({
      mode: req.draftId ? "draft" : "new",
      accountId: req.accountId,
      to: req.to,
      cc: req.cc ?? "",
      bcc: req.bcc ?? "",
      subject: req.subject,
      inReplyTo: req.inReplyTo ?? null,
      initialBodyHtml: req.bodyHtml,
      initialAttachments: req.attachments.map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        dataBase64: a.dataBase64,
        sizeBytes: Math.floor((a.dataBase64.length * 3) / 4),
      })),
      draftId: req.draftId ?? null,
    });
    showToast("Sending cancelled");
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full sm:w-auto sm:min-w-[20rem] max-w-md items-center justify-between gap-4 rounded-xl border border-border-strong bg-surface px-4 py-3 text-sm shadow-2xl"
    >
      <span className="text-fg">
        Sending message in{" "}
        <span className="font-mono font-semibold tabular-nums text-accent">
          {secondsLeft}s
        </span>
        ...
      </span>
      <button
        type="button"
        onClick={handleUndo}
        className="flex shrink-0 items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-semibold text-bg transition-opacity hover:opacity-90"
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        Undo
      </button>
    </div>
  );
}

function UndoActionBanners() {
  const pendingUndoActions = useUiStore((s) => s.pendingUndoActions);
  const cancelUndoAction = useUiStore((s) => s.cancelUndoAction);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (pendingUndoActions.length === 0) return;
    const interval = window.setInterval(() => setTick((t) => t + 1), 200);
    return () => window.clearInterval(interval);
  }, [pendingUndoActions.length]);

  if (pendingUndoActions.length === 0) return null;

  return (
    <>
      {pendingUndoActions.map((action) => {
        const remaining = Math.max(
          0,
          Math.ceil((action.expiresAt - Date.now()) / 1000),
        );
        return (
          <div
            key={action.id}
            role="status"
            aria-live="polite"
            className="flex w-full sm:w-auto sm:min-w-[20rem] max-w-md items-center justify-between gap-4 rounded-xl border border-border-strong bg-surface px-4 py-3 text-sm shadow-2xl"
          >
            <div className="flex items-center gap-2 text-fg">
              <span>{action.label}</span>
              <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent">
                {remaining}s
              </span>
            </div>
            <button
              type="button"
              onClick={() => cancelUndoAction(action.id)}
              className="flex shrink-0 items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-semibold text-bg transition-opacity hover:opacity-90"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Undo
            </button>
          </div>
        );
      })}
    </>
  );
}

export function App() {
  useTauriSyncEvents();

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const activeTabId = useUiStore((s) => s.activeTabId);
  const tabs = useUiStore((s) => s.tabs);
  const pinTab = useUiStore((s) => s.pinTab);
  const pendingCloseTabId = useUiStore((s) => s.pendingCloseTabId);
  const confirmCloseTab = useUiStore((s) => s.confirmCloseTab);
  const cancelCloseTab = useUiStore((s) => s.cancelCloseTab);
  const toastMessage = useUiStore((s) => s.toastMessage);
  const clearToast = useUiStore((s) => s.clearToast);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const isMailWorkspace =
    activeTabId === "mail" || activeTab?.kind === "mailbox";
  const pendingCloseTab = pendingCloseTabId
    ? (tabs.find((t) => t.id === pendingCloseTabId) ?? null)
    : null;

  // Apply theme, UI scale, font sizes to root document
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--ui-scale", String(settings.uiScale || 1));
    root.style.setProperty(
      "--ui-font-size",
      `${settings.uiFontSize || 16}px`,
    );
    root.style.setProperty(
      "--reading-font-size",
      `${settings.readingFontSize || 18}px`,
    );

    const applyTheme = (mode: "dark" | "light" | "system") => {
      if (mode === "dark") {
        root.classList.add("dark");
      } else if (mode === "light") {
        root.classList.remove("dark");
      } else {
        const prefersDark =
          window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
        root.classList.toggle("dark", prefersDark);
      }
    };

    applyTheme(settings.theme);

    if (settings.theme === "system" && window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const handler = (e: MediaQueryListEvent) => {
        root.classList.toggle("dark", e.matches);
      };
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
  }, [
    settings.theme,
    settings.uiScale,
    settings.uiFontSize,
    settings.readingFontSize,
  ]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const store = useUiStore.getState();

      if (e.key === "Escape" && store.mobileSidebarOpen) {
        e.preventDefault();
        store.setMobileSidebarOpen(false);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        store.setCommandPaletteOpen(!store.commandPaletteOpen);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        store.setActiveView("settings");
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w") {
        if (store.activeTabId !== "mail") {
          e.preventDefault();
          store.requestCloseTab(store.activeTabId);
        }
        return;
      }

      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        store.cycleTab(e.shiftKey ? -1 : 1);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        const allIds = ["mail", ...store.tabs.map((t) => t.id)];
        if (idx < allIds.length) {
          e.preventDefault();
          store.setActiveTab(allIds[idx]!);
          return;
        }
      }

      const currentTab = store.tabs.find((t) => t.id === store.activeTabId);
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "c" &&
        !isEditableTarget(e.target) &&
        currentTab?.kind !== "compose" &&
        !store.commandPaletteOpen &&
        !store.accountWizardOpen &&
        !store.pendingCloseTabId
      ) {
        e.preventDefault();
        store.openComposer({ mode: "new" });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-dvh w-dvw overflow-hidden bg-bg text-fg">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-fg focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-bg focus:shadow-lg"
      >
        Skip to main content
      </a>

      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TabBar />

        <div id="main-content" className="flex min-h-0 flex-1 overflow-hidden">
          {/* Keep the shared mail workspace mounted while hidden so switching back from
              another tab is instantaneous and preserves scroll + Shadow DOM state */}
          <div
            className={
              isMailWorkspace
                ? "flex min-h-0 min-w-0 flex-1 overflow-hidden"
                : "hidden"
            }
          >
            <ThreadList />
            <ThreadView />
          </div>

          {activeTab?.kind === "thread" && (
            <ThreadView
              overrideThread={{
                accountId: activeTab.accountId,
                threadId: activeTab.threadId,
              }}
            />
          )}

          {activeTab?.kind === "contacts" && (
            <div
              className="flex min-h-0 min-w-0 flex-1"
              onMouseDown={() => {
                if (activeTab.preview) pinTab(activeTab.id);
              }}
            >
              <ContactsView />
            </div>
          )}
          {activeTab?.kind === "settings" && (
            <div
              className="flex min-h-0 min-w-0 flex-1"
              onMouseDown={() => {
                if (activeTab.preview) pinTab(activeTab.id);
              }}
            >
              <SettingsView />
            </div>
          )}

          {/* Keep all open Compose tabs mounted so drafts & editor state are preserved across tab switches */}
          {tabs
            .filter((t): t is Extract<typeof t, { kind: "compose" }> => t.kind === "compose")
            .map((composeTab) => (
              <div
                key={composeTab.id}
                className={
                  activeTabId === composeTab.id
                    ? "flex min-h-0 min-w-0 flex-1"
                    : "hidden"
                }
              >
                <ComposerTab tabId={composeTab.id} initial={composeTab.initial} />
              </div>
            ))}
        </div>
      </div>

      {/* Modals */}
      <CommandPalette />
      <AccountWizard />
      <ConfirmDialog
        open={pendingCloseTab !== null}
        title="Discard unsaved email?"
        description={
          pendingCloseTab
            ? `You have unsaved changes in "${pendingCloseTab.title}". Closing this tab will discard your draft.`
            : "You have unsaved changes. Closing this tab will discard your draft."
        }
        confirmLabel="Discard & Close"
        cancelLabel="Keep Editing"
        tone="danger"
        onConfirm={confirmCloseTab}
        onCancel={cancelCloseTab}
      />

      {/* Bottom-right notification stack */}
      <div className="pointer-events-none fixed bottom-3 left-3 right-3 z-50 flex flex-col items-end gap-2.5 sm:bottom-5 sm:left-auto sm:right-5">
        <div className="pointer-events-auto flex w-full flex-col items-end gap-2.5 sm:w-auto">
          <UndoSendBanner />
          <UndoActionBanners />
          {toastMessage && (
            <div
              role={toastMessage.tone === "error" ? "alert" : "status"}
              aria-live={toastMessage.tone === "error" ? "assertive" : "polite"}
              className={`flex w-full sm:w-auto sm:min-w-[18rem] max-w-md items-center justify-between gap-4 rounded-xl border px-4 py-3 text-sm font-medium shadow-2xl ${
                toastMessage.tone === "error"
                  ? "border-danger/60 bg-surface text-danger"
                  : toastMessage.tone === "success"
                    ? "border-emerald-500/50 bg-surface text-fg"
                    : "border-border-strong bg-surface text-fg"
              }`}
            >
              <span>{toastMessage.text}</span>
              <button
                type="button"
                onClick={clearToast}
                aria-label="Dismiss notification"
                className="shrink-0 rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
