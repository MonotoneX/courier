import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import {
  Building2,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  Server,
  Shield,
  X,
} from "lucide-react";
import {
  useConnectEwsAccount,
  useConnectGoogleAccount,
  useConnectImapAccount,
  useConnectMicrosoftAccount,
  useConnectZohoAccount,
  useProviderCredentialsStatus,
  useSaveProviderCredentials,
} from "@/lib/queries";
import { useUiStore } from "@/store/uiStore";
import type { ProviderKind } from "@/types/courier";

type WizardProviderId =
  | "zoho"
  | "google"
  | "microsoft365"
  | "yahoo"
  | "proton_bridge"
  | "custom_imap"
  | "exchange_ews";

type TlsMode = "implicit" | "starttls" | "none";

const PROVIDERS: Array<{
  id: WizardProviderId;
  name: string;
  badge: string;
  subtitle: string;
  protocol: string;
}> = [
  {
    id: "zoho",
    name: "Zoho Mail",
    badge: "Z",
    subtitle: "Native REST API · OAuth 2.0",
    protocol: "OAuth 2.0",
  },
  {
    id: "google",
    name: "Google / Gmail",
    badge: "G",
    subtitle: "Gmail + People API · OAuth 2.0",
    protocol: "OAuth 2.0",
  },
  {
    id: "microsoft365",
    name: "Microsoft 365",
    badge: "M",
    subtitle: "Outlook.com & Entra ID · Graph",
    protocol: "OAuth 2.0",
  },
  {
    id: "yahoo",
    name: "Yahoo Mail",
    badge: "Y",
    subtitle: "Pre-configured IMAP / SMTP",
    protocol: "App Password",
  },
  {
    id: "proton_bridge",
    name: "Proton Bridge",
    badge: "P",
    subtitle: "Localhost Bridge IMAP / SMTP",
    protocol: "Local Bridge",
  },
  {
    id: "custom_imap",
    name: "Custom IMAP",
    badge: "@",
    subtitle: "Any standard IMAP / SMTP server",
    protocol: "IMAP / SMTP",
  },
  {
    id: "exchange_ews",
    name: "Exchange (EWS)",
    badge: "E",
    subtitle: "On-premise Exchange Web Services",
    protocol: "EWS",
  },
];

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

const REDIRECT_URI = "http://127.0.0.1:8765/callback";

function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim()
  ) {
    return (err as { message: string }).message;
  }
  return fallback;
}

function ColorPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (color: string) => void;
}) {
  return (
    <div className="space-y-1">
      <span className="block text-xs text-fg-muted">
        Account Indicator Color
      </span>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {COLORS.map((c) => {
          const isSelected = value === c;
          return (
            <button
              key={c}
              type="button"
              onClick={() => onChange(c)}
              aria-label={`Select account color ${c}`}
              aria-pressed={isSelected}
              className={`h-6 w-6 rounded-full transition-transform ${
                isSelected
                  ? "scale-110 ring-2 ring-fg ring-offset-2 ring-offset-surface"
                  : "hover:scale-105"
              }`}
              style={{ backgroundColor: c }}
            />
          );
        })}
      </div>
    </div>
  );
}

