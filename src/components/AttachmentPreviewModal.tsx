import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { AttachmentPreviewData } from "@/types/courier";

export interface InlineImagePreviewData {
  kind: "inline-image";
  filename: string;
  contentType: string;
  src: string;
}

export type PreviewModalData = AttachmentPreviewData | InlineImagePreviewData;

function isInlineImagePreview(
  preview: PreviewModalData,
): preview is InlineImagePreviewData {
  return "kind" in preview && preview.kind === "inline-image";
}

const PREVIEWABLE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "pdf",
  "txt",
  "log",
  "md",
  "markdown",
  "json",
  "csv",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "ts",
  "tsx",
  "rs",
  "py",
  "go",
  "nix",
  "toml",
  "yaml",
  "yml",
  "sh",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
]);

export function isWebviewPreviewable(
  filename: string,
  contentType?: string,
): boolean {
  const ct = (contentType ?? "").toLowerCase();
  if (
    ct.startsWith("image/") ||
    ct === "application/pdf" ||
    ct.startsWith("text/") ||
    ct === "application/json" ||
    ct === "application/xml" ||
    ct.startsWith("audio/") ||
    ct.startsWith("video/")
  ) {
    return true;
  }
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return PREVIEWABLE_EXTENSIONS.has(ext);
}

interface AttachmentPreviewModalProps {
  preview: PreviewModalData | null;
  onClose: () => void;
  onOpenExternal?: () => void;
}

