import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { TabBar } from "@/components/TabBar";
import { ThreadList } from "@/components/ThreadList";
import { ThreadView } from "@/components/ThreadView";
import { ContactsView } from "@/components/ContactsView";
import { SettingsView } from "@/components/SettingsView";
import { ComposerTab } from "@/components/ComposerModal";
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
      mode: "new",
      accountId: req.accountId,
      to: req.to,
      cc: req.cc ?? "",
      bcc: req.bcc ?? "",
      subject: req.subject,
      inReplyTo: req.inReplyTo ?? null,
      quotedHtml: req.bodyHtml,
    });
    showToast("Sending cancelled");
  };

  return (
    <div className="flex items-center gap-3 rounded-lg border border-border-strong bg-surface px-3.5 py-2.5 text-xs shadow-2xl">
      <span className="text-fg">
        Sending message in{" "}
        <span className="font-mono font-semibold text-accent">
          {secondsLeft}s
        </span>
        ...
      </span>
      <button
        type="button"
        onClick={handleUndo}
        className="flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-bg hover:opacity-90"
      >
        <RotateCcw className="h-3 w-3" />
        Undo
      </button>
    </div>
  );
}

export function App() {
  useTauriSyncEvents();

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const activeTabId = useUiStore((s) => s.activeTabId);
  const tabs = useUiStore((s) => s.tabs);
  const toastMessage = useUiStore((s) => s.toastMessage);
  const clearToast = useUiStore((s) => s.clearToast);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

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
          store.closeTab(store.activeTabId);
        }
        return;
      }

      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        store.cycleTab();
        return;
      }

      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "c" &&
        !isEditableTarget(e.target) &&
        !store.composerState.open &&
        !store.commandPaletteOpen &&
        !store.accountWizardOpen
      ) {
        e.preventDefault();
        store.openComposer({ mode: "new" });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-bg text-fg">
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TabBar />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeTabId === "mail" && (
            <>
              <ThreadList />
              <ThreadView />
            </>
          )}

          {activeTab?.kind === "thread" && (
            <ThreadView
              overrideThread={{
                accountId: activeTab.accountId,
                threadId: activeTab.threadId,
              }}
            />
          )}

          {activeTab?.kind === "contacts" && <ContactsView />}
          {activeTab?.kind === "settings" && <SettingsView />}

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

      {/* Bottom-right notification stack */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2">
        <UndoSendBanner />
        {toastMessage && (
          <div
            className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2 text-xs shadow-2xl ${
              toastMessage.tone === "error"
                ? "border-danger/50 bg-surface text-danger"
                : toastMessage.tone === "success"
                  ? "border-emerald-500/40 bg-surface text-fg"
                  : "border-border-strong bg-surface text-fg"
            }`}
          >
            <span>{toastMessage.text}</span>
            <button
              type="button"
              onClick={clearToast}
              className="rounded p-0.5 text-fg-muted hover:text-fg"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
