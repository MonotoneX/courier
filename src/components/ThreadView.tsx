import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Forward,
  ImageOff,
  Mail,
  MailOpen,
  Moon,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useAddTrustedSender,
  useArchiveThread,
  useSettings,
  useThreadMessages,
  useToggleStarred,
  useToggleUnread,
  useTrashThread,
  useTrustedSenders,
} from "@/lib/queries";
import {
  cleanAddressHeader,
  decodeHtmlEntities,
  escapeHtml,
  formatBytes,
  formatFullDate,
  formatSenderLabel,
  formatShortDate,
  getInitials,
  normalizeReplySubject,
  parseEmailList,
} from "@/lib/format";
import {
  AttachmentPreviewModal,
  isWebviewPreviewable,
} from "@/components/AttachmentPreviewModal";
import { useUiStore } from "@/store/uiStore";
import type {
  AttachmentMeta,
  AttachmentPreviewData,
  MessageDetail,
} from "@/types/courier";

function sanitizeEmailHtml(
  rawHtml: string,
  blockRemoteImages: boolean,
): { html: string; blockedRemote: boolean } {
  let blockedRemote = false;

  const clean = DOMPurify.sanitize(rawHtml, {
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "meta", "link"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
    ALLOW_DATA_ATTR: false,
  });

  if (!blockRemoteImages) {
    return { html: clean, blockedRemote: false };
  }

  const doc = new DOMParser().parseFromString(clean, "text/html");
  const isRemoteUrl = (val: string) => /^(https?:)?\/\//i.test(val.trim());

  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    const srcset = img.getAttribute("srcset") ?? "";
    if (isRemoteUrl(src) || isRemoteUrl(srcset)) {
      blockedRemote = true;
      img.removeAttribute("src");
      img.removeAttribute("srcset");
      img.setAttribute(
        "alt",
        img.getAttribute("alt") || "[Remote image blocked]",
      );
      img.setAttribute(
        "style",
        "display:inline-block;padding:2px 6px;border:1px dashed #666;border-radius:4px;font-size:11px;color:#888;",
      );
    }
  });

  doc.querySelectorAll("[background]").forEach((el) => {
    const bg = el.getAttribute("background") ?? "";
    if (isRemoteUrl(bg)) {
      blockedRemote = true;
      el.removeAttribute("background");
    }
  });

  doc.querySelectorAll("[style]").forEach((el) => {
    const style = el.getAttribute("style") ?? "";
    if (/url\s*\(\s*['"]?\s*(https?:)?\/\//i.test(style)) {
      blockedRemote = true;
      el.setAttribute(
        "style",
        style.replace(/url\s*\([^)]*\)/gi, "none"),
      );
    }
  });

  return { html: doc.body.innerHTML, blockedRemote };
}

/**
 * Detects newsletters and styled HTML emails that assume a light background
 * (tables, explicit backgrounds/bgcolor, style blocks, or inline color styling).
 */
function isRichStyledHtml(html: string): boolean {
  return /(<table\b|<style\b|background-color\s*:|bgcolor\s*=|background\s*:)/i.test(
    html,
  );
}

function AutoHeightEmailFrame({
  title,
  srcDoc,
  renderDark,
}: {
  title: string;
  srcDoc: string;
  renderDark: boolean;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(260);

  const measure = () => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!doc) return;
    const h = Math.max(
      doc.body?.scrollHeight ?? 0,
      doc.documentElement?.scrollHeight ?? 0,
      120,
    );
    setHeight(h + 8);
  };

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let ro: ResizeObserver | null = null;

    const onLoad = () => {
      measure();
      const doc = iframe.contentDocument;
      if (!doc?.body) return;
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(() => measure());
        ro.observe(doc.body);
      }
      doc.querySelectorAll("img").forEach((img) => {
        if (!img.complete) {
          img.addEventListener("load", measure, { once: true });
          img.addEventListener("error", measure, { once: true });
        }
      });
    };

    iframe.addEventListener("load", onLoad);
    return () => {
      iframe.removeEventListener("load", onLoad);
      ro?.disconnect();
    };
  }, [srcDoc]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      scrolling="no"
      srcDoc={srcDoc}
      style={{ height: `${height}px` }}
      className={`block w-full border-0 ${
        renderDark
          ? "bg-[#0a0a0a]"
          : "rounded-md bg-white shadow-sm ring-1 ring-black/10"
      }`}
    />
  );
}

