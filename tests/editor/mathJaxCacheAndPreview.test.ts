import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  ALL_EDITOR_REFRESH_SCOPES,
  buildScopedRefreshEffects,
  createSerialAsyncQueue,
  EditorRefreshScope,
} from "../../src/editor/editorRefresh";
import {
  classifyInlinePreviewTransition,
  InlineMathPreviewTarget,
  resolveInlineMathPreviewTarget,
} from "../../src/editor/inlineMathPreviewState";
import {
  MathJaxCacheController,
  MathJaxContainerLike,
  MathJaxNodeLike,
} from "../../src/editor/mathJaxCacheCore";

interface FakeNode extends MathJaxNodeLike {
  readonly tex: string;
  readonly display: boolean;
  readonly hasError: boolean;
  readonly cloneCount: number;
  cloneNode(deep?: boolean): FakeNode;
}

function createFakeNode(tex: string, display: boolean, hasError = false, cloneCount = 0): FakeNode {
  return {
    tex,
    display,
    hasError,
    cloneCount,
    querySelector(selector: string): unknown {
      return selector === "mjx-merror" && hasError ? {} : null;
    },
    cloneNode(): FakeNode {
      return createFakeNode(tex, display, hasError, cloneCount + 1);
    },
  };
}

function createFakeContainer(): MathJaxContainerLike<FakeNode> & { children: FakeNode[] } {
  const children: FakeNode[] = [];
  return {
    children,
    appendChild(node: FakeNode): FakeNode {
      children.push(node);
      return node;
    },
  };
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeTimerHarness {
  readonly activeCount: () => number;
  readonly cancelledHandles: number[];
  readonly scheduledDelays: number[];
  setTimer: (cb: () => void, delayMs: number) => number;
  clearTimer: (handle: number) => void;
  fireAll: () => void;
}

function createFakeTimers(): FakeTimerHarness {
  let nextId = 1;
  const active = new Map<number, () => void>();
  const cancelledHandles: number[] = [];
  const scheduledDelays: number[] = [];

  return {
    activeCount: () => active.size,
    cancelledHandles,
    scheduledDelays,
    setTimer(cb: () => void, delayMs: number): number {
      const id = nextId++;
      active.set(id, cb);
      scheduledDelays.push(delayMs);
      return id;
    },
    clearTimer(handle: number): void {
      if (active.delete(handle)) {
        cancelledHandles.push(handle);
      }
    },
    fireAll(): void {
      const entries = Array.from(active.entries());
      active.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
  };
}

const NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting-math-begin" }),
  NodeType.define({ id: 3, name: "math" }),
  NodeType.define({ id: 4, name: "formatting-math-end" }),
]);

class InlineDollarParser extends Parser {
  createParse(input: Input): PartialParse {
    const text = input.read(0, input.length);
    const buffer: number[] = [];
    let i = 0;
    while (i < text.length) {
      if (text[i] === "$") {
        const end = text.indexOf("$", i + 1);
        if (end !== -1) {
          buffer.push(2, i, i + 1, 4);
          if (end > i + 1) buffer.push(3, i + 1, end, 4);
          buffer.push(4, end, end + 1, 4);
          i = end + 1;
          continue;
        }
      }
      i++;
    }
    const tree = Tree.build({ buffer, nodeSet: NODE_SET, topID: 1, length: input.length });
    return {
      parsedPos: input.length,
      stoppedAt: null,
      stopAt() {},
      advance: () => tree,
    };
  }
}

const mockMathLanguage = new Language(defineLanguageFacet(), new InlineDollarParser());

