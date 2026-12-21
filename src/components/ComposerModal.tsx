import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Check,
  Code,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Paperclip,
  Quote,
  Save,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  DEFAULT_SETTINGS,
  useAccounts,
  useContacts,
  useDeleteLocalDraft,
  useReadAttachmentFile,
  useSaveLocalDraft,
  useSendMail,
  useSettings,
} from "@/lib/queries";
import { formatBytes } from "@/lib/format";
import { detectMissingAttachmentMention } from "@/lib/attachmentDetector";
import {
  handleTipTapImagePaste,
  ImageExtension,
  isRichHtmlEmpty,
  normalizeSignatureHtml,
} from "@/lib/tiptapImage";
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
  const listboxId = useId();
  const [focused, setFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);

  const currentToken = useMemo(() => {
    const parts = value.split(",");
    return (parts[parts.length - 1] ?? "").trim().toLowerCase();
  }, [value]);

  const suggestions = useMemo(() => {
    if (!focused || currentToken.length < 1 || dismissedToken === currentToken) {
      return [];
    }
    return contacts
      .filter(
        (c) =>
          c.email.toLowerCase().includes(currentToken) ||
          c.name.toLowerCase().includes(currentToken),
      )
      .slice(0, 6);
  }, [contacts, currentToken, dismissedToken, focused]);

  const clampedIndex =
    suggestions.length > 0 ? highlightedIndex % suggestions.length : 0;

  useEffect(() => {
    setHighlightedIndex(0);
  }, [currentToken]);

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
    setHighlightedIndex(0);
    setDismissedToken(null);
  };

  return (
    <div className="relative flex items-center border-b border-border px-3 py-2 focus-within:bg-surface/30 sm:px-4">
      <label htmlFor={inputId} className="w-14 shrink-0 text-xs text-fg-muted">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={suggestions.length > 0}
        aria-controls={suggestions.length > 0 ? listboxId : undefined}
        aria-activedescendant={
          suggestions.length > 0
            ? `${listboxId}-opt-${clampedIndex}`
            : undefined
        }
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => {
          setDismissedToken(null);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (suggestions.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlightedIndex((i) => (i + 1) % suggestions.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlightedIndex(
              (i) => (i - 1 + suggestions.length) % suggestions.length,
            );
          } else if (e.key === "Enter" || e.key === "Tab") {
            const chosen = suggestions[clampedIndex];
            if (chosen) {
              e.preventDefault();
              applySuggestion(chosen);
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDismissedToken(currentToken);
          }
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted/80 focus:outline-none"
      />
      {suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute left-14 right-3 top-full z-30 mt-0.5 overflow-hidden rounded-md border border-border-strong bg-surface shadow-xl sm:left-16 sm:right-4"
        >
          {suggestions.map((c, idx) => {
            const isHighlighted = idx === clampedIndex;
            return (
              <button
                key={c.id}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySuggestion(c);
                }}
                className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                  isHighlighted ? "bg-surface-2 text-fg" : "hover:bg-surface-2"
                }`}
              >
                <span className="truncate font-medium text-fg">
                  {c.name || c.email}
                </span>
                <span className="truncate font-mono text-xs text-fg-muted">
                  {c.email}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function getComposerToolbarMask(editor: Editor | null): number {
  if (!editor) return 0;
  return (
    (editor.isActive("bold") ? 1 : 0) |
    (editor.isActive("italic") ? 2 : 0) |
    (editor.isActive("code") ? 4 : 0) |
    (editor.isActive("bulletList") ? 8 : 0) |
    (editor.isActive("orderedList") ? 16 : 0) |
    (editor.isActive("blockquote") ? 32 : 0) |
    (editor.isActive("link") ? 64 : 0)
  );
}

const ComposerToolbar = memo(function ComposerToolbar({
  editor,
  onSetLink,
  onInsertInlineImage,
}: {
  editor: Editor | null;
  onSetLink: () => void;
  onInsertInlineImage: (file: File | undefined) => void;
}) {
  const inlineImageInputRef = useRef<HTMLInputElement>(null);
  const [mask, setMask] = useState(0);

  useEffect(() => {
    if (!editor) return;
    const syncMask = () => {
      const next = getComposerToolbarMask(editor);
      setMask((prev) => (prev === next ? prev : next));
    };
    syncMask();
    editor.on("selectionUpdate", syncMask);
    editor.on("update", syncMask);
    return () => {
      editor.off("selectionUpdate", syncMask);
      editor.off("update", syncMask);
    };
  }, [editor]);

  return (
    <div
      role="toolbar"
      aria-label="Text formatting"
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-surface/60 px-3 py-1.5"
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleBold().run()}
        aria-label="Bold"
        aria-pressed={(mask & 1) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 1) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Bold"
      >
        <Bold className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
        aria-label="Italic"
        aria-pressed={(mask & 2) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 2) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Italic"
      >
        <Italic className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleCode().run()}
        aria-label="Inline Code"
        aria-pressed={(mask & 4) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 4) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Inline Code"
      >
        <Code className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
        aria-label="Bullet List"
        aria-pressed={(mask & 8) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 8) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Bullet List"
      >
        <List className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        aria-label="Ordered List"
        aria-pressed={(mask & 16) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 16) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Ordered List"
      >
        <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        aria-label="Blockquote"
        aria-pressed={(mask & 32) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 32) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Quote"
      >
        <Quote className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={onSetLink}
        aria-label="Insert Link"
        aria-pressed={(mask & 64) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 64) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Insert Link"
      >
        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <input
        ref={inlineImageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          onInsertInlineImage(e.target.files?.[0]);
          if (inlineImageInputRef.current) {
            inlineImageInputRef.current.value = "";
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => inlineImageInputRef.current?.click()}
        aria-label="Insert Inline Image"
        className="rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        title="Insert Inline Image"
      >
        <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});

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
  const saveLocalDraft = useSaveLocalDraft();
  const deleteLocalDraft = useDeleteLocalDraft();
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
  const [attachments, setAttachments] = useState<AttachedFile[]>(
    initial.initialAttachments ?? [],
  );
  const [bodyDirty, setBodyDirty] = useState(false);
  const bodyDirtyRef = useRef(false);
  const [draftId, setDraftId] = useState<string | null>(initial.draftId ?? null);
  const draftIdRef = useRef<string | null>(initial.draftId ?? null);
  const [draftSaveState, setDraftSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >(initial.draftId ? "saved" : "idle");
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<number | null>(null);
  const [sendWarning, setSendWarning] = useState<
    "subject-and-body" | "subject" | "body" | "missing-attachment" | null
  >(null);
  const [missingAttachmentPhrase, setMissingAttachmentPhrase] = useState<string | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initializedRef = useRef(false);
  const initialEditorHtmlRef = useRef("<p></p>");
  const initialSigTextRef = useRef("");
  const currentSigHtmlRef = useRef("");
  const initialQuotedTextRef = useRef("");
  const lastSavedSignatureRef = useRef<string>("");
  const autoSaveTimerRef = useRef<number | null>(null);
  const latestFieldsRef = useRef({
    accountId: initial.accountId || "",
    to: initial.to,
    cc: initial.cc,
    bcc: initial.bcc,
    subject: initial.subject,
    attachments: initial.initialAttachments ?? ([] as AttachedFile[]),
  });
  latestFieldsRef.current = {
    accountId: accountId || accounts[0]?.id || "",
    to,
    cc,
    bcc,
    subject,
    attachments,
  };
  const editorRef = useRef<Editor | null>(null);

  const scheduleAutoSave = useCallback(() => {
    if (!initializedRef.current) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      const ed = editorRef.current;
      if (!ed) return;
      const fields = latestFieldsRef.current;
      if (!fields.accountId) return;

      const hasMeaningfulInput =
        bodyDirtyRef.current ||
        fields.to.trim().length > 0 ||
        fields.cc.trim().length > 0 ||
        fields.bcc.trim().length > 0 ||
        fields.subject.trim().length > 0 ||
        fields.attachments.length > 0;
      if (!hasMeaningfulInput) return;

      const html = ed.getHTML();
      const text = ed.getText();
      const snapshot = JSON.stringify({
        accountId: fields.accountId,
        to: fields.to.trim(),
        cc: fields.cc.trim(),
        bcc: fields.bcc.trim(),
        subject: fields.subject.trim(),
        html,
        attachments: fields.attachments.map((a) => `${a.filename}:${a.sizeBytes}`),
      });
      if (snapshot === lastSavedSignatureRef.current) return;

      setDraftSaveState("saving");
      void saveLocalDraft
        .mutateAsync({
          draftId: draftIdRef.current,
          accountId: fields.accountId,
          to: fields.to.trim(),
          cc: fields.cc.trim() || null,
          bcc: fields.bcc.trim() || null,
          subject: fields.subject.trim(),
          bodyHtml: html,
          bodyText: text,
          inReplyTo: initial.inReplyTo,
          attachments: fields.attachments,
        })
        .then((saved) => {
          draftIdRef.current = saved.draftId;
          setDraftId(saved.draftId);
          lastSavedSignatureRef.current = snapshot;
          setDraftSaveState("saved");
          setLastDraftSavedAt(Date.now());
        })
        .catch(() => {
          setDraftSaveState("error");
        });
    }, 1500);
  }, [initial.inReplyTo, saveLocalDraft]);

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit,
      Link.configure({
        openOnClick: false,
      }),
      ImageExtension,
      Placeholder.configure({
        placeholder: "Write your message... (Markdown shortcuts supported)",
      }),
    ],
    content: "",
    editorProps: {
      handlePaste: (view, event) =>
        handleTipTapImagePaste(view as never, event, {
          onError: (msg) => showToast(msg, "error"),
        }),
    },
    onUpdate: () => {
      // Zero HTML serialization or React re-renders per keystroke so OS key-repeat stays at full speed
      if (!bodyDirtyRef.current) {
        bodyDirtyRef.current = true;
        setBodyDirty(true);
      }
      scheduleAutoSave();
    },
  });
  editorRef.current = editor;

  // Initialize account and signature/quoted HTML once
  useEffect(() => {
    if (!editor || initializedRef.current) return;
    if (accounts.length === 0 && !initial.accountId) return;
    initializedRef.current = true;

    const chosenAccountId = initial.accountId || accounts[0]?.id || "";
    setAccountId(chosenAccountId);

    if (initial.mode === "draft" && initial.initialBodyHtml !== undefined) {
      if (initial.initialBodyHtml) {
        editor.commands.setContent(initial.initialBodyHtml, false);
      }
      initialEditorHtmlRef.current = editor.getHTML();
      initialSigTextRef.current = "";
      initialQuotedTextRef.current = "";
      setBodyDirty(false);
      return;
    }

    const acc = accounts.find((a) => a.id === chosenAccountId);
    const normalizedSig = normalizeSignatureHtml(acc?.signature);
    const sigHtml = normalizedSig ? `<p></p>${normalizedSig}` : "";
    const initialContent = `${sigHtml}${initial.quotedHtml || ""}`;
    if (initialContent) {
      editor.commands.setContent(initialContent, false);
    }
    initialEditorHtmlRef.current = editor.getHTML();
    if (normalizedSig) {
      const fullHtml = editor.getHTML();
      const quotedHtmlRendered = initial.quotedHtml || "";
      if (quotedHtmlRendered && fullHtml.endsWith(quotedHtmlRendered)) {
        currentSigHtmlRef.current = fullHtml
          .slice(0, fullHtml.length - quotedHtmlRendered.length)
          .replace(/^<p><\/p>/, "");
      } else {
        currentSigHtmlRef.current = fullHtml.replace(/^<p><\/p>/, "");
      }
    } else {
      currentSigHtmlRef.current = "";
    }
    initialSigTextRef.current =
      !initial.quotedHtml && normalizedSig ? editor.getText().trim() : "";
    if (initial.quotedHtml) {
      const tmp = document.createElement("div");
      tmp.innerHTML = initial.quotedHtml;
      initialQuotedTextRef.current = (tmp.textContent ?? "").trim();
    } else {
      initialQuotedTextRef.current = "";
    }
    setBodyDirty(false);
  }, [editor, accounts, initial]);

  const handleAccountChange = (nextAccountId: string) => {
    setAccountId(nextAccountId);
    if (!editor || !initializedRef.current) return;

    const nextAcc = accounts.find((a) => a.id === nextAccountId);
    const nextSigNormalized = normalizeSignatureHtml(nextAcc?.signature);
    const prevSigHtml = currentSigHtmlRef.current;
    const currentHtml = editor.getHTML();

    let updatedHtml = currentHtml;
    if (prevSigHtml && currentHtml.includes(prevSigHtml)) {
      const idx = currentHtml.lastIndexOf(prevSigHtml);
      updatedHtml =
        currentHtml.slice(0, idx) +
        nextSigNormalized +
        currentHtml.slice(idx + prevSigHtml.length);
    } else if (nextSigNormalized) {
      if (initial.quotedHtml && currentHtml.includes(initial.quotedHtml)) {
        const qIdx = currentHtml.indexOf(initial.quotedHtml);
        updatedHtml =
          currentHtml.slice(0, qIdx) +
          nextSigNormalized +
          currentHtml.slice(qIdx);
      } else {
        updatedHtml = `${currentHtml}${nextSigNormalized}`;
      }
    }

    if (updatedHtml !== currentHtml) {
      const wasDirty = bodyDirty;
      editor.commands.setContent(updatedHtml || "<p></p>", false);
      const renderedAfter = editor.getHTML();

      if (nextSigNormalized) {
        // Measure the exact TipTap-serialized form of the new signature so subsequent switches find it cleanly
        const tmp = document.createElement("div");
        tmp.innerHTML = nextSigNormalized;
        initialSigTextRef.current = !initial.quotedHtml
          ? (tmp.textContent ?? "").trim()
          : "";
        if (prevSigHtml && currentHtml.includes(prevSigHtml)) {
          const idx = currentHtml.lastIndexOf(prevSigHtml);
          const prefix = currentHtml.slice(0, idx);
          const suffix = currentHtml.slice(idx + prevSigHtml.length);
          const startIdx = renderedAfter.startsWith(prefix) ? prefix.length : 0;
          const endIdx =
            suffix && renderedAfter.endsWith(suffix)
              ? renderedAfter.length - suffix.length
              : renderedAfter.length;
          currentSigHtmlRef.current = renderedAfter.slice(startIdx, endIdx);
        } else {
          currentSigHtmlRef.current = nextSigNormalized;
        }
      } else {
        currentSigHtmlRef.current = "";
        initialSigTextRef.current = "";
      }

      if (!wasDirty) {
        initialEditorHtmlRef.current = renderedAfter;
        bodyDirtyRef.current = false;
        setBodyDirty(false);
      } else {
        scheduleAutoSave();
      }
    }
  };

  // Track whether user has entered data
  const hasUserContent =
    bodyDirty ||
    to.trim() !== initial.to.trim() ||
    cc.trim() !== initial.cc.trim() ||
    bcc.trim() !== initial.bcc.trim() ||
    subject.trim() !== initial.subject.trim() ||
    attachments.length > 0 ||
    Boolean(draftId);

  // Only prompt "discard unsaved changes" if user edited something AND it hasn't been auto-saved yet
  const isDirty = hasUserContent && draftSaveState !== "saved";

  useEffect(() => {
    setTabDirty(tabId, isDirty);
  }, [tabId, isDirty, setTabDirty]);

  // Schedule auto-save when non-body fields change (body changes schedule via onUpdate without re-rendering)
  useEffect(() => {
    if (!initializedRef.current) return;
    scheduleAutoSave();
  }, [accountId, attachments, bcc, cc, scheduleAutoSave, subject, to]);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, []);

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
      draftId: draftIdRef.current,
    };
  };

  const handleDiscardDraft = () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const idToDelete = draftIdRef.current;
    if (idToDelete) {
      deleteLocalDraft.mutate(idToDelete, {
        onSuccess: () => showToast("Draft discarded"),
      });
    }
    forceCloseThisTab();
  };

  const handleInsertInlineImage = useCallback(
    (file: File | undefined) => {
      const ed = editorRef.current;
      if (!file || !ed) return;
      if (!file.type.startsWith("image/")) {
        showToast("Please select an image file", "error");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        if (dataUrl) {
          ed.chain().focus().setImage({ src: dataUrl, alt: file.name }).run();
        }
      };
      reader.onerror = () => showToast("Could not read image file", "error");
      reader.readAsDataURL(file);
    },
    [showToast],
  );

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
    const html = editor?.getHTML() ?? "";
    const plainBody = (editor?.getText() ?? "").trim();
    const missingBody =
      isRichHtmlEmpty(html) ||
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

    // Warn if user mentioned an attachment but didn't attach anything
    if (settings.warnMissingAttachment !== false && attachments.length === 0) {
      let userText = plainBody;
      if (initialQuotedTextRef.current) {
        const quotedIdx = userText.indexOf(initialQuotedTextRef.current.slice(0, 60));
        if (quotedIdx >= 0) {
          userText = userText.slice(0, quotedIdx);
        }
      }
      if (initialSigTextRef.current) {
        userText = userText.replace(initialSigTextRef.current, "");
      }
      const phrase = detectMissingAttachmentMention({
        subject,
        bodyText: userText,
        attachmentCount: attachments.length,
      });
      if (phrase) {
        setMissingAttachmentPhrase(phrase);
        setSendWarning("missing-attachment");
        return;
      }
    }

    executeSend(req);
  };

  const handleConfirmSendAnyway = () => {
    setSendWarning(null);
    setMissingAttachmentPhrase(null);
    const req = buildRequest(false);
    if (!req) return;
    executeSend(req);
  };

  const handleCancelSendWarning = () => {
    const kind = sendWarning;
    setSendWarning(null);
    setMissingAttachmentPhrase(null);
    window.setTimeout(() => {
      if (kind === "subject" || kind === "subject-and-body") {
        subjectInputRef.current?.focus();
      } else if (kind === "body") {
        editor?.commands.focus();
      } else if (kind === "missing-attachment") {
        fileInputRef.current?.click();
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
          : initial.mode === "draft"
            ? "Draft"
            : "New Message";

  const savedTimeLabel = lastDraftSavedAt
    ? new Date(lastDraftSavedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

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
        <div className="flex items-center gap-2.5">
          <h1 className="text-xs font-semibold tracking-tight text-fg">
            {titleLabel}
          </h1>
          {draftSaveState === "saving" && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              Saving draft...
            </span>
          )}
          {draftSaveState === "saved" && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
              {savedTimeLabel ? `Draft saved at ${savedTimeLabel}` : "Draft saved"}
            </span>
          )}
          {draftSaveState === "error" && (
            <span className="text-xs text-danger">Draft auto-save failed</span>
          )}
        </div>
        <button
          type="button"
          onClick={requestCloseThisTab}
          title="Close tab (Ctrl+W)"
          aria-label="Close compose tab"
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
                onChange={(e) => handleAccountChange(e.target.value)}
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
              onKeyDown={(e) => {
                if (e.key === "Tab" && !e.shiftKey) {
                  e.preventDefault();
                  editor?.commands.focus("start");
                }
              }}
              placeholder="Subject"
              className="min-w-0 flex-1 bg-transparent text-xs font-medium text-fg placeholder:text-fg-muted/80 focus:outline-none"
            />
          </div>

          {/* Formatting toolbar */}
          <ComposerToolbar
            editor={editor}
            onSetLink={setLink}
            onInsertInlineImage={handleInsertInlineImage}
          />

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
                title="Save draft to mail server"
                className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save to Server
              </button>
              <button
                type="button"
                onClick={handleDiscardDraft}
                title="Discard draft"
                className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-danger/50 hover:text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Discard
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
          sendWarning === "missing-attachment"
            ? "Did you forget to attach a file?"
            : sendWarning === "subject-and-body"
              ? "Send without subject and message?"
              : sendWarning === "subject"
                ? "Send without a subject?"
                : "Send without a message?"
        }
        description={
          sendWarning === "missing-attachment"
            ? `You mentioned "${missingAttachmentPhrase ?? "attachment"}" in your message, but no files are attached. Are you sure you want to send without an attachment?`
            : sendWarning === "subject-and-body"
              ? "This email has no subject and no message body. Are you sure you want to send it anyway?"
              : sendWarning === "subject"
                ? "This email has no subject. Are you sure you want to send it anyway?"
                : "This email has no message body. Are you sure you want to send it anyway?"
        }
        confirmLabel="Send Anyway"
        cancelLabel={
          sendWarning === "missing-attachment" ? "Attach File" : "Go Back"
        }
        tone="warning"
        onConfirm={handleConfirmSendAnyway}
        onCancel={handleCancelSendWarning}
      />
    </div>
  );
}
