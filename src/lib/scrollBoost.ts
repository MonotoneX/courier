/**
 * Smooth, normalized mouse-wheel scrolling for WebKitGTK on Linux.
 *
 * WebKitGTK does not have Chromium's compositor-thread smooth wheel animator:
 * discrete mouse-wheel ticks jump abruptly without interpolation, and reported
 * pixel deltas vary widely across GTK/Wayland/libinput setups (40px–120px+).
 *
 * This listener:
 * - Leaves touchpad gestures and high-resolution smooth wheels completely
 *   untouched so native pixel-by-pixel & kinetic scrolling stays intact.
 * - Normalizes discrete mouse-wheel notches to a consistent, comfortable
 *   distance (~64–96px/notch) instead of over-multiplying large deltas.
 * - Animates `scrollTop` with an analytical critically-damped spring so
 *   scrolling accelerates smoothly from rest, blends rapid notches seamlessly,
 *   and never overshoots.
 * - Respects `prefers-reduced-motion: reduce` by letting native scrolling run.
 */

const SPRING_OMEGA = 22; // rad/s — smooth ~180ms settle with zero overshoot
const STOP_DISTANCE_PX = 0.35;
const STOP_VELOCITY_PX_S = 8;
const SMOOTH_INPUT_COOLDOWN_MS = 250;

interface ScrollAnimState {
  current: number;
  target: number;
  velocity: number;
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

/**
 * Normalizes a discrete mouse-wheel delta to a consistent ~64–96px per notch
 * regardless of whether WebKitGTK reports 40px, 53px, 100px, or 120px/notch.
 */
function normalizeDiscreteDelta(e: WheelEvent): number {
  const sign = Math.sign(e.deltaY);
  const abs = Math.abs(e.deltaY);
  if (e.deltaMode === 1) {
    // Line mode (typically 3 lines/notch -> 72px)
    return sign * Math.min(Math.max(abs * 24, 60), 180);
  }
  if (abs <= 120) {
    // Single notch in pixel mode (40–120px -> 64–96px)
    return sign * Math.min(Math.max(abs * 0.85, 64), 96);
  }
  // Multi-notch burst: scale gently and cap so fast flicks stay controllable
  return sign * Math.min(96 + (abs - 120) * 0.55, 220);
}

export function installWebKitWheelBoost(): () => void {
  // Only smooth discrete mouse-wheel scrolling on Linux/WebKitGTK; macOS and Windows
  // WebViews already provide native smooth/inertial wheel scrolling.
  const isLinux =
    typeof navigator !== "undefined" &&
    /linux/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);
  if (!isLinux) {
    return () => {};
  }

  const states = new WeakMap<HTMLElement, ScrollAnimState>();
  const activeElements = new Set<HTMLElement>();
  let recentSmoothInputUntil = 0;

  const stopAnim = (el: HTMLElement, state: ScrollAnimState) => {
    if (state.rafId !== null) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    state.velocity = 0;
    activeElements.delete(el);
  };

  const step = (el: HTMLElement, state: ScrollAnimState, now: number) => {
    // If detached or scrolled externally (scrollbar drag, keyboard, touchpad), yield cleanly
    if (!el.isConnected || Math.abs(el.scrollTop - state.lastApplied) > 2.5) {
      stopAnim(el, state);
      return;
    }

    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    state.target = Math.max(0, Math.min(maxScroll, state.target));

    const dtMs = Math.max(1, Math.min(now - state.lastTime, 50));
    const dtSec = dtMs / 1000;
    state.lastTime = now;

    // Analytical critically-damped spring: x'' + 2*w*x' + w^2*x = 0
    const x = state.current - state.target;
    const exp = Math.exp(-SPRING_OMEGA * dtSec);
    const k = state.velocity + SPRING_OMEGA * x;
    const nextX = (x + k * dtSec) * exp;
    const nextVel = (state.velocity - k * SPRING_OMEGA * dtSec) * exp;

    if (
      Math.abs(nextX) <= STOP_DISTANCE_PX &&
      Math.abs(nextVel) <= STOP_VELOCITY_PX_S
    ) {
      el.scrollTop = state.target;
      state.current = state.target;
      state.lastApplied = el.scrollTop;
      stopAnim(el, state);
      return;
    }

    state.current = Math.max(0, Math.min(maxScroll, state.target + nextX));
    state.velocity = nextVel;
    el.scrollTop = state.current;
    state.lastApplied = el.scrollTop;

    state.rafId = window.requestAnimationFrame((nextNow) =>
      step(el, state, nextNow),
    );
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    if (e.deltaY === 0) return;

    const now = performance.now();

    // Detect touchpads and high-resolution smooth wheels (horizontal component,
    // fractional pixel deltas, or small pixel increments) and let native
    // WebKitGTK/libinput scrolling handle the entire gesture untouched.
    const looksLikeSmoothInput =
      e.deltaMode === 0 &&
      (e.deltaX !== 0 ||
        !Number.isInteger(e.deltaY) ||
        Math.abs(e.deltaY) < 30);

    if (looksLikeSmoothInput) {
      recentSmoothInputUntil = now + SMOOTH_INPUT_COOLDOWN_MS;
      return;
    }

    if (now < recentSmoothInputUntil) {
      return;
    }

    if (prefersReducedMotion()) {
      return;
    }

    const delta = normalizeDiscreteDelta(e);
    const path = e.composedPath();

    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (!isVerticallyScrollable(node)) continue;

      const existing = states.get(node);
      const pendingTarget =
        existing && existing.rafId !== null ? existing.target : undefined;

      if (!canScrollInDirection(node, delta, pendingTarget)) continue;

      e.preventDefault();

      const maxScroll = Math.max(0, node.scrollHeight - node.clientHeight);
      let state = existing;
      if (!state) {
        state = {
          current: node.scrollTop,
          target: node.scrollTop,
          velocity: 0,
          lastApplied: node.scrollTop,
          lastTime: now,
          rafId: null,
        };
        states.set(node, state);
      } else if (
        state.rafId === null ||
        Math.abs(node.scrollTop - state.lastApplied) > 2.5
      ) {
        state.current = node.scrollTop;
        state.target = node.scrollTop;
        state.velocity = 0;
        state.lastApplied = node.scrollTop;
      }

      state.target = Math.max(0, Math.min(maxScroll, state.target + delta));

      if (state.rafId === null) {
        state.lastTime = now;
        activeElements.add(node);
        state.rafId = window.requestAnimationFrame((frameNow) =>
          step(node, state!, frameNow),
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
