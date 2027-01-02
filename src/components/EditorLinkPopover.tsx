import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Check, ExternalLink, Link2, Unlink, X } from "lucide-react";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_LIKE_RE = /^(?:https?:\/\/|mailto:|tel:|www\.)/i;

export function normalizeLinkHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const candidate = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
    ? trimmed
    : EMAIL_RE.test(trimmed)
      ? `mailto:${trimmed}`
      : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function EditorLinkPopover({
  editor,
  open,
  onClose,
  onError,
  onOpenExternal,
}: {
  editor: Editor | null;
  open: boolean;
  onClose: () => void;
  onError?: (message: string) => void;
  onOpenExternal?: (url: string) => void;
}) {
  const urlInputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [displayText, setDisplayText] = useState("");
  const [hasSelection, setHasSelection] = useState(false);
  const [isEditingExisting, setIsEditingExisting] = useState(false);

  useEffect(() => {
    if (!open || !editor) return;
    const prevHref = (editor.getAttributes("link").href as string | undefined) ?? "";
    const { from, to, empty } = editor.state.selection;
    const selectedText = empty ? "" : editor.state.doc.textBetween(from, to, " ");
    const editingLink = Boolean(prevHref) || editor.isActive("link");

    setIsEditingExisting(editingLink);
    setHasSelection(!empty || editingLink);
    setUrl(prevHref || (URL_LIKE_RE.test(selectedText.trim()) ? selectedText.trim() : ""));
    setDisplayText(selectedText);

    const frame = window.requestAnimationFrame(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, editor]);

  if (!open || !editor) return null;

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeLinkHref(url);
    if (normalized === null) {
      onError?.("Enter a valid http, https, mailto, or tel link");
      urlInputRef.current?.focus();
      return;
    }

    if (normalized === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      onClose();
      return;
    }

    const { empty } = editor.state.selection;
    if (empty && !isEditingExisting) {
      const label = displayText.trim() || url.trim();
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: label,
          marks: [{ type: "link", attrs: { href: normalized } }],
        })
        .run();
    } else {
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setLink({ href: normalized })
        .run();
    }
    onClose();
  };

  const handleRemove = () => {
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    onClose();
  };

  const handleCancel = () => {
    onClose();
    editor.commands.focus();
  };

  const previewHref = normalizeLinkHref(url);

  return (
    <form
      onSubmit={handleApply}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          handleCancel();
        }
      }}
      aria-label="Insert or edit link"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs sm:px-4"
    >
      <div className="flex min-w-[14rem] flex-1 items-center gap-1.5 rounded-md border border-border-strong bg-bg px-2 py-1 focus-within:border-accent">
        <Link2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        <input
          ref={urlInputRef}
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com or name@example.com"
          aria-label="Link URL"
          className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted/70 focus:outline-none"
        />
      </div>

      {!hasSelection && (
        <div className="flex min-w-[10rem] flex-1 items-center rounded-md border border-border bg-bg px-2 py-1 focus-within:border-accent sm:max-w-[14rem]">
          <input
            type="text"
            value={displayText}
            onChange={(e) => setDisplayText(e.target.value)}
            placeholder="Text to display (optional)"
            aria-label="Link display text"
            className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted/70 focus:outline-none"
          />
        </div>
      )}

      <div className="flex items-center gap-1">
        <button
          type="submit"
          className="inline-flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-bg transition-opacity hover:opacity-90"
        >
          <Check className="h-3 w-3" aria-hidden="true" />
          Apply
        </button>

        {isEditingExisting && previewHref && onOpenExternal && (
          <button
            type="button"
            onClick={() => onOpenExternal(previewHref)}
            title="Open link"
            aria-label="Open link"
            className="rounded-md border border-border bg-bg p-1 text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        {isEditingExisting && (
          <button
            type="button"
            onClick={handleRemove}
            title="Remove link"
            aria-label="Remove link"
            className="rounded-md border border-border bg-bg p-1 text-fg-muted transition-colors hover:border-danger/50 hover:text-danger"
          >
            <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          onClick={handleCancel}
          title="Cancel (Esc)"
          aria-label="Cancel link edit"
          className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
