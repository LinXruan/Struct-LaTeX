import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorSelection, EditorState, StateEffect, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { MathRegion } from "../../src/editor/mathRegion";
import { VisualNormalizationScheduler } from "../../src/editor/visual/visualBoundaryEntry";
import {
  handoffVisualFocusOnDestroy,
  VISUAL_PROXY_CLASS,
  VisualKeymapScopeManager,
  VisualTeardownFocusView,
} from "../../src/editor/visual/visualEditorFocusBridge";
import {
  shouldDropStaleDomSelection,
  VisualMathRuntime,
} from "../../src/editor/visual/visualMathField";
import { VisualMathInteractionPlugin } from "../../src/editor/visual/visualMathInteractions";
import {
  consumePendingVisualClick,
  isPendingClickActiveForRegion,
} from "../../src/editor/visual/visualPendingClick";
import { VisualProxyAdapter } from "../../src/editor/visual/visualProxyAdapter";
import { VisualRenderController } from "../../src/editor/visual/visualRenderController";
import { compileRules } from "../../src/input/ruleCompiler";

function makeRuntime(): VisualMathRuntime {
  return new VisualMathRuntime({
    isEnabled: () => true,
    bridgeConfig: {
      getParseAmbiguousBars: () => true,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    },
  });
}

function makeMockProxyElement(doc: { activeElement: unknown }, allowFocus = true) {
  const classes = new Set<string>([VISUAL_PROXY_CLASS]);
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const el = {
    className: VISUAL_PROXY_CLASS,
    classList: {
      contains: (cls: string) => classes.has(cls),
      add: (cls: string) => classes.add(cls),
      remove: (cls: string) => classes.delete(cls),
    },
    rows: 1,
    value: "",
    isConnected: true,
    style: { setProperty: () => undefined },
    ownerDocument: doc,
    setAttribute: () => undefined,
    setSelectionRange: () => undefined,
    focus: () => {
      if (allowFocus) doc.activeElement = el;
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  return { el, classes, listeners };
}

function makeFakeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe("BUG 7 — single-source focus state machine (VE-01, VE-03, VE-04)", () => {
  it("VE-01: strips VISUAL_PROXY_CLASS on destroy, unregisters session, and parks focus silently without bouncing back", () => {
    const body = { tagName: "BODY" };
    const doc = { activeElement: null as unknown, body };
    const { el: proxyEl, classes } = makeMockProxyElement(doc, true);
    doc.activeElement = proxyEl;

    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => proxyEl;

    try {
      const runtime = makeRuntime();
      let bounceAttempts = 0;
      let contentFocusCount = 0;
      let suppressOnContentFocus = false;

      const contentDOM = {
        ownerDocument: doc,
        focus: () => {
          contentFocusCount++;
          doc.activeElement = contentDOM;
          if (!suppressOnContentFocus) {
            // Simulate onContentFocus trying to bounce focus back to activeSession
            if (runtime.focusActiveProxy(view as unknown as EditorView)) {
              bounceAttempts++;
            }
          }
        },
      };

      const view: VisualTeardownFocusView = {
        dom: { isConnected: true, ownerDocument: doc },
        contentDOM,
        state: { readOnly: false },
        get hasFocus() {
          return doc.activeElement === contentDOM;
        },
        focus: () => {
          doc.activeElement = contentDOM;
        },
      };

      runtime.attachView(view as unknown as EditorView, {
        scheduleFocusSync: () => undefined,
        focusContentDom: () => {
          suppressOnContentFocus = true;
          try {
            contentDOM.focus();
          } finally {
            suppressOnContentFocus = false;
          }
        },
      });

      const adapter = new VisualProxyAdapter(doc as unknown as Document, {
        getView: () => view as unknown as EditorView,
        getActiveContext: () => ({}) as never,
        getBridgeConfig: () => ({}) as never,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => undefined,
        setWantsFocus: () => undefined,
        onFocusChanged: () => undefined,
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      const oldSession = {
        focusProxy: () => adapter.focus(),
        isProxyComposing: () => adapter.isComposing(),
      };
      runtime.registerSession(view as unknown as EditorView, oldSession);

      // Teardown sequence matching VisualWidgetSession.destroy() during widget replacement
      runtime.unregisterSession(view as unknown as EditorView, oldSession);
      const proxyWasFocused = adapter.isActiveElement();
      adapter.destroy();
      assert.equal(classes.has(VISUAL_PROXY_CLASS), false);

      handoffVisualFocusOnDestroy({
        view,
        proxyWasFocused,
        wantsFocus: true,
        isViewDestroyed: () => false,
        isVisualActive: () => true,
        clearWantsFocus: () => undefined,
        focusContentDom: () => runtime.focusContentDom(view as unknown as EditorView),
      });

      assert.equal(contentFocusCount, 1);
      assert.equal(bounceAttempts, 0);
      assert.equal(doc.activeElement, contentDOM);
      assert.equal(runtime.focusActiveProxy(view as unknown as EditorView), false);

      // Registering a new replacement session before old session unregisters must not clobber the new one
      let newFocused = false;
      const newSession = {
        focusProxy: () => {
          newFocused = true;
          return true;
        },
        isProxyComposing: () => false,
      };
      runtime.registerSession(view as unknown as EditorView, newSession);
      runtime.unregisterSession(view as unknown as EditorView, oldSession);
      assert.equal(runtime.focusActiveProxy(view as unknown as EditorView), true);
      assert.equal(newFocused, true);
    } finally {
      g.createEl = prevCreateEl;
    }
  });

  it("VE-03: VisualProxyAdapter.focus() only triggers onFocusChanged(true) when element actually receives focus", () => {
    const doc = { activeElement: null as unknown };
    const { el: deniedEl } = makeMockProxyElement(doc, false);
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => deniedEl;

    const focusEvents: boolean[] = [];
    try {
      const adapter = new VisualProxyAdapter(doc as unknown as Document, {
        getView: () => ({ contentDOM: {} }) as never,
        getActiveContext: () => ({}) as never,
        getBridgeConfig: () => ({}) as never,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => undefined,
        setWantsFocus: () => undefined,
        onFocusChanged: (focused) => focusEvents.push(focused),
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      // Focus rejected by WebView / background split
      assert.equal(adapter.focus(), false);
      assert.deepEqual(focusEvents, []);

      // Once activeElement actually matches, focus succeeds and fires onFocusChanged(true)
      doc.activeElement = deniedEl;
      assert.equal(adapter.focus(), true);
      assert.deepEqual(focusEvents, [true]);
    } finally {
      g.createEl = prevCreateEl;
    }
  });

  it("VE-04: interceptMathPointer clears wantsFocus before modifier-key or edit-block-button early returns", () => {
    const runtime = makeRuntime();
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const proxyNode = { classList: { contains: (c: string) => c === VISUAL_PROXY_CLASS } };
    const doc = {
      hasFocus: () => true,
      activeElement: proxyNode as unknown,
    };
    const contentDOM = {
      ownerDocument: doc,
      focus: () => {
        doc.activeElement = contentDOM;
      },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener: () => undefined,
    };
    const state = EditorState.create({ doc: "$x$", selection: { anchor: 2 } });
    const view = {
      state,
      composing: false,
      contentDOM,
      dom: {
        isConnected: true,
        ownerDocument: doc,
        contains: (n: unknown) => n === proxyNode || n === contentDOM,
        classList: { toggle: () => undefined, remove: () => undefined },
      },
    } as unknown as EditorView;

    const fakeVisualField = { id: 0 } as never;
    const plugin = new VisualMathInteractionPlugin(
      view,
      {
        isEnabled: () => true,
        bridgeConfig: runtime.bridgeConfig,
      },
      runtime,
      fakeVisualField
    );

    const fireMouseDown = (ev: Record<string, unknown>) => {
      for (const fn of listeners.get("mousedown") ?? []) fn(ev);
    };

    // 1. Ctrl+click on an external link outside .sl-visual-math -> clears wantsFocus before returning
    runtime.setWantsFocus(view, true);
    doc.activeElement = proxyNode;
    fireMouseDown({
      button: 0,
      ctrlKey: true,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      target: { closest: () => null },
    });
    assert.equal(doc.activeElement, contentDOM);
    assert.equal(runtime.getWantsFocus(view), false);

    // 2. Plain click on .edit-block-button -> clears wantsFocus before returning
    runtime.setWantsFocus(view, true);
    doc.activeElement = proxyNode;
    fireMouseDown({
      button: 0,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      target: { closest: (sel: string) => (sel === ".edit-block-button" ? {} : null) },
    });
    assert.equal(doc.activeElement, contentDOM);
    assert.equal(runtime.getWantsFocus(view), false);

    // 3. Click inside .sl-visual-math preserves wantsFocus
    runtime.setWantsFocus(view, true);
    doc.activeElement = proxyNode;
    fireMouseDown({
      button: 0,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      target: { closest: (sel: string) => (sel === ".sl-visual-math" ? {} : null) },
    });
    assert.equal(runtime.getWantsFocus(view), true);
    assert.equal(doc.activeElement, proxyNode);

    plugin.destroy();
  });
});

describe("BUG 7 — per-Window Keymap.Scope ownership (E-03 / VE-17)", () => {
  it("E-03: blur or destroy in win1 never pops a Keymap.Scope owned by win2", () => {
    const pushedScopes: string[] = [];
    const poppedScopes: string[] = [];
    const manager = new VisualKeymapScopeManager(
      {
        pushScope: (s: string) => pushedScopes.push(s),
        popScope: (s: string) => poppedScopes.push(s),
      },
      () => "visual-scope"
    );

    const win1 = { id: "win1" };
    const win2 = { id: "win2" };
    const liveProxy = { classList: { contains: (c: string) => c === VISUAL_PROXY_CLASS } };
    const doc1 = { defaultView: win1, activeElement: liveProxy as unknown };
    const doc2 = { defaultView: win2, activeElement: liveProxy as unknown };

    // 1. win1 focuses proxy1 -> pushes scope
    manager.sync(true, doc1 as never);
    assert.equal(manager.isPushed(), true);
    assert.equal(manager.getOwnerWindow(), win1);
    assert.deepEqual(pushedScopes, ["visual-scope"]);

    // 2. win2 focuses proxy2 -> transfers ownership to win2 without pop/push churn
    manager.sync(true, doc2 as never);
    assert.equal(manager.isPushed(), true);
    assert.equal(manager.getOwnerWindow(), win2);
    assert.deepEqual(poppedScopes, []);

    // 3. win1 blurs / destroys its widget -> ignored because win2 owns the scope
    doc1.activeElement = null;
    manager.sync(false, doc1 as never);
    assert.equal(manager.isPushed(), true);
    assert.equal(manager.getOwnerWindow(), win2);
    assert.deepEqual(poppedScopes, []);

    // 4. win2 switches directly to another live proxy in win2 -> keeps scope
    manager.sync(false, doc2 as never);
    assert.equal(manager.isPushed(), true);
    assert.deepEqual(poppedScopes, []);

    // 5. win2 blurs outside any proxy -> pops scope
    doc2.activeElement = null;
    manager.sync(false, doc2 as never);
    assert.equal(manager.isPushed(), false);
    assert.equal(manager.getOwnerWindow(), null);
    assert.deepEqual(poppedScopes, ["visual-scope"]);
  });
});

describe("BUG 7 — async render generation, flush finally, and offscreen geometry (VE-05, VE-06, VE-16)", () => {
  function makeMockRenderHost(initialRect: DOMRect, visible = true) {
    let isVisible = visible;
    let currentRect = initialRect;
    let hasErrorEl = false;
    const rafQueue: Array<() => void> = [];
    const originRect = makeFakeDomRect(0, 0, 100, 24);
    const win = {
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => undefined,
      getComputedStyle: () => ({ fontSize: "16px" }),
    };
    const doc = { defaultView: win };

    const mjxEl = {
      tagName: "MJX-CONTAINER",
      children: [],
      hasAttribute: () => false,
      getBoundingClientRect: () => (isVisible ? currentRect : makeFakeDomRect(0, 0, 0, 0)),
      getClientRects: () => (isVisible ? [currentRect] : []),
    };

    const contentEl = {
      scrollLeft: 0,
      scrollTop: 0,
      replaceChildren: () => undefined,
      querySelector: (sel: string) => {
        if (sel === "mjx-merror") return hasErrorEl ? {} : null;
        if (sel === "mjx-container") return mjxEl;
        return null;
      },
      querySelectorAll: () => [],
      getBoundingClientRect: () => (isVisible ? currentRect : makeFakeDomRect(0, 0, 0, 0)),
      getClientRects: () => (isVisible ? [currentRect] : []),
    } as unknown as HTMLElement;

    const originEl = {
      getBoundingClientRect: () => originRect,
    } as unknown as HTMLElement;

    const root = {
      isConnected: true,
      ownerDocument: doc,
    } as unknown as HTMLElement;

    const geometryUpdates: boolean[] = [];
    let renderFailures = 0;

    return {
      host: {
        root,
        contentEl,
        isBlockWidget: true,
        getOriginEl: () => originEl,
        getObserveTargets: () => [],
        onGeometryUpdated: (allowConsumeClick: boolean) => geometryUpdates.push(allowConsumeClick),
        onRenderFailed: () => {
          renderFailures++;
        },
      },
      setVisible: (v: boolean) => {
        isVisible = v;
      },
      setRect: (r: DOMRect) => {
        currentRect = r;
      },
      setHasErrorEl: (v: boolean) => {
        hasErrorEl = v;
      },
      flushRaf: () => {
        const list = rafQueue.splice(0, rafQueue.length);
        for (const fn of list) fn();
      },
      geometryUpdates,
      getRenderFailures: () => renderFailures,
    };
  }

  it("VE-05: stale render failure microtask is cancelled when a newer valid render supersedes it", async () => {
    const env = makeMockRenderHost(makeFakeDomRect(0, 0, 80, 20), true);
    let failNext = true;
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: () =>
        failNext ? { ok: false, hasError: true, cached: false } : { ok: true, hasError: false, cached: true },
      flushFinishRenderMath: () => Promise.resolve(),
    });

    // First render fails -> queues failure microtask
    ctrl.render("\\invalid", false);
    // Before microtask runs, a valid render supersedes it
    failNext = false;
    ctrl.render("x+1", false);

    await Promise.resolve();
    await Promise.resolve();
    assert.equal(env.getRenderFailures(), 0);
    assert.equal(ctrl.hasSameRender("x+1", false), true);
    ctrl.destroy();
  });

  it("VE-06: flushFinishRenderMath rejection still runs finalizeMeasure and unblocks pending clicks", async () => {
    const env = makeMockRenderHost(makeFakeDomRect(0, 0, 80, 20), true);
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: () => ({ ok: true, hasError: false, cached: false }),
      flushFinishRenderMath: () => Promise.reject(new Error("MathJax flush failed")),
    });

    ctrl.render("x^2", false);
    // Wait for rejected promise .catch().finally(scheduleFrame) microtask chain
    await new Promise((r) => setTimeout(r, 0));
    env.flushRaf();

    assert.notEqual(ctrl.getGeometry(), null);
    assert.equal(env.geometryUpdates.includes(true), true);
    ctrl.destroy();
  });

  it("VE-16: offscreen display:none zero-rect measurement preserves previously valid geometry", () => {
    const env = makeMockRenderHost(makeFakeDomRect(0, 0, 120, 28), true);
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: () => ({ ok: true, hasError: false, cached: true }),
      flushFinishRenderMath: () => Promise.resolve(),
    });

    const validGeom = ctrl.measureGeometryNow();
    assert.notEqual(validGeom, null);
    assert.equal(validGeom!.contentRect.width, 120);

    // Tab switches to display: none -> zero DOMRect and empty getClientRects()
    env.setVisible(false);
    const afterHidden = ctrl.measureGeometryNow();
    assert.equal(afterHidden, validGeom);
    assert.equal(ctrl.getGeometry()?.contentRect.width, 120);
    ctrl.destroy();
  });
});

