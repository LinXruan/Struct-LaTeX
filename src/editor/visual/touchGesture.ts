import { ActiveDragSession, findTouchById, startDragSession } from "./dragSession";

export interface TouchGestureOptions {
  root: HTMLElement;
  isIgnoredTarget: (target: Node | null) => boolean;
  onTouchActivity: () => void;
  onTap: (clientX: number, clientY: number) => void;
  onDoubleTap: (clientX: number, clientY: number) => boolean;
  /**
   * Invoked after holding still for `longPressMs`. Return `true` to immediately enter
   * live slide-selection (locking scroll and forwarding finger moves until release).
   */
  onLongPressStart: (clientX: number, clientY: number) => boolean;
  onLongPressMove: (clientX: number, clientY: number) => void;
  onLongPressEnd: () => void;
  longPressMs?: number;
  moveCancelPx?: number;
  doubleTapMs?: number;
  doubleTapDistPx?: number;
}

export interface TouchGestureHandle {
  cancel: () => void;
  destroy: () => void;
}

const DEFAULT_LONG_PRESS_MS = 400;
const DEFAULT_MOVE_CANCEL_PX = 8;
const DEFAULT_DOUBLE_TAP_MS = 320;
const DEFAULT_DOUBLE_TAP_DIST_PX = 24;

type GesturePhase = "idle" | "pending" | "longpress" | "sliding" | "cancelled";

/**
 * Recognizes tap, double-tap, and 400ms long-press-to-slide selection inside an active
 * visual math widget. Registers a non-passive `touchmove` listener upfront so Chromium
 * keeps `cancelable: true` if long-press transitions into live scroll-locked sliding,
 * while never blocking native page/equation scrolling before long-press activates.
 */
