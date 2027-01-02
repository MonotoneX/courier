import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import DOMPurify from "dompurify";
import {
  Archive,
  ArrowLeft,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Code,
  Download,
  ExternalLink,
  Eye,
  FileDown,
  FolderInput,
  Forward,
  ImageOff,
  Mail,
  MailOpen,
  Moon,
  Paperclip,
  Pencil,
  Printer,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useAddTrustedSender,
  useBulkThreadAction,
  useDeleteThreadPermanently,
  useFolders,
  useMarkThreadSpam,
  useMoveThread,
  useSchedulePendingThreadAction,
  useSettings,
  useSnoozeThread,
  useThreadMessages,
  useToggleStarred,
  useToggleUnread,
  useTrustedSenders,
} from "@/lib/queries";
import { ConfirmDialog } from "@/components/ConfirmDialog";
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
  type InlineImagePreviewData,
  type PreviewModalData,
} from "@/components/AttachmentPreviewModal";
import {
  adaptEmailHtmlForTheme,
  DARK_EMAIL_BG_HEX,
  DARK_EMAIL_BORDER_HEX,
  DARK_EMAIL_FG_HEX,
  DARK_EMAIL_LINK_HEX,
  DARK_EMAIL_MUTED_HEX,
  LIGHT_EMAIL_BG_HEX,
  LIGHT_EMAIL_BORDER_HEX,
  LIGHT_EMAIL_FG_HEX,
  LIGHT_EMAIL_LINK_HEX,
  LIGHT_EMAIL_MUTED_HEX,
} from "@/lib/emailTheme";
import { useIsDarkTheme } from "@/lib/theme";
import { useUiStore } from "@/store/uiStore";
import type {
  AttachmentMeta,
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

  doc.querySelectorAll("source[srcset]").forEach((el) => {
    const srcset = el.getAttribute("srcset") ?? "";
    if (isRemoteUrl(srcset)) {
      blockedRemote = true;
      el.removeAttribute("srcset");
    }
  });

  doc.querySelectorAll("video[poster]").forEach((el) => {
    const poster = el.getAttribute("poster") ?? "";
    if (isRemoteUrl(poster)) {
      blockedRemote = true;
      el.removeAttribute("poster");
    }
  });

  doc.querySelectorAll("svg image").forEach((el) => {
    const href = el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
    if (isRemoteUrl(href)) {
      blockedRemote = true;
      el.removeAttribute("href");
      el.removeAttribute("xlink:href");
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
        style.replace(/url\s*\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, "none"),
      );
    }
  });

  doc.querySelectorAll("style").forEach((styleEl) => {
    const css = styleEl.textContent ?? "";
    let next = css;
    if (/@import\b/i.test(next)) {
      blockedRemote = true;
      next = next.replace(/@import\b[^;]*;?/gi, "");
    }
    if (/url\s*\(\s*['"]?\s*(https?:)?\/\//i.test(next)) {
      blockedRemote = true;
      next = next.replace(/url\s*\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, "none");
    }
    if (next !== css) {
      styleEl.textContent = next;
    }
  });

  const headStyles = Array.from(doc.head.querySelectorAll("style"))
    .map((el) => el.outerHTML)
    .join("");
  return { html: `${headStyles}${doc.body.innerHTML}`, blockedRemote };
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

function deriveInlineImageMeta(img: HTMLImageElement): {
  filename: string;
  contentType: string;
} {
  const src = img.currentSrc || img.getAttribute("src") || "";
  let contentType = "image/*";
  let ext = "png";

  const dataMatch = src.match(/^data:(image\/[a-z0-9.+-]+);/i);
  if (dataMatch) {
    contentType = dataMatch[1].toLowerCase();
    const subtype = contentType.split("/")[1]?.split("+")[0] ?? "png";
    ext = subtype === "jpeg" ? "jpg" : subtype;
  } else {
    try {
      const url = new URL(src);
      const seg = url.pathname.split("/").filter(Boolean).pop();
      if (seg) {
        const cleanSeg = decodeURIComponent(seg);
        const dotIdx = cleanSeg.lastIndexOf(".");
        if (dotIdx > 0 && dotIdx < cleanSeg.length - 1) {
          const parsedExt = cleanSeg.slice(dotIdx + 1).toLowerCase();
          if (/^[a-z0-9]{2,5}$/.test(parsedExt)) {
            ext = parsedExt;
            contentType = `image/${parsedExt === "jpg" ? "jpeg" : parsedExt}`;
          }
          return { filename: cleanSeg, contentType };
        }
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  const alt = (img.getAttribute("alt") ?? "").trim();
  if (alt && alt !== "[Remote image blocked]" && alt.length <= 80) {
    const safeAlt = alt.replace(/[/\\:*?"<>|]+/g, "-").trim();
    if (safeAlt) {
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(safeAlt);
      return { filename: hasExt ? safeAlt : `${safeAlt}.${ext}`, contentType };
    }
  }

  return { filename: `inline-image.${ext}`, contentType };
}

/**
 * Renders DOMPurify-sanitized HTML email inside an isolated Shadow DOM root.
 * Avoids WebKitGTK's software-composited iframe scroll jitter (especially with
 * inline photos under WEBKIT_DISABLE_DMABUF_RENDERER=1) while keeping email CSS
 * completely isolated from Courier's UI styles.
 */
function ShadowEmailBody({
  sanitizedHtml,
  renderDark,
  framedLight,
  readingFontSize,
  onPreviewInlineImage,
}: {
  sanitizedHtml: string;
  renderDark: boolean;
  framedLight: boolean;
  readingFontSize: number;
  onPreviewInlineImage?: (img: InlineImagePreviewData) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onPreviewRef = useRef(onPreviewInlineImage);
  onPreviewRef.current = onPreviewInlineImage;
  const adaptedHtml = useMemo(
    () => adaptEmailHtmlForTheme(sanitizedHtml, renderDark),
    [sanitizedHtml, renderDark],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });

    const bg = renderDark ? DARK_EMAIL_BG_HEX : LIGHT_EMAIL_BG_HEX;
    const fg = renderDark ? DARK_EMAIL_FG_HEX : LIGHT_EMAIL_FG_HEX;
    const muted = renderDark ? DARK_EMAIL_MUTED_HEX : LIGHT_EMAIL_MUTED_HEX;
    const border = renderDark ? DARK_EMAIL_BORDER_HEX : LIGHT_EMAIL_BORDER_HEX;
    const link = renderDark ? DARK_EMAIL_LINK_HEX : LIGHT_EMAIL_LINK_HEX;

    shadow.innerHTML = `<style>
  :host {
    display: block;
    contain: content;
    color-scheme: ${renderDark ? "dark" : "light"};
  }
  .email-root {
    margin: 0;
    padding: 18px 20px;
    background: ${bg};
    color: ${fg};
    font-family: "Geist Variable", "Geist", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: ${readingFontSize}px;
    font-weight: 400;
    line-height: 1.65;
    max-width: 100%;
    overflow-x: auto;
    word-wrap: break-word;
    overflow-wrap: anywhere;
  }
  .email-root *, .email-root *::before, .email-root *::after {
    box-sizing: border-box;
  }
  .email-root a { color: ${link}; }
  .email-root img {
    max-width: 100%;
    height: auto;
  }
  .email-root img[data-courier-previewable="true"] {
    cursor: zoom-in;
    transition: opacity 120ms ease;
  }
  .email-root img[data-courier-previewable="true"]:hover {
    opacity: 0.92;
  }
  .email-root pre, .email-root code {
    font-family: "Geist Mono Variable", "Geist Mono", ui-monospace, monospace;
    font-size: 0.9em;
    white-space: pre-wrap;
  }
  .email-root blockquote {
    margin: 0.75em 0;
    padding-left: 0.9em;
    border-left: 2px solid ${border};
    color: ${muted};
  }
  .email-root table { max-width: 100% !important; }
  .email-root hr { border: none; border-top: 1px solid ${border}; }
</style><div class="email-root">${adaptedHtml}</div>`;

    const isPreviewableImage = (img: HTMLImageElement): boolean => {
      const src = img.getAttribute("src")?.trim();
      if (!src) return false;
      if (img.closest("a[href]")) return false;
      const w = img.naturalWidth || img.clientWidth;
      const h = img.naturalHeight || img.clientHeight;
      return w >= 32 && h >= 32;
    };

    const markIfPreviewable = (img: HTMLImageElement) => {
      if (isPreviewableImage(img)) {
        img.setAttribute("data-courier-previewable", "true");
        if (!img.getAttribute("title")) {
          img.setAttribute("title", "Click to preview image");
        }
      }
    };

    // Ensure all links open externally and images decode asynchronously
    shadow.querySelectorAll("a").forEach((a) => {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    });
    shadow.querySelectorAll("img").forEach((img) => {
      img.setAttribute("decoding", "async");
      img.setAttribute("loading", "lazy");
      if (img.complete) {
        markIfPreviewable(img);
      } else {
        img.addEventListener("load", () => markIfPreviewable(img), { once: true });
      }
    });

    const handleShadowClick = (e: Event) => {
      const target = e.target;
      if (target instanceof Element) {
        const anchor = target.closest("a[href]");
        if (anchor) {
          const href = anchor.getAttribute("href")?.trim();
          if (href) {
            e.preventDefault();
            e.stopPropagation();
            if (href.toLowerCase().startsWith("mailto:")) {
              const rawTo = decodeURIComponent(href.slice(7).split("?")[0] ?? "");
              useUiStore.getState().openComposer({
                mode: "new",
                to: rawTo,
              });
            } else if (/^https?:\/\//i.test(href)) {
              void api.openExternalUrl(href);
            }
          }
          return;
        }
      }
      if (!(target instanceof HTMLImageElement)) return;
      if (!isPreviewableImage(target)) return;
      const src = target.currentSrc || target.getAttribute("src") || "";
      if (!src) return;
      e.preventDefault();
      e.stopPropagation();
      const { filename, contentType } = deriveInlineImageMeta(target);
      onPreviewRef.current?.({
        kind: "inline-image",
        filename,
        contentType,
        src,
      });
    };
    shadow.addEventListener("click", handleShadowClick);

    // Normalize small body font sizes (e.g. Zoho's `10pt`/`13px` or Outlook/Exchange's
    // `11pt`/`12pt` in `<style>` blocks and inline styles) so they respect Courier's
    // Reading Pane Font Size while preserving headings and fine print.
    // Replace with `${readingFontSize}px` rather than removing `font-size` so elements
    // inside MJML/HubSpot layout wrappers (`td { font-size: 0px }`) never inherit `0px`.
    const rootEl = shadow.querySelector(".email-root");
    if (rootEl) {
      rootEl.querySelectorAll("style").forEach((styleEl) => {
        const css = styleEl.textContent;
        if (!css) return;
        const next = css.replace(
          /font-size\s*:\s*([0-9]*\.?[0-9]+)\s*(pt|px)\s*(!important)?\s*;?/gi,
          (match, numStr: string, unit: string, important?: string) => {
            const val = parseFloat(numStr);
            if (Number.isNaN(val)) return match;
            const px = unit.toLowerCase() === "pt" ? val * (96 / 72) : val;
            if (px >= 10 && px <= 16 && readingFontSize > px) {
              const suffix = important ? " !important" : "";
              const semi = match.trimEnd().endsWith(";") ? ";" : "";
              return `font-size: ${readingFontSize}px${suffix}${semi}`;
            }
            return match;
          },
        );
        if (next !== css) {
          styleEl.textContent = next;
        }
      });

      rootEl.querySelectorAll<HTMLElement>("font[size]").forEach((el) => {
        const sizeAttr = Number(el.getAttribute("size"));
        if (!Number.isNaN(sizeAttr) && sizeAttr <= 3) {
          el.removeAttribute("size");
          if (!el.style.fontSize) {
            el.style.setProperty("font-size", `${readingFontSize}px`);
          }
        }
      });

      rootEl.querySelectorAll<HTMLElement>("[style]").forEach((el) => {
        const raw = el.style.fontSize?.trim().toLowerCase();
        if (!raw) return;
        let px: number | null = null;
        if (raw.endsWith("pt")) {
          const val = parseFloat(raw);
          if (!Number.isNaN(val)) px = val * (96 / 72);
        } else if (raw.endsWith("px")) {
          const val = parseFloat(raw);
          if (!Number.isNaN(val)) px = val;
        } else if (
          raw === "xx-small" ||
          raw === "x-small" ||
          raw === "small" ||
          raw === "smaller"
        ) {
          px = 12;
        }
        if (px !== null && px >= 10 && px <= 16 && readingFontSize > px) {
          const priority = el.style.getPropertyPriority("font-size");
          el.style.setProperty("font-size", `${readingFontSize}px`, priority);
        }
      });
    }

    return () => {
      shadow.removeEventListener("click", handleShadowClick);
    };
  }, [adaptedHtml, renderDark, readingFontSize]);

  return (
    <div
      ref={hostRef}
      className={`w-full overflow-hidden ${
        renderDark
          ? "bg-[#1a1a1d]"
          : framedLight
            ? "rounded-md border border-border bg-white"
            : "bg-white"
      }`}
    />
  );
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
  const selectedThreads = useUiStore((s) => s.selectedThreads);
  const selectedFolderId = useUiStore((s) => s.selectedFolderId);
  const selectedFolderRole = useUiStore((s) => s.selectedFolderRole);
  const starredOnly = useUiStore((s) => s.starredOnly);
  const isMultiSelecting = !overrideThread && selectedThreads.length > 1;
  const selectedThread = isMultiSelecting
    ? null
    : (overrideThread ?? storeSelectedThread);
  const setSelectedThread = useUiStore((s) => s.setSelectedThread);
  const clearSelection = useUiStore((s) => s.clearSelection);
  const activeTabId = useUiStore((s) => s.activeTabId);
  const closeTab = useUiStore((s) => s.closeTab);
  const openThreadTab = useUiStore((s) => s.openThreadTab);
  const openComposer = useUiStore((s) => s.openComposer);
  const showToast = useUiStore((s) => s.showToast);

  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(selectedThread?.accountId ?? null);
  const { data: trustedSenders = [] } = useTrustedSenders();
  const addTrustedSender = useAddTrustedSender();

  const toggleUnread = useToggleUnread();
  const toggleStarred = useToggleStarred();
  const schedulePendingThreadAction = useSchedulePendingThreadAction();
  const moveThread = useMoveThread();
  const markThreadSpam = useMarkThreadSpam();
  const deleteThreadPermanently = useDeleteThreadPermanently();
  const snoozeThread = useSnoozeThread();
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState(false);
  const [sourceModalMessage, setSourceModalMessage] =
    useState<MessageDetail | null>(null);
  const bulkThreadAction = useBulkThreadAction();

  const messagesQuery = useThreadMessages(
    selectedThread?.accountId ?? null,
    selectedThread?.threadId ?? null,
  );
  const rawMessages = messagesQuery.data ?? [];

  // When viewing a non-Inbox folder (e.g. Sent, Drafts, Trash, Spam), show only
  // messages belonging to that folder rather than received Inbox messages in the thread.
  const messages = useMemo(() => {
    if (overrideThread || starredOnly || rawMessages.length <= 1) {
      return rawMessages;
    }

    if (selectedFolderId) {
      const folder = folders.find((f) => f.id === selectedFolderId);
      if (folder?.role === "inbox") {
        return rawMessages;
      }
      const inFolder = rawMessages.filter((m) => m.folderId === selectedFolderId);
      return inFolder.length > 0 ? inFolder : rawMessages;
    }

    if (selectedFolderRole && selectedFolderRole !== "inbox") {
      const matchingFolderIds = new Set(
        folders
          .filter((f) => f.role === selectedFolderRole)
          .map((f) => f.id),
      );
      if (matchingFolderIds.size > 0) {
        const inRole = rawMessages.filter((m) =>
          matchingFolderIds.has(m.folderId),
        );
        return inRole.length > 0 ? inRole : rawMessages;
      }
    }

    return rawMessages;
  }, [
    overrideThread,
    starredOnly,
    rawMessages,
    selectedFolderId,
    selectedFolderRole,
    folders,
  ]);

  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [allowedOnceMap, setAllowedOnceMap] = useState<Record<string, boolean>>(
    {},
  );
  const [forceDarkMap, setForceDarkMap] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<PreviewModalData | null>(
    null,
  );
  const [previewTarget, setPreviewTarget] = useState<{
    msg: MessageDetail;
    att: AttachmentMeta;
  } | null>(null);
  const handlePreviewInlineImage = useCallback((img: InlineImagePreviewData) => {
    setPreviewTarget(null);
    setPreviewData(img);
  }, []);
  const attachmentSectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollToAttachments = useCallback(
    (msgId: string, currentlyExpanded: boolean) => {
      const scrollNow = () => {
        attachmentSectionRefs.current[msgId]?.scrollIntoView({
          behavior: "smooth",
          block: "end",
        });
      };
      if (!currentlyExpanded) {
        setExpandedMap((prev) => ({ ...prev, [msgId]: true }));
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(scrollNow);
        });
      } else {
        scrollNow();
      }
    },
    [],
  );
  const autoMarkedRef = useRef<string | null>(null);

  const threadKey = selectedThread
    ? `${selectedThread.accountId}:${selectedThread.threadId}`
    : null;

  // Auto mark-as-read when opening an unread thread
  useEffect(() => {
    if (!selectedThread || !threadKey) {
      autoMarkedRef.current = null;
      return;
    }
    if (messages.length === 0) return;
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

  const isDarkTheme = useIsDarkTheme(settings.theme);

  const handleCloseThread = () => {
    if (overrideThread) {
      closeTab(activeTabId);
    } else {
      setSelectedThread(null);
    }
  };

  // Keyboard shortcuts for open thread: Esc (close), r (Reply), a (Reply All), f (Forward)
  useEffect(() => {
    if (!selectedThread) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      if (el instanceof HTMLElement) {
        const tag = el.tagName.toLowerCase();
        if (
          tag === "input" ||
          tag === "textarea" ||
          tag === "select" ||
          el.isContentEditable
        ) {
          return;
        }
      }
      const store = useUiStore.getState();
      if (
        store.commandPaletteOpen ||
        store.accountWizardOpen ||
        store.mobileSidebarOpen ||
        previewData ||
        sourceModalMessage
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (overrideThread) {
          store.closeTab(store.activeTabId);
        } else {
          store.setSelectedThread(null);
        }
        return;
      }
      const lastMsg = messages[messages.length - 1];
      if (!lastMsg || selectedThread.threadId.startsWith("local-draft:")) return;
      const lower = e.key.toLowerCase();
      if (lower === "r") {
        e.preventDefault();
        startReply("reply", lastMsg);
      } else if (lower === "a") {
        e.preventDefault();
        startReply("replyAll", lastMsg);
      } else if (lower === "f") {
        e.preventDefault();
        startReply("forward", lastMsg);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Clear per-message overrides whenever the global theme or email dark-mode preference changes
  useEffect(() => {
    setForceDarkMap({});
  }, [settings.theme, settings.emailDarkMode]);

  if (isMultiSelecting) {
    const count = selectedThreads.length;
    const handleBulkUndo = (kind: "archive" | "trash") => {
      const targets = [...selectedThreads];
      schedulePendingThreadAction.mutate(
        {
          kind,
          label:
            kind === "archive"
              ? `${targets.length} conversations archived`
              : `${targets.length} conversations moved to Trash`,
          threads: targets,
        },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
      clearSelection();
    };

    const handleBulkDirect = (
      action: "mark_read" | "mark_unread" | "star" | "unstar",
    ) => {
      bulkThreadAction.mutate(
        { threads: [...selectedThreads], action },
        {
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : String(err),
              "error",
            ),
        },
      );
    };

    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-bg p-6 sm:p-8 text-center">
        <div
          aria-hidden="true"
          className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/15 text-accent"
        >
          <CheckSquare className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-sm font-semibold tabular-nums text-fg">
          {count} conversations selected
        </h2>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-fg-muted">
          Choose a bulk action below, or press a shortcut to apply it to all
          selected conversations.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => handleBulkUndo("archive")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <Archive className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
            Archive
            <kbd className="ml-0.5 rounded border border-border bg-bg px-1 py-0.5 font-mono text-xs leading-none text-fg-muted">
              e
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => handleBulkUndo("trash")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:border-danger/50 hover:bg-danger/10"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Trash
            <kbd className="ml-0.5 rounded border border-border bg-bg px-1 py-0.5 font-mono text-xs leading-none text-fg-muted">
              #
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => handleBulkDirect("mark_read")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <MailOpen className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
            Mark read
          </button>

          <button
            type="button"
            onClick={() => handleBulkDirect("mark_unread")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <Mail className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
            Mark unread
          </button>

          <button
            type="button"
            onClick={() => handleBulkDirect("star")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <Star className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" aria-hidden="true" />
            Star
          </button>

          <button
            type="button"
            onClick={() => handleBulkDirect("unstar")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <Star className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
            Unstar
          </button>
        </div>

        <button
          type="button"
          onClick={clearSelection}
          className="mt-4 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:bg-surface hover:text-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          Clear selection
        </button>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3 text-xs text-fg-muted">
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              Ctrl+Click
            </kbd>{" "}
            toggle
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              Shift+Click
            </kbd>{" "}
            range
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              Ctrl+A
            </kbd>{" "}
            select all
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              Esc
            </kbd>{" "}
            clear
          </span>
        </div>
      </main>
    );
  }

  if (!selectedThread) {
    return (
      <main className="hidden flex-1 flex-col items-center justify-center bg-bg p-8 text-center md:flex">
        <div
          aria-hidden="true"
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-fg-muted"
        >
          <Mail className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-sm font-medium text-fg">
          Select a conversation
        </h2>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-fg-muted">
          Choose a thread from the list to read it, or press{" "}
          <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-fg">
            C
          </kbd>{" "}
          to compose a new message.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-xs text-fg-muted">
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              j / k
            </kbd>{" "}
            navigate
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              Ctrl / Shift+Click
            </kbd>{" "}
            multi-select
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
              e
            </kbd>{" "}
            archive
          </span>
          <span>
            <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-fg">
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
  const isDraftThread = Boolean(
    selectedThread.threadId.startsWith("local-draft:") ||
      (latestMessage &&
        folders.some(
          (f) => f.id === latestMessage.folderId && f.role === "drafts",
        )),
  );

  const handleEditDraft = async (msg: MessageDetail) => {
    const localDraftId = msg.remoteId.startsWith("local-draft:")
      ? msg.remoteId.slice("local-draft:".length)
      : null;

    if (localDraftId) {
      try {
        const record = await api.getLocalDraft(localDraftId);
        if (record) {
          openComposer({
            mode: "draft",
            draftId: record.draftId,
            accountId: record.accountId,
            to: record.to,
            cc: record.cc,
            bcc: record.bcc,
            subject: record.subject === "(No subject)" ? "" : record.subject,
            inReplyTo: record.inReplyTo,
            initialBodyHtml: record.bodyHtml,
            initialAttachments: record.attachments,
          });
          return;
        }
      } catch {
        // Fall through to opening from message details
      }
    }

    openComposer({
      mode: "draft",
      draftId: localDraftId,
      remoteDraftMessageId: localDraftId ? null : msg.remoteId,
      remoteDraftFolderId: localDraftId ? null : msg.remoteFolderId,
      accountId: msg.accountId,
      to: msg.toAddrs,
      cc: msg.ccAddrs,
      bcc: "",
      subject: msg.subject === "(No subject)" ? "" : msg.subject,
      inReplyTo: null,
      initialBodyHtml:
        msg.bodyHtml ??
        (msg.bodyText
          ? `<p>${escapeHtml(msg.bodyText).replaceAll("\n", "<br/>")}</p>`
          : ""),
    });
  };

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

    const dedupeEmails = (emails: string[]) => {
      const seen = new Set<string>();
      const result: string[] = [];
      for (const email of emails) {
        const key = email.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.push(email.trim());
      }
      return result;
    };

    const accountEmail = (
      receivingAccount?.email ??
      accounts.find((a) => a.id === msg.accountId)?.email ??
      ""
    ).toLowerCase();
    const isFromSelf =
      accountEmail !== "" && msg.fromEmail.trim().toLowerCase() === accountEmail;

    let to = msg.fromEmail;
    let cc = "";

    if (isFromSelf) {
      const originalTo = dedupeEmails(
        parseEmailList(msg.toAddrs)
          .map((a) => a.email)
          .filter((email) => email.toLowerCase() !== accountEmail),
      );
      to = originalTo.join(", ");

      if (mode === "replyAll") {
        const toSet = new Set(originalTo.map((e) => e.toLowerCase()));
        const originalCc = dedupeEmails(
          parseEmailList(msg.ccAddrs)
            .map((a) => a.email)
            .filter(
              (email) =>
                email.toLowerCase() !== accountEmail &&
                !toSet.has(email.toLowerCase()),
            ),
        );
        cc = originalCc.join(", ");
      }
    } else if (mode === "replyAll") {
      const fromLower = msg.fromEmail.trim().toLowerCase();
      const allRecipients = dedupeEmails(
        [...parseEmailList(msg.toAddrs), ...parseEmailList(msg.ccAddrs)]
          .map((a) => a.email)
          .filter(
            (email) =>
              email.toLowerCase() !== accountEmail &&
              email.toLowerCase() !== fromLower,
          ),
      );
      cc = allRecipients.join(", ");
    }

    openComposer({
      mode,
      accountId: msg.accountId,
      to,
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
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {!overrideThread && (
            <button
              type="button"
              onClick={() => setSelectedThread(null)}
              aria-label="Back to thread list"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg md:hidden"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-base font-semibold tracking-tight text-fg">
            {decodeHtmlEntities(threadSubject)}
          </h1>
          {messages.length > 1 && (
            <span
              aria-label={`${messages.length} messages in thread`}
              className="shrink-0 rounded-full border border-border bg-surface px-2 py-0.5 font-mono text-xs tabular-nums text-fg-muted"
            >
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
              aria-label="Open conversation in new tab"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          {latestMessage && isDraftThread && (
            <button
              type="button"
              onClick={() => void handleEditDraft(latestMessage)}
              title="Continue editing draft"
              aria-label="Edit draft"
              className="flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-bg transition-opacity hover:opacity-90"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Edit Draft</span>
            </button>
          )}
          {latestMessage && !isDraftThread && (
            <>
              <button
                type="button"
                onClick={() => startReply("reply", latestMessage)}
                title="Reply to latest message"
                aria-label="Reply to latest message"
                className="flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
              >
                <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Reply</span>
              </button>
              <button
                type="button"
                onClick={() => startReply("replyAll", latestMessage)}
                title="Reply All to latest message"
                aria-label="Reply All to latest message"
                className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
              >
                <ReplyAll className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => startReply("forward", latestMessage)}
                title="Forward latest message"
                aria-label="Forward latest message"
                className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
              >
                <Forward className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div className="mx-0.5 h-4 w-px bg-border sm:mx-1" aria-hidden="true" />
            </>
          )}

          <button
            type="button"
            onClick={() => {
              const target = {
                accountId: selectedThread.accountId,
                threadId: selectedThread.threadId,
              };
              schedulePendingThreadAction.mutate(
                {
                  kind: "archive",
                  label: "Thread archived",
                  threads: [target],
                },
                {
                  onError: (err) =>
                    showToast(
                      err instanceof Error ? err.message : String(err),
                      "error",
                    ),
                },
              );
              handleCloseThread();
            }}
            title="Archive (e)"
            aria-label="Archive conversation"
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {!isDraftThread && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  title="Snooze conversation"
                  aria-label="Snooze conversation"
                  className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-[12rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
                >
                  {[
                    {
                      label: "Later today (+3h)",
                      ts: () => Math.floor(Date.now() / 1000) + 3 * 3600,
                    },
                    {
                      label: "Tomorrow 9:00 AM",
                      ts: () => {
                        const d = new Date();
                        d.setDate(d.getDate() + 1);
                        d.setHours(9, 0, 0, 0);
                        return Math.floor(d.getTime() / 1000);
                      },
                    },
                    {
                      label: "Next week (Mon 9:00 AM)",
                      ts: () => {
                        const d = new Date();
                        const daysUntilMon = ((8 - d.getDay()) % 7) || 7;
                        d.setDate(d.getDate() + daysUntilMon);
                        d.setHours(9, 0, 0, 0);
                        return Math.floor(d.getTime() / 1000);
                      },
                    },
                  ].map((opt) => (
                    <DropdownMenu.Item
                      key={opt.label}
                      onSelect={() => {
                        snoozeThread.mutate(
                          {
                            accountId: selectedThread.accountId,
                            threadId: selectedThread.threadId,
                            snoozeUntil: opt.ts(),
                          },
                          {
                            onSuccess: () => {
                              showToast(`Snoozed: ${opt.label}`);
                              handleCloseThread();
                            },
                            onError: (err) =>
                              showToast(
                                err instanceof Error
                                  ? err.message
                                  : "Failed to snooze",
                                "error",
                              ),
                          },
                        );
                      }}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                    >
                      <Clock className="h-3 w-3 text-fg-muted" aria-hidden="true" />
                      <span>{opt.label}</span>
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}

          {!isDraftThread && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  title="Move to folder"
                  aria-label="Move conversation to folder"
                  className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  className="z-50 max-h-64 min-w-[11rem] overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
                >
                  {folders
                    .filter(
                      (f) =>
                        f.accountId === selectedThread.accountId &&
                        f.role !== "sent" &&
                        f.role !== "drafts",
                    )
                    .map((folder) => (
                      <DropdownMenu.Item
                        key={folder.id}
                        onSelect={() => {
                          moveThread.mutate(
                            {
                              accountId: selectedThread.accountId,
                              threadId: selectedThread.threadId,
                              destFolderId: folder.id,
                            },
                            {
                              onSuccess: () => {
                                showToast(`Moved to ${folder.name}`);
                                handleCloseThread();
                              },
                              onError: (err) =>
                                showToast(
                                  err instanceof Error
                                    ? err.message
                                    : "Failed to move conversation",
                                  "error",
                                ),
                            },
                          );
                        }}
                        className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                      >
                        <span className="truncate">{folder.name}</span>
                      </DropdownMenu.Item>
                    ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}

          {!isDraftThread && selectedFolderRole !== "spam" && (
            <button
              type="button"
              onClick={() => {
                markThreadSpam.mutate(
                  {
                    accountId: selectedThread.accountId,
                    threadId: selectedThread.threadId,
                  },
                  {
                    onSuccess: () => {
                      showToast("Marked as Spam");
                      handleCloseThread();
                    },
                    onError: (err) =>
                      showToast(
                        err instanceof Error
                          ? err.message
                          : "Failed to mark as spam",
                        "error",
                      ),
                  },
                );
              }}
              title="Report Spam"
              aria-label="Report Spam"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-amber-500"
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {selectedFolderRole === "trash" || selectedFolderRole === "spam" ? (
            <button
              type="button"
              onClick={() => setConfirmPermanentDelete(true)}
              title="Delete Forever"
              aria-label="Delete conversation permanently"
              className="rounded-md p-1.5 text-danger transition-colors hover:bg-danger/10"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                const target = {
                  accountId: selectedThread.accountId,
                  threadId: selectedThread.threadId,
                };
                schedulePendingThreadAction.mutate(
                  {
                    kind: "trash",
                    label: "Moved to Trash",
                    threads: [target],
                  },
                  {
                    onError: (err) =>
                      showToast(
                        err instanceof Error ? err.message : String(err),
                        "error",
                      ),
                  },
                );
                handleCloseThread();
              }}
              title="Trash (#)"
              aria-label="Move conversation to Trash"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              toggleStarred.mutate({
                ...selectedThread,
                starred: !anyStarred,
              })
            }
            title={anyStarred ? "Unstar (s)" : "Star (s)"}
            aria-label={anyStarred ? "Unstar conversation" : "Star conversation"}
            aria-pressed={anyStarred}
            className={`rounded-md p-1.5 transition-colors hover:bg-surface-2 ${
              anyStarred ? "text-amber-500 dark:text-amber-400" : "text-fg-muted hover:text-fg"
            }`}
          >
            <Star
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${anyStarred ? "fill-amber-400" : ""}`}
            />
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
            aria-label={anyUnread ? "Mark conversation as read" : "Mark conversation as unread"}
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            {anyUnread ? (
              <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          {messages.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const allExpanded = messages.every(
                  (m, idx) =>
                    expandedMap[m.id] ?? (idx === messages.length - 1 || m.unread),
                );
                const next: Record<string, boolean> = {};
                for (const m of messages) {
                  next[m.id] = !allExpanded;
                }
                setExpandedMap(next);
              }}
              title="Expand / Collapse All"
              aria-label="Expand or collapse all messages"
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              {messages.every(
                (m, idx) =>
                  expandedMap[m.id] ?? (idx === messages.length - 1 || m.unread),
              ) ? (
                <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}

          {latestMessage && (
            <>
              <button
                type="button"
                onClick={() => {
                  const iframe = document.createElement("iframe");
                  iframe.style.position = "fixed";
                  iframe.style.right = "0";
                  iframe.style.bottom = "0";
                  iframe.style.width = "0";
                  iframe.style.height = "0";
                  iframe.style.border = "0";
                  document.body.appendChild(iframe);
                  const doc = iframe.contentDocument;
                  if (doc) {
                    const body = latestMessage.bodyHtml
                      ? DOMPurify.sanitize(latestMessage.bodyHtml)
                      : `<pre style="white-space:pre-wrap;font-family:system-ui">${escapeHtml(latestMessage.bodyText || latestMessage.snippet || "")}</pre>`;
                    doc.open();
                    doc.write(`<!doctype html><html><head><title>${escapeHtml(decodeHtmlEntities(threadSubject))}</title><style>body{font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#111}h1{font-size:18px;margin:0 0 8px}.meta{font-size:12px;color:#555;border-bottom:1px solid #ddd;padding-bottom:12px;margin-bottom:16px}</style></head><body><h1>${escapeHtml(decodeHtmlEntities(threadSubject))}</h1><div class="meta"><div><strong>From:</strong> ${escapeHtml(latestMessage.fromName || latestMessage.fromEmail)} &lt;${escapeHtml(latestMessage.fromEmail)}&gt;</div><div><strong>Date:</strong> ${escapeHtml(formatFullDate(latestMessage.receivedAt))}</div></div>${body}</body></html>`);
                    doc.close();
                    iframe.contentWindow?.focus();
                    iframe.contentWindow?.print();
                  }
                  window.setTimeout(() => iframe.remove(), 1000);
                }}
                title="Print message"
                aria-label="Print message"
                className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const eml = [
                    `From: ${latestMessage.fromName ? `"${latestMessage.fromName}" ` : ""}<${latestMessage.fromEmail}>`,
                    `To: ${latestMessage.toAddrs}`,
                    latestMessage.ccAddrs ? `Cc: ${latestMessage.ccAddrs}` : null,
                    latestMessage.bccAddrs ? `Bcc: ${latestMessage.bccAddrs}` : null,
                    `Subject: ${decodeHtmlEntities(latestMessage.subject || "(No subject)")}`,
                    `Date: ${new Date(latestMessage.receivedAt > 1e12 ? latestMessage.receivedAt : latestMessage.receivedAt * 1000).toUTCString()}`,
                    "MIME-Version: 1.0",
                    latestMessage.bodyHtml
                      ? "Content-Type: text/html; charset=utf-8"
                      : "Content-Type: text/plain; charset=utf-8",
                    "",
                    latestMessage.bodyHtml || latestMessage.bodyText || "",
                  ]
                    .filter((l) => l !== null)
                    .join("\r\n");
                  const blob = new Blob([eml], { type: "message/rfc822" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `${(decodeHtmlEntities(threadSubject) || "message").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60)}.eml`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                  showToast("Exported .eml file", "success");
                }}
                title="Export as .eml"
                aria-label="Export message as .eml"
                className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setSourceModalMessage(latestMessage)}
                title="View Headers & Source"
                aria-label="View message headers and source"
                className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Code className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          )}

          <div className="mx-0.5 h-4 w-px bg-border sm:mx-1" aria-hidden="true" />

          <button
            type="button"
            onClick={handleCloseThread}
            title="Close conversation (Esc)"
            aria-label="Close conversation"
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Messages stack */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 sm:px-5 sm:py-4">
        {messagesQuery.isLoading ? (
          <div className="space-y-3">
            <div className="h-20 animate-pulse rounded-lg border border-border bg-surface" />
            <div className="h-72 animate-pulse rounded-lg border border-border bg-surface" />
          </div>
        ) : messagesQuery.error ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-danger/30 bg-danger/5 p-6 text-center text-xs text-fg">
            <p className="font-medium text-danger">Failed to load conversation</p>
            <p className="text-fg-muted">
              {messagesQuery.error instanceof Error
                ? messagesQuery.error.message
                : String(messagesQuery.error)}
            </p>
            <button
              type="button"
              onClick={() => void messagesQuery.refetch()}
              className="mt-1 rounded-md border border-border bg-surface px-3 py-1 text-xs font-medium text-fg hover:bg-surface-2"
            >
              Retry
            </button>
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
            const adaptLightEmails = settings.emailDarkMode ?? true;
            const defaultDarkForMsg =
              isDarkTheme && (adaptLightEmails || !richHtml);
            const renderDark =
              forceDarkMap[msg.id] !== undefined
                ? forceDarkMap[msg.id]
                : defaultDarkForMsg;
            const framedLight = !renderDark && isDarkTheme;

            const hasHtmlBody = Boolean(sanitized);

            const cleanTo = cleanAddressHeader(msg.toAddrs);
            const cleanCc = cleanAddressHeader(msg.ccAddrs);
            const cleanBcc = cleanAddressHeader(msg.bccAddrs);
            const cleanSenderName = decodeHtmlEntities(
              formatSenderLabel(msg.fromName, msg.fromEmail),
            );
            const cleanSenderEmail = cleanAddressHeader(msg.fromEmail);
            const cleanSnippet = decodeHtmlEntities(msg.snippet);

            const visibleAttachments = msg.attachments.filter((a) => !a.isInline);

            return (
              <article
                key={msg.id}
                className="@container overflow-hidden rounded-lg border border-border bg-surface/50"
              >
                {/* Message header */}
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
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
                  className="flex cursor-pointer flex-wrap items-start justify-between gap-x-3 gap-y-2 px-3 py-3 transition-colors hover:bg-surface sm:px-4 sm:py-3.5"
                >
                  <div className="flex min-w-0 flex-1 basis-[16rem] items-start gap-3">
                    <div
                      aria-hidden="true"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 font-mono text-xs font-semibold text-fg"
                    >
                      {getInitials(cleanSenderName, cleanSenderEmail)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="truncate text-sm font-semibold text-fg">
                          {cleanSenderName}
                        </span>
                        {cleanSenderEmail && (
                          <span className="max-w-full truncate font-mono text-xs text-fg-muted">
                            &lt;{cleanSenderEmail}&gt;
                          </span>
                        )}
                      </div>
                      {isExpanded ? (
                        <div className="mt-1 space-y-0.5 text-xs leading-relaxed text-fg-muted">
                          {cleanTo && (
                            <div className="truncate">
                              <span className="text-fg-muted/80">To: </span>
                              {cleanTo}
                            </div>
                          )}
                          {cleanCc && (
                            <div className="truncate">
                              <span className="text-fg-muted/80">Cc: </span>
                              {cleanCc}
                            </div>
                          )}
                          {cleanBcc && (
                            <div className="truncate">
                              <span className="text-fg-muted/80">Bcc: </span>
                              {cleanBcc}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="mt-0.5 truncate text-xs text-fg-muted">
                          {cleanSnippet}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
                    {(msg.hasAttachments || visibleAttachments.length > 0) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          scrollToAttachments(msg.id, isExpanded);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-xs font-medium tabular-nums text-sky-600 transition-colors hover:bg-sky-500/25 dark:text-sky-400"
                        title="Jump to attachments"
                        aria-label="Jump to attachments"
                      >
                        <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>
                          {visibleAttachments.length > 0
                            ? visibleAttachments.length
                            : "Attachment"}
                        </span>
                      </button>
                    )}
                    <span
                      className="font-mono text-xs tabular-nums text-fg-muted"
                      title={formatFullDate(msg.receivedAt)}
                    >
                      {isExpanded
                        ? formatFullDate(msg.receivedAt)
                        : formatShortDate(msg.receivedAt)}
                    </span>
                    {isExpanded && hasHtmlBody && (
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
                            ? "View original light email"
                            : "View email in dark mode"
                        }
                        aria-label={
                          renderDark
                            ? "View original light email"
                            : "View email in dark mode"
                        }
                        aria-pressed={renderDark}
                        className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                      >
                        {renderDark ? (
                          <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    )}
                    {isExpanded && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startReply("reply", msg);
                          }}
                          title="Reply to this message"
                          aria-label="Reply to this message"
                          className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                        >
                          <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startReply("replyAll", msg);
                          }}
                          title="Reply All to this message"
                          aria-label="Reply All to this message"
                          className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                        >
                          <ReplyAll className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startReply("forward", msg);
                          }}
                          title="Forward this message"
                          aria-label="Forward this message"
                          className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                        >
                          <Forward className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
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
                          <ImageOff className="h-3.5 w-3.5 text-fg" aria-hidden="true" />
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
                            className="rounded-md border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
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
                            className="flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-bg transition-opacity hover:opacity-90"
                          >
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            Always allow sender
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Body */}
                    <div className={framedLight ? "p-3 bg-surface/40" : "p-0"}>
                      {sanitized ? (
                        <ShadowEmailBody
                          sanitizedHtml={sanitized.html}
                          renderDark={renderDark}
                          framedLight={framedLight}
                          readingFontSize={settings.readingFontSize}
                          onPreviewInlineImage={handlePreviewInlineImage}
                        />
                      ) : (
                        <div
                          className="max-w-[75ch] overflow-x-auto p-4 whitespace-pre-wrap font-sans leading-relaxed text-fg"
                          style={{ fontSize: `${settings.readingFontSize}px` }}
                        >
                          {decodeHtmlEntities(
                            msg.bodyText || msg.snippet || "(Empty message)",
                          )
                            .split(/(https?:\/\/[^\s<>()]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)
                            .map((part, partIdx) => {
                              if (/^https?:\/\//i.test(part)) {
                                return (
                                  <a
                                    key={partIdx}
                                    href={part}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      void api.openExternalUrl(part);
                                    }}
                                    className="text-accent underline underline-offset-2 hover:opacity-80"
                                  >
                                    {part}
                                  </a>
                                );
                              }
                              if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(part)) {
                                return (
                                  <a
                                    key={partIdx}
                                    href={`mailto:${part}`}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      openComposer({ mode: "new", to: part });
                                    }}
                                    className="text-accent underline underline-offset-2 hover:opacity-80"
                                  >
                                    {part}
                                  </a>
                                );
                              }
                              return <span key={partIdx}>{part}</span>;
                            })}
                        </div>
                      )}
                    </div>

                    {/* Attachments */}
                    {visibleAttachments.length > 0 && (
                      <div
                        ref={(el) => {
                          attachmentSectionRefs.current[msg.id] = el;
                        }}
                        className="border-t border-border bg-surface/50 px-4 py-3"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-sky-600 dark:text-sky-400">
                            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {visibleAttachments.length} Attachment
                              {visibleAttachments.length > 1 ? "s" : ""}
                            </span>
                          </div>
                          {visibleAttachments.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                void (async () => {
                                  for (const att of visibleAttachments) {
                                    await handleDownloadAttachment(msg, att);
                                  }
                                })();
                              }}
                              className="flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-xs font-medium text-fg-muted hover:border-border-strong hover:text-fg"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                              Download All
                            </button>
                          )}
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
                                    <Eye className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="max-w-[14rem] truncate font-medium text-fg">
                                      {att.filename}
                                    </div>
                                    <div className="font-mono text-xs tabular-nums text-fg-muted">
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
                                    aria-label={`Download ${att.filename}`}
                                    className="border-l border-border px-2 py-2.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-60"
                                  >
                                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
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

      <ConfirmDialog
        open={confirmPermanentDelete}
        title="Delete conversation forever?"
        description="This conversation will be permanently deleted from Courier and your mail server. This cannot be undone."
        confirmLabel="Delete Forever"
        tone="danger"
        onCancel={() => setConfirmPermanentDelete(false)}
        onConfirm={() => {
          setConfirmPermanentDelete(false);
          if (!selectedThread) return;
          deleteThreadPermanently.mutate(
            {
              accountId: selectedThread.accountId,
              threadId: selectedThread.threadId,
            },
            {
              onSuccess: () => {
                showToast("Deleted permanently");
                handleCloseThread();
              },
              onError: (err) =>
                showToast(
                  err instanceof Error ? err.message : "Failed to delete",
                  "error",
                ),
            },
          );
        }}
      />

      <Dialog.Root
        open={sourceModalMessage !== null}
        onOpenChange={(isOpen) => !isOpen && setSourceModalMessage(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-4 z-50 flex flex-col overflow-hidden rounded-xl border border-border-strong bg-bg focus:outline-none sm:inset-10"
          >
            <div className="flex items-center justify-between border-b border-border bg-surface px-4 py-3">
              <Dialog.Title className="text-sm font-semibold text-fg">
                Message Headers &amp; Source
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close source viewer"
                  className="rounded-md p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            {sourceModalMessage && (
              <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-fg whitespace-pre-wrap break-all">
                {[
                  `Message-ID (Remote): ${sourceModalMessage.remoteId}`,
                  `Thread-ID: ${sourceModalMessage.threadId}`,
                  `From: ${sourceModalMessage.fromName} <${sourceModalMessage.fromEmail}>`,
                  `To: ${sourceModalMessage.toAddrs}`,
                  sourceModalMessage.ccAddrs
                    ? `Cc: ${sourceModalMessage.ccAddrs}`
                    : null,
                  sourceModalMessage.bccAddrs
                    ? `Bcc: ${sourceModalMessage.bccAddrs}`
                    : null,
                  `Date: ${formatFullDate(sourceModalMessage.receivedAt)}`,
                  `Subject: ${decodeHtmlEntities(sourceModalMessage.subject)}`,
                  "",
                  "--- BODY SOURCE ---",
                  sourceModalMessage.bodyHtml ||
                    sourceModalMessage.bodyText ||
                    "(Empty)",
                ]
                  .filter((l) => l !== null)
                  .join("\n")}
              </pre>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AttachmentPreviewModal
        preview={previewData}
        onClose={() => {
          setPreviewData(null);
          setPreviewTarget(null);
        }}
        onOpenExternal={() => {
          if (previewTarget) {
            void handleDownloadAttachment(previewTarget.msg, previewTarget.att);
            return;
          }
          if (previewData && "kind" in previewData && previewData.kind === "inline-image") {
            if (/^https?:\/\//i.test(previewData.src)) {
              void api.openExternalUrl(previewData.src).catch(() =>
                showToast("Could not open image URL", "error"),
              );
            } else {
              const link = document.createElement("a");
              link.href = previewData.src;
              link.download = previewData.filename;
              document.body.appendChild(link);
              link.click();
              link.remove();
            }
          }
        }}
      />
    </main>
  );
}
