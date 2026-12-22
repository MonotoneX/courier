/**
 * Smooth mouse-wheel scrolling for WebKitGTK on Linux.
 *
 * WebKitGTK scrolls ~40-53px per mouse-wheel notch with abrupt, uninterpolated
 * jumps (unlike Chrome/Firefox/macOS smooth wheel scrolling). This listener
 * intercepts discrete mouse-wheel notches (leaving fine-grained touchpad
 * gestures untouched) and eases `scrollTop` smoothly via requestAnimationFrame
 * with ~1.9x distance (~100px/notch).
 *
 * Respects `prefers-reduced-motion: reduce` by falling back to non-animated
 * boosted jumps.
 */

const TOTAL_WHEEL_MULTIPLIER = 1.9; // ~100px/notch on WebKitGTK Linux
const REDUCED_MOTION_EXTRA_MULTIPLIER = 0.9; // 1.0x native + 0.9x boost
const SMOOTH_TIME_CONSTANT_MS = 65; // Snappy exponential decay (~180-220ms settle)
const STOP_THRESHOLD_PX = 0.4;

interface ScrollAnimState {
  current: number;
  target: number;
  lastApplied: number;
  lastTime: number;
  rafId: number | null;
}

function isVerticallyScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const style = window.getComputedStyle(el);
  return (
    style.overflowY === "auto" ||
    style.overflowY === "scroll" ||
    style.overflowY === "overlay"
  );
}

function canScrollInDirection(
  el: HTMLElement,
  deltaY: number,
  pendingTarget?: number,
): boolean {
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  const pos = pendingTarget !== undefined ? pendingTarget : el.scrollTop;
  if (deltaY < 0) return pos > 0.5;
  if (deltaY > 0) return pos < maxScroll - 0.5;
  return false;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

export function installWebKitWheelBoost(): () => void {
  // Only boost discrete mouse-wheel scrolling on Linux/WebKitGTK; macOS and Windows
  // WebViews already provide native smooth/inertial wheel scrolling.
  const isLinux =
    typeof navigator !== "undefined" &&
    /linux/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);
  if (!isLinux) {
    return () => {};
  }

  const states = new WeakMap<HTMLElement, ScrollAnimState>();
  const activeElements = new Set<HTMLElement>();

  const stopAnim = (el: HTMLElement, state: ScrollAnimState) => {
    if (state.rafId !== null) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    activeElements.delete(el);
  };

  const step = (el: HTMLElement, state: ScrollAnimState, now: number) => {
    // If the element was detached or scrolled externally (scrollbar drag, keyboard, etc.), abort smoothly
    if (!el.isConnected || Math.abs(el.scrollTop - state.lastApplied) > 2) {
      stopAnim(el, state);
      return;
    }

    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    state.target = Math.max(0, Math.min(maxScroll, state.target));

    const dt = Math.max(1, Math.min(now - state.lastTime, 50));
    state.lastTime = now;

    const remaining = state.target - state.current;
    if (Math.abs(remaining) <= STOP_THRESHOLD_PX) {
      el.scrollTop = state.target;
      state.current = state.target;
      state.lastApplied = el.scrollTop;
      stopAnim(el, state);
      return;
    }

    const alpha = 1 - Math.exp(-dt / SMOOTH_TIME_CONSTANT_MS);
    state.current += remaining * alpha;
    el.scrollTop = state.current;
    state.lastApplied = el.scrollTop;

    state.rafId = window.requestAnimationFrame((nextNow) =>
      step(el, state, nextNow),
    );
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    if (e.deltaY === 0) return;

    // Only intercept discrete mouse-wheel notches (line mode or >= 32px vertical tick with no horizontal gesture)
    const isDiscreteWheel =
      e.deltaMode === 1 ||
      (e.deltaMode === 0 && e.deltaX === 0 && Math.abs(e.deltaY) >= 32);
    if (!isDiscreteWheel) return;

    const pixelDelta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    const reduced = prefersReducedMotion();

    const path = e.composedPath();
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (!isVerticallyScrollable(node)) continue;

      const existing = states.get(node);
      const pendingTarget =
        existing && existing.rafId !== null ? existing.target : undefined;

      if (!canScrollInDirection(node, pixelDelta, pendingTarget)) continue;

      if (reduced) {
        // Respect reduced motion: keep native scroll + instant boost without interpolation
        node.scrollTop += pixelDelta * REDUCED_MOTION_EXTRA_MULTIPLIER;
        return;
      }

      e.preventDefault();

      const maxScroll = Math.max(0, node.scrollHeight - node.clientHeight);
      let state = existing;
      if (!state) {
        state = {
          current: node.scrollTop,
          target: node.scrollTop,
          lastApplied: node.scrollTop,
          lastTime: performance.now(),
          rafId: null,
        };
        states.set(node, state);
      } else if (
        state.rafId === null ||
        Math.abs(node.scrollTop - state.lastApplied) > 2
      ) {
        state.current = node.scrollTop;
        state.target = node.scrollTop;
        state.lastApplied = node.scrollTop;
      }

      state.target = Math.max(
        0,
        Math.min(maxScroll, state.target + pixelDelta * TOTAL_WHEEL_MULTIPLIER),
      );

      if (state.rafId === null) {
        state.lastTime = performance.now();
        activeElements.add(node);
        state.rafId = window.requestAnimationFrame((now) =>
          step(node, state!, now),
        );
      }
      return;
    }
  };

  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => {
    window.removeEventListener("wheel", onWheel, { capture: true });
    for (const el of activeElements) {
      const state = states.get(el);
      if (state?.rafId !== null && state?.rafId !== undefined) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
    }
    activeElements.clear();
  };
}