export function attachTouchGesture(opts: TouchGestureOptions): TouchGestureHandle {
  const { root } = opts;
  const longPressMs = opts.longPressMs ?? DEFAULT_LONG_PRESS_MS;
  const moveCancelPx = opts.moveCancelPx ?? DEFAULT_MOVE_CANCEL_PX;
  const doubleTapMs = opts.doubleTapMs ?? DEFAULT_DOUBLE_TAP_MS;
  const doubleTapDistPx = opts.doubleTapDistPx ?? DEFAULT_DOUBLE_TAP_DIST_PX;

  let phase: GesturePhase = "idle";
  let primaryTouchId: number | undefined;
  let startX = 0;
  let startY = 0;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let timerId: number | null = null;
  let activeSlide: ActiveDragSession | null = null;

  const getTimerWindow = (): Window => root.ownerDocument?.defaultView ?? window;

  const cancelTimer = (): void => {
    if (timerId !== null) {
      getTimerWindow().clearTimeout(timerId);
      timerId = null;
    }
  };

  const stopSlide = (): void => {
    if (activeSlide) {
      activeSlide.stop();
      activeSlide = null;
    }
  };

  const onTouchStart = (event: TouchEvent): void => {
    opts.onTouchActivity();
    if (event.touches.length !== 1) {
      cancelTimer();
      if (phase === "sliding") {
        stopSlide();
        phase = "cancelled";
        primaryTouchId = undefined;
        opts.onLongPressEnd();
      } else if (phase === "pending" || phase === "longpress") {
        phase = "cancelled";
        primaryTouchId = undefined;
      }
      return;
    }
    if (opts.isIgnoredTarget(event.target as Node | null)) return;

    const touch = event.touches[0];
    primaryTouchId = typeof touch.identifier === "number" ? touch.identifier : undefined;
    startX = touch.clientX;
    startY = touch.clientY;
    phase = "pending";
    cancelTimer();
    stopSlide();

    timerId = getTimerWindow().setTimeout(() => {
      timerId = null;
      if (phase !== "pending") return;

      phase = "longpress";
      const wantsSlide = opts.onLongPressStart(startX, startY);
      if (!wantsSlide) return;

      phase = "sliding";
      const win = root.ownerDocument?.defaultView;
      if (win) {
        activeSlide = startDragSession({
          win,
          mode: "touch",
          startX,
          startY,
          thresholdPx: 0,
          touchId: primaryTouchId,
          onMove: (x, y) => opts.onLongPressMove(x, y),
          onEnd: () => {
            activeSlide = null;
            phase = "idle";
            primaryTouchId = undefined;
            opts.onLongPressEnd();
          },
        });
      }
    }, longPressMs);
  };

  const onTouchMove = (event: TouchEvent): void => {
    if (phase === "sliding") {
      if (event.cancelable) event.preventDefault();
      if (!activeSlide) {
        const touch = findTouchById(event.touches, primaryTouchId);
        if (touch) opts.onLongPressMove(touch.clientX, touch.clientY);
      }
      return;
    }

    if (phase !== "pending") return;
    if (event.touches.length !== 1) {
      cancelTimer();
      phase = "cancelled";
      primaryTouchId = undefined;
      return;
    }
    const touch = findTouchById(event.touches, primaryTouchId);
    if (!touch) {
      cancelTimer();
      phase = "cancelled";
      primaryTouchId = undefined;
      return;
    }
    if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > moveCancelPx) {
      cancelTimer();
      phase = "cancelled";
      primaryTouchId = undefined;
    }
  };

  const finishTouch = (event: TouchEvent | undefined, isCancel: boolean): void => {
    opts.onTouchActivity();
    const remainingTouches = event?.touches?.length ?? 0;

    if (phase === "sliding") {
      if (!activeSlide) {
        const primaryStillDown =
          remainingTouches > 0 &&
          (primaryTouchId === undefined ||
            findTouchById(event?.touches, primaryTouchId) !== null);
        if (!primaryStillDown) {
          phase = remainingTouches === 0 ? "idle" : "cancelled";
          primaryTouchId = undefined;
          opts.onLongPressEnd();
        }
      }
      return;
    }

    if (phase === "cancelled") {
      if (remainingTouches === 0) {
        phase = "idle";
        primaryTouchId = undefined;
      }
      return;
    }

    cancelTimer();
    const prevPhase = phase;
    if (remainingTouches === 0) {
      phase = "idle";
      primaryTouchId = undefined;
    } else if (prevPhase !== "idle") {
      phase = "cancelled";
      primaryTouchId = undefined;
    }
    if (isCancel || prevPhase !== "pending" || remainingTouches > 0) return;

    const now = Date.now();
    const isDouble =
      now - lastTapAt <= doubleTapMs &&
      Math.hypot(startX - lastTapX, startY - lastTapY) <= doubleTapDistPx;

    if (isDouble) {
      lastTapAt = 0;
      if (opts.onDoubleTap(startX, startY)) return;
    }

    lastTapAt = now;
    lastTapX = startX;
    lastTapY = startY;
    opts.onTap(startX, startY);
  };

  const onTouchEnd = (event: TouchEvent): void => finishTouch(event, false);
  const onTouchCancel = (event: TouchEvent): void => finishTouch(event, true);

  root.addEventListener("touchstart", onTouchStart, { passive: true });
  root.addEventListener("touchmove", onTouchMove, { passive: false });
  root.addEventListener("touchend", onTouchEnd, { passive: true });
  root.addEventListener("touchcancel", onTouchCancel, { passive: true });

  const cancel = (): void => {
    cancelTimer();
    stopSlide();
    phase = "idle";
    primaryTouchId = undefined;
  };

  return {
    cancel,
    destroy: () => {
      cancel();
      root.removeEventListener("touchstart", onTouchStart);
      root.removeEventListener("touchmove", onTouchMove);
      root.removeEventListener("touchend", onTouchEnd);
      root.removeEventListener("touchcancel", onTouchCancel);
    },
  };
}