export function AttachmentPreviewModal({
  preview,
  onClose,
  onOpenExternal,
}: AttachmentPreviewModalProps) {
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    setActualSize(false);
  }, [preview]);

  const { blob, imageSrc, textContent, kind, isRemoteInline } = useMemo(() => {
    if (!preview) {
      return {
        blob: null as Blob | null,
        imageSrc: null,
        textContent: null,
        kind: "other" as const,
        isRemoteInline: false,
      };
    }

    if (isInlineImagePreview(preview)) {
      const isRemote = /^https?:\/\//i.test(preview.src);
      return {
        blob: null as Blob | null,
        imageSrc: preview.src,
        textContent: null,
        kind: "image" as const,
        isRemoteInline: isRemote,
      };
    }

    const ct = preview.contentType.toLowerCase();
    const ext = preview.filename.toLowerCase().split(".").pop() ?? "";
    const textExts = new Set([
      "txt",
      "md",
      "markdown",
      "json",
      "xml",
      "csv",
      "log",
      "yaml",
      "yml",
      "toml",
      "ini",
      "conf",
      "cfg",
      "sh",
      "bash",
      "zsh",
      "py",
      "rs",
      "ts",
      "tsx",
      "js",
      "jsx",
      "css",
      "html",
      "htm",
      "sql",
      "nix",
      "go",
      "c",
      "h",
      "cpp",
      "java",
    ]);

    let bytes: Uint8Array;
    try {
      const binary = atob(preview.dataBase64);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } catch {
      return {
        blob: null as Blob | null,
        imageSrc: null,
        textContent: null,
        kind: "other" as const,
        isRemoteInline: false,
      };
    }

    if (
      ct.startsWith("text/") ||
      ct === "application/json" ||
      ct === "application/xml" ||
      ((ct === "application/octet-stream" || ct === "") && textExts.has(ext))
    ) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      return {
        blob: null as Blob | null,
        imageSrc: null,
        textContent: text,
        kind: "text" as const,
        isRemoteInline: false,
      };
    }

    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: preview.contentType || "application/octet-stream",
    });

    if (ct.startsWith("image/")) {
      return {
        blob,
        imageSrc: null,
        textContent: null,
        kind: "image" as const,
        isRemoteInline: false,
      };
    }
    if (ct === "application/pdf" || ext === "pdf") {
      return {
        blob,
        imageSrc: null,
        textContent: null,
        kind: "pdf" as const,
        isRemoteInline: false,
      };
    }
    if (ct.startsWith("video/")) {
      return {
        blob,
        imageSrc: null,
        textContent: null,
        kind: "video" as const,
        isRemoteInline: false,
      };
    }
    if (ct.startsWith("audio/")) {
      return {
        blob,
        imageSrc: null,
        textContent: null,
        kind: "audio" as const,
        isRemoteInline: false,
      };
    }
    return {
      blob,
      imageSrc: null,
      textContent: null,
      kind: "other" as const,
      isRemoteInline: false,
    };
  }, [preview]);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!blob) {
      setBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  const resolvedImageSrc = imageSrc ?? (kind === "image" ? blobUrl : null);

  return (
    <Dialog.Root open={!!preview} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        {/* Avoid backdrop-blur and box-shadow on the full-screen preview modal:
            under WebKitGTK software compositing (WEBKIT_DISABLE_DMABUF_RENDERER=1),
            they force full-viewport CPU repaints on every PDF scroll frame. */}
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-2 z-50 flex flex-col overflow-hidden rounded-xl border border-border-strong bg-bg focus:outline-none sm:inset-6"
        >
          {/* Header */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2.5 sm:px-4 sm:py-3">
            <div className="flex min-w-0 items-center gap-2">
              {kind === "image" ? (
                <ImageIcon
                  className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400"
                  aria-hidden="true"
                />
              ) : (
                <FileText
                  className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400"
                  aria-hidden="true"
                />
              )}
              <Dialog.Title className="truncate text-sm font-semibold text-fg">
                {preview?.filename}
              </Dialog.Title>
              {preview?.contentType && (
                <span className="hidden shrink-0 rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-xs text-fg-muted sm:inline">
                  {preview.contentType}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {kind === "image" && imageSrc && (
                <button
                  type="button"
                  onClick={() => setActualSize((v) => !v)}
                  title={actualSize ? "Fit to window" : "View actual size"}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
                >
                  {actualSize ? (
                    <>
                      <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Fit</span>
                    </>
                  ) : (
                    <>
                      <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>100%</span>
                    </>
                  )}
                </button>
              )}
              {onOpenExternal && (
                <button
                  type="button"
                  onClick={onOpenExternal}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
                >
                  {isRemoteInline ? (
                    <>
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Open in Browser
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Open / Download
                    </>
                  )}
                </button>
              )}
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close preview"
                  className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Body */}
          <div
            className={`flex flex-1 overflow-auto bg-bg p-4 ${
              kind === "image" && actualSize
                ? "items-start justify-start"
                : "items-center justify-center"
            }`}
          >
            {kind === "image" && resolvedImageSrc && (
              <img
                src={resolvedImageSrc}
                alt={preview?.filename ?? "Image preview"}
                onClick={() => setActualSize((v) => !v)}
                className={
                  actualSize
                    ? "max-w-none cursor-zoom-out rounded-md"
                    : "max-h-full max-w-full cursor-zoom-in rounded-md object-contain"
                }
              />
            )}

            {kind === "pdf" && blobUrl && (
              <iframe
                title={preview?.filename ?? "PDF Preview"}
                src={blobUrl}
                className="h-full w-full rounded-md border border-border bg-white"
              />
            )}

            {kind === "text" && textContent !== null && (
              <pre className="h-full w-full overflow-auto rounded-md border border-border bg-surface p-4 font-mono text-xs leading-relaxed text-fg">
                {textContent}
              </pre>
            )}

            {kind === "video" && blobUrl && (
              <video
                src={blobUrl}
                controls
                className="max-h-full max-w-full rounded-md"
              />
            )}

            {kind === "audio" && blobUrl && (
              <audio src={blobUrl} controls className="w-full max-w-md" />
            )}

            {kind === "other" && preview && (
              <div className="flex flex-col items-center gap-3 text-center text-sm text-fg-muted">
                <p className="font-medium text-fg">{preview.filename}</p>
                <p className="text-xs">
                  Preview is not available for this file type ({preview.contentType || "unknown"}).
                </p>
                {onOpenExternal && (
                  <button
                    type="button"
                    onClick={onOpenExternal}
                    className="rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
                  >
                    Open in Default App
                  </button>
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