function buildIframeSrcDoc(
  sanitizedHtml: string,
  renderDark: boolean,
  readingFontSize: number,
): string {
  const bg = renderDark ? "#0a0a0a" : "#ffffff";
  const fg = renderDark ? "#f4f4f5" : "#18181b";
  const muted = renderDark ? "#a1a1aa" : "#52525b";
  const border = renderDark ? "#27272a" : "#e4e4e7";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<base target="_blank" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 18px 20px;
    background: ${bg};
    color: ${fg};
    font-family: "Inter", "Geist", "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: ${readingFontSize}px;
    font-weight: 400;
    line-height: 1.65;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    color-scheme: ${renderDark ? "dark" : "light"};
  }
  a { color: #0070f3; }
  img { max-width: 100%; height: auto; }
  pre, code {
    font-family: "Geist Mono", "JetBrains Mono", ui-monospace, monospace;
    font-size: 0.9em;
    white-space: pre-wrap;
  }
  blockquote {
    margin: 0.75em 0;
    padding-left: 0.9em;
    border-left: 2px solid ${border};
    color: ${muted};
  }
  table { max-width: 100% !important; }
  hr { border: none; border-top: 1px solid ${border}; }
</style>
</head>
<body>${sanitizedHtml}</body>
</html>`;
}

function buildQuotedHtml(msg: MessageDetail): string {
  const header = `<p>On ${escapeHtml(formatFullDate(msg.receivedAt))}, ${escapeHtml(
    formatSenderLabel(msg.fromName, msg.fromEmail),
  )} &lt;${escapeHtml(msg.fromEmail)}&gt; wrote:</p>`;
  const body =
    msg.bodyHtml ??
    `<pre style="white-space:pre-wrap;">${escapeHtml(msg.bodyText ?? msg.snippet)}</pre>`;
  return `<br/>${header}<blockquote>${body}</blockquote>`;
}

export function ThreadView({
  overrideThread,
}: {
  overrideThread?: { accountId: string; threadId: string } | null;
} = {}) {
  const storeSelectedThread = useUiStore((s) => s.selectedThread);
  const selectedThread = overrideThread ?? storeSelectedThread;
  const setSelectedThread = useUiStore((s) => s.setSelectedThread);
  const openThreadTab = useUiStore((s) => s.openThreadTab);
  const openComposer = useUiStore((s) => s.openComposer);
  const showToast = useUiStore((s) => s.showToast);

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const { data: accounts = [] } = useAccounts();
  const { data: trustedSenders = [] } = useTrustedSenders();
  const addTrustedSender = useAddTrustedSender();

  const toggleUnread = useToggleUnread();
  const toggleStarred = useToggleStarred();
  const archiveThread = useArchiveThread();
  const trashThread = useTrashThread();

  const messagesQuery = useThreadMessages(
    selectedThread?.accountId ?? null,
    selectedThread?.threadId ?? null,
  );
  const messages = messagesQuery.data ?? [];

  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [allowedOnceMap, setAllowedOnceMap] = useState<Record<string, boolean>>(
    {},
  );
  const [forceDarkMap, setForceDarkMap] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<AttachmentPreviewData | null>(
    null,
  );
  const [previewTarget, setPreviewTarget] = useState<{
    msg: MessageDetail;
    att: AttachmentMeta;
  } | null>(null);
  const autoMarkedRef = useRef<string | null>(null);

  const threadKey = selectedThread
    ? `${selectedThread.accountId}:${selectedThread.threadId}`
    : null;

  // Auto mark-as-read when opening an unread thread
  useEffect(() => {
    if (!selectedThread || !threadKey || messages.length === 0) return;
    if (autoMarkedRef.current === threadKey) return;
    autoMarkedRef.current = threadKey;

    const hasUnread = messages.some((m) => m.unread);
    if (hasUnread) {
      toggleUnread.mutate({
        accountId: selectedThread.accountId,
        threadId: selectedThread.threadId,
        unread: false,
      });
    }
  }, [selectedThread, threadKey, messages, toggleUnread]);

  const trustedSet = useMemo(
    () => new Set(trustedSenders.map((s) => s.toLowerCase())),
    [trustedSenders],
  );

  const isDarkTheme = useMemo(() => {
    if (settings.theme === "dark") return true;
    if (settings.theme === "light") return false;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
  }, [settings.theme]);

  if (!selectedThread) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-bg p-8 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-fg-muted">
          <Mail className="h-5 w-5" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-fg">
          Select a conversation
        </h3>
        <p className="mt-1 max-w-xs text-xs text-fg-muted">
          Choose a thread from the list to read it, or press{" "}
          <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[0.7rem] text-fg">
            C
          </kbd>{" "}
          to compose a new message.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-[0.7rem] text-fg-muted">
          <span>
            <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-fg">
              j / k
            </kbd>{" "}
            navigate
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-fg">
              e
            </kbd>{" "}
            archive
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-fg">
              Ctrl+K
            </kbd>{" "}
            commands
          </span>
        </div>
      </main>
    );
  }

  const latestMessage = messages[messages.length - 1] ?? null;
  const anyStarred = messages.some((m) => m.starred);
  const anyUnread = messages.some((m) => m.unread);
  const threadSubject = latestMessage?.subject || "(No subject)";
  const receivingAccount = accounts.find(
    (a) => a.id === selectedThread.accountId,
  );

  const startReply = (mode: "reply" | "replyAll" | "forward", msg: MessageDetail) => {
    if (mode === "forward") {
      openComposer({
        mode: "forward",
        accountId: msg.accountId,
        to: "",
        cc: "",
        subject: normalizeReplySubject(msg.subject, "Fwd:"),
        inReplyTo: null,
        quotedHtml: buildQuotedHtml(msg),
      });
      return;
    }

    const ownEmail = receivingAccount?.email.toLowerCase() ?? "";
    let cc = "";
    if (mode === "replyAll") {
      const allRecipients = [
        ...parseEmailList(msg.toAddrs),
        ...parseEmailList(msg.ccAddrs),
      ]
        .map((a) => a.email)
        .filter(
          (email) =>
            email.toLowerCase() !== ownEmail &&
            email.toLowerCase() !== msg.fromEmail.toLowerCase(),
        );
      cc = Array.from(new Set(allRecipients)).join(", ");
    }

    openComposer({
      mode,
      accountId: msg.accountId,
      to: msg.fromEmail,
      cc,
      subject: normalizeReplySubject(msg.subject, "Re:"),
      inReplyTo: msg.remoteId,
      quotedHtml: buildQuotedHtml(msg),
    });
  };

  const handleOpenAttachment = async (
    msg: MessageDetail,
    att: AttachmentMeta,
  ) => {
    setDownloadingId(att.id);
    try {
      if (isWebviewPreviewable(att.filename, att.contentType)) {
        const data = await api.getAttachmentPreview(
          msg.accountId,
          msg.remoteFolderId,
          msg.remoteId,
          att.remoteId,
          att.filename,
        );
        setPreviewTarget({ msg, att });
        setPreviewData(data);
      } else {
        const savedPath = await api.downloadAttachment(
          msg.accountId,
          msg.remoteFolderId,
          msg.remoteId,
          att.remoteId,
          att.filename,
        );
        showToast(`Saved ${att.filename} to ${savedPath}`, "success");
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to open attachment",
        "error",
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadAttachment = async (
    msg: MessageDetail,
    att: AttachmentMeta,
  ) => {
    setDownloadingId(att.id);
    try {
      const savedPath = await api.downloadAttachment(
        msg.accountId,
        msg.remoteFolderId,
        msg.remoteId,
        att.remoteId,
        att.filename,
      );
      showToast(`Saved ${att.filename} to ${savedPath}`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to download attachment",
        "error",
      );
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-bg">
      {/* Top action bar */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-[1.05rem] font-semibold tracking-tight text-fg">
            {decodeHtmlEntities(threadSubject)}
          </h1>
          {messages.length > 1 && (
            <span className="shrink-0 rounded-full border border-border bg-surface px-2 py-0.5 font-mono text-[0.68rem] text-fg-muted">
              {messages.length}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!overrideThread && selectedThread && (
            <button
              type="button"
              onClick={() =>
                openThreadTab({
                  accountId: selectedThread.accountId,
                  threadId: selectedThread.threadId,
                  title: decodeHtmlEntities(threadSubject),
                })
              }
              title="Open conversation in new tab"
              className="rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
          {latestMessage && (
            <>
              <button
                type="button"
                onClick={() => startReply("reply", latestMessage)}
                title="Reply"
                className="flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
              >
                <Reply className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Reply</span>
              </button>
              <button
                type="button"
                onClick={() => startReply("replyAll", latestMessage)}
                title="Reply All"
                className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
              >
                <ReplyAll className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => startReply("forward", latestMessage)}
                title="Forward"
                className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
              >
                <Forward className="h-3.5 w-3.5" />
              </button>
              <div className="mx-1 h-4 w-px bg-border" />
            </>
          )}

          <button
            type="button"
            onClick={() => {
              archiveThread.mutate(selectedThread, {
                onSuccess: () => {
                  showToast("Thread archived");
                  setSelectedThread(null);
                },
              });
            }}
            title="Archive (e)"
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <Archive className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              trashThread.mutate(selectedThread, {
                onSuccess: () => {
                  showToast("Moved to Trash");
                  setSelectedThread(null);
                },
              });
            }}
            title="Trash (#)"
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() =>
              toggleStarred.mutate({
                ...selectedThread,
                starred: !anyStarred,
              })
            }
            title={anyStarred ? "Unstar (s)" : "Star (s)"}
            className={`rounded-md p-1.5 transition-colors hover:bg-surface-2 ${
              anyStarred ? "text-amber-400" : "text-fg-muted hover:text-fg"
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${anyStarred ? "fill-amber-400" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() =>
              toggleUnread.mutate({
                ...selectedThread,
                unread: !anyUnread,
              })
            }
            title={anyUnread ? "Mark Read (u)" : "Mark Unread (u)"}
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            {anyUnread ? (
              <MailOpen className="h-3.5 w-3.5" />
            ) : (
              <Mail className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Messages stack */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {messagesQuery.isLoading ? (
          <div className="space-y-3">
            <div className="h-20 animate-pulse rounded-lg border border-border bg-surface" />
            <div className="h-72 animate-pulse rounded-lg border border-border bg-surface" />
          </div>
        ) : messages.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-6 text-center text-xs text-fg-muted">
            No messages found in this thread.
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isLast = idx === messages.length - 1;
            const isExpanded = expandedMap[msg.id] ?? (isLast || msg.unread);
            const senderLower = msg.fromEmail.toLowerCase();
            const shouldBlockImages =
              settings.blockRemoteImages &&
              !trustedSet.has(senderLower) &&
              !allowedOnceMap[msg.id];

            const sanitized =
              isExpanded && msg.bodyHtml
                ? sanitizeEmailHtml(msg.bodyHtml, shouldBlockImages)
                : null;

            const richHtml = sanitized ? isRichStyledHtml(sanitized.html) : false;
            const defaultDarkForMsg = isDarkTheme && !richHtml;
            const renderDark =
              forceDarkMap[msg.id] !== undefined
                ? forceDarkMap[msg.id]
                : defaultDarkForMsg;

            const iframeSrcDoc = sanitized
              ? buildIframeSrcDoc(
                  sanitized.html,
                  renderDark,
                  settings.readingFontSize,
                )
              : null;

            const cleanTo = cleanAddressHeader(msg.toAddrs);
            const cleanCc = cleanAddressHeader(msg.ccAddrs);
            const cleanSenderName = decodeHtmlEntities(
              formatSenderLabel(msg.fromName, msg.fromEmail),
            );
            const cleanSenderEmail = cleanAddressHeader(msg.fromEmail);
            const cleanSnippet = decodeHtmlEntities(msg.snippet);

            const visibleAttachments = msg.attachments.filter((a) => !a.isInline);

            return (
              <article
                key={msg.id}
                className="overflow-hidden rounded-lg border border-border bg-surface/50"
              >
                {/* Message header */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    setExpandedMap((prev) => ({
                      ...prev,
                      [msg.id]: !isExpanded,
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setExpandedMap((prev) => ({
                        ...prev,
                        [msg.id]: !isExpanded,
                      }));
                    }
                  }}
                  className="flex cursor-pointer items-start justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-surface"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface-2 font-mono text-xs font-semibold text-fg">
                      {getInitials(cleanSenderName, cleanSenderEmail)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-[0.92rem] font-semibold text-fg">
                          {cleanSenderName}
                        </span>
                        {cleanSenderEmail && (
                          <span className="truncate font-mono text-[0.78rem] text-fg-muted">
                            &lt;{cleanSenderEmail}&gt;
                          </span>
                        )}
                      </div>
                      {isExpanded ? (
                        <div className="mt-1 space-y-0.5 text-[0.8rem] text-fg-muted">
                          {cleanTo && (
                            <div className="truncate">
                              <span className="text-fg-muted/75">To: </span>
                              {cleanTo}
                            </div>
                          )}
                          {cleanCc && (
                            <div className="truncate">
                              <span className="text-fg-muted/75">Cc: </span>
                              {cleanCc}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="mt-0.5 truncate text-[0.82rem] text-fg-muted">
                          {cleanSnippet}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {(msg.hasAttachments || visibleAttachments.length > 0) && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[0.72rem] font-medium text-sky-400"
                        title="This message contains attachments"
                      >
                        <Paperclip className="h-3 w-3 shrink-0" />
                        <span>
                          {visibleAttachments.length > 0
                            ? visibleAttachments.length
                            : "Attachment"}
                        </span>
                      </span>
                    )}
                    <span
                      className="font-mono text-[0.76rem] tabular-nums text-fg-muted"
                      title={formatFullDate(msg.receivedAt)}
                    >
                      {isExpanded
                        ? formatFullDate(msg.receivedAt)
                        : formatShortDate(msg.receivedAt)}
                    </span>
                    {isExpanded && iframeSrcDoc && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setForceDarkMap((prev) => ({
                            ...prev,
                            [msg.id]: !renderDark,
                          }));
                        }}
                        title={
                          renderDark
                            ? "Switch email to light background"
                            : "Switch email to dark background"
                        }
                        className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                      >
                        {renderDark ? (
                          <Sun className="h-3.5 w-3.5" />
                        ) : (
                          <Moon className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    {isExpanded && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          startReply("reply", msg);
                        }}
                        title="Reply to this message"
                        className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                      >
                        <Reply className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 text-fg-muted" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-fg-muted" />
                    )}
                  </div>
                </div>

                {/* Expanded message body */}
                {isExpanded && (
                  <div className="border-t border-border bg-bg">
                    {/* Remote images blocked banner */}
                    {sanitized?.blockedRemote && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2 text-xs">
                        <div className="flex items-center gap-2 text-fg-muted">
                          <ImageOff className="h-3.5 w-3.5 text-fg" />
                          <span>Remote images blocked</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setAllowedOnceMap((prev) => ({
                                ...prev,
                                [msg.id]: true,
                              }))
                            }
                            className="rounded-md border border-border bg-bg px-2.5 py-1 text-[0.72rem] font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
                          >
                            Load once
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              addTrustedSender.mutate(msg.fromEmail, {
                                onSuccess: () =>
                                  showToast(
                                    `Always allowing images from ${msg.fromEmail}`,
                                    "success",
                                  ),
                              })
                            }
                            className="flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-[0.72rem] font-medium text-bg transition-opacity hover:opacity-90"
                          >
                            <ShieldCheck className="h-3 w-3" />
                            Always allow sender
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Body */}
                    <div className={renderDark ? "p-0" : "p-3 bg-surface/40"}>
                      {iframeSrcDoc ? (
                        <AutoHeightEmailFrame
                          title={`Message ${msg.id}`}
                          srcDoc={iframeSrcDoc}
                          renderDark={renderDark}
                        />
                      ) : (
                        <pre
                          className="p-4 whitespace-pre-wrap font-sans leading-relaxed text-fg"
                          style={{ fontSize: `${settings.readingFontSize}px` }}
                        >
                          {decodeHtmlEntities(
                            msg.bodyText || msg.snippet || "(Empty message)",
                          )}
                        </pre>
                      )}
                    </div>

                    {/* Attachments */}
                    {visibleAttachments.length > 0 && (
                      <div className="border-t border-border bg-surface/50 px-4 py-3">
                        <div className="mb-2 flex items-center gap-1.5 text-[0.72rem] font-medium uppercase tracking-wider text-sky-400">
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>
                            {visibleAttachments.length} Attachment
                            {visibleAttachments.length > 1 ? "s" : ""}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {visibleAttachments.map((att) => {
                            const canPreview = isWebviewPreviewable(
                              att.filename,
                              att.contentType,
                            );
                            return (
                              <div
                                key={att.id}
                                className="flex items-center overflow-hidden rounded-md border border-sky-500/25 bg-bg transition-colors hover:border-sky-400/50"
                              >
                                <button
                                  type="button"
                                  disabled={downloadingId === att.id}
                                  onClick={() =>
                                    void handleOpenAttachment(msg, att)
                                  }
                                  title={
                                    canPreview
                                      ? `Preview ${att.filename}`
                                      : `Download ${att.filename}`
                                  }
                                  className="flex items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-surface-2 disabled:opacity-60"
                                >
                                  {canPreview ? (
                                    <Eye className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="max-w-[14rem] truncate font-medium text-fg">
                                      {att.filename}
                                    </div>
                                    <div className="font-mono text-[0.68rem] text-fg-muted">
                                      {formatBytes(att.sizeBytes)}
                                      {canPreview ? " · Preview" : " · Download"}
                                    </div>
                                  </div>
                                </button>
                                {canPreview && (
                                  <button
                                    type="button"
                                    disabled={downloadingId === att.id}
                                    onClick={() =>
                                      void handleDownloadAttachment(msg, att)
                                    }
                                    title={`Download ${att.filename}`}
                                    className="border-l border-border px-2 py-2.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-60"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      <AttachmentPreviewModal
        preview={previewData}
        onClose={() => {
          setPreviewData(null);
          setPreviewTarget(null);
        }}
        onOpenExternal={() => {
          if (previewTarget) {
            void handleDownloadAttachment(previewTarget.msg, previewTarget.att);
          }
        }}
      />
    </main>
  );
}
