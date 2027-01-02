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
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import {
  Color,
  FontFamily,
  FontSize,
  TextStyle,
} from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Typography from "@tiptap/extension-typography";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Check,
  ChevronDown,
  Clock,
  Code,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Loader2,
  Paperclip,
  Quote,
  Redo2,
  RemoveFormatting,
  Save,
  Send,
  SquareCode,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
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
  useSchedulePendingSend,
  useScheduleSend,
  useSendMail,
  useSettings,
} from "@/lib/queries";
import { formatBytes } from "@/lib/format";
import { detectMissingAttachmentMention } from "@/lib/attachmentDetector";
import {
  createCourierKeymapExtension,
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_OPTIONS,
  formatEmailBodyHtml,
  HIGHLIGHT_COLOR_SWATCHES,
  TEXT_COLOR_SWATCHES,
} from "@/lib/tiptapFormatting";
import {
  handleTipTapImagePaste,
  ImageExtension,
  isRichHtmlEmpty,
  normalizeSignatureHtml,
} from "@/lib/tiptapImage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EditorBubbleMenu } from "@/components/EditorBubbleMenu";
import { EditorLinkPopover } from "@/components/EditorLinkPopover";
import {
  formatRecipientList,
  mergeRecipientsUnique,
  parseRecipientList,
  RecipientField,
  type DraggedRecipientPayload,
  type RecipientFieldId,
} from "@/components/RecipientField";
import { useUiStore, type ComposerState } from "@/store/uiStore";
import type { OutboundAttachmentInput, SendMailRequest } from "@/types/courier";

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

interface ToolbarSnapshot {
  mask: number;
  fontFamily: string;
  fontSize: string;
  color: string;
  highlight: string;
  align: "left" | "center" | "right" | "justify";
}

const EMPTY_TOOLBAR_SNAPSHOT: ToolbarSnapshot = {
  mask: 0,
  fontFamily: "",
  fontSize: "",
  color: "",
  highlight: "",
  align: "left",
};