function CertSwitch({
  checked,
  onCheckedChange,
  label,
  hint,
}: {
  checked: boolean;
  onCheckedChange: (val: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg px-3 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-fg">{label}</div>
        {hint && <div className="text-xs leading-relaxed text-fg-muted">{hint}</div>}
      </div>
      <Switch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="relative h-5 w-9 shrink-0 cursor-pointer rounded-full border border-border-strong bg-surface-2 transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent"
      >
        <Switch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-fg transition-transform data-[state=checked]:translate-x-[1.15rem] data-[state=checked]:bg-white" />
      </Switch.Root>
    </div>
  );
}

function RedirectUriPill({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-fg">
        {REDIRECT_URI}
      </code>
      <button
        type="button"
        onClick={onCopy}
        className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg"
      >
        {copied ? (
          <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

export function AccountWizard() {
  const open = useUiStore((s) => s.accountWizardOpen);
  const setOpen = useUiStore((s) => s.setAccountWizardOpen);
  const showToast = useUiStore((s) => s.showToast);

  const { data: credsStatus = [] } = useProviderCredentialsStatus();
  const saveCredentials = useSaveProviderCredentials();
  const connectZoho = useConnectZohoAccount();
  const connectGoogle = useConnectGoogleAccount();
  const connectMicrosoft = useConnectMicrosoftAccount();
  const connectImap = useConnectImapAccount();
  const connectEws = useConnectEwsAccount();

  const [selectedProvider, setSelectedProvider] =
    useState<WizardProviderId>("zoho");
  const [color, setColor] = useState("#0070f3");
  const [copiedUri, setCopiedUri] = useState(false);

  // Shared OAuth credential form state (per currently selected OAuth provider)
  const [editingOAuthFor, setEditingOAuthFor] = useState<ProviderKind | null>(
    null,
  );
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  // Zoho state
  const [dc, setDc] = useState("com");
  const [selfClientCode, setSelfClientCode] = useState("");

  // Microsoft state
  const [msTenant, setMsTenant] = useState("common");

  // Yahoo state
  const [yahooEmail, setYahooEmail] = useState("");
  const [yahooPassword, setYahooPassword] = useState("");
  const [yahooDisplayName, setYahooDisplayName] = useState("");

  // Proton Bridge state
  const [protonEmail, setProtonEmail] = useState("");
  const [protonPassword, setProtonPassword] = useState("");
  const [protonDisplayName, setProtonDisplayName] = useState("");
  const [protonHost, setProtonHost] = useState("127.0.0.1");
  const [protonImapPort, setProtonImapPort] = useState("1143");
  const [protonSmtpPort, setProtonSmtpPort] = useState("1025");

  // Custom IMAP / SMTP state
  const [imapEmail, setImapEmail] = useState("");
  const [imapDisplayName, setImapDisplayName] = useState("");
  const [imapUsername, setImapUsername] = useState("");
  const [imapPassword, setImapPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapTls, setImapTls] = useState<TlsMode>("implicit");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpTls, setSmtpTls] = useState<TlsMode>("implicit");
  const [imapAcceptInvalidCerts, setImapAcceptInvalidCerts] = useState(false);

  // Exchange EWS state
  const [ewsEndpointUrl, setEwsEndpointUrl] = useState("");
  const [ewsEmail, setEwsEmail] = useState("");
  const [ewsDisplayName, setEwsDisplayName] = useState("");
  const [ewsUsername, setEwsUsername] = useState("");
  const [ewsPassword, setEwsPassword] = useState("");
  const [ewsAcceptInvalidCerts, setEwsAcceptInvalidCerts] = useState(false);

  const zohoCred = credsStatus.find((c) => c.provider === "zoho");
  const googleCred = credsStatus.find((c) => c.provider === "google");
  const msCred = credsStatus.find((c) => c.provider === "microsoft365");

  const isZohoConfigured = zohoCred?.configured ?? false;
  const isGoogleConfigured = googleCred?.configured ?? false;
  const isMsConfigured = msCred?.configured ?? false;

  // Clear sensitive passwords and secrets whenever the wizard closes
  useEffect(() => {
    if (!open) {
      setEditingOAuthFor(null);
      setClientId("");
      setClientSecret("");
      setSelfClientCode("");
      setYahooPassword("");
      setProtonPassword("");
      setImapPassword("");
      setEwsPassword("");
    }
  }, [open]);

  const selectProvider = (id: WizardProviderId) => {
    setSelectedProvider(id);
    setEditingOAuthFor(null);
    setClientId("");
    setClientSecret("");
  };

  const copyRedirectUri = () => {
    void navigator.clipboard?.writeText(REDIRECT_URI);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 1800);
  };

  const handleSaveOAuthCreds = (
    e: React.FormEvent,
    provider: "zoho" | "google" | "microsoft365",
    label: string,
  ) => {
    e.preventDefault();
    if (!clientId.trim() || !clientSecret.trim()) {
      showToast("Enter both Client ID and Client Secret", "error");
      return;
    }
    saveCredentials.mutate(
      {
        provider,
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
      },
      {
        onSuccess: () => {
          showToast(`${label} OAuth credentials saved`, "success");
          setEditingOAuthFor(null);
          setClientId("");
          setClientSecret("");
        },
        onError: (err) =>
          showToast(errorMessage(err, "Failed to save credentials"), "error"),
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
          showToast(errorMessage(err, "Failed to connect Zoho Mail"), "error"),
      },
    );
  };

  const handleConnectGoogle = () => {
    connectGoogle.mutate(
      { color },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setOpen(false);
        },
        onError: (err) =>
          showToast(errorMessage(err, "Failed to connect Google"), "error"),
      },
    );
  };

  const handleConnectMicrosoft = () => {
    connectMicrosoft.mutate(
      {
        tenant: msTenant.trim() || "common",
        color,
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setOpen(false);
        },
        onError: (err) =>
          showToast(
            errorMessage(err, "Failed to connect Microsoft 365"),
            "error",
          ),
      },
    );
  };

  const handleConnectYahoo = (e: React.FormEvent) => {
    e.preventDefault();
    const email = yahooEmail.trim();
    if (!email || !yahooPassword) {
      showToast("Enter your Yahoo email and App Password", "error");
      return;
    }
    connectImap.mutate(
      {
        email,
        displayName: yahooDisplayName.trim() || null,
        password: yahooPassword,
        color,
        config: {
          imapHost: "imap.mail.yahoo.com",
          imapPort: 993,
          imapTls: "implicit",
          smtpHost: "smtp.mail.yahoo.com",
          smtpPort: 465,
          smtpTls: "implicit",
          username: email,
          acceptInvalidCerts: false,
          preset: "yahoo",
        },
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setYahooEmail("");
          setYahooPassword("");
          setYahooDisplayName("");
          setOpen(false);
        },
        onError: (err) =>
          showToast(errorMessage(err, "Failed to connect Yahoo Mail"), "error"),
      },
    );
  };

  const handleConnectProton = (e: React.FormEvent) => {
    e.preventDefault();
    const email = protonEmail.trim();
    const host = protonHost.trim() || "127.0.0.1";
    const iPort = Number(protonImapPort);
    const sPort = Number(protonSmtpPort);
    if (!email || !protonPassword) {
      showToast("Enter your Proton email and Bridge password", "error");
      return;
    }
    if (
      !Number.isInteger(iPort) ||
      iPort < 1 ||
      iPort > 65535 ||
      !Number.isInteger(sPort) ||
      sPort < 1 ||
      sPort > 65535
    ) {
      showToast("Enter valid IMAP and SMTP port numbers (1–65535)", "error");
      return;
    }
    connectImap.mutate(
      {
        email,
        displayName: protonDisplayName.trim() || null,
        password: protonPassword,
        color,
        config: {
          imapHost: host,
          imapPort: iPort,
          imapTls: "starttls",
          smtpHost: host,
          smtpPort: sPort,
          smtpTls: "starttls",
          username: email,
          acceptInvalidCerts: true,
          preset: "proton_bridge",
        },
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setProtonEmail("");
          setProtonPassword("");
          setProtonDisplayName("");
          setOpen(false);
        },
        onError: (err) =>
          showToast(
            errorMessage(err, "Failed to connect Proton Mail Bridge"),
            "error",
          ),
      },
    );
  };

  const handleConnectCustomImap = (e: React.FormEvent) => {
    e.preventDefault();
    const email = imapEmail.trim();
    const iHost = imapHost.trim();
    const sHost = smtpHost.trim();
    const iPort = Number(imapPort);
    const sPort = Number(smtpPort);
    if (!email || !imapPassword || !iHost || !sHost) {
      showToast("Fill in email, password, IMAP host, and SMTP host", "error");
      return;
    }
    if (
      !Number.isInteger(iPort) ||
      iPort < 1 ||
      iPort > 65535 ||
      !Number.isInteger(sPort) ||
      sPort < 1 ||
      sPort > 65535
    ) {
      showToast("Enter valid IMAP and SMTP port numbers (1–65535)", "error");
      return;
    }
    connectImap.mutate(
      {
        email,
        displayName: imapDisplayName.trim() || null,
        password: imapPassword,
        color,
        config: {
          imapHost: iHost,
          imapPort: iPort,
          imapTls,
          smtpHost: sHost,
          smtpPort: sPort,
          smtpTls,
          username: imapUsername.trim() || email,
          acceptInvalidCerts: imapAcceptInvalidCerts,
          preset: "custom",
        },
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setImapEmail("");
          setImapDisplayName("");
          setImapUsername("");
          setImapPassword("");
          setOpen(false);
        },
        onError: (err) =>
          showToast(
            errorMessage(err, "Failed to connect IMAP / SMTP account"),
            "error",
          ),
      },
    );
  };

  const handleConnectEws = (e: React.FormEvent) => {
    e.preventDefault();
    const endpointUrl = ewsEndpointUrl.trim();
    const email = ewsEmail.trim();
    const username = ewsUsername.trim() || email;
    if (!endpointUrl || !email || !ewsPassword) {
      showToast("Enter EWS Endpoint URL, email, and password", "error");
      return;
    }
    connectEws.mutate(
      {
        email,
        displayName: ewsDisplayName.trim() || null,
        password: ewsPassword,
        color,
        config: {
          endpointUrl,
          username,
          acceptInvalidCerts: ewsAcceptInvalidCerts,
        },
      },
      {
        onSuccess: (acc) => {
          showToast(`Connected ${acc.email}`, "success");
          setEwsPassword("");
          setOpen(false);
        },
        onError: (err) =>
          showToast(
            errorMessage(err, "Failed to connect Exchange (EWS)"),
            "error",
          ),
      },
    );
  };

  const activeMeta = PROVIDERS.find((p) => p.id === selectedProvider)!;
  const needsZohoCreds = !isZohoConfigured || editingOAuthFor === "zoho";
  const needsGoogleCreds = !isGoogleConfigured || editingOAuthFor === "google";
  const needsMsCreds =
    !isMsConfigured || editingOAuthFor === "microsoft365";

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[min(52rem,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border-strong bg-bg shadow-2xl focus:outline-none"
        >
          {/* Header */}
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-surface px-4 sm:px-5">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-fg" aria-hidden="true" />
              <Dialog.Title className="text-sm font-semibold tracking-tight text-fg">
                Add Email Account
              </Dialog.Title>
            </div>
            <Dialog.Close
              aria-label="Close add account dialog"
              className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Dialog.Close>
          </div>

          {/* Body: Provider selector sidebar + Active setup panel */}
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* Provider List */}
            <aside
              aria-label="Email providers"
              className="shrink-0 border-b border-border bg-surface/50 p-2.5 sm:w-52 sm:overflow-y-auto sm:border-b-0 sm:border-r"
            >
              <div className="mb-1.5 hidden px-2 text-xs font-medium uppercase tracking-wider text-fg-muted sm:block">
                Providers
              </div>
              <div className="flex gap-1.5 overflow-x-auto sm:flex-col sm:gap-1">
                {PROVIDERS.map((p) => {
                  const active = selectedProvider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-current={active ? "true" : undefined}
                      onClick={() => selectProvider(p.id)}
                      className={`flex shrink-0 items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors sm:w-full ${
                        active
                          ? "border-border-strong bg-surface-2 text-fg"
                          : "border-transparent bg-transparent text-fg-muted hover:bg-surface hover:text-fg"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-bold ${
                          active
                            ? "border-border-strong bg-bg text-fg"
                            : "border-border bg-bg/60 text-fg-muted"
                        }`}
                      >
                        {p.badge}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium leading-tight">
                          {p.name}
                        </div>
                        <div className="hidden truncate text-xs text-fg-muted sm:block">
                          {p.protocol}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Setup Panel */}
            <div className="flex-1 overflow-y-auto p-3.5 sm:p-5">
              <div className="rounded-lg border border-border-strong bg-surface p-4 space-y-4">
                {/* Panel Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      aria-hidden="true"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-bg font-mono text-xs font-bold text-fg"
                    >
                      {activeMeta.badge}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-semibold text-fg">
                          {activeMeta.name}
                        </h2>
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs text-emerald-600 dark:text-emerald-400">
                          {activeMeta.protocol}
                        </span>
                      </div>
                      <p className="text-xs text-fg-muted">
                        {activeMeta.subtitle}
                      </p>
                    </div>
                  </div>

                  {selectedProvider === "zoho" &&
                    isZohoConfigured &&
                    editingOAuthFor !== "zoho" && (
                      <button
                        type="button"
                        onClick={() => setEditingOAuthFor("zoho")}
                        className="text-xs text-fg-muted underline underline-offset-2 hover:text-fg"
                      >
                        Edit OAuth keys
                      </button>
                    )}

                  {selectedProvider === "google" &&
                    isGoogleConfigured &&
                    editingOAuthFor !== "google" && (
                      <button
                        type="button"
                        onClick={() => setEditingOAuthFor("google")}
                        className="text-xs text-fg-muted underline underline-offset-2 hover:text-fg"
                      >
                        Edit OAuth keys
                      </button>
                    )}

                  {selectedProvider === "microsoft365" &&
                    isMsConfigured &&
                    editingOAuthFor !== "microsoft365" && (
                      <button
                        type="button"
                        onClick={() => setEditingOAuthFor("microsoft365")}
                        className="text-xs text-fg-muted underline underline-offset-2 hover:text-fg"
                      >
                        Edit OAuth keys
                      </button>
                    )}
                </div>

                {/* ── ZOHO MAIL ── */}
                {selectedProvider === "zoho" && (
                  <div className="space-y-4">
                    {needsZohoCreds ? (
                      <form
                        onSubmit={(e) =>
                          handleSaveOAuthCreds(e, "zoho", "Zoho")
                        }
                        className="space-y-3 rounded-md border border-border bg-bg p-3.5"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                          <KeyRound className="h-3.5 w-3.5 text-accent" />
                          Step 1: One-time Zoho API Console setup
                        </div>
                        <ol className="list-decimal space-y-1.5 pl-4 text-xs text-fg-muted">
                          <li>
                            Open{" "}
                            <span className="font-mono text-fg">
                              api-console.zoho.com
                            </span>{" "}
                            (or your regional Zoho console) and click{" "}
                            <strong className="text-fg">
                              Add Client → Server-based Applications
                            </strong>
                            .
                          </li>
                          <li className="space-x-1.5">
                            <span>Set Authorized Redirect URI to:</span>
                            <RedirectUriPill
                              copied={copiedUri}
                              onCopy={copyRedirectUri}
                            />
                          </li>
                          <li>
                            Copy the generated Client ID and Client Secret below
                            (stored securely in your OS keyring).
                          </li>
                        </ol>

                        <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                          <input
                            type="text"
                            aria-label="Zoho Client ID"
                            value={clientId}
                            onChange={(e) => setClientId(e.target.value)}
                            placeholder="Zoho Client ID (1000.XXXX...)"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                          <input
                            type="password"
                            aria-label="Zoho Client Secret"
                            value={clientSecret}
                            onChange={(e) => setClientSecret(e.target.value)}
                            placeholder="Zoho Client Secret"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                        </div>

                        <div className="flex justify-end gap-2">
                          {isZohoConfigured && (
                            <button
                              type="button"
                              onClick={() => setEditingOAuthFor(null)}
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

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="flex items-center gap-1 text-xs text-fg-muted">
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

                      <ColorPicker value={color} onChange={setColor} />
                    </div>

                    <details className="rounded-md border border-border bg-bg px-3 py-2">
                      <summary className="cursor-pointer text-xs text-fg-muted hover:text-fg">
                        Advanced: Self Client grant code (optional fallback)
                      </summary>
                      <div className="mt-2 space-y-1.5">
                        <p className="text-xs text-fg-muted">
                          If you generated a one-time grant token in Zoho Self
                          Client, paste it here instead of launching the browser
                          OAuth flow.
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
                  </div>
                )}

                {/* ── GOOGLE (GMAIL + CONTACTS) ── */}
                {selectedProvider === "google" && (
                  <div className="space-y-4">
                    {needsGoogleCreds ? (
                      <form
                        onSubmit={(e) =>
                          handleSaveOAuthCreds(e, "google", "Google")
                        }
                        className="space-y-3 rounded-md border border-border bg-bg p-3.5"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                          <KeyRound className="h-3.5 w-3.5 text-accent" />
                          Step 1: One-time Google Cloud OAuth setup
                        </div>
                        <ol className="list-decimal space-y-1.5 pl-4 text-xs text-fg-muted">
                          <li>
                            Open{" "}
                            <span className="font-mono text-fg">
                              console.cloud.google.com
                            </span>
                            , select a project, and enable both{" "}
                            <strong className="text-fg">Gmail API</strong> and{" "}
                            <strong className="text-fg">People API</strong>{" "}
                            (for Contacts sync).
                          </li>
                          <li className="space-x-1.5">
                            <span>
                              Under{" "}
                              <strong className="text-fg">
                                APIs & Services → Credentials
                              </strong>
                              , create an OAuth 2.0 Client ID (Web application)
                              with Authorized Redirect URI:
                            </span>
                            <RedirectUriPill
                              copied={copiedUri}
                              onCopy={copyRedirectUri}
                            />
                          </li>
                          <li>
                            Paste the Client ID and Client Secret below (stored
                            in your OS keyring).
                          </li>
                        </ol>

                        <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                          <input
                            type="text"
                            aria-label="Google Client ID"
                            value={clientId}
                            onChange={(e) => setClientId(e.target.value)}
                            placeholder="Google Client ID (....apps.googleusercontent.com)"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                          <input
                            type="password"
                            aria-label="Google Client Secret"
                            value={clientSecret}
                            onChange={(e) => setClientSecret(e.target.value)}
                            placeholder="Google Client Secret"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                        </div>

                        <div className="flex justify-end gap-2">
                          {isGoogleConfigured && (
                            <button
                              type="button"
                              onClick={() => setEditingOAuthFor(null)}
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
                          Google OAuth credentials configured{" "}
                          {googleCred?.clientIdPreview && (
                            <span className="font-mono text-fg">
                              ({googleCred.clientIdPreview})
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    <ColorPicker value={color} onChange={setColor} />

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleConnectGoogle}
                        disabled={
                          !isGoogleConfigured || connectGoogle.isPending
                        }
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectGoogle.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Waiting for Google OAuth...
                          </>
                        ) : (
                          <>
                            <ExternalLink className="h-3.5 w-3.5" />
                            Connect via Browser OAuth
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* ── MICROSOFT 365 / OUTLOOK.COM ── */}
                {selectedProvider === "microsoft365" && (
                  <div className="space-y-4">
                    {needsMsCreds ? (
                      <form
                        onSubmit={(e) =>
                          handleSaveOAuthCreds(
                            e,
                            "microsoft365",
                            "Microsoft 365",
                          )
                        }
                        className="space-y-3 rounded-md border border-border bg-bg p-3.5"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                          <KeyRound className="h-3.5 w-3.5 text-accent" />
                          Step 1: One-time Entra ID (Azure AD) App setup
                        </div>
                        <ol className="list-decimal space-y-1.5 pl-4 text-xs text-fg-muted">
                          <li>
                            Open{" "}
                            <span className="font-mono text-fg">
                              portal.azure.com
                            </span>{" "}
                            →{" "}
                            <strong className="text-fg">
                              Microsoft Entra ID → App registrations → New
                              registration
                            </strong>
                            .
                          </li>
                          <li className="space-x-1.5">
                            <span>Add a Web Redirect URI:</span>
                            <RedirectUriPill
                              copied={copiedUri}
                              onCopy={copyRedirectUri}
                            />
                          </li>
                          <li>
                            Under{" "}
                            <strong className="text-fg">
                              Certificates & secrets
                            </strong>
                            , create a client secret, then paste the Application
                            (Client) ID and Secret below.
                          </li>
                        </ol>

                        <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                          <input
                            type="text"
                            aria-label="Microsoft Application Client ID"
                            value={clientId}
                            onChange={(e) => setClientId(e.target.value)}
                            placeholder="Application (Client) ID"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                          <input
                            type="password"
                            aria-label="Microsoft Client Secret"
                            value={clientSecret}
                            onChange={(e) => setClientSecret(e.target.value)}
                            placeholder="Client Secret Value"
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                          />
                        </div>

                        <div className="flex justify-end gap-2">
                          {isMsConfigured && (
                            <button
                              type="button"
                              onClick={() => setEditingOAuthFor(null)}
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
                          Microsoft 365 OAuth credentials configured{" "}
                          {msCred?.clientIdPreview && (
                            <span className="font-mono text-fg">
                              ({msCred.clientIdPreview})
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="flex items-center gap-1 text-xs text-fg-muted">
                          <Building2 className="h-3 w-3" />
                          Tenant (optional)
                        </span>
                        <input
                          type="text"
                          value={msTenant}
                          onChange={(e) => setMsTenant(e.target.value)}
                          placeholder="common"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                        <span className="block text-xs text-fg-muted">
                          Use <code className="font-mono text-fg">common</code>{" "}
                          for personal & org accounts, or enter a tenant ID.
                        </span>
                      </label>

                      <ColorPicker value={color} onChange={setColor} />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleConnectMicrosoft}
                        disabled={
                          !isMsConfigured || connectMicrosoft.isPending
                        }
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectMicrosoft.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Waiting for Microsoft OAuth...
                          </>
                        ) : (
                          <>
                            <ExternalLink className="h-3.5 w-3.5" />
                            Connect via Browser OAuth
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* ── YAHOO MAIL ── */}
                {selectedProvider === "yahoo" && (
                  <form onSubmit={handleConnectYahoo} className="space-y-4">
                    <div className="rounded-md border border-border bg-bg px-3 py-2 text-xs text-fg-muted">
                      Generate a one-time App Password in{" "}
                      <span className="font-mono text-fg">
                        Yahoo Account Security → Generate app password
                      </span>{" "}
                      (regular Yahoo passwords are rejected by IMAP/SMTP).
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Yahoo Email
                        </span>
                        <input
                          type="email"
                          required
                          value={yahooEmail}
                          onChange={(e) => setYahooEmail(e.target.value)}
                          placeholder="you@yahoo.com"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Yahoo App Password
                        </span>
                        <input
                          type="password"
                          required
                          value={yahooPassword}
                          onChange={(e) => setYahooPassword(e.target.value)}
                          placeholder="xxxx xxxx xxxx xxxx"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Display Name (optional)
                        </span>
                        <input
                          type="text"
                          value={yahooDisplayName}
                          onChange={(e) => setYahooDisplayName(e.target.value)}
                          placeholder="Personal Yahoo"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <ColorPicker value={color} onChange={setColor} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      <span className="font-mono text-xs text-fg-muted">
                        imap.mail.yahoo.com:993 · smtp.mail.yahoo.com:465 (TLS)
                      </span>
                      <button
                        type="submit"
                        disabled={connectImap.isPending}
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectImap.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Connecting...
                          </>
                        ) : (
                          "Connect Yahoo Mail"
                        )}
                      </button>
                    </div>
                  </form>
                )}

                {/* ── PROTON MAIL BRIDGE ── */}
                {selectedProvider === "proton_bridge" && (
                  <form onSubmit={handleConnectProton} className="space-y-4">
                    <div className="flex items-start gap-2 rounded-md border border-border bg-bg px-3 py-2 text-xs text-fg-muted">
                      <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                      <span>
                        Make sure <strong className="text-fg">Proton Mail Bridge</strong>{" "}
                        is running locally, then copy the Bridge mailbox
                        password from the Bridge app. Self-signed localhost TLS
                        certs are accepted automatically.
                      </span>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Proton Email
                        </span>
                        <input
                          type="email"
                          required
                          value={protonEmail}
                          onChange={(e) => setProtonEmail(e.target.value)}
                          placeholder="you@proton.me"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Bridge Password
                        </span>
                        <input
                          type="password"
                          required
                          value={protonPassword}
                          onChange={(e) => setProtonPassword(e.target.value)}
                          placeholder="Bridge-generated password"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Bridge Host
                        </span>
                        <input
                          type="text"
                          value={protonHost}
                          onChange={(e) => setProtonHost(e.target.value)}
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          IMAP Port (STARTTLS)
                        </span>
                        <input
                          type="number"
                          value={protonImapPort}
                          onChange={(e) => setProtonImapPort(e.target.value)}
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          SMTP Port (STARTTLS)
                        </span>
                        <input
                          type="number"
                          value={protonSmtpPort}
                          onChange={(e) => setProtonSmtpPort(e.target.value)}
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Display Name (optional)
                        </span>
                        <input
                          type="text"
                          value={protonDisplayName}
                          onChange={(e) => setProtonDisplayName(e.target.value)}
                          placeholder="Proton Mail"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <ColorPicker value={color} onChange={setColor} />
                    </div>

                    <div className="flex justify-end border-t border-border pt-3">
                      <button
                        type="submit"
                        disabled={connectImap.isPending}
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectImap.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Connecting...
                          </>
                        ) : (
                          "Connect Proton Bridge"
                        )}
                      </button>
                    </div>
                  </form>
                )}

                {/* ── CUSTOM IMAP / SMTP ── */}
                {selectedProvider === "custom_imap" && (
                  <form
                    onSubmit={handleConnectCustomImap}
                    className="space-y-4"
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Email Address
                        </span>
                        <input
                          type="email"
                          required
                          value={imapEmail}
                          onChange={(e) => setImapEmail(e.target.value)}
                          placeholder="you@domain.com"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Display Name (optional)
                        </span>
                        <input
                          type="text"
                          value={imapDisplayName}
                          onChange={(e) => setImapDisplayName(e.target.value)}
                          placeholder="Work Mail"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Username (defaults to email)
                        </span>
                        <input
                          type="text"
                          value={imapUsername}
                          onChange={(e) => setImapUsername(e.target.value)}
                          placeholder="you@domain.com"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Password
                        </span>
                        <input
                          type="password"
                          required
                          value={imapPassword}
                          onChange={(e) => setImapPassword(e.target.value)}
                          placeholder="Password or app password"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    {/* IMAP Server */}
                    <div className="space-y-2 rounded-md border border-border bg-bg p-3">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                        <Server className="h-3 w-3 text-fg-muted" />
                        Incoming (IMAP)
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-[1fr_5.5rem_7.5rem]">
                        <input
                          type="text"
                          required
                          aria-label="IMAP host"
                          value={imapHost}
                          onChange={(e) => setImapHost(e.target.value)}
                          placeholder="imap.example.com"
                          className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                        />
                        <input
                          type="number"
                          required
                          aria-label="IMAP port"
                          value={imapPort}
                          onChange={(e) => setImapPort(e.target.value)}
                          placeholder="993"
                          className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent"
                        />
                        <select
                          aria-label="IMAP TLS mode"
                          value={imapTls}
                          onChange={(e) =>
                            setImapTls(e.target.value as TlsMode)
                          }
                          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-fg focus:border-accent"
                        >
                          <option value="implicit">Implicit TLS</option>
                          <option value="starttls">STARTTLS</option>
                          <option value="none">None</option>
                        </select>
                      </div>
                    </div>

                    {/* SMTP Server */}
                    <div className="space-y-2 rounded-md border border-border bg-bg p-3">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                        <Server className="h-3 w-3 text-fg-muted" aria-hidden="true" />
                        Outgoing (SMTP)
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-[1fr_5.5rem_7.5rem]">
                        <input
                          type="text"
                          required
                          aria-label="SMTP host"
                          value={smtpHost}
                          onChange={(e) => setSmtpHost(e.target.value)}
                          placeholder="smtp.example.com"
                          className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                        />
                        <input
                          type="number"
                          required
                          aria-label="SMTP port"
                          value={smtpPort}
                          onChange={(e) => setSmtpPort(e.target.value)}
                          placeholder="465"
                          className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg focus:border-accent"
                        />
                        <select
                          aria-label="SMTP TLS mode"
                          value={smtpTls}
                          onChange={(e) =>
                            setSmtpTls(e.target.value as TlsMode)
                          }
                          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-fg focus:border-accent"
                        >
                          <option value="implicit">Implicit TLS</option>
                          <option value="starttls">STARTTLS</option>
                          <option value="none">None</option>
                        </select>
                      </div>
                    </div>

                    <CertSwitch
                      checked={imapAcceptInvalidCerts}
                      onCheckedChange={setImapAcceptInvalidCerts}
                      label="Accept self-signed / invalid TLS certificates"
                      hint="Enable only for local bridges or private mail servers."
                    />

                    <ColorPicker value={color} onChange={setColor} />

                    <div className="flex justify-end border-t border-border pt-3">
                      <button
                        type="submit"
                        disabled={connectImap.isPending}
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectImap.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Connecting...
                          </>
                        ) : (
                          "Connect IMAP / SMTP"
                        )}
                      </button>
                    </div>
                  </form>
                )}

                {/* ── ON-PREMISE EXCHANGE (EWS) ── */}
                {selectedProvider === "exchange_ews" && (
                  <form onSubmit={handleConnectEws} className="space-y-4">
                    <label className="block space-y-1">
                      <span className="text-xs text-fg-muted">
                        EWS Endpoint URL or Server Domain
                      </span>
                      <input
                        type="text"
                        required
                        value={ewsEndpointUrl}
                        onChange={(e) => setEwsEndpointUrl(e.target.value)}
                        placeholder="https://mail.company.com/EWS/Exchange.asmx"
                        className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                      />
                      <span className="block text-[11px] text-fg-muted">
                        Bare domains (e.g. https://mail.company.com) auto-resolve to /EWS/Exchange.asmx. Supports Basic and NTLMv2 auth.
                      </span>
                    </label>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Email Address
                        </span>
                        <input
                          type="email"
                          required
                          value={ewsEmail}
                          onChange={(e) => setEwsEmail(e.target.value)}
                          placeholder="jane.doe@company.com"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Display Name (optional)
                        </span>
                        <input
                          type="text"
                          value={ewsDisplayName}
                          onChange={(e) => setEwsDisplayName(e.target.value)}
                          placeholder="Corporate Exchange"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Username (DOMAIN\user or email)
                        </span>
                        <input
                          type="text"
                          value={ewsUsername}
                          onChange={(e) => setEwsUsername(e.target.value)}
                          placeholder="CORP\jdoe"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-fg-muted">
                          Password
                        </span>
                        <input
                          type="password"
                          required
                          value={ewsPassword}
                          onChange={(e) => setEwsPassword(e.target.value)}
                          placeholder="Account password"
                          className="w-full rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted/60 focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    <CertSwitch
                      checked={ewsAcceptInvalidCerts}
                      onCheckedChange={setEwsAcceptInvalidCerts}
                      label="Accept self-signed TLS cert"
                      hint="Enable for internal Exchange servers using private CAs."
                    />

                    <ColorPicker value={color} onChange={setColor} />

                    <div className="flex justify-end border-t border-border pt-3">
                      <button
                        type="submit"
                        disabled={connectEws.isPending}
                        className="flex items-center gap-2 rounded-md bg-fg px-4 py-2 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {connectEws.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Connecting...
                          </>
                        ) : (
                          "Connect Exchange (EWS)"
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
