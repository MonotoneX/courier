/**
 * WebKitGTK on Linux scrolls ~40-53px per mouse wheel notch compared to ~100-120px
 * in Chrome and Firefox. This lightweight listener adds an extra delta boost on
 * discrete mouse-wheel ticks (leaving fine-grained touchpad gestures untouched)
 * without calling preventDefault(), preserving native scrollbars and chaining.
 */

const EXTRA_WHEEL_MULTIPLIER = 0.9; // 1.0x native + 0.9x boost ~= 1.9x (~100px/notch)

function isVerticallyScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const style = window.getComputedStyle(el);
  return (
    style.overflowY === "auto" ||
    style.overflowY === "scroll" ||
    style.overflowY === "overlay"
  );
}

function canScrollInDirection(el: HTMLElement, deltaY: number): boolean {
  if (deltaY < 0) return el.scrollTop > 0;
  if (deltaY > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  return false;
}

export function installWebKitWheelBoost(): () => void {
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    if (e.deltaY === 0) return;

    // Only boost discrete mouse-wheel notches (line mode or >= 32px vertical tick with no horizontal gesture)
    const isDiscreteWheel =
      e.deltaMode === 1 || (e.deltaMode === 0 && e.deltaX === 0 && Math.abs(e.deltaY) >= 32);
    if (!isDiscreteWheel) return;

    const pixelDelta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    const extra = pixelDelta * EXTRA_WHEEL_MULTIPLIER;

    const path = e.composedPath();
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (isVerticallyScrollable(node) && canScrollInDirection(node, pixelDelta)) {
        node.scrollTop += extra;
        return;
      }
    }
  };

  window.addEventListener("wheel", onWheel, { passive: true, capture: true });
  return () => {
    window.removeEventListener("wheel", onWheel, { capture: true });
  };
}
