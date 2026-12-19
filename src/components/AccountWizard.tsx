import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  X,
} from "lucide-react";
import {
  useConnectZohoAccount,
  useProviderCredentialsStatus,
  useSaveProviderCredentials,
} from "@/lib/queries";
import { useUiStore } from "@/store/uiStore";

const ZOHO_DCS = [
  { value: "com", label: "United States (.com)" },
  { value: "eu", label: "Europe (.eu)" },
  { value: "in", label: "India (.in)" },
  { value: "com.au", label: "Australia (.com.au)" },
  { value: "jp", label: "Japan (.jp)" },
];

const COLORS = [
  "#0070f3",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#ef4444",
];

const COMING_SOON_PROVIDERS = [
  { name: "Google / Gmail", milestone: "M2", desc: "OAuth 2.0 + Gmail API" },
  { name: "Microsoft 365", milestone: "M2", desc: "Entra ID + Graph Mail" },
  { name: "On-Prem Exchange", milestone: "M2", desc: "Exchange Web Services (EWS)" },
  { name: "Yahoo Mail", milestone: "M3", desc: "OAuth + IMAP / SMTP" },
  { name: "Proton Mail Bridge", milestone: "M3", desc: "Local Bridge IMAP / SMTP" },
];

const REDIRECT_URI = "http://127.0.0.1:8765/callback";

