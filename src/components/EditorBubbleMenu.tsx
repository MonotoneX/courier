import { memo, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Link2,
  Strikethrough,
  Underline,
} from "lucide-react";

const DEFAULT_HIGHLIGHT_COLOR = "#fef08a";

function getBubbleMask(editor: Editor | null): number {
  if (!editor) return 0;
  return (
    (editor.isActive("bold") ? 1 : 0) |
    (editor.isActive("italic") ? 2 : 0) |
    (editor.isActive("underline") ? 4 : 0) |
    (editor.isActive("strike") ? 8 : 0) |
    (editor.isActive("code") ? 16 : 0) |
    (editor.isActive("highlight") ? 32 : 0) |
    (editor.isActive("link") ? 64 : 0)
  );
}

export const EditorBubbleMenu = memo(function EditorBubbleMenu({
  editor,
  disabled = false,
  onOpenLink,
}: {
  editor: Editor | null;
  disabled?: boolean;
  onOpenLink: () => void;
}) {
  const [mask, setMask] = useState(0);

  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const next = getBubbleMask(editor);
      setMask((prev) => (prev === next ? prev : next));
    };
    sync();
    editor.on("selectionUpdate", sync);
    editor.on("update", sync);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("update", sync);
    };
  }, [editor]);

  if (!editor) return null;

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: "top", offset: 8 }}
      shouldShow={({ editor: ed, state }) => {
        if (disabled || !ed.isEditable) return false;
        const { from, to, empty } = state.selection;
        if (empty || from === to) return false;
        // Skip image node selections (ResizableImageNode has its own preset bar) and code blocks
        if (ed.isActive("image") || ed.isActive("codeBlock")) return false;
        return state.doc.textBetween(from, to, "").trim().length > 0;
      }}
    >
      <div
        role="toolbar"
        aria-label="Selection formatting"
        onMouseDown={(e) => e.preventDefault()}
        className="flex items-center gap-0.5 rounded-lg border border-border-strong bg-surface p-1 text-xs"
      >
        <button
          type="button"
          tabIndex={-1}
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-label="Bold"
          aria-pressed={(mask & 1) !== 0}
          title="Bold (Ctrl+B)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 1) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-label="Italic"
          aria-pressed={(mask & 2) !== 0}
          title="Italic (Ctrl+I)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 2) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          aria-label="Underline"
          aria-pressed={(mask & 4) !== 0}
          title="Underline (Ctrl+U)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 4) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Underline className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          aria-label="Strikethrough"
          aria-pressed={(mask & 8) !== 0}
          title="Strikethrough (Ctrl+Shift+S)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 8) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => editor.chain().focus().toggleCode().run()}
          aria-label="Inline code"
          aria-pressed={(mask & 16) !== 0}
          title="Inline Code (Ctrl+E)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 16) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Code className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

        <button
          type="button"
          tabIndex={-1}
          onClick={() => {
            if ((mask & 32) !== 0) {
              editor.chain().focus().unsetHighlight().run();
            } else {
              editor
                .chain()
                .focus()
                .setHighlight({ color: DEFAULT_HIGHLIGHT_COLOR })
                .run();
            }
          }}
          aria-label="Toggle highlight"
          aria-pressed={(mask & 32) !== 0}
          title="Highlight"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 32) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={onOpenLink}
          aria-label="Insert or edit link"
          aria-pressed={(mask & 64) !== 0}
          title="Link (Ctrl+Shift+K)"
          className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
            (mask & 64) !== 0 ? "bg-surface-2 text-fg" : ""
          }`}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </BubbleMenu>
  );
});
