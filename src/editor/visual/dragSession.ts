export interface DragSessionOptions {
  win: Window;
  mode: "mouse" | "touch";
  startX: number;
  startY: number;
  /** Minimum pointer travel in px before `onMove` begins firing (default `0`). */
  thresholdPx?: number;
  /** Optional immediate point evaluated on start (for seamless passive-to-active mouse drag). */
  initialX?: number;
  initialY?: number;
  onMove: (clientX: number, clientY: number, isFirstMove: boolean) => void;
  onEnd: (didMove: boolean, cancelled: boolean) => void;
}

export interface ActiveDragSession {
  stop: () => void;
}

/**
 * Unified window-level pointer drag controller shared by desktop mouse drag selection,
 * single-caret handle drag, start/end selection handle drag, and mobile long-press slide selection.
 */
export function startDragSession(opts: DragSessionOptions): ActiveDragSession {
  const { win, mode, startX, startY, onMove, onEnd } = opts;
  const threshold = opts.thresholdPx ?? 0;
  let moved = threshold <= 0;
  let hasDeliveredMove = false;
  let stopped = false;

  const deliverMove = (clientX: number, clientY: number): void => {
    if (stopped) return;
    if (!moved) {
      if (Math.hypot(clientX - startX, clientY - startY) < threshold) return;
      moved = true;
    }
    const isFirst = !hasDeliveredMove;
    hasDeliveredMove = true;
    onMove(clientX, clientY, isFirst);
  };

  let detach = (): void => undefined;

  const finish = (cancelled: boolean): void => {
    if (stopped) return;
    stopped = true;
    detach();
    onEnd(hasDeliveredMove, cancelled);
  };

  if (mode === "touch") {
    const onTouchMove = (ev: TouchEvent): void => {
      if (ev.touches.length === 0) return;
      if (ev.cancelable) ev.preventDefault();
      deliverMove(ev.touches[0].clientX, ev.touches[0].clientY);
    };
    const onTouchEnd = (): void => finish(false);
    const onTouchCancel = (): void => finish(true);

    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    win.addEventListener("touchend", onTouchEnd, true);
    win.addEventListener("touchcancel", onTouchCancel, true);
    detach = () => {
      win.removeEventListener("touchmove", onTouchMove, true);
      win.removeEventListener("touchend", onTouchEnd, true);
      win.removeEventListener("touchcancel", onTouchCancel, true);
    };
  } else {
    const onMouseMove = (ev: MouseEvent): void => {
      if ((ev.buttons & 1) === 0) {
        finish(false);
        return;
      }
      deliverMove(ev.clientX, ev.clientY);
    };
    const onMouseUp = (): void => finish(false);
    const onBlur = (): void => finish(true);

    win.addEventListener("mousemove", onMouseMove, true);
    win.addEventListener("mouseup", onMouseUp, true);
    win.addEventListener("blur", onBlur);
    detach = () => {
      win.removeEventListener("mousemove", onMouseMove, true);
      win.removeEventListener("mouseup", onMouseUp, true);
      win.removeEventListener("blur", onBlur);
    };
  }

  if (opts.initialX !== undefined && opts.initialY !== undefined) {
    deliverMove(opts.initialX, opts.initialY);
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      detach();
    },
  };
}

/**
 * Binds both non-passive `touchstart` and guarded `mousedown` on a handle element.
 */
export function bindHandlePointerStart(
  el: HTMLElement,
  getLastTouchAt: () => number,
  markTouch: () => void,
  syntheticMouseGuardMs: number,
  onStart: (event: Event, startX: number, startY: number, mode: "mouse" | "touch") => void
): void {
  el.addEventListener(
    "touchstart",
    (ev) => {
      markTouch();
      if (ev.touches.length > 0) {
        onStart(ev, ev.touches[0].clientX, ev.touches[0].clientY, "touch");
      }
    },
    { passive: false }
  );
  el.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    if (Date.now() - getLastTouchAt() < syntheticMouseGuardMs) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    onStart(ev, ev.clientX, ev.clientY, "mouse");
  });
}