export function AccountWizard() {
  const open = useUiStore((s) => s.accountWizardOpen);
  const setOpen = useUiStore((s) => s.setAccountWizardOpen);
  const showToast = useUiStore((s) => s.showToast);

  const { data: credsStatus = [] } = useProviderCredentialsStatus();
  const saveCredentials = useSaveProviderCredentials();
  const connectZoho = useConnectZohoAccount();

  const zohoCred = credsStatus.find((c) => c.provider === "zoho");
  const isZohoConfigured = zohoCred?.configured ?? false;

  const [showCredForm, setShowCredForm] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [dc, setDc] = useState("com");
  const [color, setColor] = useState("#0070f3");
  const [selfClientCode, setSelfClientCode] = useState("");
  const [copiedUri, setCopiedUri] = useState(false);

  const needsCreds = !isZohoConfigured || showCredForm;

  const copyRedirectUri = () => {
    void navigator.clipboard?.writeText(REDIRECT_URI);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 1800);
  };

  const handleSaveCreds = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId.trim() || !clientSecret.trim()) {
      showToast("Enter both Client ID and Client Secret", "error");
      return;
    }
    saveCredentials.mutate(
      {
        provider: "zoho",
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
      },
      {
        onSuccess: () => {
          showToast("Zoho OAuth credentials saved", "success");
          setShowCredForm(false);
          setClientId("");
          setClientSecret("");
        },
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to save credentials",
            "error",
          ),
      },
    );
  };

  const handleConnectZoho = () => {
    connectZoho.mutate(
      {
        dc,
        color,
        selfClientCode: selfClientCode.trim() || null,
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setSelfClientCode("");
          setOpen(false);
        },
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to connect Zoho Mail",
            "error",
          ),
      },
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(42rem,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border-strong bg-bg shadow-2xl focus:outline-none">
          {/* Header */}
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-surface px-5">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-fg" />
              <Dialog.Title className="text-sm font-semibold tracking-tight text-fg">
                Add Email Account
              </Dialog.Title>
            </div>
            <Dialog.Close className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {/* Active M1 Provider: Zoho Mail */}
            <section className="rounded-lg border border-border-strong bg-surface p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-bg font-mono text-xs font-bold text-fg">
                    Z
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-xs font-semibold text-fg">
                        Zoho Mail
                      </h2>
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[0.65rem] text-emerald-400">
                        Active
                      </span>
                    </div>
                    <p className="text-[0.72rem] text-fg-muted">
                      Native Zoho Mail REST API with OAuth 2.0
                    </p>
                  </div>
                </div>

                {isZohoConfigured && !showCredForm && (
                  <button
                    type="button"
                    onClick={() => setShowCredForm(true)}
                    className="text-[0.72rem] text-fg-muted hover:text-fg underline underline-offset-2"
                  >
                    Edit OAuth keys
                  </button>
                )}
              </div>

              {/* Step 1: One-time OAuth Credentials */}
              {needsCreds ? (
                <form
                  onSubmit={handleSaveCreds}
                  className="space-y-3 rounded-md border border-border bg-bg p-3.5"
                >
                  <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                    <KeyRound className="h-3.5 w-3.5 text-accent" />
                    Step 1: One-time Zoho API Console setup
                  </div>
                  <ol className="list-decimal space-y-1 pl-4 text-[0.72rem] text-fg-muted">
                    <li>
                      Open{" "}
                      <span className="font-mono text-fg">
                        api-console.zoho.com
                      </span>{" "}
                      (or your regional Zoho console) and click{" "}
                      <strong className="text-fg">Add Client → Server-based Applications</strong>.
                    </li>
                    <li className="flex flex-wrap items-center gap-1.5">
                      <span>Set Authorized Redirect URI to:</span>
                      <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[0.68rem] text-fg">
                        {REDIRECT_URI}
                      </code>
                      <button
                        type="button"
                        onClick={copyRedirectUri}
                        className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[0.68rem] text-fg-muted hover:text-fg"
                      >
                        {copiedUri ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedUri ? "Copied" : "Copy"}
                      </button>
                    </li>
                    <li>
                      Copy the generated Client ID and Client Secret below
                      (stored securely in your OS keyring).
                    </li>
                  </ol>

                  <div className="grid gap-2.5 sm:grid-cols-2 pt-1">
                    <input
                      type="text"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder="Zoho Client ID (1000.XXXX...)"
                      className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                    />
                    <input
                      type="password"
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                      placeholder="Zoho Client Secret"
                      className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    {isZohoConfigured && (
                      <button
                        type="button"
                        onClick={() => setShowCredForm(false)}
                        className="rounded-md border border-border px-3 py-1.5 text-xs text-fg-muted hover:text-fg"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saveCredentials.isPending}
                      className="rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50"
                    >
                      {saveCredentials.isPending
                        ? "Saving..."
                        : "Save OAuth Credentials"}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex items-center gap-2 rounded-md border border-border bg-bg px-3 py-2 text-xs text-fg-muted">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  <span>
                    Zoho OAuth credentials configured{" "}
                    {zohoCred?.clientIdPreview && (
                      <span className="font-mono text-fg">
                        ({zohoCred.clientIdPreview})
                      </span>
                    )}
                  </span>
                </div>
              )}

              {/* Step 2: Region, Color & Connect */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="flex items-center gap-1 text-[0.72rem] text-fg-muted">
                    <Globe className="h-3 w-3" />
                    Zoho Data Center
                  </span>
                  <select
                    value={dc}
                    onChange={(e) => setDc(e.target.value)}
                    className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
                  >
                    {ZOHO_DCS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <span className="block text-[0.72rem] text-fg-muted">
                    Account Indicator Color
                  </span>
                  <div className="flex items-center gap-2 pt-1">
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setColor(c)}
                        className={`h-5 w-5 rounded-full transition-transform ${
                          color === c
                            ? "scale-110 ring-2 ring-fg ring-offset-2 ring-offset-surface"
                            : ""
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Optional Self Client fallback */}
              <details className="rounded-md border border-border bg-bg px-3 py-2">
                <summary className="cursor-pointer text-[0.72rem] text-fg-muted hover:text-fg">
                  Advanced: Self Client grant code (optional fallback)
                </summary>
                <div className="mt-2 space-y-1.5">
                  <p className="text-[0.7rem] text-fg-muted">
                    If you generated a one-time grant token in Zoho Self Client,
                    paste it here instead of launching the browser OAuth flow.
                  </p>
                  <input
                    type="text"
                    value={selfClientCode}
                    onChange={(e) => setSelfClientCode(e.target.value)}
                    placeholder="1000.xxxxxxxx..."
                    className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                  />
                </div>
              </details>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleConnectZoho}
                  disabled={!isZohoConfigured || connectZoho.isPending}
                  className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {connectZoho.isPending ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Waiting for Zoho OAuth...
                    </>
                  ) : (
                    <>
                      <ExternalLink className="h-3.5 w-3.5" />
                      {selfClientCode.trim()
                        ? "Connect with Self Client Code"
                        : "Connect via Browser OAuth"}
                    </>
                  )}
                </button>
              </div>
            </section>

            {/* Coming Soon Providers */}
            <section className="space-y-2.5">
              <div className="text-[0.7rem] font-medium uppercase tracking-wider text-fg-muted">
                Upcoming Providers
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {COMING_SOON_PROVIDERS.map((p) => (
                  <div
                    key={p.name}
                    className="flex items-center justify-between rounded-lg border border-border bg-surface/50 px-3 py-2.5 opacity-70"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-fg">
                        {p.name}
                      </div>
                      <div className="truncate text-[0.7rem] text-fg-muted">
                        {p.desc}
                      </div>
                    </div>
                    <span className="ml-2 flex shrink-0 items-center gap-1 rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-[0.65rem] text-fg-muted">
                      <Lock className="h-2.5 w-2.5" />
                      {p.milestone}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
