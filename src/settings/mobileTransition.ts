export const MOBILE_ENTER_DURATION_MS = 200;
export const MOBILE_EXIT_DURATION_MS = 180;

const TRANSITION_FALLBACK_PAD_MS = 80;
const PAINT_FALLBACK_MS = 64;

export function prefersReducedMotion(win: Window): boolean {
  return Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * Defers transition start across two animation frames so newly mounted DOM is
 * rasterized and uploaded to the GPU off-screen before transform animation begins.
 */
export function scheduleAfterPaint(win: Window, cb: () => void): () => void {
  if (typeof win.requestAnimationFrame !== "function") {
    cb();
    return () => {};
  }
  let done = false;
  let raf1 = 0;
  let raf2 = 0;
  const run = () => {
    if (done) return;
    done = true;
    win.clearTimeout(timer);
    win.cancelAnimationFrame(raf1);
    win.cancelAnimationFrame(raf2);
    cb();
  };
  const timer = win.setTimeout(run, PAINT_FALLBACK_MS);
  raf1 = win.requestAnimationFrame(() => {
    raf2 = win.requestAnimationFrame(run);
  });
  return () => {
    if (done) return;
    done = true;
    win.clearTimeout(timer);
    win.cancelAnimationFrame(raf1);
    win.cancelAnimationFrame(raf2);
  };
}

/**
 * Waits for a `transform` transitionend event on `el` with a safety timeout fallback.
 */
export function waitTransformEnd(
  win: Window,
  el: HTMLElement,
  durationMs: number,
  onDone: () => void
): () => void {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    el.removeEventListener("transitionend", onEnd);
    win.clearTimeout(timer);
    onDone();
  };
  const onEnd = (ev: TransitionEvent) => {
    if (ev.target === el && ev.propertyName === "transform") finish();
  };
  el.addEventListener("transitionend", onEnd);
  const timer = win.setTimeout(finish, durationMs + TRANSITION_FALLBACK_PAD_MS);
  return () => {
    if (done) return;
    done = true;
    el.removeEventListener("transitionend", onEnd);
    win.clearTimeout(timer);
  };
}

/**
 * Coordinates a cancellable single-flight CSS transform transition and returns an
 * idempotent finalize callback that immediately settles the transition if interrupted.
 */
export function startSlideTransition(
  win: Window,
  targetEl: HTMLElement,
  durationMs: number,
  waitPaint: boolean,
  onStart: () => void,
  onComplete: () => void
): () => void {
  let done = false;
  let cancelPaint: (() => void) | null = null;
  let cancelEnd: (() => void) | null = null;

  const finalize = () => {
    if (done) return;
    done = true;
    cancelPaint?.();
    cancelEnd?.();
    cancelPaint = null;
    cancelEnd = null;
    onComplete();
  };

  const launch = () => {
    cancelPaint = null;
    if (done) return;
    onStart();
    cancelEnd = waitTransformEnd(win, targetEl, durationMs, finalize);
  };

  if (waitPaint) cancelPaint = scheduleAfterPaint(win, launch);
  else launch();

  return finalize;
}
