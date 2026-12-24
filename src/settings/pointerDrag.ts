export interface SinglePointerDragCallbacks {
  onMove: (ev: PointerEvent) => void;
  onEnd?: (ev: PointerEvent) => void;
  onCancel?: () => void;
}

export interface SinglePointerDragHandle {
  cancel(): void;
}

/**
 * Tracks a single active pointer gesture locked to `startEvent.pointerId`,
 * ignoring secondary touches and returning an idempotent `cancel()` handle
 * that tears down all window listeners and pointer capture.
 */
export function bindSinglePointerDrag(
  win: Window,
  startEvent: PointerEvent,
  callbacks: SinglePointerDragCallbacks,
  captureTarget?: HTMLElement
): SinglePointerDragHandle {
  const pointerId = startEvent.pointerId;
  let captured = false;
  if (captureTarget && typeof captureTarget.setPointerCapture === "function") {
    try {
      captureTarget.setPointerCapture(pointerId);
      captured = true;
    } catch {
      // Synthetic events or detached elements may reject pointer capture
    }
  }

  let finished = false;

  const teardown = (): boolean => {
    if (finished) return false;
    finished = true;
    win.removeEventListener("pointermove", onMove, true);
    win.removeEventListener("pointerup", onUp, true);
    win.removeEventListener("pointercancel", onPointerCancel, true);
    win.removeEventListener("blur", onBlur);
    if (
      captured &&
      captureTarget &&
      typeof captureTarget.hasPointerCapture === "function" &&
      captureTarget.hasPointerCapture(pointerId)
    ) {
      try {
        captureTarget.releasePointerCapture(pointerId);
      } catch {
        // Ignore release errors when the element is already detached
      }
    }
    return true;
  };

  const onMove = (ev: PointerEvent): void => {
    if (finished || ev.pointerId !== pointerId) return;
    callbacks.onMove(ev);
  };

  const onUp = (ev: PointerEvent): void => {
    if (finished || ev.pointerId !== pointerId) return;
    if (teardown()) callbacks.onEnd?.(ev);
  };

  const onPointerCancel = (ev: PointerEvent): void => {
    if (finished || ev.pointerId !== pointerId) return;
    if (teardown()) callbacks.onCancel?.();
  };

  const onBlur = (): void => {
    if (teardown()) callbacks.onCancel?.();
  };

  win.addEventListener("pointermove", onMove, true);
  win.addEventListener("pointerup", onUp, true);
  win.addEventListener("pointercancel", onPointerCancel, true);
  win.addEventListener("blur", onBlur);

  return {
    cancel(): void {
      if (teardown()) callbacks.onCancel?.();
    },
  };
}