describe("BUG 7 — normalization generation token & domSelectionGuard (VE-13, VE-19)", () => {
  it("VE-13: undo invalidates queued normalization microtask, and coalesced calls merge fromDocChange", async () => {
    const dispatches: TransactionSpec[] = [];
    let state = EditorState.create({ doc: "$x_\\al$", selection: { anchor: 6 } });
    let viewDestroyed = false;

    const getRegion = (): MathRegion => ({
      blockFrom: 0,
      blockTo: state.doc.length,
      contentFrom: 1,
      contentTo: state.doc.length - 1,
      isBlock: false,
      isClosed: true,
    });

    const view = {
      get state() {
        return state;
      },
      dom: { isConnected: true },
      composing: false,
      dispatch(spec: TransactionSpec) {
        dispatches.push(spec);
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const scheduler = new VisualNormalizationScheduler({
      getParseAmbiguousBars: () => true,
      isViewDestroyed: () => viewDestroyed,
      getActiveRegion: () => getRegion(),
    });

    // 1. Coalesced schedule(false) then schedule(true) merges fromDocChange=true,
    //    deferring unknown command `\al` at cursor instead of prematurely wrapping it.
    scheduler.schedule(view, false);
    scheduler.schedule(view, true);
    await Promise.resolve();
    assert.equal(dispatches.length, 0);
    assert.equal(state.doc.toString(), "$x_\\al$");

    // 2. Undo invalidates a queued normalization for `$x_1$` before microtask runs
    state = EditorState.create({ doc: "$x_1$", selection: { anchor: 4 } });
    scheduler.schedule(view, false);
    scheduler.invalidate();
    await Promise.resolve();
    assert.equal(dispatches.length, 0);
    assert.equal(state.doc.toString(), "$x_1$");

    // 3. View destruction cancels queued normalization
    scheduler.schedule(view, false);
    viewDestroyed = true;
    await Promise.resolve();
    assert.equal(dispatches.length, 0);

    // 4. Normal execution when not invalidated normalizes `$x_1$` -> `$x_{1}$`
    viewDestroyed = false;
    scheduler.schedule(view, false);
    await Promise.resolve();
    assert.equal(dispatches.length, 1);
    assert.equal(state.doc.toString(), "$x_{1}$");
    scheduler.destroy();
  });

  it("VE-19: domSelectionGuard drops stale DOMObserver boundary read-backs but allows explicit external navigation", () => {
    const state = EditorState.create({
      doc: "hello $x+1$ world",
      selection: { anchor: 8 },
    });
    const activeRegion: MathRegion = {
      blockFrom: 6,
      blockTo: 11,
      contentFrom: 7,
      contentTo: 10,
      isBlock: false,
      isClosed: true,
    };

    // Stale DOMObserver boundary read-backs -> DROPPED
    const staleStart = state.update({ selection: { anchor: 6 }, userEvent: "select" });
    const staleEnd = state.update({ selection: { anchor: 11 }, userEvent: "select.pointer" });
    assert.equal(shouldDropStaleDomSelection(staleStart, activeRegion, true), true);
    assert.equal(shouldDropStaleDomSelection(staleEnd, activeRegion, true), true);

    // Explicit external jump outside widget -> ALLOWED
    const jumpOutside = state.update({ selection: { anchor: 15 }, userEvent: "select" });
    assert.equal(shouldDropStaleDomSelection(jumpOutside, activeRegion, true), false);

    // Explicit scrollIntoView command even to boundary -> ALLOWED
    const scrollCmd = state.update({
      selection: { anchor: 6 },
      scrollIntoView: true,
      userEvent: "select",
    });
    assert.equal(shouldDropStaleDomSelection(scrollCmd, activeRegion, true), false);

    // Specific external select subtype (e.g. search) -> ALLOWED
    const searchSel = state.update({ selection: { anchor: 6 }, userEvent: "select.search" });
    assert.equal(shouldDropStaleDomSelection(searchSel, activeRegion, true), false);

    // Non-empty selection -> ALLOWED
    const rangeSel = state.update({
      selection: EditorSelection.range(6, 11),
      userEvent: "select",
    });
    assert.equal(shouldDropStaleDomSelection(rangeSel, activeRegion, true), false);

    // With state effect -> ALLOWED
    const dummyEffect = StateEffect.define<null>();
    const withEffect = state.update({
      selection: { anchor: 6 },
      effects: dummyEffect.of(null),
      userEvent: "select",
    });
    assert.equal(shouldDropStaleDomSelection(withEffect, activeRegion, true), false);

    // When proxy is not focused -> ALLOWED
    assert.equal(shouldDropStaleDomSelection(staleStart, activeRegion, false), false);
  });
});

describe("PLAN 105 — caret readiness gate, initial flush settling, and pending-click ordering", () => {
  function makeControlledRenderEnv(opts?: { hasMjx?: boolean; isConnected?: boolean; visible?: boolean }) {
    let hasMjx = opts?.hasMjx ?? true;
    let isConnected = opts?.isConnected ?? true;
    let visible = opts?.visible ?? true;
    let currentRect = makeFakeDomRect(0, 0, 120, 28);
    const rafQueue: Array<() => void> = [];
    const originRect = makeFakeDomRect(0, 0, 700, 48);
    const win = {
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => undefined,
      getComputedStyle: () => ({ fontSize: "16px" }),
    };
    const mjxEl = {
      tagName: "MJX-CONTAINER",
      children: [],
      hasAttribute: () => false,
      getBoundingClientRect: () => (visible ? currentRect : makeFakeDomRect(0, 0, 0, 0)),
      getClientRects: () => (visible ? [currentRect] : []),
    };
    const contentEl = {
      scrollLeft: 0,
      scrollTop: 0,
      replaceChildren: () => undefined,
      querySelector: (sel: string) => {
        if (sel === "mjx-container") return hasMjx ? mjxEl : null;
        return null;
      },
      querySelectorAll: () => [],
      // Non-zero width empty block container simulates unrendered `.sl-visual-block > .sl-visual-content`
      getBoundingClientRect: () =>
        visible ? (hasMjx ? currentRect : makeFakeDomRect(0, 0, 700, 0)) : makeFakeDomRect(0, 0, 0, 0),
      getClientRects: () =>
        visible ? [hasMjx ? currentRect : makeFakeDomRect(0, 0, 700, 0)] : [],
    } as unknown as HTMLElement;

    const originEl = { getBoundingClientRect: () => originRect } as unknown as HTMLElement;
    const root = {
      get isConnected() {
        return isConnected;
      },
      ownerDocument: { defaultView: win },
    } as unknown as HTMLElement;

    const updates: boolean[] = [];
    return {
      host: {
        root,
        contentEl,
        isBlockWidget: true,
        getOriginEl: () => originEl,
        getObserveTargets: () => [],
        onGeometryUpdated: (allowConsumeClick: boolean) => updates.push(allowConsumeClick),
        onRenderFailed: () => undefined,
      },
      setHasMjx: (v: boolean) => {
        hasMjx = v;
      },
      setConnected: (v: boolean) => {
        isConnected = v;
      },
      setVisible: (v: boolean) => {
        visible = v;
      },
      setRect: (r: DOMRect) => {
        currentRect = r;
      },
      flushRaf: () => {
        const list = rafQueue.splice(0, rafQueue.length);
        for (const fn of list) fn();
      },
      updates,
    };
  }

  it("skips measurement when mjx-container is absent even on a non-zero-width empty block container", () => {
    const env = makeControlledRenderEnv({ hasMjx: false, isConnected: true, visible: true });
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => false,
      ensureMathJax: () => new Promise<void>(() => undefined),
      renderTexToElement: () => ({ ok: true, hasError: false, cached: false }),
      flushFinishRenderMath: () => Promise.resolve(),
    });

    assert.equal(ctrl.measureGeometryNow(), null);
    assert.equal(ctrl.getGeometry(), null);

    env.setHasMjx(true);
    assert.notEqual(ctrl.measureGeometryNow(), null);
    ctrl.destroy();
  });

  it("suppresses ResizeObserver relayout until initial uncached flush settles, then allows click consumption on relayout", async () => {
    const env = makeControlledRenderEnv({ hasMjx: true, isConnected: false, visible: true });
    let resolveFlush: (() => void) | null = null;
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: () => ({ ok: true, hasError: false, cached: false }),
      flushFinishRenderMath: () =>
        new Promise<void>((res) => {
          resolveFlush = res;
        }),
    });

    // Render called inside toDOM while disconnected; immediately attached to DOM afterward
    ctrl.render("x+y", true);
    env.setConnected(true);

    // Premature ResizeObserver relayout while flush is still pending must be ignored
    ctrl.scheduleRelayout("full");
    env.flushRaf();
    assert.deepEqual(env.updates, []);

    // Once flush completes and scheduleFrame rAF runs, initial settle fires with allowConsumeClick=true
    resolveFlush!();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    env.flushRaf();
    assert.deepEqual(env.updates, [true]);

    // Subsequent relayout (e.g. tab returning from display:none) is unlocked and passes allowConsumeClick=true
    ctrl.scheduleRelayout("full");
    env.flushRaf();
    assert.deepEqual(env.updates, [true, true]);
    ctrl.destroy();
  });

  it("recovers from background display:none initial settle when tab becomes visible and triggers relayout", async () => {
    const env = makeControlledRenderEnv({ hasMjx: true, isConnected: false, visible: false });
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: () => ({ ok: true, hasError: false, cached: true }),
      flushFinishRenderMath: () => Promise.resolve(),
    });

    ctrl.render("x+y", true);
    env.setConnected(true);
    env.flushRaf();
    assert.equal(ctrl.getGeometry(), null);
    assert.deepEqual(env.updates, [true]);

    // Tab switches to foreground -> ResizeObserver triggers scheduleRelayout -> measures valid geom and allows click consumption
    env.setVisible(true);
    ctrl.scheduleRelayout("full");
    env.flushRaf();
    assert.notEqual(ctrl.getGeometry(), null);
    assert.deepEqual(env.updates, [true, true]);
    ctrl.destroy();
  });

  it("consumes pending click before positioning caret: dispatches directly on different stop, positions before handle on same stop", () => {
    const region: MathRegion = {
      blockFrom: 10,
      blockTo: 20,
      contentFrom: 12,
      contentTo: 18,
      isBlock: true,
      isClosed: true,
    };
    const stops = [
      { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
      { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
    ];
    const geom = {
      baseFontPx: 16,
      contentRect: { left: 300, right: 360, top: 16, bottom: 32, width: 60, height: 16, fontPx: 16 },
      rects: new Map([
        ["mjx-sl-id-1", { left: 300, right: 320, top: 16, bottom: 32, width: 20, height: 16, fontPx: 16 }],
        ["mjx-sl-id-2", { left: 340, right: 360, top: 16, bottom: 32, width: 20, height: 16, fontPx: 16 }],
      ]),
    };
    const originRect = makeFakeDomRect(0, 0, 700, 48);

    // Case 1: clicked stop differs from initial caretStopIdx (0 -> 1)
    {
      const runtime = makeRuntime();
      const events: string[] = [];
      let pendingAtDispatch: boolean | null = null;
      const fakeView = {
        dispatch: (spec: TransactionSpec) => {
          pendingAtDispatch = isPendingClickActiveForRegion(
            runtime.getPendingClick(fakeView),
            Date.now(),
            region.blockFrom
          );
          const sel = spec.selection as { anchor: number };
          events.push(`dispatch:${sel.anchor}`);
        },
      } as unknown as EditorView;

      runtime.setPendingClick(fakeView, {
        clientX: 335,
        clientY: 24,
        at: Date.now(),
        regionBlockFrom: region.blockFrom,
        pointerDown: true,
      });

      const outcome = consumePendingVisualClick({
        view: fakeView,
        runtime,
        region,
        stops,
        caretStopIdx: 0,
        geom,
        getOriginRect: () => originRect,
        positionCaret: () => events.push("positionCaret"),
        revealTouchCaretHandle: () => events.push("revealHandle"),
        startMouseDrag: (anchorRel) => events.push(`startDrag:${anchorRel}`),
      });

      assert.equal(outcome, "resolved");
      assert.equal(pendingAtDispatch, false);
      assert.deepEqual(events, ["dispatch:14", "startDrag:2"]);
    }

    // Case 2: clicked stop matches initial caretStopIdx (0 === 0) on mobile -> positions caret BEFORE revealing handle
    {
      const runtime = new VisualMathRuntime({
        isEnabled: () => true,
        bridgeConfig: {
          ...makeRuntime().bridgeConfig,
          isMobile: true,
        },
      });
      const events: string[] = [];
      const fakeView = {
        dispatch: () => events.push("dispatch"),
      } as unknown as EditorView;

      runtime.setPendingClick(fakeView, {
        clientX: 300,
        clientY: 24,
        at: Date.now(),
        regionBlockFrom: region.blockFrom,
        pointerDown: false,
      });

      const outcome = consumePendingVisualClick({
        view: fakeView,
        runtime,
        region,
        stops,
        caretStopIdx: 0,
        geom,
        getOriginRect: () => originRect,
        positionCaret: () => events.push("positionCaret"),
        revealTouchCaretHandle: () => events.push("revealHandle"),
        startMouseDrag: () => events.push("startDrag"),
      });

      assert.equal(outcome, "resolved");
      assert.deepEqual(events, ["positionCaret", "revealHandle"]);
    }

    // Case 3: missing geom defers without clearing; stale/mismatched click discards and falls back
    {
      const runtime = makeRuntime();
      const fakeView = { dispatch: () => undefined } as unknown as EditorView;
      runtime.setPendingClick(fakeView, {
        clientX: 335,
        clientY: 24,
        at: Date.now(),
        regionBlockFrom: region.blockFrom,
        pointerDown: false,
      });

      const deferred = consumePendingVisualClick({
        view: fakeView,
        runtime,
        region,
        stops,
        caretStopIdx: 0,
        geom: null,
        getOriginRect: () => originRect,
        positionCaret: () => undefined,
        revealTouchCaretHandle: () => undefined,
        startMouseDrag: () => undefined,
      });
      assert.equal(deferred, "deferred");
      assert.notEqual(runtime.getPendingClick(fakeView), null);

      runtime.setPendingClick(fakeView, {
        clientX: 335,
        clientY: 24,
        at: Date.now() - 10_000,
        regionBlockFrom: region.blockFrom,
        pointerDown: false,
      });
      const fallback = consumePendingVisualClick({
        view: fakeView,
        runtime,
        region,
        stops,
        caretStopIdx: 0,
        geom,
        getOriginRect: () => originRect,
        positionCaret: () => undefined,
        revealTouchCaretHandle: () => undefined,
        startMouseDrag: () => undefined,
      });
      assert.equal(fallback, "fallback");
      assert.equal(runtime.getPendingClick(fakeView), null);
    }
  });
});

