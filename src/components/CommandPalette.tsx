import * as Dialog from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import {
  Archive,
  FileText,
  Inbox,
  Monitor,
  Moon,
  PenSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  SendHorizontal,
  Settings,
  ShieldAlert,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Users,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from "lucide-react";
import {
  DEFAULT_SETTINGS,
  useSettings,
  useTriggerSync,
  useUpdateSettings,
} from "@/lib/queries";
import { useUiStore } from "@/store/uiStore";
import { useIsDarkTheme } from "@/lib/theme";

export function CommandPalette() {
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const openComposer = useUiStore((s) => s.openComposer);
  const selectUnifiedView = useUiStore((s) => s.selectUnifiedView);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const setAccountWizardOpen = useUiStore((s) => s.setAccountWizardOpen);
  const toggleFuzzySearch = useUiStore((s) => s.toggleFuzzySearch);
  const fuzzySearch = useUiStore((s) => s.fuzzySearch);
  const showToast = useUiStore((s) => s.showToast);

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const updateSettings = useUpdateSettings();
  const isDarkTheme = useIsDarkTheme(settings.theme);
  const triggerSync = useTriggerSync();

  const runAndClose = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const clampScale = (val: number) =>
    Math.min(1.35, Math.max(0.85, Number(val.toFixed(2))));

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[10%] z-50 w-[min(34rem,94vw)] -translate-x-1/2 overflow-hidden rounded-xl border border-border-strong bg-surface focus:outline-none sm:top-[18%]"
        >
          <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
          <Command className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
              <Search className="h-4 w-4 text-fg-muted" aria-hidden="true" />
              <Command.Input
                autoFocus
                aria-label="Search commands"
                placeholder="Type a command or search..."
                className="w-full bg-transparent text-xs text-fg placeholder:text-fg-muted focus:outline-none"
              />
              <kbd className="rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-xs text-fg-muted">
                ESC
              </kbd>
            </div>

            <Command.List className="max-h-[65dvh] overflow-y-auto p-1.5 sm:max-h-80">
              <Command.Empty className="py-8 text-center text-xs text-fg-muted">
                No matching commands.
              </Command.Empty>

              <Command.Group heading="Actions">
                <Command.Item
                  onSelect={() =>
                    runAndClose(() => openComposer({ mode: "new" }))
                  }
                  className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <span className="flex items-center gap-2">
                    <PenSquare className="h-3.5 w-3.5 text-fg-muted" />
                    Compose New Message
                  </span>
                  <kbd className="font-mono text-xs text-fg-muted">C</kbd>
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      triggerSync.mutate(null, {
                        onSuccess: () => showToast("Sync started"),
                        onError: (err) =>
                          showToast(
                            err instanceof Error ? err.message : "Sync failed",
                            "error",
                          ),
                      }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-fg-muted" />
                  Sync All Accounts Now
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      toggleFuzzySearch();
                      showToast(
                        fuzzySearch
                          ? "Fuzzy search disabled"
                          : "Fuzzy search enabled",
                      );
                    })
                  }
                  className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <span className="flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-fg-muted" />
                    Toggle Fuzzy Search
                  </span>
                  <span className="font-mono text-xs text-fg-muted">
                    {fuzzySearch ? "On" : "Off"}
                  </span>
                </Command.Item>

                <Command.Item
                  onSelect={() => runAndClose(() => setAccountWizardOpen(true))}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Plus className="h-3.5 w-3.5 text-fg-muted" />
                  Add Email Account
                </Command.Item>
              </Command.Group>

              <Command.Group heading="Navigation">
                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "inbox" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Inbox className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Unified Inbox
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ starredOnly: true }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Star className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Starred
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "sent", label: "Sent" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Send className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Sent
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "drafts", label: "Drafts" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <FileText className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Drafts
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "outbox", label: "Outbox" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <SendHorizontal className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Outbox
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "archive", label: "Archive" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Archive className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Archive
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "spam", label: "Spam" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <ShieldAlert className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Spam
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() =>
                      selectUnifiedView({ folderRole: "trash", label: "Trash" }),
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Trash2 className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Trash
                </Command.Item>

                <Command.Item
                  onSelect={() => runAndClose(() => setActiveView("contacts"))}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Users className="h-3.5 w-3.5 text-fg-muted" />
                  Go to Contacts
                </Command.Item>

                <Command.Item
                  onSelect={() => runAndClose(() => setActiveView("settings"))}
                  className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <span className="flex items-center gap-2">
                    <Settings className="h-3.5 w-3.5 text-fg-muted" />
                    Go to Settings
                  </span>
                  <kbd className="font-mono text-xs text-fg-muted">
                    Ctrl+,
                  </kbd>
                </Command.Item>
              </Command.Group>

              <Command.Group heading="Appearance">
                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      const nextTheme = isDarkTheme ? "light" : "dark";
                      updateSettings.mutate({ ...settings, theme: nextTheme });
                      showToast(`Switched to ${nextTheme} mode`);
                    })
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  {isDarkTheme ? (
                    <Sun className="h-3.5 w-3.5 text-fg-muted" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-fg-muted" />
                  )}
                  Toggle Theme ({isDarkTheme ? "Light" : "Dark"})
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      updateSettings.mutate({ ...settings, theme: "system" });
                      showToast("Switched to System theme");
                    })
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <Monitor className="h-3.5 w-3.5 text-fg-muted" />
                  Use System Theme
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      const next = clampScale(settings.uiScale + 0.05);
                      updateSettings.mutate({ ...settings, uiScale: next });
                      showToast(`UI Scale: ${Math.round(next * 100)}%`);
                    })
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <ZoomIn className="h-3.5 w-3.5 text-fg-muted" />
                  Increase UI Scale
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      const next = clampScale(settings.uiScale - 0.05);
                      updateSettings.mutate({ ...settings, uiScale: next });
                      showToast(`UI Scale: ${Math.round(next * 100)}%`);
                    })
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <ZoomOut className="h-3.5 w-3.5 text-fg-muted" />
                  Decrease UI Scale
                </Command.Item>

                <Command.Item
                  onSelect={() =>
                    runAndClose(() => {
                      updateSettings.mutate({ ...settings, uiScale: 1 });
                      showToast("UI Scale reset to 100%");
                    })
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-xs text-fg aria-selected:bg-surface-2"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-fg-muted" />
                  Reset UI Scale (100%)
                </Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