function getComposerToolbarSnapshot(editor: Editor | null): ToolbarSnapshot {
  if (!editor) return EMPTY_TOOLBAR_SNAPSHOT;
  const mask =
    (editor.isActive("bold") ? 1 : 0) |
    (editor.isActive("italic") ? 2 : 0) |
    (editor.isActive("code") ? 4 : 0) |
    (editor.isActive("bulletList") ? 8 : 0) |
    (editor.isActive("orderedList") ? 16 : 0) |
    (editor.isActive("blockquote") ? 32 : 0) |
    (editor.isActive("link") ? 64 : 0) |
    (editor.isActive("strike") ? 128 : 0) |
    (editor.can().undo() ? 256 : 0) |
    (editor.can().redo() ? 512 : 0) |
    (editor.isActive("underline") ? 1024 : 0) |
    (editor.isActive("table") ? 2048 : 0) |
    (editor.isActive("taskList") ? 4096 : 0) |
    (editor.isActive("codeBlock") ? 8192 : 0);

  const textStyle = editor.getAttributes("textStyle") as {
    fontFamily?: string;
    fontSize?: string;
    color?: string;
  };
  const highlightAttrs = editor.getAttributes("highlight") as {
    color?: string;
  };
  const align: ToolbarSnapshot["align"] = editor.isActive({
    textAlign: "center",
  })
    ? "center"
    : editor.isActive({ textAlign: "right" })
      ? "right"
      : editor.isActive({ textAlign: "justify" })
        ? "justify"
        : "left";

  return {
    mask,
    fontFamily: textStyle.fontFamily ?? "",
    fontSize: textStyle.fontSize ?? "",
    color: textStyle.color ?? "",
    highlight: highlightAttrs.color ?? "",
    align,
  };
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
  const [snap, setSnap] = useState<ToolbarSnapshot>(EMPTY_TOOLBAR_SNAPSHOT);

  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const next = getComposerToolbarSnapshot(editor);
      setSnap((prev) =>
        prev.mask === next.mask &&
        prev.fontFamily === next.fontFamily &&
        prev.fontSize === next.fontSize &&
        prev.color === next.color &&
        prev.highlight === next.highlight &&
        prev.align === next.align
          ? prev
          : next,
      );
    };
    sync();
    editor.on("selectionUpdate", sync);
    editor.on("update", sync);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("update", sync);
    };
  }, [editor]);

  const { mask } = snap;
  const inTable = (mask & 2048) !== 0;
  const currentFontLabel =
    FONT_FAMILY_OPTIONS.find((f) => f.value === snap.fontFamily)?.label ??
    "Default";
  const currentSizeLabel =
    FONT_SIZE_OPTIONS.find((s) => s.value === snap.fontSize)?.label ?? "Normal";

  const AlignIcon =
    snap.align === "center"
      ? AlignCenter
      : snap.align === "right"
        ? AlignRight
        : snap.align === "justify"
          ? AlignJustify
          : AlignLeft;

  return (
    <div
      role="toolbar"
      aria-label="Text formatting"
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-surface/60 px-3 py-1.5"
    >
      {/* Undo / Redo */}
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().undo().run()}
        disabled={(mask & 256) === 0}
        aria-label="Undo"
        className="rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-35"
        title="Undo (Ctrl+Z)"
      >
        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().redo().run()}
        disabled={(mask & 512) === 0}
        aria-label="Redo"
        className="rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-35"
        title="Redo (Ctrl+Shift+Z)"
      >
        <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

      {/* Font Family */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Font family"
            title="Font family"
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <span className="max-w-[5.25rem] truncate">{currentFontLabel}</span>
            <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 min-w-[9.5rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
          >
            {FONT_FAMILY_OPTIONS.map((opt) => (
              <DropdownMenu.Item
                key={opt.label}
                onSelect={() => {
                  if (!editor) return;
                  if (opt.value) {
                    editor.chain().focus().setFontFamily(opt.value).run();
                  } else {
                    editor.chain().focus().unsetFontFamily().run();
                  }
                }}
                style={opt.value ? { fontFamily: opt.value } : undefined}
                className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
              >
                <span>{opt.label}</span>
                {snap.fontFamily === opt.value && (
                  <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                )}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {/* Font Size */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Font size"
            title="Font size"
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <span>{currentSizeLabel}</span>
            <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 min-w-[7.5rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
          >
            {FONT_SIZE_OPTIONS.map((opt) => (
              <DropdownMenu.Item
                key={opt.label}
                onSelect={() => {
                  if (!editor) return;
                  if (opt.value) {
                    editor.chain().focus().setFontSize(opt.value).run();
                  } else {
                    editor.chain().focus().unsetFontSize().run();
                  }
                }}
                className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
              >
                <span style={opt.value ? { fontSize: opt.value } : undefined}>
                  {opt.label}
                </span>
                {snap.fontSize === opt.value && (
                  <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                )}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

      {/* Inline Marks: Bold, Italic, Underline, Strikethrough */}
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleBold().run()}
        aria-label="Bold"
        aria-pressed={(mask & 1) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 1) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Bold (Ctrl+B)"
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
        title="Italic (Ctrl+I)"
      >
        <Italic className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleUnderline().run()}
        aria-label="Underline"
        aria-pressed={(mask & 1024) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 1024) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Underline (Ctrl+U)"
      >
        <UnderlineIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
        aria-label="Strikethrough"
        aria-pressed={(mask & 128) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 128) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Strikethrough"
      >
        <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {/* Text Color */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Text color"
            title="Text color"
            className="flex items-center gap-0.5 rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <Baseline
              className="h-3.5 w-3.5"
              style={snap.color ? { color: snap.color } : undefined}
              aria-hidden="true"
            />
            <ChevronDown className="h-2.5 w-2.5 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 rounded-lg border border-border-strong bg-surface p-2 text-xs text-fg"
          >
            <div className="mb-1.5 text-[11px] font-medium text-fg-muted">
              Text color
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              {TEXT_COLOR_SWATCHES.map((swatch) => (
                <DropdownMenu.Item
                  key={swatch.label}
                  onSelect={() => {
                    if (!editor) return;
                    if (swatch.value) {
                      editor.chain().focus().setColor(swatch.value).run();
                    } else {
                      editor.chain().focus().unsetColor().run();
                    }
                  }}
                  title={swatch.label}
                  aria-label={swatch.label}
                  className={`flex h-5 w-5 cursor-pointer items-center justify-center rounded border outline-none ${
                    snap.color === swatch.value
                      ? "border-accent ring-1 ring-accent"
                      : "border-border-strong hover:scale-110"
                  }`}
                  style={{
                    backgroundColor: swatch.value || "transparent",
                  }}
                >
                  {!swatch.value && (
                    <span className="text-[10px] font-medium text-fg-muted">
                      A
                    </span>
                  )}
                </DropdownMenu.Item>
              ))}
            </div>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {/* Highlight Color */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Highlight color"
            title="Highlight color"
            className={`flex items-center gap-0.5 rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
              snap.highlight ? "bg-surface-2 text-fg" : ""
            }`}
          >
            <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
            <ChevronDown className="h-2.5 w-2.5 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 rounded-lg border border-border-strong bg-surface p-2 text-xs text-fg"
          >
            <div className="mb-1.5 text-[11px] font-medium text-fg-muted">
              Highlight
            </div>
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_COLOR_SWATCHES.map((swatch) => (
                <DropdownMenu.Item
                  key={swatch.label}
                  onSelect={() => {
                    if (!editor) return;
                    if (swatch.value) {
                      editor
                        .chain()
                        .focus()
                        .setHighlight({ color: swatch.value })
                        .run();
                    } else {
                      editor.chain().focus().unsetHighlight().run();
                    }
                  }}
                  title={swatch.label}
                  aria-label={swatch.label}
                  className={`flex h-5 w-5 cursor-pointer items-center justify-center rounded border outline-none ${
                    snap.highlight === swatch.value
                      ? "border-accent ring-1 ring-accent"
                      : "border-border-strong hover:scale-110"
                  }`}
                  style={{
                    backgroundColor: swatch.value || "transparent",
                  }}
                >
                  {!swatch.value && (
                    <X className="h-3 w-3 text-fg-muted" aria-hidden="true" />
                  )}
                </DropdownMenu.Item>
              ))}
            </div>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

      {/* Text Alignment */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Text alignment"
            title="Text alignment"
            className="flex items-center gap-0.5 rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <AlignIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <ChevronDown className="h-2.5 w-2.5 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 min-w-[8rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
          >
            {(
              [
                { value: "left", label: "Align left", Icon: AlignLeft },
                { value: "center", label: "Align center", Icon: AlignCenter },
                { value: "right", label: "Align right", Icon: AlignRight },
                { value: "justify", label: "Justify", Icon: AlignJustify },
              ] as const
            ).map(({ value, label, Icon }) => (
              <DropdownMenu.Item
                key={value}
                onSelect={() =>
                  editor?.chain().focus().setTextAlign(value).run()
                }
                className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
                  <span>{label}</span>
                </span>
                {snap.align === value && (
                  <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                )}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {/* Lists, Task List, Quote, Code */}
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
        aria-label="Bullet List"
        aria-pressed={(mask & 8) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 8) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Bullet List (Ctrl+Shift+8)"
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
        title="Ordered List (Ctrl+Shift+7)"
      >
        <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleTaskList().run()}
        aria-label="Task List"
        aria-pressed={(mask & 4096) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 4096) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Checklist (Ctrl+Shift+9)"
      >
        <ListTodo className="h-3.5 w-3.5" aria-hidden="true" />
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
        title="Quote (Ctrl+Shift+B)"
      >
        <Quote className="h-3.5 w-3.5" aria-hidden="true" />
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
        title="Inline Code (Ctrl+E)"
      >
        <Code className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
        aria-label="Code Block"
        aria-pressed={(mask & 8192) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 8192) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Code Block (```)"
      >
        <SquareCode className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

      {/* Link, Inline Image, Table */}
      <button
        type="button"
        tabIndex={-1}
        onClick={onSetLink}
        aria-label="Insert Link"
        aria-pressed={(mask & 64) !== 0}
        className={`rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
          (mask & 64) !== 0 ? "bg-surface-2 text-fg" : ""
        }`}
        title="Insert Link (Ctrl+Shift+K)"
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

      {/* Table Menu */}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Table"
            title="Table"
            className={`flex items-center gap-0.5 rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg ${
              inTable ? "bg-surface-2 text-fg" : ""
            }`}
          >
            <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
            <ChevronDown className="h-2.5 w-2.5 opacity-70" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 min-w-[10.5rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
          >
            <DropdownMenu.Item
              onSelect={() =>
                editor
                  ?.chain()
                  .focus()
                  .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                  .run()
              }
              className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
            >
              Insert 3×3 table
            </DropdownMenu.Item>
            {inTable && (
              <>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().addRowBefore().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Add row above
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().addRowAfter().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Add row below
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().deleteRow().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Delete row
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().addColumnBefore().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Add column left
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().addColumnAfter().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Add column right
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().deleteColumn().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Delete column
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item
                  onSelect={() =>
                    editor?.chain().focus().deleteTable().run()
                  }
                  className="flex cursor-pointer items-center rounded-md px-2.5 py-1.5 text-danger outline-none hover:bg-surface-2 focus:bg-surface-2"
                >
                  Delete table
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {/* Clear Formatting */}
      <button
        type="button"
        tabIndex={-1}
        onClick={() =>
          editor
            ?.chain()
            .focus()
            .unsetAllMarks()
            .clearNodes()
            .unsetTextAlign()
            .run()
        }
        aria-label="Clear Formatting"
        className="rounded p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        title="Clear Formatting"
      >
        <RemoveFormatting className="h-3.5 w-3.5" aria-hidden="true" />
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
  const isActiveTab = useUiStore((s) => s.activeTabId === tabId);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const accountWizardOpen = useUiStore((s) => s.accountWizardOpen);
  const pendingCloseTabId = useUiStore((s) => s.pendingCloseTabId);

  const { data: accounts = [] } = useAccounts();
  const { data: contacts = [] } = useContacts("");
  const { data: settings = DEFAULT_SETTINGS } = useSettings();
  const sendMail = useSendMail();
  const schedulePendingSend = useSchedulePendingSend();
  const scheduleSend = useScheduleSend();
  const { mutateAsync: saveLocalDraftAsync } = useSaveLocalDraft();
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
  const [draggedRecipient, setDraggedRecipient] =
    useState<DraggedRecipientPayload | null>(null);
  const pendingRecipientDraftsRef = useRef<Record<RecipientFieldId, string>>({
    to: "",
    cc: "",
    bcc: "",
  });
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
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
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
  const saveInFlightRef = useRef(false);
  const pendingResaveRef = useRef(false);
  const mountedRef = useRef(true);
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

  const runAutoSave = useCallback(() => {
    if (!mountedRef.current) return;
    if (saveInFlightRef.current) {
      pendingResaveRef.current = true;
      return;
    }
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
    if (snapshot === lastSavedSignatureRef.current) {
      if (draftIdRef.current) {
        setDraftSaveState("saved");
      }
      return;
    }

    saveInFlightRef.current = true;
    pendingResaveRef.current = false;
    setDraftSaveState("saving");
    void saveLocalDraftAsync({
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
        lastSavedSignatureRef.current = snapshot;
        if (!mountedRef.current) return;
        setDraftId(saved.draftId);
        setLastDraftSavedAt(Date.now());
        if (autoSaveTimerRef.current !== null || pendingResaveRef.current) {
          setDraftSaveState("idle");
        } else {
          setDraftSaveState("saved");
        }
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setDraftSaveState("error");
      })
      .finally(() => {
        saveInFlightRef.current = false;
        if (mountedRef.current && pendingResaveRef.current) {
          pendingResaveRef.current = false;
          runAutoSave();
        }
      });
  }, [initial.inReplyTo, saveLocalDraftAsync]);

  const scheduleAutoSave = useCallback(() => {
    if (!initializedRef.current) return;
    // Mark draft as dirty immediately so closing within the 1.5s debounce window prompts/protects edits
    setDraftSaveState((prev) => (prev === "saved" ? "idle" : prev));
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      runAutoSave();
    }, 1500);
  }, [runAutoSave]);

  const openLinkPopover = useCallback(() => {
    setLinkPopoverOpen(true);
  }, []);

  const keymapExtension = useMemo(
    () => createCourierKeymapExtension(openLinkPopover),
    [openLinkPopover],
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
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      Highlight.configure({
        multicolor: true,
      }),
      TextAlign.configure({
        types: ["heading", "paragraph"],
      }),
      TableKit.configure({
        table: {
          resizable: false,
        },
      }),
      TaskList,
      TaskItem.configure({
        nested: true,
      }),
      Typography,
      ImageExtension,
      Placeholder.configure({
        placeholder: "Write your message... (Markdown & smart quotes supported)",
      }),
      keymapExtension,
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
        editor.commands.setContent(initial.initialBodyHtml, {
          emitUpdate: false,
        });
      }
      initialEditorHtmlRef.current = editor.getHTML();
      initialSigTextRef.current = "";
      initialQuotedTextRef.current = "";
      setBodyDirty(false);
      window.requestAnimationFrame(() => editor.commands.focus("end"));
      return;
    }

    const acc = accounts.find((a) => a.id === chosenAccountId);
    const normalizedSig = normalizeSignatureHtml(acc?.signature);
    const sigHtml = normalizedSig ? `<p></p>${normalizedSig}` : "";
    const initialContent = `${sigHtml}${initial.quotedHtml || ""}`;
    if (initialContent) {
      editor.commands.setContent(initialContent, { emitUpdate: false });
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
    if (initial.mode === "reply" || initial.mode === "replyAll") {
      window.requestAnimationFrame(() => editor.commands.focus("start"));
    }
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
      editor.commands.setContent(updatedHtml || "<p></p>", {
        emitUpdate: false,
      });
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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

  const handleRecipientDraftChange = useCallback(
    (fieldId: RecipientFieldId, draft: string) => {
      pendingRecipientDraftsRef.current[fieldId] = draft;
    },
    [],
  );

  const handleDropRecipient = useCallback(
    (
      payload: DraggedRecipientPayload,
      targetField: RecipientFieldId,
      targetIndex?: number,
    ) => {
      const getVal = (f: RecipientFieldId) =>
        f === "to" ? to : f === "cc" ? cc : bcc;
      const setVal = (f: RecipientFieldId, val: string) => {
        if (f === "to") setTo(val);
        else if (f === "cc") setCc(val);
        else setBcc(val);
      };

      const sourceChips = parseRecipientList(getVal(payload.sourceField));
      const removed = sourceChips[payload.index];
      if (!removed) {
        setDraggedRecipient(null);
        return;
      }

      if (payload.sourceField === targetField) {
        const next = sourceChips.filter((_, i) => i !== payload.index);
        const insertAt =
          targetIndex !== undefined
            ? targetIndex > payload.index
              ? targetIndex - 1
              : targetIndex
            : next.length;
        next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, removed);
        setVal(targetField, formatRecipientList(next));
      } else {
        const nextSource = sourceChips.filter((_, i) => i !== payload.index);
        const targetChips = parseRecipientList(getVal(targetField));
        const alreadyInTarget = targetChips.some(
          (c) => c.email.toLowerCase() === removed.email.toLowerCase(),
        );
        let nextTarget = targetChips;
        if (!alreadyInTarget) {
          nextTarget = [...targetChips];
          const insertAt =
            targetIndex !== undefined ? targetIndex : nextTarget.length;
          nextTarget.splice(
            Math.max(0, Math.min(nextTarget.length, insertAt)),
            0,
            removed,
          );
        }
        setVal(payload.sourceField, formatRecipientList(nextSource));
        setVal(targetField, formatRecipientList(nextTarget));
      }

      setDraggedRecipient(null);
    },
    [to, cc, bcc],
  );

  const buildRequest = (isDraft: boolean): SendMailRequest | null => {
    const resolvedAccountId = accountId || accounts[0]?.id;
    if (!resolvedAccountId) {
      showToast("Connect an email account before sending", "error");
      return null;
    }
    const resolveField = (committed: string, fieldId: RecipientFieldId) => {
      const pending = pendingRecipientDraftsRef.current[fieldId].trim();
      if (!pending) return committed.trim();
      const merged = mergeRecipientsUnique(
        parseRecipientList(committed),
        parseRecipientList(pending),
      );
      return formatRecipientList(merged);
    };
    const resolvedTo = resolveField(to, "to");
    const resolvedCc = resolveField(cc, "cc");
    const resolvedBcc = resolveField(bcc, "bcc");

    if (!isDraft && !resolvedTo) {
      showToast("Please specify at least one recipient", "error");
      return null;
    }
    if (!isDraft) {
      const allChips = [
        ...parseRecipientList(resolvedTo),
        ...parseRecipientList(resolvedCc),
        ...parseRecipientList(resolvedBcc),
      ];
      const invalid = allChips.find((c) => !c.valid);
      if (invalid) {
        showToast(`Invalid email address: ${invalid.email}`, "error");
        return null;
      }
    }
    return {
      accountId: resolvedAccountId,
      to: resolvedTo,
      cc: resolvedCc ? resolvedCc : null,
      bcc: resolvedBcc ? resolvedBcc : null,
      subject: subject.trim() || "(No subject)",
      bodyHtml: formatEmailBodyHtml(editor?.getHTML() ?? ""),
      bodyText: editor?.getText() ?? "",
      inReplyTo: initial.inReplyTo,
      isDraft,
      attachments: attachments.map(({ filename, contentType, dataBase64 }) => ({
        filename,
        contentType,
        dataBase64,
      })),
      draftId: draftIdRef.current,
      remoteDraftMessageId: initial.remoteDraftMessageId ?? null,
      remoteDraftFolderId: initial.remoteDraftFolderId ?? null,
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
      if (file.size > 4 * 1024 * 1024) {
        showToast("Inline image must be under 4 MB", "error");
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
      schedulePendingSend.mutate(
        { req, delaySeconds: delaySecs },
        {
          onSuccess: () => {
            forceCloseThisTab();
          },
          onError: (err) =>
            showToast(
              err instanceof Error ? err.message : "Failed to schedule send",
              "error",
            ),
        },
      );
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

  const setLink = useCallback(() => {
    setLinkPopoverOpen((prev) => !prev);
  }, []);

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
                onDragEnter={() => {
                  if (draggedRecipient) setShowCcBcc(true);
                }}
                onDragOver={(e) => {
                  if (draggedRecipient) {
                    e.preventDefault();
                    setShowCcBcc(true);
                  }
                }}
                className="ml-2 shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
              >
                Cc / Bcc
              </button>
            )}
          </div>

          {/* Recipients */}
          <RecipientField
            fieldId="to"
            label="To"
            value={to}
            onChange={setTo}
            onDraftChange={handleRecipientDraftChange}
            contacts={contacts}
            placeholder="recipient@example.com"
            autoFocus={initial.mode === "new" || initial.mode === "forward"}
            draggedRecipient={draggedRecipient}
            onDragStartRecipient={setDraggedRecipient}
            onDragEndRecipient={() => setDraggedRecipient(null)}
            onDropRecipient={handleDropRecipient}
          />

          {showCcBcc && (
            <>
              <RecipientField
                fieldId="cc"
                label="Cc"
                value={cc}
                onChange={setCc}
                onDraftChange={handleRecipientDraftChange}
                contacts={contacts}
                placeholder="cc@example.com"
                draggedRecipient={draggedRecipient}
                onDragStartRecipient={setDraggedRecipient}
                onDragEndRecipient={() => setDraggedRecipient(null)}
                onDropRecipient={handleDropRecipient}
              />
              <RecipientField
                fieldId="bcc"
                label="Bcc"
                value={bcc}
                onChange={setBcc}
                onDraftChange={handleRecipientDraftChange}
                contacts={contacts}
                placeholder="bcc@example.com"
                draggedRecipient={draggedRecipient}
                onDragStartRecipient={setDraggedRecipient}
                onDragEndRecipient={() => setDraggedRecipient(null)}
                onDropRecipient={handleDropRecipient}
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

          {/* Inline Link Popover */}
          <EditorLinkPopover
            editor={editor}
            open={linkPopoverOpen}
            onClose={() => setLinkPopoverOpen(false)}
            onError={(msg) => showToast(msg, "error")}
            onOpenExternal={(href) => void api.openExternalUrl(href)}
          />

          {/* Rich text body */}
          <div
            className="flex flex-1 cursor-text flex-col overflow-y-auto px-4 py-3.5 sm:px-5"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                e.preventDefault();
                editor?.commands.focus("end");
              }
            }}
          >
            <EditorBubbleMenu
              editor={editor}
              disabled={linkPopoverOpen}
              onOpenLink={openLinkPopover}
            />
            <EditorContent editor={editor} className="flex flex-1 flex-col" />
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
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    disabled={sendMail.isPending || scheduleSend.isPending}
                    title="Schedule Send"
                    aria-label="Schedule Send"
                    className="flex items-center gap-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
                  >
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Schedule</span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 min-w-[12rem] rounded-lg border border-border-strong bg-surface p-1 text-xs text-fg"
                  >
                    {[
                      {
                        label: "In 1 hour",
                        ts: () => Math.floor(Date.now() / 1000) + 3600,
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
                        label: "Monday 9:00 AM",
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
                          const req = buildRequest(false);
                          if (!req) return;
                          scheduleSend.mutate(
                            { req, sendAt: opt.ts() },
                            {
                              onSuccess: () => {
                                showToast(`Scheduled: ${opt.label}`, "success");
                                forceCloseThisTab();
                              },
                              onError: (err) =>
                                showToast(
                                  err instanceof Error
                                    ? err.message
                                    : "Failed to schedule send",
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