describe("PLAN 115 — VisualRenderController state reset, error-isolated staging & single cached measure (BUG-09, 32, 80)", () => {
  function makeStagingEnv() {
    let connected = true;
    let visible = true;
    let currentContent: unknown = null;
    let replaceCalls = 0;
    let rafCalls = 0;
    const rafQueue: Array<() => void> = [];
    const rect = makeFakeDomRect(0, 0, 96, 24);
    const originRect = makeFakeDomRect(0, 0, 400, 40);

    const win = {
      requestAnimationFrame: (cb: () => void) => {
        rafCalls++;
        rafQueue.push(cb);
        return rafCalls;
      },
      cancelAnimationFrame: () => undefined,
      getComputedStyle: () => ({ fontSize: "16px", display: "block" }),
    };

    const mkDomNode = (label: string, merror = false) =>
      ({
        label,
        tagName: "MJX-CONTAINER",
        children: [],
        hasAttribute: () => false,
        querySelector: (sel: string) => (sel === "mjx-merror" && merror ? {} : null),
        getBoundingClientRect: () => (visible ? rect : makeFakeDomRect(0, 0, 0, 0)),
        getClientRects: () => (visible ? [rect] : []),
      }) as unknown as HTMLElement;

    const contentEl = {
      scrollLeft: 0,
      scrollTop: 0,
      replaceChildren: (...nodes: unknown[]) => {
        replaceCalls++;
        currentContent = nodes[0] ?? null;
      },
      querySelector: (sel: string) => {
        if (sel === "mjx-container") return currentContent;
        return null;
      },
      querySelectorAll: () => [],
      getBoundingClientRect: () => (visible ? rect : makeFakeDomRect(0, 0, 0, 0)),
      getClientRects: () => (visible ? [rect] : []),
    } as unknown as HTMLElement;

    const root = {
      get isConnected() {
        return connected;
      },
      ownerDocument: { defaultView: win },
      offsetWidth: 96,
      offsetHeight: 24,
      getBoundingClientRect: () => (visible ? rect : makeFakeDomRect(0, 0, 0, 0)),
    } as unknown as HTMLElement;

    const updates: boolean[] = [];
    let failures = 0;

    return {
      host: {
        root,
        contentEl,
        isBlockWidget: true,
        getOriginEl: () => ({ getBoundingClientRect: () => originRect }) as unknown as HTMLElement,
        getObserveTargets: () => [],
        onGeometryUpdated: (allowConsumeClick: boolean) => updates.push(allowConsumeClick),
        onRenderFailed: () => {
          failures++;
        },
      },
      mkDomNode,
      setConnected: (v: boolean) => {
        connected = v;
      },
      setVisible: (v: boolean) => {
        visible = v;
      },
      getCurrentContent: () => currentContent as { label?: string } | null,
      getReplaceCalls: () => replaceCalls,
      getRafCalls: () => rafCalls,
      flushRaf: () => {
        for (const fn of rafQueue.splice(0, rafQueue.length)) fn();
      },
      updates,
      getFailures: () => failures,
    };
  }

  it("[BUG-09 & BUG-32] never mounts <mjx-merror> into contentEl and resets render state on failure or pending switch", async () => {
    const env = makeStagingEnv();
    let loaded = true;
    let resolveLoad: (() => void) | null = null;
    const seenSkipOpts: Array<boolean | undefined> = [];

    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => loaded,
      ensureMathJax: () =>
        new Promise<void>((res) => {
          resolveLoad = res;
        }),
      renderTexToElement: (target, tex, _display, opts) => {
        seenSkipOpts.push(opts?.skipMountOnError);
        if (tex === "\\errFlag") {
          return { ok: true, cached: false, hasError: true };
        }
        if (tex === "\\errDom") {
          target.appendChild(env.mkDomNode("errDom", true));
          return { ok: true, cached: false, hasError: false };
        }
        target.appendChild(env.mkDomNode(tex, false));
        return { ok: true, cached: true, hasError: false };
      },
      flushFinishRenderMath: () => Promise.resolve(),
    });

    // 1. Render valid formula A -> mounts A cleanly and measures synchronously
    ctrl.render("A", true);
    assert.equal(env.getCurrentContent()?.label, "A");
    assert.equal(ctrl.hasSameRender("A", true), true);
    assert.notEqual(ctrl.getGeometry(), null);
    assert.equal(env.getReplaceCalls(), 1);
    assert.deepEqual(seenSkipOpts, [true]);

    // 2. Switch to failing formula (\errFlag) -> contentEl untouched (no red flash), state cleared
    ctrl.render("\\errFlag", true);
    assert.equal(env.getCurrentContent()?.label, "A");
    assert.equal(env.getReplaceCalls(), 1);
    assert.equal(ctrl.hasSameRender("A", true), false);
    assert.equal(ctrl.getGeometry(), null);
    await Promise.resolve();
    assert.equal(env.getFailures(), 1);

    // 3. Staged node containing <mjx-merror> even when hasError=false is rejected without touching contentEl
    ctrl.render("\\errDom", true);
    assert.equal(env.getCurrentContent()?.label, "A");
    assert.equal(env.getReplaceCalls(), 1);
    assert.equal(ctrl.getGeometry(), null);
    await Promise.resolve();
    assert.equal(env.getFailures(), 2);

    // 4. Switching when MathJax is not yet loaded immediately resets previous render state
    ctrl.render("B", true);
    assert.equal(ctrl.hasSameRender("B", true), true);
    assert.notEqual(ctrl.getGeometry(), null);
    loaded = false;
    ctrl.render("C", true);
    assert.equal(ctrl.hasSameRender("B", true), false);
    assert.equal(ctrl.getGeometry(), null);
    assert.ok(resolveLoad);
    ctrl.destroy();
  });

  it("[BUG-80] connected cached render measures once synchronously without scheduling a duplicate rAF", () => {
    const env = makeStagingEnv();
    const ctrl = new VisualRenderController(env.host, {
      isMathJaxLoaded: () => true,
      ensureMathJax: () => Promise.resolve(),
      renderTexToElement: (target, tex) => {
        target.appendChild(env.mkDomNode(tex, false));
        return { ok: true, cached: true, hasError: false };
      },
      flushFinishRenderMath: () => Promise.resolve(),
    });

    ctrl.render("x+1", true);
    assert.notEqual(ctrl.getGeometry(), null);
    assert.deepEqual(env.updates, [true]);
    assert.equal(env.getRafCalls(), 0);

    // Settled flag is already active so subsequent relayouts work immediately
    ctrl.scheduleRelayout("full");
    assert.equal(env.getRafCalls(), 1);
    env.flushRaf();
    assert.deepEqual(env.updates, [true, true]);
    ctrl.destroy();
  });

  it("[PLAN 117 / BUG-48] rebinds ResizeObserver and cancels rAF on the owning popout window after adoption", () => {
    const events: string[] = [];
    const makeWindow = (name: string) => {
      let nextId = 1;
      const callbacks = new Map<number, () => void>();
      class MockRO {
        observe() { events.push(`${name}:ro:observe`); }
        disconnect() { events.push(`${name}:ro:disconnect`); }
      }
      return {
        ResizeObserver: MockRO,
        getComputedStyle: () => ({ fontSize: "16px", paddingLeft: "0px", paddingRight: "0px" }),
        requestAnimationFrame: (cb: () => void) => {
          const id = nextId++;
          events.push(`${name}:raf:${id}`);
          callbacks.set(id, cb);
          return id;
        },
        cancelAnimationFrame: (id: number) => {
          events.push(`${name}:caf:${id}`);
          callbacks.delete(id);
        },
      } as unknown as Window;
    };

    const win1 = makeWindow("win1");
    const win2 = makeWindow("win2");
    let currentWin: Window = win1;
    const env = makeStagingEnv();
    const ctrl = new VisualRenderController(
      {
        ...env.host,
        getWindow: () => currentWin,
        getObserveTargets: () => [env.host.root],
      },
      {
        isMathJaxLoaded: () => true,
        ensureMathJax: () => Promise.resolve(),
        renderTexToElement: (target, tex) => {
          target.appendChild(env.mkDomNode(tex, false));
          return { ok: true, cached: true, hasError: false };
        },
        flushFinishRenderMath: () => Promise.resolve(),
      }
    );

    assert.ok(events.includes("win1:ro:observe"));
    ctrl.render("x", true);
    ctrl.scheduleRelayout("full");
    assert.ok(events.includes("win1:raf:1"));

    // Node is adopted into popout win2 -> next render disconnects win1 RO, cancels win1 rAF on win1, and binds win2 RO
    currentWin = win2;
    ctrl.render("y", true);
    assert.ok(events.includes("win1:ro:disconnect"));
    assert.ok(events.includes("win1:caf:1"));
    assert.ok(events.includes("win2:ro:observe"));

    ctrl.destroy();
    assert.ok(events.includes("win2:ro:disconnect"));
  });
});
