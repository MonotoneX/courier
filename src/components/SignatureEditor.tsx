import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  RemoveFormatting,
} from "lucide-react";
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
  const lastEmittedRef = useRef<string>(value);
  const updateTimerRef = useRef<number | null>(null);
  const [, setToolbarMask] = useState(0);

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit,
      Link.configure({
        openOnClick: false,
      }),
      ImageExtension,
      Placeholder.configure({
        placeholder: "Best regards, Your Name (supports bold, links, and images)",
      }),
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
      editor.commands.setContent(normalized || "", false);
    }
  }, [editor, value]);

  const handleSetLink = () => {
    if (!editor) return;
    const prev = editor.getAttributes("link").href as string | undefined;
    const raw = window.prompt("Enter link URL", prev || "https://");
    if (raw === null) return;
    const trimmed = raw.trim();
    if (trimmed === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const candidate = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    try {
      const parsed = new URL(candidate);
      if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) {
        showToast("Only http, https, and mailto links are allowed", "error");
        return;
      }
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setLink({ href: parsed.href })
        .run();
    } catch {
      showToast("Please enter a valid URL", "error");
    }
  };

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

  const handleInsertImageUrl = () => {
    if (!editor) return;
    const url = window.prompt("Enter image URL (https://...) or leave blank to cancel", "https://");
    if (!url || !url.trim()) return;
    const trimmed = url.trim();
    if (!/^(https?:\/\/|data:image\/)/i.test(trimmed)) {
      showToast("Image URL must start with https://, http://, or data:image/", "error");
      return;
    }
    editor.chain().focus().setImage({ src: trimmed, alt: "Signature image" }).run();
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
          aria-pressed={editor?.isActive("bold") ?? false}
          title="Bold"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            editor?.isActive("bold") ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          aria-label="Italic"
          aria-pressed={editor?.isActive("italic") ?? false}
          title="Italic"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            editor?.isActive("italic") ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          aria-label="Bullet list"
          aria-pressed={editor?.isActive("bulletList") ?? false}
          title="Bullet List"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            editor?.isActive("bulletList") ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          aria-label="Ordered list"
          aria-pressed={editor?.isActive("orderedList") ?? false}
          title="Ordered List"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            editor?.isActive("orderedList") ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={handleSetLink}
          aria-label="Insert link"
          aria-pressed={editor?.isActive("link") ?? false}
          title="Insert Link"
          className={`rounded p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            editor?.isActive("link") ? "bg-surface-2 text-fg" : ""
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
          onClick={handleInsertImageUrl}
          aria-label="Insert image from URL"
          title="Insert Image from URL"
          className="rounded px-1.5 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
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

      <div className="signature-editor max-h-56 overflow-y-auto px-2.5 py-2">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
