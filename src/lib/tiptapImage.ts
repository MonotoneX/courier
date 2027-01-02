import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import DOMPurify from "dompurify";
import { ResizableImageNode } from "@/components/ResizableImageNode";
import { escapeHtml } from "@/lib/format";

export interface ImageAttrs {
  src: string;
  alt?: string;
  title?: string;
  width?: string | null;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    courierImage: {
      setImage: (attrs: ImageAttrs) => ReturnType;
    };
  }
}

export const ImageExtension = Node.create({
  name: "image",
  group: "inline",
  inline: true,
  draggable: true,
  atom: true,

  addAttributes() {
    return {
      src: {
        default: null,
      },
      alt: {
        default: null,
      },
      title: {
        default: null,
      },
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const attrW = element.getAttribute("width");
          if (attrW && attrW.trim()) {
            return /^\d+$/.test(attrW.trim()) ? `${attrW.trim()}px` : attrW.trim();
          }
          const styleW = element.style?.width;
          return styleW && styleW.trim() ? styleW.trim() : null;
        },
        renderHTML: (attributes: Record<string, unknown>) => {
          const w = typeof attributes.width === "string" ? attributes.width.trim() : "";
          if (!w) return {};
          const pxMatch = w.match(/^(\d+)px$/);
          return pxMatch ? { width: pxMatch[1] } : { width: w };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "img[src]",
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const rawWidth =
      typeof HTMLAttributes.width === "string" ? HTMLAttributes.width.trim() : "";
    const cssWidth = rawWidth
      ? /^\d+$/.test(rawWidth)
        ? `width: ${rawWidth}px; `
        : `width: ${rawWidth}; `
      : "";
    return [
      "img",
      mergeAttributes(
        {
          style: `${cssWidth}max-width: 100%; height: auto; display: inline-block;`,
        },
        HTMLAttributes,
      ),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageNode);
  },

  addCommands() {
    return {
      setImage:
        (attrs: ImageAttrs) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs,
          });
        },
    };
  },
});

const HTML_TAG_RE = /<\/?[a-z][\s\S]*>/i;

/**
 * Converts a stored account signature (either legacy plain text or rich HTML)
 * into sanitized HTML safe for TipTap and outbound emails.
 */
export function normalizeSignatureHtml(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";

  if (!HTML_TAG_RE.test(trimmed)) {
    return `<p>${escapeHtml(trimmed).replaceAll("\n", "<br/>")}</p>`;
  }

  return DOMPurify.sanitize(trimmed, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "code",
      "a",
      "ul",
      "ol",
      "li",
      "blockquote",
      "span",
      "div",
      "img",
      "hr",
    ],
    ALLOWED_ATTR: ["href", "target", "rel", "src", "alt", "title", "width", "height", "style"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|data:image\/)/i,
    ALLOW_DATA_ATTR: false,
  });
}

const DEFAULT_MAX_PASTED_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB

/**
 * Intercepts clipboard paste events containing image files (screenshots,
 * copied images) and inserts them as embedded `data:image/...` URIs into TipTap
 * so they persist reliably in signatures and outbound emails.
 */
export function handleTipTapImagePaste(
  view: {
    state: {
      schema: { nodes: Record<string, { create: (attrs: Record<string, unknown>) => unknown }> };
      tr: { replaceSelectionWith: (node: unknown) => unknown };
    };
    dispatch: (tr: unknown) => void;
    isDestroyed?: boolean;
  },
  event: ClipboardEvent,
  opts?: { maxBytes?: number; onError?: (msg: string) => void },
): boolean {
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_PASTED_IMAGE_BYTES;
  const items = Array.from(event.clipboardData?.items ?? []);
  const imageItems = items.filter(
    (item) => item.kind === "file" && item.type.startsWith("image/"),
  );
  if (imageItems.length === 0) return false;

  event.preventDefault();
  for (const item of imageItems) {
    const file = item.getAsFile();
    if (!file) continue;
    if (file.size > maxBytes) {
      opts?.onError?.(
        `Pasted image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`,
      );
      continue;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (view.isDestroyed) return;
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const imageNode = view.state.schema.nodes.image;
      if (dataUrl && imageNode) {
        const node = imageNode.create({
          src: dataUrl,
          alt: file.name || "Pasted image",
        });
        view.dispatch(view.state.tr.replaceSelectionWith(node));
      }
    };
    reader.onerror = () => {
      opts?.onError?.("Could not read pasted image");
    };
    reader.readAsDataURL(file);
  }
  return true;
}

/**
 * Checks whether a TipTap HTML string contains meaningful content (text or images).
 */
export function isRichHtmlEmpty(html: string | null | undefined): boolean {
  if (!html) return true;
  if (/<img\b[^>]*src=/i.test(html)) return false;
  const textOnly = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .trim();
  return textOnly.length === 0;
}
