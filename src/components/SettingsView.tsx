import { useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import * as Slider from "@radix-ui/react-slider";
import * as Switch from "@radix-ui/react-switch";
import {
  Check,
  Copy,
  KeyRound,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Shield,
  Sun,
  Trash2,
  UserCog,
  X,
} from "lucide-react";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useDeleteAccount,
  useProviderCredentialsStatus,
  useRemoveTrustedSender,
  useSaveProviderCredentials,
  useSettings,
  useTriggerSync,
  useTrustedSenders,
  useUpdateAccount,
  useUpdateSettings,
} from "@/lib/queries";
import { formatRelativeTime } from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type { Account, AppSettings, ProviderKind } from "@/types/courier";

const ACCOUNT_COLORS = [
  "#0070f3",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#ef4444",
  "#06b6d4",
  "#a1a1aa",
];

const SCALE_PRESETS = [
  { label: "85%", value: 0.85 },
  { label: "100%", value: 1 },
  { label: "115%", value: 1.15 },
  { label: "125%", value: 1.25 },
];

const SHORTCUTS = [
  { keys: "C", desc: "Compose new message" },
  { keys: "Ctrl + K", desc: "Open Command Palette" },
  { keys: "Ctrl + ,", desc: "Open Settings" },
  { keys: "/", desc: "Focus mail search" },
  { keys: "j / k", desc: "Next / previous thread" },
  { keys: "e", desc: "Archive selected thread" },
  { keys: "#", desc: "Move selected thread to Trash" },
  { keys: "s", desc: "Star / unstar selected thread" },
  { keys: "u", desc: "Toggle read / unread" },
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
}: {
  checked: boolean;
  onCheckedChange: (val: boolean) => void;
}) {
  return (
    <Switch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      className="relative h-5 w-9 shrink-0 cursor-pointer rounded-full border border-border-strong bg-surface-2 transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent"
    >
      <Switch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-fg transition-transform data-[state=checked]:translate-x-[1.15rem] data-[state=checked]:bg-white" />
    </Switch.Root>
  );
}

