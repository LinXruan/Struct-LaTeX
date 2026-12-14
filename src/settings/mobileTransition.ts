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

export function playModalEnterTransition(
  win: Window,
  modalEl: HTMLElement,
  onComplete: () => void
): () => void {
  modalEl.addClass("is-entering");
  return startSlideTransition(
    win,
    modalEl,
    MOBILE_ENTER_DURATION_MS,
    true,
    () => {
      modalEl.addClass("is-animating-enter");
      modalEl.removeClass("is-entering");
    },
    () => {
      modalEl.removeClass("is-entering", "is-animating-enter");
      onComplete();
    }
  );
}

export function playModalExitTransition(
  win: Window,
  modalEl: HTMLElement,
  onComplete: () => void
): () => void {
  return startSlideTransition(
    win,
    modalEl,
    MOBILE_EXIT_DURATION_MS,
    false,
    () => modalEl.addClass("is-animating-exit", "is-exiting"),
    () => {
      modalEl.removeClass("is-animating-exit");
      onComplete();
    }
  );
}

export function playPagePushTransition(
  win: Window,
  prevEl: HTMLElement,
  nextEl: HTMLElement,
  onComplete: () => void
): () => void {
  nextEl.addClass("is-entering");
  prevEl.removeClass("is-covered", "is-under");
  return startSlideTransition(
    win,
    nextEl,
    MOBILE_ENTER_DURATION_MS,
    true,
    () => {
      nextEl.addClass("is-animating-enter");
      prevEl.addClass("is-animating-enter", "is-under");
      nextEl.removeClass("is-entering");
    },
    () => {
      nextEl.removeClass("is-entering", "is-animating-enter");
      prevEl.removeClass("is-animating-enter");
      prevEl.addClass("is-under", "is-covered");
      onComplete();
    }
  );
}

export function playPagePopTransition(
  win: Window,
  topEl: HTMLElement,
  prevEl: HTMLElement,
  onComplete: () => void
): () => void {
  prevEl.addClass("is-under");
  return startSlideTransition(
    win,
    topEl,
    MOBILE_EXIT_DURATION_MS,
    true,
    () => {
      topEl.addClass("is-animating-exit", "is-exiting");
      prevEl.addClass("is-animating-exit");
      prevEl.removeClass("is-under");
    },
    () => {
      prevEl.removeClass("is-under", "is-animating-exit");
      onComplete();
    }
  );
}
