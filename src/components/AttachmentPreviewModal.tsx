import { useEffect, useMemo } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, FileText, X } from "lucide-react";
import type { AttachmentPreviewData } from "@/types/courier";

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
  preview: AttachmentPreviewData | null;
  onClose: () => void;
  onOpenExternal: () => void;
}

export function AttachmentPreviewModal({
  preview,
  onClose,
  onOpenExternal,
}: AttachmentPreviewModalProps) {
  const { blobUrl, textContent, kind } = useMemo(() => {
    if (!preview) {
      return { blobUrl: null, textContent: null, kind: "other" as const };
    }
    const ct = preview.contentType.toLowerCase();
    const binary = atob(preview.dataBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    if (
      ct.startsWith("text/") ||
      ct === "application/json" ||
      ct === "application/xml"
    ) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      return { blobUrl: null, textContent: text, kind: "text" as const };
    }

    const blob = new Blob([bytes], { type: preview.contentType });
    const url = URL.createObjectURL(blob);

    if (ct.startsWith("image/")) {
      return { blobUrl: url, textContent: null, kind: "image" as const };
    }
    if (ct === "application/pdf") {
      return { blobUrl: url, textContent: null, kind: "pdf" as const };
    }
    if (ct.startsWith("video/")) {
      return { blobUrl: url, textContent: null, kind: "video" as const };
    }
    if (ct.startsWith("audio/")) {
      return { blobUrl: url, textContent: null, kind: "audio" as const };
    }
    return { blobUrl: url, textContent: null, kind: "other" as const };
  }, [preview]);

  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  return (
    <Dialog.Root open={!!preview} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs" />
        <Dialog.Content className="fixed inset-6 z-50 flex flex-col overflow-hidden rounded-xl border border-border-strong bg-bg shadow-2xl focus:outline-none">
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <FileText className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
              <Dialog.Title className="truncate text-sm font-semibold text-fg">
                {preview?.filename}
              </Dialog.Title>
              {preview?.contentType && (
                <span className="shrink-0 rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-[0.7rem] text-fg-muted">
                  {preview.contentType}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onOpenExternal}
                className="flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
              >
                <Download className="h-3.5 w-3.5" />
                Open / Download
              </button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close preview"
                  className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Body */}
          <div className="flex flex-1 items-center justify-center overflow-auto bg-bg p-4">
            {kind === "image" && blobUrl && (
              <img
                src={blobUrl}
                alt={preview?.filename ?? "Attachment"}
                className="max-h-full max-w-full rounded-md object-contain shadow-lg"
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
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