function AccountCard({ account }: { account: Account }) {
  const updateAccount = useUpdateAccount();
  const deleteAccount = useDeleteAccount();
  const triggerSync = useTriggerSync();
  const showToast = useUiStore((s) => s.showToast);

  const [displayName, setDisplayName] = useState(account.displayName);
  const [color, setColor] = useState(account.color || "#0070f3");
  const [syncWindowDays, setSyncWindowDays] = useState(account.syncWindowDays);
  const [signature, setSignature] = useState(account.signature);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    account.notificationsEnabled,
  );

  const dirty =
    displayName !== account.displayName ||
    color !== account.color ||
    syncWindowDays !== account.syncWindowDays ||
    signature !== account.signature ||
    notificationsEnabled !== account.notificationsEnabled;

  const handleSave = () => {
    updateAccount.mutate(
      {
        accountId: account.id,
        displayName,
        color,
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

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span
            className="h-3 w-3 rounded-full"
            style={{ backgroundColor: color }}
          />
          <div>
            <div className="text-xs font-semibold text-fg">
              {account.displayName || account.email}
            </div>
            <div className="font-mono text-[0.7rem] text-fg-muted">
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
            onClick={() => {
              if (
                window.confirm(
                  `Remove ${account.email} from Courier? Local cached messages for this account will be deleted.`,
                )
              ) {
                deleteAccount.mutate(account.id, {
                  onSuccess: () => showToast("Account removed"),
                });
              }
            }}
            className="rounded-md border border-border bg-bg p-1.5 text-fg-muted hover:border-danger/50 hover:text-danger"
            title="Remove Account"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-[0.72rem] text-fg-muted">Display Name</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[0.72rem] text-fg-muted">Sync Window</span>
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <span className="block text-[0.72rem] text-fg-muted">
            Account Color
          </span>
          <div className="flex items-center gap-1.5">
            {ACCOUNT_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                onClick={() => setColor(swatch)}
                className={`flex h-5 w-5 items-center justify-center rounded-full transition-transform ${
                  color === swatch
                    ? "scale-110 ring-2 ring-fg ring-offset-2 ring-offset-surface"
                    : "hover:scale-105"
                }`}
                style={{ backgroundColor: swatch }}
              >
                {color === swatch && (
                  <Check className="h-3 w-3 text-white drop-shadow" />
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-fg-muted">Notifications</span>
          <SettingSwitch
            checked={notificationsEnabled}
            onCheckedChange={setNotificationsEnabled}
          />
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-[0.72rem] text-fg-muted">Email Signature</span>
        <textarea
          rows={2}
          value={signature}
          onChange={(e) => setSignature(e.target.value)}
          placeholder="Best regards, ..."
          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
        />
      </label>

      {dirty && (
        <div className="flex justify-end">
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
  const { data: accounts = [] } = useAccounts();
  const { data: trustedSenders = [] } = useTrustedSenders();
  const removeTrustedSender = useRemoveTrustedSender();
  const { data: providerCreds = [] } = useProviderCredentialsStatus();
  const saveProviderCreds = useSaveProviderCredentials();

  const setAccountWizardOpen = useUiStore((s) => s.setAccountWizardOpen);
  const showToast = useUiStore((s) => s.showToast);

  const [editingProvider, setEditingProvider] = useState<ProviderKind | null>(
    null,
  );
  const [credClientId, setCredClientId] = useState("");
  const [credClientSecret, setCredClientSecret] = useState("");
  const [copiedUri, setCopiedUri] = useState(false);

  const copyRedirectUri = () => {
    void navigator.clipboard?.writeText(REDIRECT_URI);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 1800);
  };

  const patchSettings = (patch: Partial<AppSettings>) => {
    updateSettings.mutate({ ...settings, ...patch });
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
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-6">
        <h1 className="text-sm font-semibold tracking-tight text-fg">
          Settings
        </h1>
      </div>

      <Tabs.Root
        defaultValue="appearance"
        className="flex flex-1 min-h-0 flex-col"
      >
        <Tabs.List className="flex shrink-0 gap-1 border-b border-border bg-surface/50 px-6 pt-2">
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
                className="flex items-center gap-1.5 border-b-2 border-transparent px-3 pb-2.5 pt-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg data-[state=active]:border-fg data-[state=active]:text-fg"
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </Tabs.Trigger>
            );
          })}
        </Tabs.List>

        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-2xl">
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
                        onClick={() => patchSettings({ theme: item.id })}
                        className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors ${
                          active
                            ? "border-fg bg-surface-2 text-fg"
                            : "border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Interface Scale */}
              <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Interface Scale
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Scales the entire UI proportionally (85% – 135%)
                    </div>
                  </div>
                  <span className="font-mono text-xs font-medium text-fg">
                    {Math.round(settings.uiScale * 100)}%
                  </span>
                </div>

                <Slider.Root
                  value={[settings.uiScale]}
                  min={0.85}
                  max={1.35}
                  step={0.05}
                  onValueChange={([v]) =>
                    patchSettings({ uiScale: Number(v.toFixed(2)) })
                  }
                  className="relative flex h-5 w-full touch-none items-center select-none"
                >
                  <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                    <Slider.Range className="absolute h-full rounded-full bg-accent" />
                  </Slider.Track>
                  <Slider.Thumb className="block h-3.5 w-3.5 rounded-full border border-border-strong bg-fg shadow focus:outline-none focus:ring-2 focus:ring-accent" />
                </Slider.Root>

                <div className="flex items-center gap-1.5 pt-1">
                  {SCALE_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => patchSettings({ uiScale: p.value })}
                      className={`rounded border px-2 py-0.5 font-mono text-[0.7rem] transition-colors ${
                        Math.abs(settings.uiScale - p.value) < 0.01
                          ? "border-fg bg-fg text-bg"
                          : "border-border bg-bg text-fg-muted hover:text-fg"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Interface Font Size & Reading Font Size */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">
                      Interface Font Size
                    </span>
                    <span className="font-mono text-xs text-fg">
                      {settings.uiFontSize}px
                    </span>
                  </div>
                  <Slider.Root
                    value={[settings.uiFontSize]}
                    min={13}
                    max={22}
                    step={1}
                    onValueChange={([v]) => patchSettings({ uiFontSize: v })}
                    className="relative flex h-5 w-full touch-none items-center select-none"
                  >
                    <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                      <Slider.Range className="absolute h-full rounded-full bg-accent" />
                    </Slider.Track>
                    <Slider.Thumb className="block h-3.5 w-3.5 rounded-full border border-border-strong bg-fg shadow focus:outline-none" />
                  </Slider.Root>
                </div>

                <div className="space-y-2.5 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">
                      Reading Pane Font Size
                    </span>
                    <span className="font-mono text-xs text-fg">
                      {settings.readingFontSize}px
                    </span>
                  </div>
                  <Slider.Root
                    value={[settings.readingFontSize]}
                    min={12}
                    max={24}
                    step={1}
                    onValueChange={([v]) =>
                      patchSettings({ readingFontSize: v })
                    }
                    className="relative flex h-5 w-full touch-none items-center select-none"
                  >
                    <Slider.Track className="relative h-1 w-full grow rounded-full bg-border-strong">
                      <Slider.Range className="absolute h-full rounded-full bg-accent" />
                    </Slider.Track>
                    <Slider.Thumb className="block h-3.5 w-3.5 rounded-full border border-border-strong bg-fg shadow focus:outline-none" />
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
                    <div className="text-[0.72rem] text-fg-muted">
                      Controls row spacing in the thread list
                    </div>
                  </div>
                  <div className="flex rounded-md border border-border bg-bg p-0.5">
                    {(["compact", "default", "comfortable"] as const).map(
                      (d) => (
                        <button
                          key={d}
                          type="button"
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

                <div className="flex items-center justify-between border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Conversation Threading
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Group related replies into a single conversation thread
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.threadedView}
                    onCheckedChange={(v) => patchSettings({ threadedView: v })}
                  />
                </div>
              </div>

              {/* Live Preview */}
              <div className="space-y-2">
                <div className="text-[0.7rem] font-medium uppercase tracking-wider text-fg-muted">
                  Live Preview
                </div>
                <div className="overflow-hidden rounded-lg border border-border bg-bg">
                  <div className="border-b border-border bg-surface px-3.5 py-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                        <span className="text-xs font-semibold text-fg">
                          Vercel Design Team
                        </span>
                      </div>
                      <span className="font-mono text-[0.68rem] text-fg-muted">
                        10:42 AM
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs font-medium text-fg">
                      Welcome to Courier
                    </div>
                    {settings.density !== "compact" && (
                      <div className="mt-0.5 truncate text-[0.75rem] text-fg-muted">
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
                    <span className="font-mono text-accent">
                      {settings.readingFontSize}px
                    </span>{" "}
                    with UI scale{" "}
                    <span className="font-mono text-accent">
                      {Math.round(settings.uiScale * 100)}%
                    </span>
                    .
                  </div>
                </div>
              </div>
            </Tabs.Content>

            {/* Accounts Tab */}
            <Tabs.Content value="accounts" className="space-y-6 focus:outline-none">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xs font-semibold text-fg">
                    Connected Accounts
                  </h2>
                  <p className="text-[0.72rem] text-fg-muted">
                    Manage display names, sync windows, colors, and signatures.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAccountWizardOpen(true)}
                  className="flex items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Account
                </button>
              </div>

              {accounts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border-strong p-8 text-center">
                  <p className="text-xs font-medium text-fg">
                    No accounts connected yet
                  </p>
                  <p className="mt-1 text-[0.72rem] text-fg-muted">
                    Add an email account (Zoho, Google, Microsoft 365, Yahoo,
                    Proton Bridge, IMAP, or Exchange EWS) to start syncing.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {accounts.map((acc) => (
                    <AccountCard key={acc.id} account={acc} />
                  ))}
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
                  <div className="flex items-center gap-1.5 text-[0.68rem] text-fg-muted">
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
                            <span className="font-mono text-[0.68rem] text-fg-muted">
                              {meta.consoleUrl}
                            </span>
                          </div>
                          <div className="font-mono text-[0.7rem] text-fg-muted">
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
                            <p className="text-[0.7rem] text-fg-muted">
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
                          className="text-fg-muted hover:text-fg"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={credClientId}
                        onChange={(e) => setCredClientId(e.target.value)}
                        placeholder="Client ID"
                        className="w-full rounded-md border border-border bg-bg px-3 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                      />
                      <input
                        type="password"
                        value={credClientSecret}
                        onChange={(e) => setCredClientSecret(e.target.value)}
                        placeholder="Client Secret"
                        className="w-full rounded-md border border-border bg-bg px-3 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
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
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Block Remote Images
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Prevents tracking pixels until you allow a sender
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.blockRemoteImages}
                    onCheckedChange={(v) =>
                      patchSettings({ blockRemoteImages: v })
                    }
                  />
                </div>

                <div className="flex items-center justify-between border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Mute Notifications
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Silence desktop new-mail notifications globally
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.notificationsMuted}
                    onCheckedChange={(v) =>
                      patchSettings({ notificationsMuted: v })
                    }
                  />
                </div>

                <div className="flex items-center justify-between border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Close to System Tray
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Keep syncing in the background when the window is closed
                    </div>
                  </div>
                  <SettingSwitch
                    checked={settings.closeToTray}
                    onCheckedChange={(v) => patchSettings({ closeToTray: v })}
                  />
                </div>

                <div className="flex items-center justify-between border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Undo Send Delay
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      Grace period to cancel a sent email
                    </div>
                  </div>
                  <div className="flex rounded-md border border-border bg-bg p-0.5">
                    {[0, 5, 10].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => patchSettings({ undoSendSeconds: sec })}
                        className={`rounded px-2.5 py-1 font-mono text-xs transition-colors ${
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

                <div className="flex items-center justify-between border-t border-border pt-3">
                  <div>
                    <div className="text-xs font-semibold text-fg">
                      Background Sync Interval
                    </div>
                    <div className="text-[0.72rem] text-fg-muted">
                      How often Courier checks for new messages
                    </div>
                  </div>
                  <select
                    value={settings.syncIntervalSecs}
                    onChange={(e) =>
                      patchSettings({
                        syncIntervalSecs: Number(e.target.value),
                      })
                    }
                    className="rounded-md border border-border bg-bg px-2.5 py-1 text-xs text-fg focus:border-accent focus:outline-none"
                  >
                    <option value={60}>Every 1 minute</option>
                    <option value={120}>Every 2 minutes</option>
                    <option value={300}>Every 5 minutes</option>
                    <option value={600}>Every 10 minutes</option>
                  </select>
                </div>
              </div>

              {/* Trusted Senders */}
              <div className="space-y-2 rounded-lg border border-border bg-surface p-4">
                <div className="text-xs font-semibold text-fg">
                  Trusted Senders
                </div>
                <div className="text-[0.72rem] text-fg-muted">
                  Remote images always load automatically for these senders.
                </div>
                {trustedSenders.length === 0 ? (
                  <p className="pt-2 text-xs text-fg-muted/70">
                    No trusted senders added yet.
                  </p>
                ) : (
                  <div className="mt-2 divide-y divide-border rounded-md border border-border bg-bg">
                    {trustedSenders.map((email) => (
                      <div
                        key={email}
                        className="flex items-center justify-between px-3 py-2"
                      >
                        <span className="font-mono text-xs text-fg">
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
                          className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-danger"
                          title="Remove"
                        >
                          <X className="h-3.5 w-3.5" />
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
                      className="flex items-center justify-between px-4 py-2.5"
                    >
                      <span className="text-xs text-fg">{item.desc}</span>
                      <kbd className="rounded border border-border-strong bg-bg px-2 py-0.5 font-mono text-[0.72rem] text-fg">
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
