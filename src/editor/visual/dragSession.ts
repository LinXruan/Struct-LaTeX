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
  /** Optional primary touch identifier tracked across multi-touch events. */
  touchId?: number;
  onMove: (clientX: number, clientY: number, isFirstMove: boolean) => void;
  onEnd: (didMove: boolean, cancelled: boolean) => void;
}

export interface ActiveDragSession {
  stop: () => void;
}

/**
 * Looks up the touch matching `touchId` in a `TouchList` (falling back to index 0 when
 * `touchId` is undefined for synthetic/legacy touch events lacking `identifier`).
 */
export function findTouchById(
  list: ArrayLike<Touch> | null | undefined,
  touchId: number | undefined
): Touch | null {
  if (!list || list.length === 0) return null;
  if (touchId === undefined) return list[0] ?? null;
  for (let i = 0; i < list.length; i++) {
    const touch = list[i];
    if (touch && touch.identifier === touchId) return touch;
  }
  return null;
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

  let detachMode = (): void => undefined;
  const doc = win.document;
  const hasDocVisibility =
    typeof doc?.addEventListener === "function" &&
    typeof doc?.removeEventListener === "function";

  const detach = (): void => {
    detachMode();
    if (hasDocVisibility) {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };

  const finish = (cancelled: boolean): void => {
    if (stopped) return;
    stopped = true;
    detach();
    onEnd(hasDeliveredMove, cancelled);
  };

  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === "hidden") finish(true);
  };
  if (hasDocVisibility) {
    doc.addEventListener("visibilitychange", onVisibilityChange);
  }

  if (mode === "touch") {
    const touchId = opts.touchId;
    const isPrimaryActive = (ev: TouchEvent): boolean => {
      const touches = ev?.touches;
      if (!touches || touches.length === 0) return false;
      if (touchId === undefined) return true;
      return findTouchById(touches, touchId) !== null;
    };

    const onTouchMove = (ev: TouchEvent): void => {
      const touch = findTouchById(ev?.touches, touchId);
      if (!touch) return;
      if (ev.cancelable) ev.preventDefault();
      deliverMove(touch.clientX, touch.clientY);
    };
    const onTouchEnd = (ev: TouchEvent): void => {
      if (!isPrimaryActive(ev)) finish(false);
    };
    const onTouchCancel = (ev: TouchEvent): void => {
      if (!isPrimaryActive(ev)) finish(true);
    };
    const onBlur = (): void => finish(true);

    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    win.addEventListener("touchend", onTouchEnd, true);
    win.addEventListener("touchcancel", onTouchCancel, true);
    win.addEventListener("blur", onBlur);
    detachMode = () => {
      win.removeEventListener("touchmove", onTouchMove, true);
      win.removeEventListener("touchend", onTouchEnd, true);
      win.removeEventListener("touchcancel", onTouchCancel, true);
      win.removeEventListener("blur", onBlur);
    };
  } else {
    const onMouseMove = (ev: MouseEvent): void => {
      if ((ev.buttons & 1) === 0) {
        finish(false);
        return;
      }
      deliverMove(ev.clientX, ev.clientY);
    };
    const onMouseUp = (ev: MouseEvent): void => {
      if (typeof ev?.button === "number" && ev.button !== 0) return;
      finish(false);
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev?.key === "Escape") finish(true);
    };
    const onBlur = (): void => finish(true);

    win.addEventListener("mousemove", onMouseMove, true);
    win.addEventListener("mouseup", onMouseUp, true);
    win.addEventListener("keydown", onKeyDown, true);
    win.addEventListener("blur", onBlur);
    detachMode = () => {
      win.removeEventListener("mousemove", onMouseMove, true);
      win.removeEventListener("mouseup", onMouseUp, true);
      win.removeEventListener("keydown", onKeyDown, true);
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
  onStart: (
    event: Event,
    startX: number,
    startY: number,
    mode: "mouse" | "touch",
    touchId?: number
  ) => void
): void {
  el.addEventListener(
    "touchstart",
    (ev) => {
      markTouch();
      if (ev.touches.length > 0) {
        const touch = ev.touches[0];
        const touchId = typeof touch.identifier === "number" ? touch.identifier : undefined;
        onStart(ev, touch.clientX, touch.clientY, "touch", touchId);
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