describe("MathJaxCacheController — post-flush caching, failure propagation, and teardown", () => {
  it("[4.6] marks entries flushed only after finishRenderMath resolves and snapshots per-flush batches", async () => {
    let renderCalls = 0;
    const flushQueue: Deferred[] = [];
    const timers = createFakeTimers();

    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => Promise.resolve(),
      renderMath: (tex, display) => {
        renderCalls++;
        return createFakeNode(tex, display);
      },
      finishRenderMath: () => {
        const d = createDeferred();
        flushQueue.push(d);
        return d.promise;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const el1 = createFakeContainer();
    const res1 = cache.renderTexToElement(el1, "x+1", false);
    assert.deepEqual(res1, { ok: true, cached: false, hasError: false });
    assert.equal(renderCalls, 1);
    assert.equal(el1.children.length, 1);

    // Before finishRenderMath resolves, cache lookup returns null and second render reports cached=false
    assert.equal(cache.getCachedTexDom("x+1", false), null);
    const el2 = createFakeContainer();
    const res2 = cache.renderTexToElement(el2, "x+1", false);
    assert.deepEqual(res2, { ok: true, cached: false, hasError: false });
    assert.equal(renderCalls, 1);

    // Start flush 1 (snapshots only "x+1"), then render "y+2" while flush 1 is still in flight
    const flush1 = cache.flushFinishRenderMath();
    assert.equal(cache.getCachedTexDom("x+1", false), null);

    const el3 = createFakeContainer();
    const res3 = cache.renderTexToElement(el3, "y+2", false);
    assert.deepEqual(res3, { ok: true, cached: false, hasError: false });
    assert.equal(renderCalls, 2);

    // Complete flush 1 -> "x+1" is now flushed, "y+2" is still pending
    flushQueue[0].resolve();
    await flush1;

    const cachedX = cache.getCachedTexDom("x+1", false);
    assert.ok(cachedX);
    assert.equal(cachedX.tex, "x+1");
    assert.equal(cachedX.cloneCount, 1);
    assert.equal(cache.getCachedTexDom("y+2", false), null);

    const el4 = createFakeContainer();
    assert.deepEqual(cache.renderTexToElement(el4, "x+1", false), {
      ok: true,
      cached: true,
      hasError: false,
    });
    assert.deepEqual(cache.renderTexToElement(el4, "y+2", false), {
      ok: true,
      cached: false,
      hasError: false,
    });

    // Complete flush 2 -> "y+2" becomes flushed
    const flush2 = cache.flushFinishRenderMath();
    flushQueue[1].resolve();
    await flush2;

    assert.ok(cache.getCachedTexDom("y+2", false));
  });

  it("[4.6] keeps entries unflushed when finishRenderMath rejects and succeeds on retry", async () => {
    let shouldFail = true;
    const timers = createFakeTimers();
    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => Promise.resolve(),
      renderMath: (tex, display) => createFakeNode(tex, display),
      finishRenderMath: () =>
        shouldFail ? Promise.reject(new Error("typeset failed")) : Promise.resolve(),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const el = createFakeContainer();
    cache.renderTexToElement(el, "\\alpha", false);

    await assert.rejects(() => cache.flushFinishRenderMath(), /typeset failed/);
    assert.equal(cache.getCachedTexDom("\\alpha", false), null);
    assert.equal(cache.renderTexToElement(el, "\\alpha", false).cached, false);

    shouldFail = false;
    await cache.flushFinishRenderMath();
    assert.ok(cache.getCachedTexDom("\\alpha", false));
    assert.equal(cache.renderTexToElement(el, "\\alpha", false).cached, true);
  });

  it("[4.6] refreshes LRU recency on hits and preserves canRenderMathJaxTex unflushed semantics", async () => {
    let renderCalls = 0;
    const timers = createFakeTimers();
    const cache = new MathJaxCacheController<FakeNode, number>(
      {
        loadMathJax: () => Promise.resolve(),
        renderMath: (tex, display) => {
          renderCalls++;
          return createFakeNode(tex, display, tex.includes("\\bad"));
        },
        finishRenderMath: () => Promise.resolve(),
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
      },
      2
    );

    assert.equal(cache.canRenderMathJaxTex("a", false), true);
    assert.equal(cache.getCachedTexDom("a", false), null);
    assert.equal(cache.canRenderMathJaxTex("\\bad", false), false);
    assert.equal(cache.canRenderMathJaxTex("b", false), true);
    assert.equal(renderCalls, 3);

    // Flush "a" and "b" ("\bad" is never cached), then evict "b" by refreshing "a" first
    await cache.flushFinishRenderMath();
    assert.ok(cache.getCachedTexDom("a", false)); // touches "a" so "b" is oldest
    assert.equal(cache.getCachedTexDom("\\bad", false), null);

    const el = createFakeContainer();
    assert.equal(cache.renderTexToElement(el, "c", false).cached, false);
    await cache.flushFinishRenderMath();

    // "a" and "c" remain cached; "b" was evicted
    assert.ok(cache.getCachedTexDom("a", false));
    assert.ok(cache.getCachedTexDom("c", false));
    assert.equal(cache.getCachedTexDom("b", false), null);
  });

  it("[4.6] coalesces scheduled flushes and flushes pending entries asynchronously", async () => {
    let finishCalls = 0;
    const timers = createFakeTimers();
    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => Promise.resolve(),
      renderMath: (tex, display) => createFakeNode(tex, display),
      finishRenderMath: () => {
        finishCalls++;
        return Promise.resolve();
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    cache.renderTexToElement(createFakeContainer(), "k+1", false);
    cache.scheduleFinishRenderMath(40);
    cache.scheduleFinishRenderMath(40);
    assert.equal(timers.activeCount(), 1);
    assert.deepEqual(timers.scheduledDelays, [40]);
    assert.equal(finishCalls, 0);
    assert.equal(cache.getCachedTexDom("k+1", false), null);

    timers.fireAll();
    await Promise.resolve();
    assert.equal(finishCalls, 1);
    assert.ok(cache.getCachedTexDom("k+1", false));

    // delayMs <= 0 flushes immediately without scheduling a timer
    cache.renderTexToElement(createFakeContainer(), "k+2", false);
    cache.scheduleFinishRenderMath(0);
    await Promise.resolve();
    assert.equal(timers.activeCount(), 0);
    assert.equal(finishCalls, 2);
    assert.ok(cache.getCachedTexDom("k+2", false));
  });

  it("[4.10] propagates loadMathJax failures and retries cleanly on next ensureMathJax call", async () => {
    let attempts = 0;
    const firstAttempt = createDeferred();
    const timers = createFakeTimers();

    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => {
        attempts++;
        if (attempts === 1) return firstAttempt.promise;
        return Promise.resolve();
      },
      renderMath: (tex, display) => createFakeNode(tex, display),
      finishRenderMath: () => Promise.resolve(),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const p1 = cache.ensureMathJax();
    const p2 = cache.ensureMathJax();
    assert.equal(p1, p2);
    assert.equal(attempts, 1);

    const boom = new Error("offline CSP failure");
    firstAttempt.reject(boom);

    await assert.rejects(() => p1, /offline CSP failure/);
    await assert.rejects(() => p2, /offline CSP failure/);
    assert.equal(cache.isMathJaxLoaded(), false);

    // Next attempt retries loadMathJax and succeeds
    await cache.ensureMathJax();
    assert.equal(attempts, 2);
    assert.equal(cache.isMathJaxLoaded(), true);

    // Subsequent calls resolve immediately without re-invoking loadMathJax
    await cache.ensureMathJax();
    assert.equal(attempts, 2);
  });

  it("[4.12] clear cancels pending flush timer, drops cache, and ignores stale in-flight completions", async () => {
    let finishCalls = 0;
    const loadDeferred = createDeferred();
    const finishDeferred = createDeferred();
    const timers = createFakeTimers();

    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => loadDeferred.promise,
      renderMath: (tex, display) => createFakeNode(tex, display),
      finishRenderMath: () => {
        finishCalls++;
        return finishDeferred.promise;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const inFlightLoad = cache.ensureMathJax();
    cache.renderTexToElement(createFakeContainer(), "m+n", false);
    const inFlightFlush = cache.flushFinishRenderMath();
    cache.scheduleFinishRenderMath(40);
    assert.equal(timers.activeCount(), 1);

    // Unload / clear before timer fires and before in-flight promises settle
    cache.clear();
    assert.equal(timers.activeCount(), 0);
    assert.deepEqual(timers.cancelledHandles, [1]);
    assert.equal(cache.isMathJaxLoaded(), false);
    assert.equal(cache.getCachedTexDom("m+n", false), null);

    // Settling stale load & flush from previous generation must not restore loaded/cached state
    loadDeferred.resolve();
    finishDeferred.resolve();
    await inFlightLoad;
    await inFlightFlush;

    assert.equal(cache.isMathJaxLoaded(), false);
    assert.equal(cache.getCachedTexDom("m+n", false), null);

    // Firing remaining timers (none) confirms no extra finishRenderMath runs
    timers.fireAll();
    assert.equal(finishCalls, 1);
  });
});

describe("Inline Math Preview — readOnly transitions [4.8]", () => {
  it("classifies readOnly state changes even when doc, selection, and effects are unchanged", () => {
    const base = {
      docChanged: false,
      selectionChanged: false,
      syntaxTreeChanged: false,
      relevantEffect: false,
      prevLivePreview: true,
      nextLivePreview: true,
      prevVisual: false,
      nextVisual: false,
      prevReadOnly: false,
      nextReadOnly: false,
      hasFocus: true,
    };

    assert.equal(classifyInlinePreviewTransition(base), "keep");
    assert.equal(
      classifyInlinePreviewTransition({ ...base, prevReadOnly: false, nextReadOnly: true }),
      "clear"
    );
    assert.equal(
      classifyInlinePreviewTransition({ ...base, prevReadOnly: true, nextReadOnly: false }),
      "recompute"
    );
  });

  it("clears and restores tooltip StateField on Compartment readOnly reconfiguration", () => {
    const readOnlyComp = new Compartment();

    const previewCfg = {
      inlineMathPreview: "below" as const,
      inlineMathPreviewOccupyLine: true,
      inlineMathPreviewAlign: "center" as const,
    };
    const previewField = StateField.define<InlineMathPreviewTarget | null>({
      create: (state) => resolveInlineMathPreviewTarget(state, previewCfg),
      update(prev, tr) {
        const transition = classifyInlinePreviewTransition({
          docChanged: tr.docChanged,
          selectionChanged: Boolean(tr.selection),
          syntaxTreeChanged: false,
          relevantEffect: false,
          prevLivePreview: true,
          nextLivePreview: true,
          prevVisual: false,
          nextVisual: false,
          prevReadOnly: tr.startState.readOnly,
          nextReadOnly: tr.state.readOnly,
          hasFocus: true,
        });
        if (transition === "keep") return prev;
        if (transition === "clear") return null;
        return resolveInlineMathPreviewTarget(tr.state, previewCfg);
      },
    });

    const doc = "Value $x^2 + 1$ end";
    let state = EditorState.create({
      doc,
      selection: EditorSelection.single(doc.indexOf("x^2") + 1),
      extensions: [
        language.of(mockMathLanguage),
        readOnlyComp.of(EditorState.readOnly.of(false)),
        previewField,
      ],
    });

    assert.equal(state.field(previewField)?.tex, "x^2 + 1");

    // Reconfigure readOnly to true with zero doc/selection/custom effects
    const trToReadOnly = state.update({
      effects: readOnlyComp.reconfigure(EditorState.readOnly.of(true)),
    });
    assert.equal(trToReadOnly.docChanged, false);
    assert.equal(trToReadOnly.selection, undefined);
    state = trToReadOnly.state;
    assert.equal(state.readOnly, true);
    assert.equal(state.field(previewField), null);

    // Reconfigure back to editable -> tooltip restores
    state = state.update({
      effects: readOnlyComp.reconfigure(EditorState.readOnly.of(false)),
    }).state;
    assert.equal(state.readOnly, false);
    assert.equal(state.field(previewField)?.tex, "x^2 + 1");
  });

  it("[PLAN 115 / BUG-57] rejects comment-only inline math while keeping escaped \\% and \\text{100%}", () => {
    const previewCfg = {
      inlineMathPreview: "below" as const,
      inlineMathPreviewOccupyLine: true,
      inlineMathPreviewAlign: "center" as const,
    };
    const resolve = (doc: string, pos: number) =>
      resolveInlineMathPreviewTarget(
        EditorState.create({
          doc,
          selection: EditorSelection.single(pos),
          extensions: [language.of(mockMathLanguage)],
        }),
        previewCfg
      );

    assert.equal(resolve("$% note$", 3), null);
    assert.equal(resolve("$  % c1  $", 4), null);
    assert.equal(resolve("$\\%$", 2)?.tex, "\\%");
    assert.equal(resolve("$\\text{100%}$", 5)?.tex, "\\text{100%}");
  });
});

describe("PLAN 115 — MathJaxCacheController errorDomCache & skipMountOnError (BUG-32, BUG-80)", () => {
  it("[BUG-32] skipMountOnError avoids appending <mjx-merror> nodes while preserving normal mounts", () => {
    const timers = createFakeTimers();
    const cache = new MathJaxCacheController<FakeNode, number>({
      loadMathJax: () => Promise.resolve(),
      renderMath: (tex, display) => createFakeNode(tex, display, tex.includes("\\bad")),
      finishRenderMath: () => Promise.resolve(),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const el = createFakeContainer();
    const skipped = cache.renderTexToElement(el, "\\bad", false, { skipMountOnError: true });
    assert.deepEqual(skipped, { ok: true, cached: false, hasError: true });
    assert.equal(el.children.length, 0);

    // Without skipMountOnError, fallback render mounts the cached error node
    const mountedErr = cache.renderTexToElement(el, "\\bad", false);
    assert.deepEqual(mountedErr, { ok: true, cached: false, hasError: true });
    assert.equal(el.children.length, 1);

    // Valid TeX still mounts normally even with skipMountOnError: true
    const okEl = createFakeContainer();
    const valid = cache.renderTexToElement(okEl, "x+1", false, { skipMountOnError: true });
    assert.deepEqual(valid, { ok: true, cached: false, hasError: false });
    assert.equal(okEl.children.length, 1);
  });

  it("[BUG-80] caches up to 32 error renders with LRU eviction, invisible to getCachedTexDom and isolated from texDomCache", async () => {
    let renderCalls = 0;
    const getRenderCalls = (): number => renderCalls;
    const timers = createFakeTimers();
    const cache = new MathJaxCacheController<FakeNode, number>(
      {
        loadMathJax: () => Promise.resolve(),
        renderMath: (tex, display) => {
          renderCalls++;
          return createFakeNode(tex, display, tex.startsWith("\\err"));
        },
        finishRenderMath: () => Promise.resolve(),
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
      },
      2
    );

    // Fill valid cache (cap 2) and flush
    cache.renderTexToElement(createFakeContainer(), "v1", false);
    cache.renderTexToElement(createFakeContainer(), "v2", false);
    await cache.flushFinishRenderMath();
    assert.equal(getRenderCalls(), 2);

    // Repeated failing render reuses errorDomCache without calling renderMath twice
    cache.renderTexToElement(createFakeContainer(), "\\err0", false, { skipMountOnError: true });
    cache.renderTexToElement(createFakeContainer(), "\\err0", false, { skipMountOnError: true });
    cache.renderTexToElement(createFakeContainer(), "\\err0", false);
    assert.equal(getRenderCalls(), 3);
    assert.equal(cache.getCachedTexDom("\\err0", false), null);

    // Fill errorDomCache to default cap 32: \err0..\err31
    for (let i = 1; i < 32; i++) {
      cache.renderTexToElement(createFakeContainer(), `\\err${i}`, false, { skipMountOnError: true });
    }
    assert.equal(getRenderCalls(), 34);

    // Touch \err0 (LRU refresh), then insert \err32 -> evicts \err1 (oldest), keeps \err0
    cache.renderTexToElement(createFakeContainer(), "\\err0", false, { skipMountOnError: true });
    assert.equal(getRenderCalls(), 34);
    cache.renderTexToElement(createFakeContainer(), "\\err32", false, { skipMountOnError: true });
    assert.equal(getRenderCalls(), 35);

    // \err0 is still cached, \err1 was evicted and must re-render
    cache.renderTexToElement(createFakeContainer(), "\\err0", false, { skipMountOnError: true });
    assert.equal(getRenderCalls(), 35);
    cache.renderTexToElement(createFakeContainer(), "\\err1", false, { skipMountOnError: true });
    assert.equal(getRenderCalls(), 36);

    // Valid texDomCache slots were NEVER consumed or evicted by the 33 error entries
    assert.ok(cache.getCachedTexDom("v1", false));
    assert.ok(cache.getCachedTexDom("v2", false));

    // clear() resets errorDomCache as well
    cache.clear();
    const beforeClearRetry = getRenderCalls();
    cache.renderTexToElement(createFakeContainer(), "\\err0", false, { skipMountOnError: true });
    assert.equal(getRenderCalls(), beforeClearRetry + 1);
  });
});

describe("Scoped refresh effects & serialized save queue [4.11]", () => {
  it("dispatches only requested refresh scopes and defaults to all scopes when omitted", () => {
    const oddBars = StateEffect.define<null>();
    const rainbowBrackets = StateEffect.define<null>();
    const inlineMathPreview = StateEffect.define<null>();
    const blockMathPreview = StateEffect.define<null>();
    const visualMath = StateEffect.define<null>();

    const map = { oddBars, rainbowBrackets, inlineMathPreview, blockMathPreview, visualMath };

    const all = buildScopedRefreshEffects(map);
    assert.equal(all.length, ALL_EDITOR_REFRESH_SCOPES.length);
    assert.ok(all.some((e) => e.is(oddBars)));
    assert.ok(all.some((e) => e.is(rainbowBrackets)));
    assert.ok(all.some((e) => e.is(inlineMathPreview)));
    assert.ok(all.some((e) => e.is(blockMathPreview)));
    assert.ok(all.some((e) => e.is(visualMath)));

    const rainbowOnly = buildScopedRefreshEffects(map, ["rainbowBrackets"]);
    assert.equal(rainbowOnly.length, 1);
    assert.ok(rainbowOnly[0].is(rainbowBrackets));

    const barsScopes: readonly EditorRefreshScope[] = ["oddBars", "rainbowBrackets", "visualMath"];
    const barsEffects = buildScopedRefreshEffects(map, barsScopes);
    assert.equal(barsEffects.length, 3);
    assert.ok(barsEffects.some((e) => e.is(oddBars)));
    assert.ok(barsEffects.some((e) => e.is(rainbowBrackets)));
    assert.ok(barsEffects.some((e) => e.is(visualMath)));
    assert.equal(
      barsEffects.some((e) => e.is(inlineMathPreview)),
      false
    );

    const deduped = buildScopedRefreshEffects(map, ["inlineMathPreview", "inlineMathPreview"]);
    assert.equal(deduped.length, 1);
    assert.ok(deduped[0].is(inlineMathPreview));

    assert.deepEqual(buildScopedRefreshEffects(map, []), []);
  });

  it("serializes overlapping async saves in FIFO order and recovers cleanly after errors", async () => {
    const enqueue = createSerialAsyncQueue();
    const events: string[] = [];
    let inFlight = 0;
    let maxConcurrency = 0;

    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();
    const d3 = createDeferred<string>();

    const p1 = enqueue(async () => {
      inFlight++;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      events.push("start:1");
      try {
        return await d1.promise;
      } finally {
        events.push("end:1");
        inFlight--;
      }
    });

    const p2 = enqueue(async () => {
      inFlight++;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      events.push("start:2");
      try {
        return await d2.promise;
      } finally {
        events.push("end:2");
        inFlight--;
      }
    });

    const p3 = enqueue(async () => {
      inFlight++;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      events.push("start:3");
      try {
        return await d3.promise;
      } finally {
        events.push("end:3");
        inFlight--;
      }
    });

    // Wait a microtask tick so task 1 starts; tasks 2 & 3 must still be waiting
    await Promise.resolve();
    assert.deepEqual(events, ["start:1"]);

    d1.resolve("ok-1");
    assert.equal(await p1, "ok-1");
    await Promise.resolve();
    assert.deepEqual(events, ["start:1", "end:1", "start:2"]);

    // Reject task 2 and verify caller gets the rejection while task 3 still executes
    d2.reject(new Error("disk busy"));
    await assert.rejects(() => p2, /disk busy/);
    await Promise.resolve();
    assert.deepEqual(events, ["start:1", "end:1", "start:2", "end:2", "start:3"]);

    d3.resolve("ok-3");
    assert.equal(await p3, "ok-3");
    assert.equal(maxConcurrency, 1);
    assert.deepEqual(events, ["start:1", "end:1", "start:2", "end:2", "start:3", "end:3"]);
  });
});
