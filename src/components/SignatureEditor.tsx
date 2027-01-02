import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import Typography from "@tiptap/extension-typography";
import {
  Bold,
  Check,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  RemoveFormatting,
  X,
} from "lucide-react";
import { EditorLinkPopover } from "@/components/EditorLinkPopover";
import { api } from "@/lib/ipc";
import { createCourierKeymapExtension } from "@/lib/tiptapFormatting";
import {
  handleTipTapImagePaste,
  ImageExtension,
  isRichHtmlEmpty,
  normalizeSignatureHtml,
} from "@/lib/tiptapImage";
import { useUiStore } from "@/store/uiStore";

const MAX_SIGNATURE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

function getSignatureToolbarMask(editor: Editor | null): number {
  if (!editor) return 0;
  return (
    (editor.isActive("bold") ? 1 : 0) |
    (editor.isActive("italic") ? 2 : 0) |
    (editor.isActive("bulletList") ? 4 : 0) |
    (editor.isActive("orderedList") ? 8 : 0) |
    (editor.isActive("link") ? 16 : 0)
  );
}

export function SignatureEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (html: string) => void;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageUrlInputRef = useRef<HTMLInputElement>(null);
  const lastEmittedRef = useRef<string>(value);
  const updateTimerRef = useRef<number | null>(null);
  const [toolbarMask, setToolbarMask] = useState(0);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [imageUrlOpen, setImageUrlOpen] = useState(false);
  const [imageUrlValue, setImageUrlValue] = useState("");

  const keymapExtension = useMemo(
    () =>
      createCourierKeymapExtension(() => {
        setImageUrlOpen(false);
        setLinkPopoverOpen(true);
      }),
    [],
  );

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
        },
        dropcursor: {
          color: "var(--accent)",
          width: 2,
        },
      }),
      Typography,
      ImageExtension,
      Placeholder.configure({
        placeholder: "Best regards, Your Name (supports bold, links, and images)",
      }),
      keymapExtension,
    ],
    content: normalizeSignatureHtml(value),
    editorProps: {
      handlePaste: (view, event) =>
        handleTipTapImagePaste(view as never, event, {
          maxBytes: MAX_SIGNATURE_IMAGE_BYTES,
          onError: (msg) => showToast(msg, "error"),
        }),
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const nextMask = getSignatureToolbarMask(ed);
      setToolbarMask((prev) => (prev === nextMask ? prev : nextMask));
    },
    onBlur: ({ editor: ed }) => {
      if (updateTimerRef.current !== null) {
        window.clearTimeout(updateTimerRef.current);
        updateTimerRef.current = null;
        const html = ed.getHTML();
        const next = isRichHtmlEmpty(html) ? "" : html;
        if (next !== lastEmittedRef.current) {
          lastEmittedRef.current = next;
          onChange(next);
        }
      }
    },
    onUpdate: ({ editor: ed }) => {
      const nextMask = getSignatureToolbarMask(ed);
      setToolbarMask((prev) => (prev === nextMask ? prev : nextMask));
      if (updateTimerRef.current !== null) {
        window.clearTimeout(updateTimerRef.current);
      }
      updateTimerRef.current = window.setTimeout(() => {
        updateTimerRef.current = null;
        const html = ed.getHTML();
        const next = isRichHtmlEmpty(html) ? "" : html;
        lastEmittedRef.current = next;
        onChange(next);
      }, 150);
    },
  });

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    return () => {
      if (updateTimerRef.current !== null) {
        window.clearTimeout(updateTimerRef.current);
        updateTimerRef.current = null;
        if (editor && !editor.isDestroyed) {
          const html = editor.getHTML();
          const next = isRichHtmlEmpty(html) ? "" : html;
          if (next !== lastEmittedRef.current) {
            lastEmittedRef.current = next;
            onChangeRef.current(next);
          }
        }
      }
    };
  }, [editor]);

  // Sync external resets (e.g. clicking Reset or switching accounts)
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    const normalized = normalizeSignatureHtml(value);
    if (editor.getHTML() !== normalized) {
      editor.commands.setContent(normalized || "", { emitUpdate: false });
    }
  }, [editor, value]);

  useEffect(() => {
    if (!imageUrlOpen) return;
    const frame = window.requestAnimationFrame(() => {
      imageUrlInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [imageUrlOpen]);

  const handleInsertImageFile = (file: File | undefined) => {
    if (!file || !editor) return;
    if (!file.type.startsWith("image/")) {
      showToast("Please select an image file", "error");
      return;
    }
    if (file.size > MAX_SIGNATURE_IMAGE_BYTES) {
      showToast("Signature image must be under 2 MB", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (dataUrl) {
        editor
          .chain()
          .focus()
          .setImage({
            src: dataUrl,
            alt: file.name,
          })
          .run();
      }
    };
    reader.onerror = () => {
      showToast("Could not read image file", "error");
    };
    reader.readAsDataURL(file);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleApplyImageUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor) return;
    const trimmed = imageUrlValue.trim();
    if (!trimmed) {
      setImageUrlOpen(false);
      editor.commands.focus();
      return;
    }
    if (!/^(https?:\/\/|data:image\/)/i.test(trimmed)) {
      showToast(
        "Image URL must start with https://, http://, or data:image/",
        "error",
      );
      imageUrlInputRef.current?.focus();
      return;
    }
    editor
      .chain()
      .focus()
      .setImage({ src: trimmed, alt: "Signature image" })
      .run();
    setImageUrlValue("");
    setImageUrlOpen(false);
  };

  return (
    <div className="overflow-hidden rounded-md border border-border bg-bg focus-within:border-accent">
      <div
        role="toolbar"
        aria-label="Signature formatting"
        className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface/60 px-2 py-1"
      >
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBold().run()}
          aria-label="Bold"
          aria-pressed={(toolbarMask & 1) !== 0}
          title="Bold (Ctrl+B)"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (toolbarMask & 1) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          aria-label="Italic"
          aria-pressed={(toolbarMask & 2) !== 0}
          title="Italic (Ctrl+I)"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (toolbarMask & 2) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          aria-label="Bullet list"
          aria-pressed={(toolbarMask & 4) !== 0}
          title="Bullet List"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (toolbarMask & 4) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          aria-label="Ordered list"
          aria-pressed={(toolbarMask & 8) !== 0}
          title="Ordered List"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (toolbarMask & 8) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            setImageUrlOpen(false);
            setLinkPopoverOpen((prev) => !prev);
          }}
          aria-label="Insert link"
          aria-pressed={(toolbarMask & 16) !== 0 || linkPopoverOpen}
          title="Insert Link (Ctrl+Shift+K)"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (toolbarMask & 16) !== 0 || linkPopoverOpen
              ? "bg-surface-2 text-fg"
              : ""
          }`}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="mx-1 h-3.5 w-px bg-border" aria-hidden="true" />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => handleInsertImageFile(e.target.files?.[0])}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          aria-label="Upload image to signature"
          title="Insert Image from file"
          className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Image</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setLinkPopoverOpen(false);
            setImageUrlOpen((prev) => !prev);
          }}
          aria-label="Insert image from URL"
          aria-pressed={imageUrlOpen}
          title="Insert Image from URL"
          className={`rounded px-1.5 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            imageUrlOpen ? "bg-surface-2 text-fg" : ""
          }`}
        >
          URL
        </button>

        <div className="flex-1" />

        <button
          type="button"
          onClick={() =>
            editor?.chain().focus().clearNodes().unsetAllMarks().run()
          }
          aria-label="Clear formatting"
          title="Clear formatting"
          className="rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <RemoveFormatting className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <EditorLinkPopover
        editor={editor}
        open={linkPopoverOpen}
        onClose={() => setLinkPopoverOpen(false)}
        onError={(msg) => showToast(msg, "error")}
        onOpenExternal={(href) => void api.openExternalUrl(href)}
      />

      {imageUrlOpen && (
        <form
          onSubmit={handleApplyImageUrl}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setImageUrlOpen(false);
              editor?.commands.focus();
            }
          }}
          className="flex items-center gap-1.5 border-b border-border bg-surface px-2.5 py-1.5 text-xs"
        >
          <input
            ref={imageUrlInputRef}
            type="text"
            value={imageUrlValue}
            onChange={(e) => setImageUrlValue(e.target.value)}
            placeholder="https://example.com/logo.png"
            aria-label="Image URL"
            className="min-w-0 flex-1 rounded border border-border-strong bg-bg px-2 py-1 text-xs text-fg placeholder:text-fg-muted/70 focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded bg-fg px-2 py-1 text-xs font-medium text-bg hover:opacity-90"
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            Insert
          </button>
          <button
            type="button"
            onClick={() => {
              setImageUrlOpen(false);
              editor?.commands.focus();
            }}
            aria-label="Cancel image URL"
            className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      )}

      <div
        className="signature-editor max-h-56 cursor-text overflow-y-auto px-2.5 py-2"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            editor?.commands.focus("end");
          }
        }}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
