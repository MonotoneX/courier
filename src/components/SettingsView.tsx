import { useEffect, useMemo, useRef, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import * as Slider from "@radix-ui/react-slider";
import * as Switch from "@radix-ui/react-switch";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FolderKanban,
  GripVertical,
  KeyRound,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  Pipette,
  Plus,
  RefreshCw,
  Shield,
  Sun,
  Trash2,
  Upload,
  UserCog,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useDeleteAccount,
  useDeleteMailRule,
  useImportSettings,
  useMailRules,
  useProviderCredentialsStatus,
  useRemoveTrustedSender,
  useReorderAccounts,
  useSaveMailRule,
  useSaveProviderCredentials,
  useSettings,
  useTriggerSync,
  useTrustedSenders,
  useUpdateAccount,
  useUpdateSettings,
} from "@/lib/queries";
import { SignatureEditor } from "@/components/SignatureEditor";
import { formatRelativeTime } from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type {
  Account,
  AppSettings,
  ProviderKind,
  SettingsExportBundle,
} from "@/types/courier";

const ACCOUNT_COLORS = [
  "#0070f3", // Blue
  "#2563eb", // Royal
  "#0ea5e9", // Sky
  "#06b6d4", // Cyan
  "#14b8a6", // Teal
  "#10b981", // Emerald
  "#22c55e", // Green
  "#84cc16", // Lime
  "#eab308", // Yellow
  "#f59e0b", // Amber
  "#f97316", // Orange
  "#ef4444", // Red
  "#f43f5e", // Rose
  "#ec4899", // Pink
  "#a855f7", // Purple
  "#8b5cf6", // Violet
  "#6366f1", // Indigo
  "#a1a1aa", // Neutral
];

const SCALE_PRESETS = [
  { label: "85%", value: 0.85 },
  { label: "100%", value: 1 },
  { label: "115%", value: 1.15 },
  { label: "125%", value: 1.25 },
];

const SHORTCUTS = [
  { keys: "C", desc: "Compose new message" },
  { keys: "r / a / f", desc: "Reply / Reply All / Forward open thread" },
  { keys: "Ctrl + K", desc: "Open Command Palette" },
  { keys: "Ctrl + ,", desc: "Open Settings" },
  { keys: "Ctrl + W", desc: "Close active tab" },
  { keys: "Ctrl + Tab / Shift+Tab", desc: "Cycle tabs forward / backward" },
  { keys: "Ctrl + 1–9", desc: "Jump directly to tab 1–9" },
  { keys: "/", desc: "Focus mail search" },
  { keys: "j / k", desc: "Next / previous thread" },
  { keys: "e", desc: "Archive selected thread" },
  { keys: "# / Del", desc: "Move selected thread to Trash" },
  { keys: "s", desc: "Star / unstar selected thread" },
  { keys: "u", desc: "Toggle read / unread" },
  { keys: "Esc", desc: "Close thread / clear selection" },
  { keys: "Ctrl + Enter", desc: "Send message in composer" },
];

const REDIRECT_URI = "http://127.0.0.1:8765/callback";

const OAUTH_PROVIDERS: Array<{
  provider: "zoho" | "google" | "microsoft365";
  label: string;
  consoleUrl: string;
  hint: string;
}> = [
  {
    provider: "zoho",
    label: "Zoho",
    consoleUrl: "api-console.zoho.com",
    hint: "Server-based Applications",
  },
  {
    provider: "google",
    label: "Google",
    consoleUrl: "console.cloud.google.com",
    hint: "Enable Gmail API + People API",
  },
  {
    provider: "microsoft365",
    label: "Microsoft 365",
    consoleUrl: "portal.azure.com",
    hint: "Entra ID → App registrations",
  },
];

function formatProviderLabel(account: Account): string {
  switch (account.provider) {
    case "zoho":
      return "Zoho";
    case "google":
      return "Google";
    case "microsoft365":
      return "Microsoft 365";
    case "exchange_ews":
      return "Exchange EWS";
    case "imap": {
      if (account.providerConfig) {
        try {
          const cfg = JSON.parse(account.providerConfig) as {
            preset?: string | null;
          };
          if (cfg.preset === "yahoo") return "Yahoo Mail (IMAP)";
          if (cfg.preset === "proton_bridge") return "Proton Mail Bridge";
        } catch {
          // ignore malformed config JSON
        }
      }
      return "IMAP / SMTP";
    }
  }
}

