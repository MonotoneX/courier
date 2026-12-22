import { memo, useEffect, useRef, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";

const WIDTH_PRESETS: Array<{ label: string; value: string | null }> = [
  { label: "25%", value: "25%" },
  { label: "50%", value: "50%" },
  { label: "75%", value: "75%" },
  { label: "100%", value: "100%" },
  { label: "Auto", value: null },
];

export const ResizableImageNode = memo(function ResizableImageNode({
  node,
  selected,
  updateAttributes,
}: NodeViewProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const [draggingWidth, setDraggingWidth] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const src = String(node.attrs.src ?? "");
  const alt = node.attrs.alt ? String(node.attrs.alt) : "";
  const title = node.attrs.title ? String(node.attrs.title) : undefined;
  const storedWidth = node.attrs.width ? String(node.attrs.width) : null;

  const displayWidth =
    draggingWidth !== null
      ? `${draggingWidth}px`
      : storedWidth
        ? /^\d+$/.test(storedWidth)
          ? `${storedWidth}px`
          : storedWidth
        : undefined;

  const handleResizePointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    direction: "right" | "corner",
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const imgEl = imgRef.current;
    if (!imgEl) return;

    const startX = e.clientX;
    const startWidth = imgEl.getBoundingClientRect().width;
    const containerWidth =
      imgEl.closest(".ProseMirror")?.getBoundingClientRect().width ?? 800;
    const maxWidth = Math.max(80, Math.round(containerWidth - 16));
    const minWidth = 32;

    const pointerId = e.pointerId;
    e.currentTarget.setPointerCapture(pointerId);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const next = Math.round(
        Math.min(maxWidth, Math.max(minWidth, startWidth + deltaX)),
      );
      setDraggingWidth(next);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      cleanupDragRef.current = null;
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      const deltaX = upEvent.clientX - startX;
      const finalWidth = Math.round(
        Math.min(maxWidth, Math.max(minWidth, startWidth + deltaX)),
      );
      setDraggingWidth(null);
      updateAttributes({ width: `${finalWidth}px` });
      cleanup();
    };

    cleanupDragRef.current?.();
    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    void direction;
  };

  return (
    <NodeViewWrapper
      as="span"
      className="relative my-1 inline-block max-w-full align-bottom leading-none select-none"
      style={displayWidth ? { width: displayWidth } : undefined}
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        title={title}
        draggable={false}
        style={{
          width: displayWidth ? "100%" : undefined,
          maxWidth: "100%",
          height: "auto",
          display: "block",
        }}
        className={`rounded transition-shadow ${
          selected || draggingWidth !== null
            ? "ring-2 ring-accent ring-offset-1 ring-offset-bg"
            : "hover:ring-1 hover:ring-border-strong"
        }`}
      />

      {(selected || draggingWidth !== null) && (
        <>
          {/* Right edge resize handle */}
          <button
            type="button"
            aria-label="Resize image width"
            title="Drag to resize"
            onPointerDown={(e) => handleResizePointerDown(e, "right")}
            className="absolute right-0 top-1/2 z-10 h-6 w-2 -translate-y-1/2 translate-x-1/2 cursor-ew-resize rounded-full border border-bg bg-accent shadow"
          />

          {/* Bottom-right corner resize handle */}
          <button
            type="button"
            aria-label="Resize image"
            title="Drag to resize"
            onPointerDown={(e) => handleResizePointerDown(e, "corner")}
            className="absolute bottom-0 right-0 z-10 h-3 w-3 translate-x-1/2 translate-y-1/2 cursor-nwse-resize rounded-sm border border-bg bg-accent shadow"
          />

          {/* Compact floating preset bar */}
          <div
            contentEditable={false}
            onMouseDown={(e) => e.preventDefault()}
            className="absolute -top-8 left-0 z-20 flex items-center gap-0.5 rounded-md border border-border-strong bg-surface px-1 py-0.5 text-[11px] shadow-lg"
          >
            {WIDTH_PRESETS.map((preset) => {
              const active =
                draggingWidth === null &&
                (preset.value === null
                  ? !storedWidth
                  : storedWidth === preset.value);
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => updateAttributes({ width: preset.value })}
                  className={`rounded px-1.5 py-0.5 font-mono transition-colors ${
                    active
                      ? "bg-fg font-semibold text-bg"
                      : "text-fg-muted hover:bg-surface-2 hover:text-fg"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {(draggingWidth !== null || (storedWidth && storedWidth.endsWith("px"))) && (
              <span className="ml-1 border-l border-border pl-1.5 font-mono tabular-nums text-fg-muted">
                {draggingWidth !== null ? `${draggingWidth}px` : storedWidth}
              </span>
            )}
          </div>
        </>
      )}
    </NodeViewWrapper>
  );
});
