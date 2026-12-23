import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { AttachmentPreviewData } from "@/types/courier";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 10; // 1000%
const WHEEL_ZOOM_RATE = 0.0025; // linear: ~0.25 (25%) per 100px mouse-wheel notch
const BUTTON_ZOOM_STEP = 0.25; // linear: 25% per button click or +/- keypress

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
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;

  const [isDragging, setIsDragging] = useState(false);
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
  } | null>(null);

  const clampPan = useCallback(
    (x: number, y: number, targetZoom: number): { x: number; y: number } => {
      const img = imageRef.current;
      if (!viewportEl || !img) return { x: 0, y: 0 };
      const scaledW = img.offsetWidth * targetZoom;
      const scaledH = img.offsetHeight * targetZoom;
      const maxPanX = Math.max(0, (scaledW - viewportEl.clientWidth) / 2);
      const maxPanY = Math.max(0, (scaledH - viewportEl.clientHeight) / 2);
      return {
        x: maxPanX === 0 ? 0 : Math.max(-maxPanX, Math.min(maxPanX, x)),
        y: maxPanY === 0 ? 0 : Math.max(-maxPanY, Math.min(maxPanY, y)),
      };
    },
    [viewportEl],
  );

  const resetView = useCallback(() => {
    const next = { zoom: 1, x: 0, y: 0 };
    viewRef.current = next;
    setView(next);
  }, []);

  useEffect(() => {
    resetView();
    setIsDragging(false);
    dragStateRef.current = null;
  }, [preview, resetView]);

  const zoomAtPoint = useCallback(
    (nextZoomRaw: number, clientX?: number, clientY?: number) => {
      const prev = viewRef.current;
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoomRaw));
      if (Math.abs(nextZoom - prev.zoom) < 0.0005) return;

      const ratio = nextZoom / prev.zoom;
      let rawX: number;
      let rawY: number;

      if (viewportEl && clientX !== undefined && clientY !== undefined) {
        const rect = viewportEl.getBoundingClientRect();
        const cx = clientX - (rect.left + rect.width / 2);
        const cy = clientY - (rect.top + rect.height / 2);
        rawX = cx - (cx - prev.x) * ratio;
        rawY = cy - (cy - prev.y) * ratio;
      } else {
        rawX = prev.x * ratio;
        rawY = prev.y * ratio;
      }

      const clamped = clampPan(rawX, rawY, nextZoom);
      const next = { zoom: nextZoom, x: clamped.x, y: clamped.y };
      viewRef.current = next;
      setView(next);
    },
    [viewportEl, clampPan],
  );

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

  useEffect(() => {
    if (!preview || kind !== "image") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomAtPoint(viewRef.current.zoom + BUTTON_ZOOM_STEP);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomAtPoint(viewRef.current.zoom - BUTTON_ZOOM_STEP);
      } else if (e.key === "0") {
        e.preventDefault();
        resetView();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [preview, kind, zoomAtPoint, resetView]);

  useEffect(() => {
    if (!viewportEl) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Constant linear zoom rate (~25% per standard wheel notch), always centered on cursor
      const clampedDelta = Math.max(-160, Math.min(160, e.deltaY));
      const deltaZoom = -clampedDelta * WHEEL_ZOOM_RATE;
      zoomAtPoint(viewRef.current.zoom + deltaZoom, e.clientX, e.clientY);
    };
    viewportEl.addEventListener("wheel", onWheel, { passive: false });
    return () => viewportEl.removeEventListener("wheel", onWheel);
  }, [viewportEl, zoomAtPoint]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const current = viewRef.current;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: current.x,
        originPanY: current.y,
      };
      setIsDragging(true);
    },
    [],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const currentZoom = viewRef.current.zoom;
      const clamped = clampPan(
        drag.originPanX + (e.clientX - drag.startX),
        drag.originPanY + (e.clientY - drag.startY),
        currentZoom,
      );
      const next = { zoom: currentZoom, x: clamped.x, y: clamped.y };
      viewRef.current = next;
      setView(next);
    },
    [clampPan],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragStateRef.current = null;
      setIsDragging(false);
    },
    [],
  );

  const handleImageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const current = viewRef.current;
      if (current.zoom > 1.05 || Math.abs(current.x) > 4 || Math.abs(current.y) > 4) {
        resetView();
      } else {
        zoomAtPoint(2.5, e.clientX, e.clientY);
      }
    },
    [resetView, zoomAtPoint],
  );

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
              {kind === "image" && resolvedImageSrc && (
                <div className="flex items-center rounded-md border border-border bg-bg p-0.5">
                  <button
                    type="button"
                    onClick={() => zoomAtPoint(view.zoom - BUTTON_ZOOM_STEP)}
                    disabled={view.zoom <= MIN_ZOOM + 0.001}
                    title="Zoom out (-)"
                    aria-label="Zoom out"
                    className="flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                  >
                    <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={resetView}
                    title="Reset zoom and pan (0)"
                    aria-label="Reset zoom to fit"
                    className="min-w-[3.25rem] rounded px-1.5 py-0.5 text-center font-mono text-xs tabular-nums text-fg hover:bg-surface-2"
                  >
                    {Math.round(view.zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={() => zoomAtPoint(view.zoom + BUTTON_ZOOM_STEP)}
                    disabled={view.zoom >= MAX_ZOOM - 0.001}
                    title="Zoom in (+)"
                    aria-label="Zoom in"
                    className="flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                  >
                    <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {(view.zoom !== 1 || view.x !== 0 || view.y !== 0) && (
                    <button
                      type="button"
                      onClick={resetView}
                      title="Fit to window (0)"
                      aria-label="Fit image to window"
                      className="ml-0.5 flex h-6 items-center gap-1 rounded border-l border-border pl-1.5 pr-1.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Fit</span>
                    </button>
                  )}
                </div>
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
          {kind === "image" && resolvedImageSrc ? (
            <div
              ref={setViewportEl}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onDoubleClick={handleImageDoubleClick}
              className={`relative flex flex-1 select-none items-center justify-center overflow-hidden bg-bg p-4 touch-none ${
                isDragging ? "cursor-grabbing" : "cursor-grab"
              }`}
            >
              <img
                ref={imageRef}
                src={resolvedImageSrc}
                alt={preview?.filename ?? "Image preview"}
                draggable={false}
                style={{
                  transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
                  transformOrigin: "center center",
                  willChange: "transform",
                  transition: isDragging
                    ? "none"
                    : "transform 110ms cubic-bezier(0.2, 0, 0, 1)",
                }}
                className="max-h-full max-w-full rounded-md object-contain"
              />
            </div>
          ) : (
          <div className="flex flex-1 items-center justify-center overflow-auto bg-bg p-4">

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
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