function SettingSwitch({
  checked,
  onCheckedChange,
  ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (val: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <Switch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      aria-label={ariaLabel}
      className="relative h-5 w-9 shrink-0 cursor-pointer rounded-full border border-border-strong bg-surface-2 transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent"
    >
      <Switch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-fg transition-transform data-[state=checked]:translate-x-[1.15rem] data-[state=checked]:bg-white" />
    </Switch.Root>
  );
}

function AccountDetailEditor({
  account,
  existingGroups,
}: {
  account: Account;
  existingGroups: string[];
}) {
  const updateAccount = useUpdateAccount();
  const deleteAccount = useDeleteAccount();
  const triggerSync = useTriggerSync();
  const showToast = useUiStore((s) => s.showToast);

  const [displayName, setDisplayName] = useState(account.displayName);
  const [color, setColor] = useState(account.color || "#0070f3");
  const [customHex, setCustomHex] = useState(account.color || "#0070f3");
  const [groupName, setGroupName] = useState(account.groupName || "");
  const [syncWindowDays, setSyncWindowDays] = useState(account.syncWindowDays);
  const [signature, setSignature] = useState(account.signature);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    account.notificationsEnabled,
  );

  // Sync local form state when switching selected account or after save
  useEffect(() => {
    setDisplayName(account.displayName);
    setColor(account.color || "#0070f3");
    setCustomHex(account.color || "#0070f3");
    setGroupName(account.groupName || "");
    setSyncWindowDays(account.syncWindowDays);
    setSignature(account.signature);
    setNotificationsEnabled(account.notificationsEnabled);
  }, [account]);

  const normalizedGroup = groupName.trim();
  const dirty =
    displayName !== account.displayName ||
    color !== (account.color || "#0070f3") ||
    normalizedGroup !== (account.groupName || "") ||
    syncWindowDays !== account.syncWindowDays ||
    signature !== account.signature ||
    notificationsEnabled !== account.notificationsEnabled;

  const applyColor = (next: string) => {
    setColor(next);
    setCustomHex(next);
  };

  const handleHexInput = (val: string) => {
    setCustomHex(val);
    if (/^#[0-9a-fA-F]{6}$/.test(val.trim())) {
      setColor(val.trim().toLowerCase());
    }
  };

  const handleSave = () => {
    updateAccount.mutate(
      {
        accountId: account.id,
        displayName,
        color,
        groupName: normalizedGroup,
        syncWindowDays,
        signature,
        notificationsEnabled,
      },
      {
        onSuccess: () => showToast("Account updated", "success"),
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to update account",
            "error",
          ),
      },
    );
  };

  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
      <ConfirmDialog
        open={confirmRemoveOpen}
        title={`Remove ${account.email}?`}
        description="Local cached messages and settings for this account will be deleted from Courier. Your mail on the server will not be affected."
        confirmLabel="Remove Account"
        tone="danger"
        onCancel={() => setConfirmRemoveOpen(false)}
        onConfirm={() => {
          setConfirmRemoveOpen(false);
          deleteAccount.mutate(account.id, {
            onSuccess: () => showToast("Account removed"),
            onError: (err) =>
              showToast(
                err instanceof Error ? err.message : "Failed to remove account",
                "error",
              ),
          });
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-border-strong"
            style={{ backgroundColor: color }}
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-fg">
              {account.displayName || account.email}
            </div>
            <div className="truncate font-mono text-xs text-fg-muted">
              {account.email} · {formatProviderLabel(account)}
              {account.dc ? ` (${account.dc})` : ""} · Synced{" "}
              {formatRelativeTime(account.lastSyncedAt)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              triggerSync.mutate(account.id, {
                onSuccess: () => showToast(`Syncing ${account.email}`),
                onError: (err) =>
                  showToast(
                    err instanceof Error ? err.message : "Sync failed",
                    "error",
                  ),
              })
            }
            disabled={triggerSync.isPending}
            className="flex items-center gap-1 rounded-md border border-border bg-bg px-2.5 py-1 text-xs text-fg-muted hover:border-border-strong hover:text-fg"
          >
            <RefreshCw className="h-3 w-3" />
            Sync Now
          </button>
          <button
            type="button"
            onClick={() => setConfirmRemoveOpen(true)}
            className="rounded-md border border-border bg-bg p-1.5 text-fg-muted hover:border-danger/50 hover:text-danger"
            title="Remove Account"
            aria-label={`Remove account ${account.email}`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs text-fg-muted">Display Name</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
          />
        </label>

        <label className="space-y-1">
          <span className="text-xs text-fg-muted">Sync Window</span>
          <select
            value={syncWindowDays}
            onChange={(e) => setSyncWindowDays(Number(e.target.value))}
            className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
          >
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 365 days</option>
            <option value={0}>All mail</option>
          </select>
        </label>
      </div>

      {/* Account Group */}
      <div className="space-y-1.5">
        <label className="block space-y-1">
          <span className="flex items-center gap-1.5 text-xs text-fg-muted">
            <FolderKanban className="h-3 w-3" />
            Account Group
          </span>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="e.g. Work, Personal, Clients (leave blank for Ungrouped)"
              className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
            />
            {groupName && (
              <button
                type="button"
                onClick={() => setGroupName("")}
                title="Clear group"
                aria-label="Clear account group"
                className="rounded-md border border-border bg-bg px-2 py-1.5 text-xs text-fg-muted hover:text-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </label>
        {existingGroups.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-xs text-fg-muted mr-1">Existing:</span>
            {existingGroups.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGroupName(g)}
                className={`rounded-full border px-2 py-0.5 text-xs transition-colors ${
                  normalizedGroup.toLowerCase() === g.toLowerCase()
                    ? "border-fg bg-fg text-bg font-medium"
                    : "border-border bg-bg text-fg-muted hover:border-border-strong hover:text-fg"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Expanded Color Picker + Custom Color */}
      <div className="space-y-2">
        <span className="block text-xs text-fg-muted">
          Account Color
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {ACCOUNT_COLORS.map((swatch) => {
            const isSelected = color.toLowerCase() === swatch.toLowerCase();
            return (
              <button
                key={swatch}
                type="button"
                onClick={() => applyColor(swatch)}
                title={swatch}
                aria-label={`Select color ${swatch}`}
                aria-pressed={isSelected}
                className={`flex h-6 w-6 items-center justify-center rounded-full transition-transform ${
                  isSelected
                    ? "scale-110 ring-2 ring-fg ring-offset-2 ring-offset-surface"
                    : "hover:scale-105"
                }`}
                style={{ backgroundColor: swatch }}
              >
                {isSelected && (
                  <Check className="h-3 w-3 text-white drop-shadow" aria-hidden="true" />
                )}
              </button>
            );
          })}

          {/* Custom color picker + hex input */}
          <div className="ml-1 flex items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-1">
            <label
              className="relative flex h-4 w-4 cursor-pointer items-center justify-center overflow-hidden rounded-full ring-1 ring-border-strong"
              style={{ backgroundColor: color }}
              title="Pick custom color"
            >
              <Pipette className="h-2.5 w-2.5 text-white drop-shadow" aria-hidden="true" />
              <input
                type="color"
                aria-label="Pick custom account color"
                value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#0070f3"}
                onChange={(e) => applyColor(e.target.value)}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </label>
            <input
              type="text"
              value={customHex}
              onChange={(e) => handleHexInput(e.target.value)}
              maxLength={7}
              placeholder="#0070f3"
              aria-label="Custom hex color"
              className="w-16 bg-transparent font-mono text-xs text-fg focus:outline-none"
            />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg px-3 py-2">
        <div>
          <div className="text-xs font-medium text-fg">Notifications</div>
          <div className="text-xs leading-relaxed text-fg-muted">
            Show desktop alerts for new mail on this account
          </div>
        </div>
        <SettingSwitch
          checked={notificationsEnabled}
          onCheckedChange={setNotificationsEnabled}
          ariaLabel={`Notifications for ${account.email}`}
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-fg-muted">Email Signature</span>
          <span className="text-xs text-fg-muted/80">
            Supports bold, italic, links &amp; images
          </span>
        </div>
        <SignatureEditor value={signature} onChange={setSignature} />
      </div>

      {dirty && (
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              setDisplayName(account.displayName);
              setColor(account.color || "#0070f3");
              setCustomHex(account.color || "#0070f3");
              setGroupName(account.groupName || "");
              setSyncWindowDays(account.syncWindowDays);
              setSignature(account.signature);
              setNotificationsEnabled(account.notificationsEnabled);
            }}
            className="rounded-md border border-border px-3 py-1.5 text-xs text-fg-muted hover:text-fg"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={updateAccount.isPending}
            className="rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {updateAccount.isPending ? "Saving..." : "Save Changes"}
          </button>
        </div>
      )}
    </div>
  );
}

export function SettingsView() {
  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const updateSettings = useUpdateSettings();
  const importSettings = useImportSettings();
  const { data: accounts = [] } = useAccounts();
  const reorderAccounts = useReorderAccounts();
  const { data: trustedSenders = [] } = useTrustedSenders();
  const removeTrustedSender = useRemoveTrustedSender();
  const { data: mailRules = [] } = useMailRules();
  const saveMailRule = useSaveMailRule();
  const deleteMailRule = useDeleteMailRule();
  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleFrom, setNewRuleFrom] = useState("");
  const [newRuleSubject, setNewRuleSubject] = useState("");
  const [newRuleAction, setNewRuleAction] = useState<
    "archive" | "mark_read" | "star" | "trash"
  >("archive");
  const { data: providerCreds = [] } = useProviderCredentialsStatus();
  const saveProviderCreds = useSaveProviderCredentials();

  const setAccountWizardOpen = useUiStore((s) => s.setAccountWizardOpen);
  const showToast = useUiStore((s) => s.showToast);

  const [activeSettingsTab, setActiveSettingsTab] = useState("appearance");
  const [selectedEditAccountId, setSelectedEditAccountId] = useState<
    string | null
  >(null);
  const [draggedAccountId, setDraggedAccountId] = useState<string | null>(null);
  const [dragOverAccountId, setDragOverAccountId] = useState<string | null>(
    null,
  );
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [editingProvider, setEditingProvider] = useState<ProviderKind | null>(
    null,
  );
  const [credClientId, setCredClientId] = useState("");
  const [credClientSecret, setCredClientSecret] = useState("");
  const [copiedUri, setCopiedUri] = useState(false);
  const [exportingSettings, setExportingSettings] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement>(null);

  const [draftUiScale, setDraftUiScale] = useState<number | null>(null);
  const [draftUiFontSize, setDraftUiFontSize] = useState<number | null>(null);
  const [draftReadingFontSize, setDraftReadingFontSize] = useState<
    number | null
  >(null);

  useEffect(() => {
    setDraftUiScale(null);
  }, [settings.uiScale]);

  useEffect(() => {
    setDraftUiFontSize(null);
  }, [settings.uiFontSize]);

  useEffect(() => {
    setDraftReadingFontSize(null);
  }, [settings.readingFontSize]);

  const displayedUiScale = draftUiScale ?? settings.uiScale;
  const displayedUiFontSize = draftUiFontSize ?? settings.uiFontSize;
  const displayedReadingFontSize =
    draftReadingFontSize ?? settings.readingFontSize;

  const handleExportSettings = async () => {
    setExportingSettings(true);
    try {
      const bundle = await api.exportSettings();
      const json = JSON.stringify(bundle, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const link = document.createElement("a");
      link.href = url;
      link.download = `courier-settings-${dateStr}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Settings exported (secrets excluded)", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to export settings",
        "error",
      );
    } finally {
      setExportingSettings(false);
    }
  };

  const handleImportSettingsFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<SettingsExportBundle>;
      if (!parsed || typeof parsed !== "object" || !parsed.settings) {
        throw new Error("Invalid Courier settings file");
      }
      const bundle: SettingsExportBundle = {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        exportedAt: typeof parsed.exportedAt === "number" ? parsed.exportedAt : 0,
        settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
        trustedSenders: Array.isArray(parsed.trustedSenders)
          ? parsed.trustedSenders
          : [],
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      };
      const result = await importSettings.mutateAsync(bundle);
      const parts: string[] = [];
      if (result.accountsUpdated > 0) {
        parts.push(
          `${result.accountsUpdated} account${result.accountsUpdated === 1 ? "" : "s"} updated`,
        );
      }
      if (result.trustedSendersImported > 0) {
        parts.push(
          `${result.trustedSendersImported} trusted sender${result.trustedSendersImported === 1 ? "" : "s"}`,
        );
      }
      if (result.accountsSkipped > 0) {
        parts.push(
          `${result.accountsSkipped} unconnected account${result.accountsSkipped === 1 ? "" : "s"} skipped`,
        );
      }
      showToast(
        parts.length > 0
          ? `Settings imported (${parts.join(", ")})`
          : "Settings imported",
        "success",
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to import settings file",
        "error",
      );
    } finally {
      if (importFileInputRef.current) {
        importFileInputRef.current.value = "";
      }
    }
  };

  const selectedEditAccount = useMemo(() => {
    if (accounts.length === 0) return null;
    return (
      accounts.find((a) => a.id === selectedEditAccountId) ?? accounts[0] ?? null
    );
  }, [accounts, selectedEditAccountId]);

  const existingGroups = useMemo(() => {
    const set = new Set<string>();
    for (const acc of accounts) {
      const g = acc.groupName?.trim();
      if (g) set.add(g);
    }
    return Array.from(set);
  }, [accounts]);

  const moveAccount = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= accounts.length) return;
    const ids = accounts.map((a) => a.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(target, 0, moved);
    reorderAccounts.mutate(ids);
  };

  // Pointer-based drag-and-drop reordering (reliable on WebKitGTK / Wayland)
  useEffect(() => {
    if (!draggedAccountId) return;

    const handlePointerMove = (e: PointerEvent) => {
      let hoveredId: string | null = null;
      for (const acc of accounts) {
        const el = rowRefs.current[acc.id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          hoveredId = acc.id;
          break;
        }
      }
      setDragOverAccountId(hoveredId);
    };

    const handlePointerUp = () => {
      if (draggedAccountId && dragOverAccountId && draggedAccountId !== dragOverAccountId) {
        const ids = accounts.map((a) => a.id);
        const fromIdx = ids.indexOf(draggedAccountId);
        const toIdx = ids.indexOf(dragOverAccountId);
        if (fromIdx !== -1 && toIdx !== -1) {
          const [moved] = ids.splice(fromIdx, 1);
          if (moved) {
            ids.splice(toIdx, 0, moved);
            reorderAccounts.mutate(ids);
          }
        }
      }
      setDraggedAccountId(null);
      setDragOverAccountId(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [draggedAccountId, dragOverAccountId, accounts, reorderAccounts]);

  const copyRedirectUri = () => {
    void navigator.clipboard?.writeText(REDIRECT_URI);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 1800);
  };

  const patchSettings = (patch: Partial<AppSettings>) => {
    updateSettings.mutate(
      { ...settings, ...patch },
      {
        onError: () => {
          if (patch.uiScale !== undefined) setDraftUiScale(null);
          if (patch.uiFontSize !== undefined) setDraftUiFontSize(null);
          if (patch.readingFontSize !== undefined)
            setDraftReadingFontSize(null);
        },
      },
    );
  };

  const handleSaveCreds = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProvider || !credClientId.trim() || !credClientSecret.trim()) {
      showToast("Client ID and Client Secret are required", "error");
      return;
    }
    saveProviderCreds.mutate(
      {
        provider: editingProvider,
        clientId: credClientId.trim(),
        clientSecret: credClientSecret.trim(),
      },
      {
        onSuccess: () => {
          const meta = OAUTH_PROVIDERS.find(
            (p) => p.provider === editingProvider,
          );
          showToast(
            `Saved ${meta?.label ?? editingProvider} credentials`,
            "success",
          );
          setEditingProvider(null);
          setCredClientId("");
          setCredClientSecret("");
        },
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to save credentials",
            "error",
          ),
      },
    );
  };

  return (
    <main className="flex h-full flex-1 flex-col overflow-hidden bg-bg">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4 sm:px-6">
        <h1 className="text-sm font-semibold tracking-tight text-fg">
          Settings
        </h1>
      </div>

      <Tabs.Root
        value={activeSettingsTab}
        onValueChange={setActiveSettingsTab}
        className="flex flex-1 min-h-0 flex-col"
      >
        <Tabs.List className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface/50 px-4 pt-2 sm:px-6">
          {[
            { value: "appearance", label: "Appearance", icon: Palette },
            { value: "accounts", label: "Accounts", icon: UserCog },
            { value: "privacy", label: "Privacy & Tray", icon: Shield },
            { value: "shortcuts", label: "Shortcuts", icon: Keyboard },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <Tabs.Trigger
                key={tab.value}
                value={tab.value}
                className="flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 pb-2.5 pt-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg data-[state=active]:border-fg data-[state=active]:text-fg"
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {tab.label}
              </Tabs.Trigger>
            );
          })}
        </Tabs.List>

        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
          <div
            className={`mx-auto ${
              activeSettingsTab === "accounts" ? "max-w-4xl" : "max-w-2xl"
            }`}
          >
            {/* Appearance Tab */}
            <Tabs.Content value="appearance" className="space-y-6 focus:outline-none">
              {/* Theme */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-fg">Theme</div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "dark", label: "Dark", icon: Moon },
                      { id: "light", label: "Light", icon: Sun },
                      { id: "system", label: "System", icon: Monitor },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = settings.theme === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => patchSettings({ theme: item.id })}
                        className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors ${
                          active
                            ? "border-fg bg-surface-2 text-fg"
                            : "border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Smart dark mode for light-optimized HTML emails */}
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4">
                <div>
                  <div className="text-xs font-semibold text-fg">
                    Adapt light-mode emails in dark mode
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">
                    Automatically re-theme light HTML emails for dark mode while
                    preserving brand banners, contrast, and images. Can be
                    toggled per message.
                  </div>
                </div>
                <SettingSwitch
                  checked={settings.emailDarkMode ?? true}
                  onCheckedChange={(v) => patchSettings({ emailDarkMode: v })}
                  ariaLabel="Adapt light-mode emails in dark mode"
                />
              </div>

              {/* Interface Scale */}
              <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Interface Scale
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Scales the entire UI proportionally (85% – 135%)
                    </div>
                  </div>
                  <span className="font-mono text-xs font-medium tabular-nums text-fg">
                    {Math.round(displayedUiScale * 100)}%
                  </span>
                </div>

                <Slider.Root
                  value={[displayedUiScale]}
                  min={0.85}
                  max={1.35}
                  step={0.05}
                  onValueChange={([v]) => {
                    const next = Number(v.toFixed(2));
                    setDraftUiScale(
                      Math.abs(next - settings.uiScale) < 0.001 ? null : next,
                    );
                  }}
                  onValueCommit={([v]) => {
                    const next = Number(v.toFixed(2));
                    patchSettings({ uiScale: next });
                  }}
                  className="relative flex h-5 w-full touch-none items-center select-none"
                >
                  <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                    <Slider.Range className="absolute h-full rounded-full bg-accent" />
                  </Slider.Track>
                  <Slider.Thumb
                    aria-label="Interface scale"
                    className="block h-4 w-4 rounded-full border border-border-strong bg-fg shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                  />
                </Slider.Root>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {SCALE_PRESETS.map((p) => {
                    const isSelected =
                      Math.abs(displayedUiScale - p.value) < 0.01;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setDraftUiScale(null);
                          patchSettings({ uiScale: p.value });
                        }}
                        className={`rounded border px-2 py-0.5 font-mono text-xs tabular-nums transition-colors ${
                          isSelected
                            ? "border-fg bg-fg text-bg"
                            : "border-border bg-bg text-fg-muted hover:text-fg"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Interface Font Size & Reading Font Size */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">
                      Interface Font Size
                    </span>
                    <span className="font-mono text-xs tabular-nums text-fg">
                      {displayedUiFontSize}px
                    </span>
                  </div>
                  <Slider.Root
                    value={[displayedUiFontSize]}
                    min={13}
                    max={22}
                    step={1}
                    onValueChange={([v]) => {
                      setDraftUiFontSize(v === settings.uiFontSize ? null : v);
                    }}
                    onValueCommit={([v]) => patchSettings({ uiFontSize: v })}
                    className="relative flex h-5 w-full touch-none items-center select-none"
                  >
                    <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                      <Slider.Range className="absolute h-full rounded-full bg-accent" />
                    </Slider.Track>
                    <Slider.Thumb
                      aria-label="Interface font size"
                      className="block h-4 w-4 rounded-full border border-border-strong bg-fg shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                    />
                  </Slider.Root>
                </div>

                <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">
                      Reading Pane Font Size
                    </span>
                    <span className="font-mono text-xs tabular-nums text-fg">
                      {displayedReadingFontSize}px
                    </span>
                  </div>
                  <Slider.Root
                    value={[displayedReadingFontSize]}
                    min={12}
                    max={24}
                    step={1}
                    onValueChange={([v]) => {
                      setDraftReadingFontSize(
                        v === settings.readingFontSize ? null : v,
                      );
                    }}
                    onValueCommit={([v]) =>
                      patchSettings({ readingFontSize: v })
                    }
                    className="relative flex h-5 w-full touch-none items-center select-none"
                  >
                    <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                      <Slider.Range className="absolute h-full rounded-full bg-accent" />
                    </Slider.Track>
                    <Slider.Thumb
                      aria-label="Reading pane font size"
                      className="block h-4 w-4 rounded-full border border-border-strong bg-fg shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                    />
                  </Slider.Root>
                </div>
              </div>

              {/* Density & Threading */}
              <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      List Density
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Controls row spacing in the thread list
                    </div>
                  </div>
                  <div className="flex rounded-md border border-border bg-bg p-0.5">
                    {(["compact", "default", "comfortable"] as const).map(
                      (d) => (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={settings.density === d}
                          onClick={() => patchSettings({ density: d })}
                          className={`rounded px-2.5 py-1 text-xs capitalize transition-colors ${
                            settings.density === d
                              ? "bg-surface-2 font-medium text-fg"
                              : "text-fg-muted hover:text-fg"
                          }`}
                        >
                          {d}
                        </button>
                      ),
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Conversation Threading
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Group related replies into a single conversation thread
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.threadedView}
                    onCheckedChange={(v) => patchSettings({ threadedView: v })}
                    ariaLabel="Conversation threading"
                  />
                </div>
              </div>

              {/* Live Preview */}
              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wider text-fg-muted">
                  Live Preview
                </div>
                <div className="overflow-hidden rounded-lg border border-border bg-bg">
                  <div className="border-b border-border bg-surface px-3.5 py-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                        <span className="text-xs font-semibold text-fg">
                          Alex Morgan
                        </span>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-fg-muted">
                        10:42 AM
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs font-medium text-fg">
                      Welcome to Courier
                    </div>
                    {settings.density !== "compact" && (
                      <div className="mt-0.5 truncate text-xs text-fg-muted">
                        Fast, local-first desktop mail with crisp typography...
                      </div>
                    )}
                  </div>
                  <div
                    className="p-4 text-fg leading-relaxed"
                    style={{ fontSize: `${settings.readingFontSize}px` }}
                  >
                    This is how email body content will render in the reading
                    pane at{" "}
                    <span className="font-mono tabular-nums text-accent">
                      {settings.readingFontSize}px
                    </span>{" "}
                    with UI scale{" "}
                    <span className="font-mono tabular-nums text-accent">
                      {Math.round(settings.uiScale * 100)}%
                    </span>
                    .
                  </div>
                </div>
              </div>
            </Tabs.Content>

            {/* Accounts Tab */}
            <Tabs.Content value="accounts" className="space-y-6 focus:outline-none">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xs font-semibold text-fg">
                    Connected Accounts
                  </h2>
                  <p className="text-xs leading-relaxed text-fg-muted">
                    Manage display names, sync windows, colors, and signatures.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAccountWizardOpen(true)}
                  className="flex shrink-0 items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Account
                </button>
              </div>

              {accounts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border-strong p-8 text-center">
                  <p className="text-xs font-medium text-fg">
                    No accounts connected yet
                  </p>
                  <p className="mt-1 text-xs text-fg-muted">
                    Add an email account (Zoho, Google, Microsoft 365, Yahoo,
                    Proton Bridge, IMAP, or Exchange EWS) to start syncing.
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-[18.5rem_1fr] items-start">
                  {/* Left: Compact reorderable account list */}
                  <div className="rounded-lg border border-border bg-surface overflow-hidden select-none">
                    <div className="flex items-center justify-between border-b border-border px-3 py-2">
                      <span className="text-xs font-medium uppercase tracking-wider text-fg-muted">
                        Order ({accounts.length})
                      </span>
                      <span className="text-xs text-fg-muted">
                        Drag or arrows
                      </span>
                    </div>
                    <div className="divide-y divide-border">
                      {accounts.map((acc, idx) => {
                        const isSelected = selectedEditAccount?.id === acc.id;
                        const isDragging = draggedAccountId === acc.id;
                        const isDropTarget =
                          dragOverAccountId === acc.id &&
                          draggedAccountId !== null &&
                          draggedAccountId !== acc.id;
                        return (
                          <div
                            key={acc.id}
                            ref={(el) => {
                              rowRefs.current[acc.id] = el;
                            }}
                            className={`group flex items-center gap-1.5 px-2.5 py-2 transition-colors ${
                              isSelected
                                ? "bg-surface-2 text-fg"
                                : "bg-surface text-fg-muted hover:bg-surface-2/50 hover:text-fg"
                            } ${isDragging ? "opacity-50" : ""} ${
                              isDropTarget ? "ring-2 ring-inset ring-accent" : ""
                            }`}
                          >
                            <button
                              type="button"
                              onPointerDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDraggedAccountId(acc.id);
                                setDragOverAccountId(acc.id);
                              }}
                              title="Drag to reorder"
                              aria-label={`Drag to reorder ${acc.displayName || acc.email}`}
                              className="cursor-grab touch-none rounded p-1 text-fg-muted/70 hover:text-fg active:cursor-grabbing"
                            >
                              <GripVertical className="h-4 w-4 shrink-0" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedEditAccountId(acc.id)}
                              aria-current={isSelected ? "true" : undefined}
                              className="flex min-w-0 flex-1 items-center gap-2 rounded py-0.5 text-left"
                            >
                              <span
                                aria-hidden="true"
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: acc.color || "#0070f3" }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-fg">
                                    {acc.displayName || acc.email}
                                  </span>
                                  {acc.groupName && (
                                    <span className="shrink-0 rounded bg-bg px-1.5 py-0.5 text-xs text-fg-muted border border-border">
                                      {acc.groupName}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate font-mono text-xs text-fg-muted">
                                  {acc.email}
                                </div>
                              </div>
                            </button>
                            <div className="flex shrink-0 flex-col gap-0.5 opacity-75 group-hover:opacity-100 group-focus-within:opacity-100">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveAccount(idx, -1)}
                                title="Move up"
                                aria-label={`Move ${acc.displayName || acc.email} up`}
                                className="rounded p-0.5 hover:bg-bg disabled:opacity-25"
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === accounts.length - 1}
                                onClick={() => moveAccount(idx, 1)}
                                title="Move down"
                                aria-label={`Move ${acc.displayName || acc.email} down`}
                                className="rounded p-0.5 hover:bg-bg disabled:opacity-25"
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right: Selected account editor (keyed by id to avoid state-sync jump) */}
                  {selectedEditAccount && (
                    <AccountDetailEditor
                      key={selectedEditAccount.id}
                      account={selectedEditAccount}
                      existingGroups={existingGroups}
                    />
                  )}
                </div>
              )}

              {/* Provider OAuth Credentials */}
              <div className="space-y-3 border-t border-border pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-3.5 w-3.5 text-fg-muted" />
                    <h3 className="text-xs font-semibold text-fg">
                      OAuth Provider Credentials
                    </h3>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-fg-muted">
                    <span>Redirect URI:</span>
                    <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
                      {REDIRECT_URI}
                    </code>
                    <button
                      type="button"
                      onClick={copyRedirectUri}
                      className="inline-flex items-center gap-1 rounded border border-border bg-bg px-1.5 py-0.5 text-fg-muted hover:text-fg"
                    >
                      {copiedUri ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedUri ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {OAUTH_PROVIDERS.map((meta) => {
                    const cred = providerCreds.find(
                      (c) => c.provider === meta.provider,
                    );
                    const configured = cred?.configured ?? false;
                    return (
                      <div
                        key={meta.provider}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-fg">
                              {meta.label}
                            </span>
                            <span className="font-mono text-xs text-fg-muted">
                              {meta.consoleUrl}
                            </span>
                          </div>
                          <div className="font-mono text-xs text-fg-muted">
                            {configured
                              ? `Configured (${cred?.clientIdPreview ?? "saved"})`
                              : `Not configured · ${meta.hint}`}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProvider(meta.provider);
                            setCredClientId("");
                            setCredClientSecret("");
                          }}
                          className="rounded-md border border-border bg-bg px-2.5 py-1 text-xs text-fg-muted hover:border-border-strong hover:text-fg"
                        >
                          {configured ? "Update" : "Configure"}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {editingProvider && (() => {
                  const activeOAuthMeta = OAUTH_PROVIDERS.find(
                    (p) => p.provider === editingProvider,
                  );
                  return (
                    <form
                      onSubmit={handleSaveCreds}
                      className="space-y-3 rounded-lg border border-border-strong bg-surface p-4"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-xs font-semibold text-fg">
                            Edit {activeOAuthMeta?.label ?? editingProvider}{" "}
                            OAuth Credentials
                          </span>
                          {activeOAuthMeta && (
                            <p className="text-xs text-fg-muted">
                              Console:{" "}
                              <span className="font-mono text-fg">
                                {activeOAuthMeta.consoleUrl}
                              </span>{" "}
                              · {activeOAuthMeta.hint}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditingProvider(null)}
                          aria-label="Close OAuth credentials editor"
                          className="rounded p-1 text-fg-muted hover:text-fg"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <input
                        type="text"
                        aria-label="OAuth Client ID"
                        value={credClientId}
                        onChange={(e) => setCredClientId(e.target.value)}
                        placeholder="Client ID"
                        className="w-full rounded-md border border-border bg-bg px-3 py-1.5 font-mono text-xs text-fg focus:border-accent"
                      />
                      <input
                        type="password"
                        aria-label="OAuth Client Secret"
                        value={credClientSecret}
                        onChange={(e) => setCredClientSecret(e.target.value)}
                        placeholder="Client Secret"
                        className="w-full rounded-md border border-border bg-bg px-3 py-1.5 font-mono text-xs text-fg focus:border-accent"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingProvider(null)}
                          className="rounded-md border border-border px-3 py-1.5 text-xs text-fg-muted hover:text-fg"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={saveProviderCreds.isPending}
                          className="rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
                        >
                          Save Credentials
                        </button>
                      </div>
                    </form>
                  );
                })()}
              </div>
            </Tabs.Content>

            {/* Privacy & Tray Tab */}
            <Tabs.Content value="privacy" className="space-y-5 focus:outline-none">
              <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Block Remote Images
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Prevents tracking pixels until you allow a sender
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.blockRemoteImages}
                    onCheckedChange={(v) =>
                      patchSettings({ blockRemoteImages: v })
                    }
                    ariaLabel="Block remote images"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Mute Notifications
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Silence desktop new-mail notifications globally
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.notificationsMuted}
                    onCheckedChange={(v) =>
                      patchSettings({ notificationsMuted: v })
                    }
                    ariaLabel="Mute desktop notifications"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Close to System Tray
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Keep syncing in the background when the window is closed
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.closeToTray}
                    onCheckedChange={(v) => patchSettings({ closeToTray: v })}
                    ariaLabel="Close to system tray"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Warn About Missing Attachments
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Prompt before sending if your message mentions an attachment
                      with no files attached
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.warnMissingAttachment ?? true}
                    onCheckedChange={(v) =>
                      patchSettings({ warnMissingAttachment: v })
                    }
                    ariaLabel="Warn about missing attachments"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Undo Send Delay
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Grace period to cancel a sent email
                    </div>
                  </div>
                  <div className="flex rounded-md border border-border bg-bg p-0.5">
                    {[0, 5, 10].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        aria-pressed={settings.undoSendSeconds === sec}
                        onClick={() => patchSettings({ undoSendSeconds: sec })}
                        className={`rounded px-2.5 py-1 font-mono text-xs tabular-nums transition-colors ${
                          settings.undoSendSeconds === sec
                            ? "bg-surface-2 font-medium text-fg"
                            : "text-fg-muted hover:text-fg"
                        }`}
                      >
                        {sec === 0 ? "Off" : `${sec}s`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Prefetch Emails
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Preload recent message bodies in the background and on
                      hover so threads open faster
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.prefetchEmails ?? true}
                    onCheckedChange={(v) =>
                      patchSettings({ prefetchEmails: v })
                    }
                    ariaLabel="Prefetch emails"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Quick Inbox Check Interval
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      Lightweight Inbox-only check between full folder syncs
                    </div>
                  </div>
                  <select
                    aria-label="Quick inbox check interval"
                    value={settings.quickSyncIntervalSecs ?? 15}
                    onChange={(e) =>
                      patchSettings({
                        quickSyncIntervalSecs: Number(e.target.value),
                      })
                    }
                    className="rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent"
                  >
                    <option value={0}>Off</option>
                    <option value={10}>Every 10 seconds</option>
                    <option value={15}>Every 15 seconds</option>
                    <option value={30}>Every 30 seconds</option>
                    <option value={45}>Every 45 seconds</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Background Sync Interval
                    </div>
                    <div className="text-xs leading-relaxed text-fg-muted">
                      How often Courier checks for new messages
                    </div>
                  </div>
                  <select
                    aria-label="Background sync interval"
                    value={settings.syncIntervalSecs}
                    onChange={(e) =>
                      patchSettings({
                        syncIntervalSecs: Number(e.target.value),
                      })
                    }
                    className="rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent"
                  >
                    <option value={60}>Every 1 minute</option>
                    <option value={120}>Every 2 minutes</option>
                    <option value={300}>Every 5 minutes</option>
                    <option value={600}>Every 10 minutes</option>
                  </select>
                </div>
              </div>

              {/* Export / Import Settings */}
              <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <div>
                  <div className="text-xs font-semibold text-fg">
                    Export &amp; Import Settings
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">
                    Back up or restore app preferences, trusted senders, and
                    per-account settings (signatures, colors, groups, sync
                    windows). Passwords, OAuth tokens, and API credentials are
                    never included.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportSettings()}
                    disabled={exportingSettings}
                    className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {exportingSettings ? "Exporting..." : "Export Settings"}
                  </button>
                  <input
                    ref={importFileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) =>
                      void handleImportSettingsFile(e.target.files?.[0])
                    }
                  />
                  <button
                    type="button"
                    onClick={() => importFileInputRef.current?.click()}
                    disabled={importSettings.isPending}
                    className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {importSettings.isPending ? "Importing..." : "Import Settings"}
                  </button>
                </div>
              </div>

              {/* Mail Rules / Filters */}
              <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <div>
                  <div className="text-xs font-semibold text-fg">
                    Mail Rules &amp; Filters
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">
                    Automatically archive, star, mark read, or trash incoming
                    Inbox messages matching sender or subject keywords.
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newRuleName.trim()) {
                      showToast("Enter a rule name", "error");
                      return;
                    }
                    if (!newRuleFrom.trim() && !newRuleSubject.trim()) {
                      showToast("Enter a From or Subject condition", "error");
                      return;
                    }
                    saveMailRule.mutate(
                      {
                        name: newRuleName.trim(),
                        enabled: true,
                        matchFrom: newRuleFrom.trim(),
                        matchTo: "",
                        matchSubject: newRuleSubject.trim(),
                        actionArchive: newRuleAction === "archive",
                        actionTrash: newRuleAction === "trash",
                        actionMarkRead: newRuleAction === "mark_read",
                        actionStar: newRuleAction === "star",
                      },
                      {
                        onSuccess: () => {
                          setNewRuleName("");
                          setNewRuleFrom("");
                          setNewRuleSubject("");
                          showToast("Mail rule created", "success");
                        },
                        onError: (err) =>
                          showToast(
                            err instanceof Error
                              ? err.message
                              : "Failed to save rule",
                            "error",
                          ),
                      },
                    );
                  }}
                  className="grid gap-2 sm:grid-cols-4"
                >
                  <input
                    type="text"
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    placeholder="Rule name"
                    className="rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent"
                  />
                  <input
                    type="text"
                    value={newRuleFrom}
                    onChange={(e) => setNewRuleFrom(e.target.value)}
                    placeholder="From contains..."
                    className="rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent"
                  />
                  <input
                    type="text"
                    value={newRuleSubject}
                    onChange={(e) => setNewRuleSubject(e.target.value)}
                    placeholder="Subject contains..."
                    className="rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent"
                  />
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Rule action"
                      value={newRuleAction}
                      onChange={(e) =>
                        setNewRuleAction(
                          e.target.value as
                            | "archive"
                            | "mark_read"
                            | "star"
                            | "trash",
                        )
                      }
                      className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1.5 text-xs text-fg focus:border-accent"
                    >
                      <option value="archive">Archive</option>
                      <option value="mark_read">Mark Read</option>
                      <option value="star">Star</option>
                      <option value="trash">Trash</option>
                    </select>
                    <button
                      type="submit"
                      disabled={saveMailRule.isPending}
                      className="shrink-0 rounded-md bg-fg px-2.5 py-1.5 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50"
                    >
                      Add
                    </button>
                  </div>
                </form>

                {mailRules.length > 0 && (
                  <div className="divide-y divide-border rounded-md border border-border bg-bg">
                    {mailRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-fg">{rule.name}</div>
                          <div className="truncate font-mono text-fg-muted">
                            {rule.matchFrom ? `from:${rule.matchFrom} ` : ""}
                            {rule.matchSubject ? `subject:${rule.matchSubject} ` : ""}
                            →{" "}
                            {[
                              rule.actionArchive && "Archive",
                              rule.actionMarkRead && "Mark Read",
                              rule.actionStar && "Star",
                              rule.actionTrash && "Trash",
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            deleteMailRule.mutate(rule.id, {
                              onSuccess: () => showToast("Rule deleted"),
                            })
                          }
                          aria-label={`Delete rule ${rule.name}`}
                          className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Trusted Senders */}
              <div className="space-y-2 rounded-lg border border-border bg-surface p-4">
                <div className="text-xs font-semibold text-fg">
                  Trusted Senders
                </div>
                <div className="text-xs leading-relaxed text-fg-muted">
                  Remote images always load automatically for these senders.
                </div>
                {trustedSenders.length === 0 ? (
                  <p className="pt-2 text-xs text-fg-muted">
                    No trusted senders added yet.
                  </p>
                ) : (
                  <div className="mt-2 divide-y divide-border rounded-md border border-border bg-bg">
                    {trustedSenders.map((email) => (
                      <div
                        key={email}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <span className="truncate font-mono text-xs text-fg">
                          {email}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            removeTrustedSender.mutate(email, {
                              onSuccess: () =>
                                showToast(`Removed ${email} from trusted senders`),
                            })
                          }
                          className="shrink-0 rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-danger"
                          title="Remove"
                          aria-label={`Remove ${email} from trusted senders`}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Tabs.Content>

            {/* Shortcuts Tab */}
            <Tabs.Content value="shortcuts" className="focus:outline-none">
              <div className="overflow-hidden rounded-lg border border-border bg-surface">
                <div className="border-b border-border px-4 py-3">
                  <h2 className="text-xs font-semibold text-fg">
                    Keyboard Shortcuts
                  </h2>
                </div>
                <div className="divide-y divide-border">
                  {SHORTCUTS.map((item) => (
                    <div
                      key={item.keys}
                      className="flex items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <span className="text-xs text-fg">{item.desc}</span>
                      <kbd className="shrink-0 rounded border border-border-strong bg-bg px-2 py-0.5 font-mono text-xs text-fg">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            </Tabs.Content>
          </div>
        </div>
      </Tabs.Root>
    </main>
  );
}
