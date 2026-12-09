import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MOBILE_ENTER_DURATION_MS,
  prefersReducedMotion,
  scheduleAfterPaint,
  startSlideTransition,
} from "../../src/settings/mobileTransition";

interface FakeTimerWindow {
  rAFQueue: Map<number, () => void>;
  timeouts: Map<number, { fn: () => void; ms: number }>;
  nextId: number;
  win: Window;
  flushNextRaf: () => void;
  flushAllTimeouts: () => void;
}

function createFakeWindow(reducedMotion = false): FakeTimerWindow {
  const rAFQueue = new Map<number, () => void>();
  const timeouts = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;

  const win = {
    matchMedia: () => ({ matches: reducedMotion }),
    requestAnimationFrame: (cb: () => void) => {
      const id = nextId++;
      rAFQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rAFQueue.delete(id);
    },
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id: number) => {
      timeouts.delete(id);
    },
  } as unknown as Window;

  return {
    rAFQueue,
    timeouts,
    nextId,
    win,
    flushNextRaf: () => {
      const first = rAFQueue.entries().next().value;
      if (!first) return;
      rAFQueue.delete(first[0]);
      first[1]();
    },
    flushAllTimeouts: () => {
      for (const [id, entry] of [...timeouts.entries()]) {
        timeouts.delete(id);
        entry.fn();
      }
    },
  };
}

function createFakeElement() {
  const listeners = new Set<(ev: TransitionEvent) => void>();
  const el = {
    addEventListener: (_type: string, fn: (ev: TransitionEvent) => void) => listeners.add(fn),
    removeEventListener: (_type: string, fn: (ev: TransitionEvent) => void) => listeners.delete(fn),
  } as unknown as HTMLElement;

  return {
    el,
    listenerCount: () => listeners.size,
    emitTransitionEnd: (propertyName: string, target: unknown = el) => {
      for (const fn of [...listeners]) {
        fn({ target, propertyName } as TransitionEvent);
      }
    },
  };
}

describe("Mobile Transition — Paint Scheduling & Single-Flight Slide Lifecycle", () => {
  it("detects prefers-reduced-motion cleanly", () => {
    assert.equal(prefersReducedMotion(createFakeWindow(false).win), false);
    assert.equal(prefersReducedMotion(createFakeWindow(true).win), true);
  });

  it("defers callback across two animation frames and cleans up on cancel", () => {
    const fake = createFakeWindow();
    let calls = 0;
    const cancel = scheduleAfterPaint(fake.win, () => calls++);

    assert.equal(calls, 0);
    fake.flushNextRaf();
    assert.equal(calls, 0);
    fake.flushNextRaf();
    assert.equal(calls, 1);

    // Timeout fallback was cleared
    fake.flushAllTimeouts();
    assert.equal(calls, 1);

    // Cancel before second frame prevents execution
    let canceledCalls = 0;
    const cancel2 = scheduleAfterPaint(fake.win, () => canceledCalls++);
    fake.flushNextRaf();
    cancel2();
    fake.flushNextRaf();
    fake.flushAllTimeouts();
    assert.equal(canceledCalls, 0);
    cancel();
  });

  it("ignores non-transform/child transitionend and settles idempotently on transform end", () => {
    const fake = createFakeWindow();
    const target = createFakeElement();
    let starts = 0;
    let completes = 0;

    const finalize = startSlideTransition(
      fake.win,
      target.el,
      MOBILE_ENTER_DURATION_MS,
      true,
      () => starts++,
      () => completes++
    );

    fake.flushNextRaf();
    assert.equal(starts, 0);
    fake.flushNextRaf();
    assert.equal(starts, 1);
    assert.equal(target.listenerCount(), 1);

    // Child or opacity transitionend should not finish early
    target.emitTransitionEnd("opacity", target.el);
    target.emitTransitionEnd("transform", {});
    assert.equal(completes, 0);

    // Matching transform transitionend settles and cleans listener
    target.emitTransitionEnd("transform", target.el);
    assert.equal(completes, 1);
    assert.equal(target.listenerCount(), 0);

    // Subsequent finalize or timeout is a no-op
    finalize();
    fake.flushAllTimeouts();
    assert.equal(completes, 1);
  });

  it("immediately settles when interrupted mid-paint before launch", () => {
    const fake = createFakeWindow();
    const target = createFakeElement();
    let starts = 0;
    let completes = 0;

    const finalize = startSlideTransition(
      fake.win,
      target.el,
      MOBILE_ENTER_DURATION_MS,
      true,
      () => starts++,
      () => completes++
    );

    // Interrupt before the two rAFs complete (e.g. rapid double back tap)
    finalize();
    assert.equal(starts, 0);
    assert.equal(completes, 1);

    fake.flushNextRaf();
    fake.flushNextRaf();
    fake.flushAllTimeouts();
    assert.equal(starts, 0);
    assert.equal(completes, 1);
  });
});
