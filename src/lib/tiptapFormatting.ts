import { Extension } from "@tiptap/react";

declare module "@tiptap/react" {
  interface Commands<ReturnType> {
    fontSize: {
      setFontSize: (fontSize: string) => ReturnType;
      unsetFontSize: () => ReturnType;
    };
  }
}

export const FontSizeExtension = Extension.create({
  name: "fontSize",

  addOptions() {
    return {
      types: ["textStyle"],
    };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              element.style.fontSize?.replace(/['"]+/g, "") || null,
            renderHTML: (attributes: Record<string, unknown>) => {
              const size =
                typeof attributes.fontSize === "string"
                  ? attributes.fontSize.trim()
                  : "";
              if (!size) return {};
              return { style: `font-size: ${size}` };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize:
        (fontSize: string) =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain()
            .setMark("textStyle", { fontSize: null })
            .removeEmptyTextStyle()
            .run(),
    };
  },
});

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
 * Normalizes TipTap HTML for outbound emails so paragraph spacing and tables
 * render consistently across Gmail, Zoho Mail, Outlook, and Apple Mail.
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
