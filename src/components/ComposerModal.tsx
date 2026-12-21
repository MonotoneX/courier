import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Code,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Quote,
  Save,
  Send,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useContacts,
  useReadAttachmentFile,
  useSendMail,
  useSettings,
} from "@/lib/queries";
import { escapeHtml, formatBytes } from "@/lib/format";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useUiStore, type ComposerState } from "@/store/uiStore";
import type { Contact, OutboundAttachmentInput, SendMailRequest } from "@/types/courier";

interface AttachedFile extends OutboundAttachmentInput {
  sizeBytes: number;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsDataURL(file);
  });
}

function RecipientInput({
  label,
  value,
  onChange,
  contacts,
  placeholder,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  contacts: Contact[];
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const inputId = useId();
  const [focused, setFocused] = useState(false);

  const currentToken = useMemo(() => {
    const parts = value.split(",");
    return (parts[parts.length - 1] ?? "").trim().toLowerCase();
  }, [value]);

  const suggestions = useMemo(() => {
    if (!focused || currentToken.length < 1) return [];
    return contacts
      .filter(
        (c) =>
          c.email.toLowerCase().includes(currentToken) ||
          c.name.toLowerCase().includes(currentToken),
      )
      .slice(0, 6);
  }, [contacts, currentToken, focused]);

  const applySuggestion = (contact: Contact) => {
    const parts = value.split(",");
    parts[parts.length - 1] = contact.name
      ? ` ${contact.name} <${contact.email}>`
      : ` ${contact.email}`;
    const joined = parts
      .map((p) => p.trim())
      .filter(Boolean)
      .join(", ");
    onChange(`${joined}, `);
  };

  return (
    <div className="relative flex items-center border-b border-border px-3 py-2 focus-within:bg-surface/30 sm:px-4">
      <label htmlFor={inputId} className="w-14 shrink-0 text-xs text-fg-muted">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted/80 focus:outline-none"
      />
      {suggestions.length > 0 && (
        <div
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute left-14 right-3 top-full z-30 mt-0.5 overflow-hidden rounded-md border border-border-strong bg-surface shadow-xl sm:left-16 sm:right-4"
        >
          {suggestions.map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(c);
              }}
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-surface-2"
            >
              <span className="truncate font-medium text-fg">
                {c.name || c.email}
              </span>
              <span className="truncate font-mono text-xs text-fg-muted">
                {c.email}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ComposerTab({
  tabId,
  initial,
}: {
  tabId: string;
  initial: Omit<ComposerState, "open">;
}) {
  const closeTab = useUiStore((s) => s.closeTab);
  const requestCloseTab = useUiStore((s) => s.requestCloseTab);
  const updateTabTitle = useUiStore((s) => s.updateTabTitle);
  const setTabDirty = useUiStore((s) => s.setTabDirty);
  const showToast = useUiStore((s) => s.showToast);
  const pendingUndoSend = useUiStore((s) => s.pendingUndoSend);
  const setPendingUndoSend = useUiStore((s) => s.setPendingUndoSend);
  const isActiveTab = useUiStore((s) => s.activeTabId === tabId);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const accountWizardOpen = useUiStore((s) => s.accountWizardOpen);
  const pendingCloseTabId = useUiStore((s) => s.pendingCloseTabId);

  const { data: accounts = [] } = useAccounts();
  const { data: contacts = [] } = useContacts("");
  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const sendMail = useSendMail();
  const { mutateAsync: readAttachmentFileAsync } = useReadAttachmentFile();

  const fromSelectId = useId();
  const subjectInputId = useId();
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const [accountId, setAccountId] = useState<string>(
    initial.accountId || accounts[0]?.id || "",
  );
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState(initial.bcc);
  const [showCcBcc, setShowCcBcc] = useState(Boolean(initial.cc || initial.bcc));
  const [subject, setSubject] = useState(initial.subject);
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [bodyDirty, setBodyDirty] = useState(false);
  const [sendWarning, setSendWarning] = useState<
    "subject-and-body" | "subject" | "body" | null
  >(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initializedRef = useRef(false);
  const initialEditorHtmlRef = useRef("<p></p>");
  const initialSigTextRef = useRef("");

  const editor = useEditor({
    extensions: [
      StarterKit,
      Link.configure({
        openOnClick: false,
      }),
      Placeholder.configure({
        placeholder: "Write your message... (Markdown shortcuts supported)",
      }),
    ],
    content: "",
    onUpdate: ({ editor: ed }) => {
      const nextDirty = ed.getHTML() !== initialEditorHtmlRef.current;
      setBodyDirty((prev) => (prev === nextDirty ? prev : nextDirty));
    },
  });

  // Initialize account and signature/quoted HTML once
  useEffect(() => {
    if (!editor || initializedRef.current) return;
    if (accounts.length === 0 && !initial.accountId) return;
    initializedRef.current = true;

    const chosenAccountId = initial.accountId || accounts[0]?.id || "";
    setAccountId(chosenAccountId);

    const acc = accounts.find((a) => a.id === chosenAccountId);
    const sigHtml = acc?.signature?.trim()
      ? `<p></p><p>--<br/>${escapeHtml(acc.signature).replaceAll("\n", "<br/>")}</p>`
      : "";
    const initialContent = `${sigHtml}${initial.quotedHtml || ""}`;
    if (initialContent) {
      editor.commands.setContent(initialContent, false);
    }
    initialEditorHtmlRef.current = editor.getHTML();
    initialSigTextRef.current =
      !initial.quotedHtml && sigHtml ? editor.getText().trim() : "";
    setBodyDirty(false);
  }, [editor, accounts, initial]);

  // Track whether user has entered data so closing the tab can prompt for confirmation
  const isDirty =
    bodyDirty ||
    to.trim() !== initial.to.trim() ||
    cc.trim() !== initial.cc.trim() ||
    bcc.trim() !== initial.bcc.trim() ||
    subject.trim() !== initial.subject.trim() ||
    attachments.length > 0;

  useEffect(() => {
    setTabDirty(tabId, isDirty);
  }, [tabId, isDirty, setTabDirty]);

  // Keep tab title synced with Subject (Zoho Mail style)
  useEffect(() => {
    const trimmed = subject.trim();
    const fallback =
      initial.mode === "reply" || initial.mode === "replyAll"
        ? "Reply"
        : initial.mode === "forward"
          ? "Forward"
          : "New Email";
    updateTabTitle(tabId, trimmed || fallback);
  }, [subject, initial.mode, tabId, updateTabTitle]);

  const forceCloseThisTab = () => closeTab(tabId);
  const requestCloseThisTab = () => requestCloseTab(tabId);

  const handleAttachFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: AttachedFile[] = [];
    for (const file of Array.from(files)) {
      try {
        const dataBase64 = await readFileAsBase64(file);
        next.push({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          dataBase64,
          sizeBytes: file.size,
        });
      } catch {
        showToast(`Could not read ${file.name}`, "error");
      }
    }
    setAttachments((prev) => [...prev, ...next]);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleAttachPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const next: AttachedFile[] = [];
      for (const path of paths) {
        try {
          const att = await readAttachmentFileAsync(path);
          next.push(att);
        } catch (err) {
          const fallbackName = path.split(/[\\/]/).pop() || path;
          const msg =
            err instanceof Error
              ? err.message
              : typeof err === "string"
                ? err
                : `Could not read ${fallbackName}`;
          showToast(msg, "error");
        }
      }
      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next]);
      }
    },
    [readAttachmentFileAsync, showToast],
  );

  const canAcceptDrop =
    isActiveTab &&
    !commandPaletteOpen &&
    !accountWizardOpen &&
    pendingCloseTabId === null &&
    sendWarning === null;

  // Listen for native Tauri drag-and-drop file events while this compose tab is active
  useEffect(() => {
    if (!canAcceptDrop) {
      dragDepthRef.current = 0;
      setIsDragActive(false);
      return;
    }

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    async function subscribe() {
      try {
        const fn = await getCurrentWebview().onDragDropEvent((event) => {
          if (cancelled) return;
          const { type } = event.payload;
          if (type === "enter" || type === "over") {
            setIsDragActive(true);
          } else if (type === "leave") {
            setIsDragActive(false);
          } else if (type === "drop") {
            setIsDragActive(false);
            void handleAttachPaths(event.payload.paths);
          }
        });
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch {
        // Running outside Tauri webview (e.g. plain Vite browser dev)
      }
    }

    void subscribe();

    return () => {
      cancelled = true;
      setIsDragActive(false);
      unlisten?.();
    };
  }, [canAcceptDrop, handleAttachPaths]);

  const hasDraggedFiles = (e: DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes("Files");

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!canAcceptDrop || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!canAcceptDrop || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragActive(false);
    if (!canAcceptDrop) return;
    void handleAttachFiles(e.dataTransfer.files);
  };

  const buildRequest = (isDraft: boolean): SendMailRequest | null => {
    const resolvedAccountId = accountId || accounts[0]?.id;
    if (!resolvedAccountId) {
      showToast("Connect an email account before sending", "error");
      return null;
    }
    if (!isDraft && !to.trim()) {
      showToast("Please specify at least one recipient", "error");
      return null;
    }
    return {
      accountId: resolvedAccountId,
      to: to.trim(),
      cc: cc.trim() ? cc.trim() : null,
      bcc: bcc.trim() ? bcc.trim() : null,
      subject: subject.trim() || "(No subject)",
      bodyHtml: editor?.getHTML() ?? "",
      bodyText: editor?.getText() ?? "",
      inReplyTo: initial.inReplyTo,
      isDraft,
      attachments: attachments.map(({ filename, contentType, dataBase64 }) => ({
        filename,
        contentType,
        dataBase64,
      })),
    };
  };

  const handleSaveDraft = () => {
    const req = buildRequest(true);
    if (!req) return;
    sendMail.mutate(req, {
      onSuccess: () => {
        showToast("Draft saved", "success");
        forceCloseThisTab();
      },
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to save draft",
          "error",
        ),
    });
  };

  const executeSend = (req: SendMailRequest) => {
    const delaySecs = settings.undoSendSeconds ?? 0;

    if (delaySecs > 0) {
      // Flush any previous pending undo send immediately
      if (pendingUndoSend) {
        window.clearTimeout(pendingUndoSend.timerId);
        void api.sendMail(pendingUndoSend.req).catch(() => {});
      }

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timerId = window.setTimeout(() => {
        const current = useUiStore.getState().pendingUndoSend;
        if (current?.id === id) {
          useUiStore.getState().setPendingUndoSend(null);
          sendMail.mutate(req, {
            onSuccess: () => showToast("Message sent", "success"),
            onError: (err) =>
              showToast(
                err instanceof Error ? err.message : "Failed to send message",
                "error",
              ),
          });
        }
      }, delaySecs * 1000);

      setPendingUndoSend({
        id,
        req,
        expiresAt: Date.now() + delaySecs * 1000,
        totalSeconds: delaySecs,
        timerId,
      });
      forceCloseThisTab();
      return;
    }

    sendMail.mutate(req, {
      onSuccess: () => {
        showToast("Message sent", "success");
        forceCloseThisTab();
      },
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to send message",
          "error",
        ),
    });
  };

  const handleSend = () => {
    const req = buildRequest(false);
    if (!req) return;

    const missingSubject = !subject.trim();
    const plainBody = (editor?.getText() ?? "").trim();
    const missingBody =
      !plainBody ||
      (!initial.quotedHtml &&
        initialSigTextRef.current.length > 0 &&
        plainBody === initialSigTextRef.current);

    if (missingSubject && missingBody) {
      setSendWarning("subject-and-body");
      return;
    }
    if (missingSubject) {
      setSendWarning("subject");
      return;
    }
    if (missingBody) {
      setSendWarning("body");
      return;
    }

    executeSend(req);
  };

  const handleConfirmSendAnyway = () => {
    setSendWarning(null);
    const req = buildRequest(false);
    if (!req) return;
    executeSend(req);
  };

  const handleCancelSendWarning = () => {
    const kind = sendWarning;
    setSendWarning(null);
    window.setTimeout(() => {
      if (kind === "subject" || kind === "subject-and-body") {
        subjectInputRef.current?.focus();
      } else if (kind === "body") {
        editor?.commands.focus();
      }
    }, 0);
  };

  const setLink = () => {
    if (!editor) return;
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Enter URL", prev || "https://");
    if (url === null) return;
    if (url.trim() === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else {
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setLink({ href: url.trim() })
        .run();
    }
  };

  const titleLabel =
    initial.mode === "reply"
      ? "Reply"
      : initial.mode === "replyAll"
        ? "Reply All"
        : initial.mode === "forward"
          ? "Forward"
          : "New Message";

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          handleSend();
        }
      }}
      className="relative flex h-full min-h-0 flex-1 flex-col bg-bg focus:outline-none"
    >
      {isDragActive && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-bg/80 p-6 backdrop-blur-[2px]"
        >
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-accent bg-surface/95 px-8 py-6 text-center shadow-2xl">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-accent">
              <Upload className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-semibold text-fg">
              Drop files to attach
            </p>
            <p className="text-xs text-fg-muted">
              Release to add attachments to this message
            </p>
          </div>
        </div>
      )}
      {/* Header */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface px-3 sm:px-4">
        <h1 className="text-xs font-semibold tracking-tight text-fg">
          {titleLabel}
        </h1>
        <button
          type="button"
          onClick={requestCloseThisTab}
          title="Discard / close tab (Ctrl+W)"
          aria-label="Discard and close compose tab"
          className="rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

          {/* From row */}
          <div className="flex items-center justify-between border-b border-border px-3 py-2 sm:px-4">
            <div className="flex min-w-0 flex-1 items-center">
              <label htmlFor={fromSelectId} className="w-14 shrink-0 text-xs text-fg-muted">
                From
              </label>
              <select
                id={fromSelectId}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="min-w-0 flex-1 bg-bg text-xs text-fg"
              >
                {accounts.length === 0 ? (
                  <option value="">No accounts connected</option>
                ) : (
                  accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.displayName
                        ? `${acc.displayName} <${acc.email}>`
                        : acc.email}
                    </option>
                  ))
                )}
              </select>
            </div>
            {!showCcBcc && (
              <button
                type="button"
                onClick={() => setShowCcBcc(true)}
                className="ml-2 shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
              >
                Cc / Bcc
              </button>
            )}
          </div>

          {/* Recipients */}
          <RecipientInput
            label="To"
            value={to}
            onChange={setTo}
            contacts={contacts}
            placeholder="recipient@example.com"
            autoFocus={initial.mode === "new" || initial.mode === "forward"}
          />

          {showCcBcc && (
            <>
              <RecipientInput
                label="Cc"
                value={cc}
                onChange={setCc}
                contacts={contacts}
                placeholder="cc@example.com"
              />
              <RecipientInput
                label="Bcc"
                value={bcc}
                onChange={setBcc}
                contacts={contacts}
                placeholder="bcc@example.com"
              />
            </>
          )}

          {/* Subject */}
          <div className="flex items-center border-b border-border px-3 py-2 focus-within:bg-surface/30 sm:px-4">
            <label htmlFor={subjectInputId} className="w-14 shrink-0 text-xs text-fg-muted">
              Subject
            </label>
            <input
              ref={subjectInputRef}
              id={subjectInputId}
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              className="min-w-0 flex-1 bg-transparent text-xs font-medium text-fg placeholder:text-fg-muted/80 focus:outline-none"
            />
          </div>

          {/* Formatting toolbar */}
          <div
            role="toolbar"
            aria-label="Text formatting"
            className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-surface/60 px-3 py-1.5"
          >
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBold().run()}
              aria-label="Bold"
              aria-pressed={editor?.isActive("bold") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("bold") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Bold"
            >
              <Bold className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleItalic().run()}
              aria-label="Italic"
              aria-pressed={editor?.isActive("italic") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("italic") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Italic"
            >
              <Italic className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleCode().run()}
              aria-label="Inline Code"
              aria-pressed={editor?.isActive("code") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("code") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Inline Code"
            >
              <Code className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
              aria-label="Bullet List"
              aria-pressed={editor?.isActive("bulletList") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("bulletList") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Bullet List"
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              aria-label="Ordered List"
              aria-pressed={editor?.isActive("orderedList") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("orderedList") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Ordered List"
            >
              <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              aria-label="Blockquote"
              aria-pressed={editor?.isActive("blockquote") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("blockquote") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Quote"
            >
              <Quote className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={setLink}
              aria-label="Insert Link"
              aria-pressed={editor?.isActive("link") ?? false}
              className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
                editor?.isActive("link") ? "bg-surface-2 text-fg" : ""
              }`}
              title="Insert Link"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Rich text body */}
          <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-4">
            <EditorContent editor={editor} />
          </div>

          {/* Attachments list */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-t border-border bg-surface/50 px-3 py-2 sm:px-4">
              {attachments.map((att, idx) => (
                <div
                  key={`${att.filename}-${idx}`}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-1 text-xs"
                >
                  <Paperclip className="h-3 w-3 text-fg-muted" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate text-fg">
                    {att.filename}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-fg-muted">
                    {formatBytes(att.sizeBytes)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove attachment ${att.filename}`}
                    onClick={() =>
                      setAttachments((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="rounded p-0.5 text-fg-muted hover:text-danger"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Footer */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2.5 sm:px-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleAttachFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach files (or drag and drop anywhere)"
                className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
              >
                <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                Attach
              </button>
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={sendMail.isPending}
                className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Draft
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden font-mono text-xs text-fg-muted sm:inline">
                Ctrl+Enter
              </span>
              <button
                type="button"
                onClick={handleSend}
                disabled={sendMail.isPending}
                className="flex items-center gap-1.5 rounded-md bg-fg px-3.5 py-1.5 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {sendMail.isPending ? "Sending..." : "Send"}
              </button>
            </div>
          </div>

      <ConfirmDialog
        open={sendWarning !== null}
        title={
          sendWarning === "subject-and-body"
            ? "Send without subject and message?"
            : sendWarning === "subject"
              ? "Send without a subject?"
              : "Send without a message?"
        }
        description={
          sendWarning === "subject-and-body"
            ? "This email has no subject and no message body. Are you sure you want to send it anyway?"
            : sendWarning === "subject"
              ? "This email has no subject. Are you sure you want to send it anyway?"
              : "This email has no message body. Are you sure you want to send it anyway?"
        }
        confirmLabel="Send Anyway"
        cancelLabel="Go Back"
        tone="warning"
        onConfirm={handleConfirmSendAnyway}
        onCancel={handleCancelSendWarning}
      />
    </div>
  );
}
