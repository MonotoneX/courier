import { Extension } from "@tiptap/core";

export interface FontFamilyOption {
  label: string;
  value: string;
}

export const FONT_FAMILY_OPTIONS: FontFamilyOption[] = [
  { label: "Default", value: "" },
  { label: "Sans Serif", value: "Arial, Helvetica, sans-serif" },
  { label: "Serif", value: 'Georgia, "Times New Roman", serif' },
  { label: "Monospace", value: '"Courier New", Courier, monospace' },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Trebuchet", value: '"Trebuchet MS", Helvetica, sans-serif' },
];

export interface FontSizeOption {
  label: string;
  value: string;
}

export const FONT_SIZE_OPTIONS: FontSizeOption[] = [
  { label: "Small", value: "12px" },
  { label: "Normal", value: "" },
  { label: "Medium", value: "16px" },
  { label: "Large", value: "18px" },
  { label: "Huge", value: "24px" },
];

export const TEXT_COLOR_SWATCHES: { label: string; value: string }[] = [
  { label: "Default", value: "" },
  { label: "Black", value: "#111111" },
  { label: "Charcoal", value: "#52525b" },
  { label: "Gray", value: "#71717a" },
  { label: "Red", value: "#dc2626" },
  { label: "Orange", value: "#ea580c" },
  { label: "Amber", value: "#d97706" },
  { label: "Green", value: "#16a34a" },
  { label: "Teal", value: "#0d9488" },
  { label: "Blue", value: "#2563eb" },
  { label: "Indigo", value: "#4f46e5" },
  { label: "Purple", value: "#9333ea" },
];

export const HIGHLIGHT_COLOR_SWATCHES: { label: string; value: string }[] = [
  { label: "None", value: "" },
  { label: "Yellow", value: "#fef08a" },
  { label: "Green", value: "#bbf7d0" },
  { label: "Cyan", value: "#a5f3fc" },
  { label: "Blue", value: "#bfdbfe" },
  { label: "Pink", value: "#fbcfe8" },
  { label: "Gray", value: "#e4e4e7" },
];

/**
 * Adds ergonomic keyboard shortcuts to Courier's TipTap editors:
 * - Tab / Shift+Tab indents and outdents nested lists (bullet, ordered, task)
 * - Tab inserts two spaces inside code blocks instead of moving focus away
 * - Mod+Shift+K opens the inline link popover
 */
export function createCourierKeymapExtension(onOpenLink?: () => void) {
  return Extension.create({
    name: "courierKeymap",
    addKeyboardShortcuts() {
      return {
        Tab: () => {
          if (this.editor.isActive("taskItem")) {
            return this.editor.commands.sinkListItem("taskItem");
          }
          if (this.editor.isActive("listItem")) {
            return this.editor.commands.sinkListItem("listItem");
          }
          if (this.editor.isActive("codeBlock")) {
            return this.editor.commands.insertContent("  ");
          }
          return false;
        },
        "Shift-Tab": () => {
          if (this.editor.isActive("taskItem")) {
            return this.editor.commands.liftListItem("taskItem");
          }
          if (this.editor.isActive("listItem")) {
            return this.editor.commands.liftListItem("listItem");
          }
          return false;
        },
        "Mod-Shift-k": () => {
          if (!onOpenLink) return false;
          onOpenLink();
          return true;
        },
      };
    },
  });
}

/**
 * Normalizes TipTap HTML for outbound emails so paragraph spacing, tables,
 * blockquotes, code blocks, and task lists render consistently across
 * Gmail, Zoho Mail, Outlook, and Apple Mail.
 */
export function formatEmailBodyHtml(html: string): string {
  return html
    .replace(/<p><\/p>/g, '<p style="margin:0;"><br/></p>')
    .replace(
      /<p style="([^"]*)"><\/p>/g,
      (_match, style: string) =>
        `<p style="${/\bmargin\s*:/.test(style) ? style : `margin:0;${style}`}"><br/></p>`,
    )
    .replace(/<p>/g, '<p style="margin:0;">')
    .replace(/<p style="([^"]*)">/g, (_match, style: string) =>
      /\bmargin\s*:/.test(style)
        ? `<p style="${style}">`
        : `<p style="margin:0;${style}">`,
    )
    .replace(
      /<blockquote>/g,
      '<blockquote style="border-left:3px solid #d4d4d8;padding-left:12px;margin:8px 0;color:#52525b;">',
    )
    .replace(
      /<pre>/g,
      '<pre style="background-color:#f4f4f5;border:1px solid #e4e4e7;border-radius:6px;padding:10px 12px;font-family:monospace;font-size:13px;overflow-x:auto;margin:8px 0;">',
    )
    .replace(
      /<ul data-type="taskList">/g,
      '<ul data-type="taskList" style="list-style:none;padding-left:0;margin:6px 0;">',
    )
    .replace(
      /<table>/g,
      '<table style="border-collapse:collapse;width:100%;margin:8px 0;">',
    )
    .replace(
      /<th([^>]*)>/g,
      (_match, attrs: string) =>
        /\bstyle=/.test(attrs)
          ? `<th${attrs}>`
          : `<th${attrs} style="border:1px solid #d4d4d8;padding:6px 10px;text-align:left;background-color:#f4f4f5;font-weight:600;">`,
    )
    .replace(
      /<td([^>]*)>/g,
      (_match, attrs: string) =>
        /\bstyle=/.test(attrs)
          ? `<td${attrs}>`
          : `<td${attrs} style="border:1px solid #d4d4d8;padding:6px 10px;text-align:left;">`,
    );
}
