import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState, Transaction, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { MathRegion } from "../../src/editor/mathRegion";
import { tryExecuteSmartInputKeydown } from "../../src/editor/smartInput";
import { PROXY_SENTINEL } from "../../src/editor/visual/proxyInputProtocol";
import {
  attachVisualViewFocusBridge,
  FocusContainerLike,
  handoffVisualFocusOnDestroy,
  isVisualProxyFocusedInEditor,
  VISUAL_PROXY_CLASS,
  VisualTeardownFocusView,
  VisualViewFocusTarget,
} from "../../src/editor/visual/visualEditorFocusBridge";
import { VisualBridgeConfig } from "../../src/editor/visual/visualEditSession";
import { VisualProxyAdapter } from "../../src/editor/visual/visualProxyAdapter";
import { compileRules } from "../../src/input/ruleCompiler";

interface MockNode {
  classList: { contains: (cls: string) => boolean };
}

function makeMockProxy(isProxy = true): MockNode {
  return {
    classList: {
      contains: (cls: string) => isProxy && cls === VISUAL_PROXY_CLASS,
    },
  };
}

function makeMockContainer(
  activeElement: unknown,
  docFocused: boolean,
  ownedNodes: readonly unknown[]
): FocusContainerLike {
  return {
    ownerDocument: {
      hasFocus: () => docFocused,
      activeElement,
    },
    contains: (node: unknown) => ownedNodes.includes(node),
  };
}

describe("attachVisualViewFocusBridge — single-source EditorView focus model", () => {
  it("recognizes .sl-visual-proxy only when inside the container and document is focused", () => {
    const proxy = makeMockProxy(true);
    const otherProxy = makeMockProxy(true);
    const plainInput = makeMockProxy(false);

    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(proxy, true, [proxy])),
      true
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(proxy, false, [proxy])),
      false
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(otherProxy, true, [proxy])),
      false
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(plainInput, true, [plainInput])),
      false
    );
    assert.equal(isVisualProxyFocusedInEditor(null), false);
  });

  it("bridges view.hasFocus per instance without mutating prototypes, propagating to Obsidian Editor.hasFocus()", () => {
    class MockEditorView implements VisualViewFocusTarget {
      nativeFocused = false;
      updateCalls: Array<readonly Transaction[]> = [];

      constructor(readonly dom: FocusContainerLike) {}

      get hasFocus(): boolean {
        return this.nativeFocused;
      }

      update(transactions: readonly Transaction[]): void {
        this.updateCalls.push(transactions);
      }
    }

    const proxyA = makeMockProxy(true);
    const proxyB = makeMockProxy(true);
    const docState = { focused: true, active: proxyA as unknown };

    const domA: FocusContainerLike = {
      isConnected: true,
      ownerDocument: {
        hasFocus: () => docState.focused,
        get activeElement() {
          return docState.active;
        },
      },
      contains: (n) => n === proxyA,
    };
    const domB: FocusContainerLike = {
      isConnected: true,
      ownerDocument: domA.ownerDocument,
      contains: (n) => n === proxyB,
    };

    const viewA = new MockEditorView(domA);
    const viewB = new MockEditorView(domB);
    // Mirrors Obsidian's actual Editor.prototype.hasFocus(): `return this.editorComponent.activeCM.hasFocus`
    const obsidianEditorA = { hasFocus: () => viewA.hasFocus };
    const origProtoDesc = Object.getOwnPropertyDescriptor(
      MockEditorView.prototype,
      "hasFocus"
    );

    const bridgeA = attachVisualViewFocusBridge(viewA);

    // Prototype untouched; unbridged sibling viewB unaffected
    assert.deepEqual(
      Object.getOwnPropertyDescriptor(MockEditorView.prototype, "hasFocus"),
      origProtoDesc
    );
    assert.equal(Object.prototype.hasOwnProperty.call(viewB, "hasFocus"), false);

    // Proxy A focused -> viewA & Obsidian editorA both report focused; viewB reports false
    assert.equal(viewA.hasFocus, true);
    assert.equal(obsidianEditorA.hasFocus(), true);
    assert.equal(viewB.hasFocus, false);

    // Window blur -> document.hasFocus() false -> viewA reports false
    docState.focused = false;
    assert.equal(viewA.hasFocus, false);
    assert.equal(obsidianEditorA.hasFocus(), false);

    // Native contentDOM focus stays delegated through base prototype getter
    docState.focused = true;
    docState.active = null;
    viewA.nativeFocused = true;
    assert.equal(viewA.hasFocus, true);
    viewA.nativeFocused = false;
    assert.equal(viewA.hasFocus, false);

    // Detach removes own descriptor and restores pure prototype inheritance
    docState.active = proxyA;
    assert.equal(viewA.hasFocus, true);
    bridgeA.detach();
    assert.equal(Object.prototype.hasOwnProperty.call(viewA, "hasFocus"), false);
    assert.equal(viewA.hasFocus, false);
    assert.equal(obsidianEditorA.hasFocus(), false);
  });

  it("degrades safely when another plugin stacks a wrapper on top of view.hasFocus before detach", () => {
    class MockEditorView implements VisualViewFocusTarget {
      nativeFocused = false;
      constructor(readonly dom: FocusContainerLike) {}
      get hasFocus(): boolean {
        return this.nativeFocused;
      }
      update(): void {}
    }

    const proxy = makeMockProxy(true);
    const view = new MockEditorView(makeMockContainer(proxy, true, [proxy]));
    const bridge = attachVisualViewFocusBridge(view);
    assert.equal(view.hasFocus, true);

    // Another plugin wraps view.hasFocus on top of ours
    const prevDesc = Object.getOwnPropertyDescriptor(view, "hasFocus");
    let outerCalls = 0;
    Object.defineProperty(view, "hasFocus", {
      configurable: true,
      get() {
        outerCalls++;
        return Boolean(prevDesc?.get?.call(this));
      },
    });

    assert.equal(view.hasFocus, true);
    assert.equal(outerCalls, 1);

    // Detaching our bridge preserves the outer wrapper while deactivating our proxy fallback
    bridge.detach();
    assert.equal(view.hasFocus, false);
    assert.equal(outerCalls, 2);
    view.nativeFocused = true;
    assert.equal(view.hasFocus, true);
    assert.equal(outerCalls, 3);
  });

  it("debounces scheduleFocusSync to call view.update([]), skips disconnected views, and cancels on detach", () => {
    const scheduled = new Map<number, () => void>();
    let nextId = 1;
    let connected = true;
    let updates = 0;

    const view: VisualViewFocusTarget = {
      dom: {
        get isConnected() {
          return connected;
        },
        ownerDocument: {
          hasFocus: () => true,
          activeElement: null,
          defaultView: {
            setTimeout: (fn) => {
              const id = nextId++;
              scheduled.set(id, fn);
              return id;
            },
            clearTimeout: (id) => {
              scheduled.delete(id as number);
            },
          },
        },
        contains: () => false,
      },
      get hasFocus() {
        return false;
      },
      update(trs) {
        assert.deepEqual(trs, []);
        updates++;
      },
    };

    const bridge = attachVisualViewFocusBridge(view);

    // Rapid calls collapse to a single timer
    bridge.scheduleFocusSync();
    bridge.scheduleFocusSync();
    assert.equal(scheduled.size, 1);
    const [firstFn] = [...scheduled.values()];
    scheduled.clear();
    firstFn();
    assert.equal(updates, 1);

    // Disconnected DOM skips update
    connected = false;
    bridge.scheduleFocusSync();
    const [secondFn] = [...scheduled.values()];
    scheduled.clear();
    secondFn();
    assert.equal(updates, 1);

    // detach() cancels pending timer
    connected = true;
    bridge.scheduleFocusSync();
    assert.equal(scheduled.size, 1);
    bridge.detach();
    assert.equal(scheduled.size, 0);
  });

  it("transfers focus synchronously to view.contentDOM before widget DOM detachment on block delete", async () => {
    const body = { tagName: "BODY" };
    const proxy = { tagName: "TEXTAREA" };
    const doc = { activeElement: proxy as unknown, body };
    const events: string[] = [];
    let wantsFocus = true;
    let visualActive = false;
    let viewDestroyed = false;

    const contentDOM = {
      ownerDocument: doc,
      focus: (opts?: FocusOptions) => {
        events.push(`contentDOM.focus(${opts?.preventScroll ? "preventScroll" : ""})`);
        doc.activeElement = contentDOM;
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
        events.push("view.focus()");
        doc.activeElement = contentDOM;
      },
    };

    // 1. Exiting visual mode (e.g. deleted `$$$$`): focuses contentDOM synchronously before detach
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => visualActive,
      clearWantsFocus: () => {
        wantsFocus = false;
        events.push("clearWantsFocus");
      },
    });
    assert.equal(wantsFocus, false);
    assert.equal(doc.activeElement, contentDOM);
    assert.deepEqual(events, ["clearWantsFocus", "contentDOM.focus(preventScroll)"]);
    await Promise.resolve();
    // Microtask does not redundantly call view.focus() once contentDOM already holds focus
    assert.deepEqual(events, ["clearWantsFocus", "contentDOM.focus(preventScroll)"]);

    // 2. Widget rebuilt while still in visual mode: parks focus on contentDOM without clearing wantsFocus
    events.length = 0;
    wantsFocus = true;
    visualActive = true;
    doc.activeElement = proxy;
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => visualActive,
      clearWantsFocus: () => {
        wantsFocus = false;
      },
    });
    assert.equal(wantsFocus, true);
    assert.equal(doc.activeElement, contentDOM);
    assert.deepEqual(events, ["contentDOM.focus(preventScroll)"]);

    // 3. EditorView being destroyed (tab close): never steals focus
    events.length = 0;
    viewDestroyed = true;
    doc.activeElement = proxy;
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus: true,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => false,
      clearWantsFocus: () => {
        events.push("clearWantsFocus");
      },
    });
    assert.deepEqual(events, []);
  });

  it("ignores late blur events after VisualProxyAdapter.destroy() so teardown cannot wipe wantsFocus", () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const mockTextarea = {
      className: "",
      rows: 1,
      value: "",
      isConnected: true,
      style: { setProperty: () => undefined },
      ownerDocument: { activeElement: null as unknown },
      setAttribute: () => undefined,
      setSelectionRange: () => undefined,
      focus: () => undefined,
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    const doc = { createElement: () => mockTextarea } as unknown as Document;
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => mockTextarea;

    let wantsFocus = true;
    let blurCallbacks = 0;
    let syncCalls = 0;
    try {
      const adapter = new VisualProxyAdapter(doc, {
        getView: () => ({ contentDOM: {} }) as never,
        getActiveContext: () => ({}) as never,
        getBridgeConfig: () => ({}) as never,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => {
          syncCalls++;
        },
        setWantsFocus: (wants) => {
          wantsFocus = wants;
        },
        onFocusChanged: () => {
          blurCallbacks++;
        },
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      adapter.destroy();
      for (const fn of listeners.get("blur") ?? []) {
        fn({ relatedTarget: null });
      }
      assert.equal(wantsFocus, true);
      assert.equal(blurCallbacks, 0);
      assert.equal(syncCalls, 0);
    } finally {
      g.createEl = prevCreateEl;
    }
  });

  it("schedules CM6 focus sync on proxy focus and external blur, skips internal blur, and resets IME composing [5.2][5.8]", () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const mockTextarea = {
      className: "",
      rows: 1,
      value: "",
      isConnected: true,
      style: { setProperty: () => undefined },
      ownerDocument: { activeElement: null as unknown },
      setAttribute: () => undefined,
      setSelectionRange: () => undefined,
      focus: () => undefined,
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    const doc = { createElement: () => mockTextarea } as unknown as Document;
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => mockTextarea;

    let state = EditorState.create({ doc: "$x$", selection: { anchor: 2 } });
    const contentDOM = {};
    const ownedChild = {};
    const view = {
      get state() {
        return state;
      },
      contentDOM,
      composing: false,
      dispatch(spec: TransactionSpec) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const getRegion = (): MathRegion => ({
      blockFrom: 0,
      blockTo: state.doc.length,
      contentFrom: 1,
      contentTo: state.doc.length - 1,
      isBlock: false,
      isClosed: true,
    });

    const compiled = compileRules([
      {
        id: "chord-kf",
        name: "Chord Mod+K Mod+F",
        group: "test",
        type: "text",
        enabled: true,
        scope: "any",
        triggerMode: "hotkey",
        hotkey: "Mod+K Mod+F",
        trigger: "",
        replacement: "\\frac{}{}",
      },
    ]);

    const config: VisualBridgeConfig = {
      getParseAmbiguousBars: () => true,
      isMac: false,
      smartInput: {
        isEnabled: () => true,
        getCompiledRules: () => compiled,
        getDialect: () => "latex",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    };

    const emit = (type: string, ev: Record<string, unknown> = {}) => {
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
    };

    let syncCalls = 0;

    try {
      new VisualProxyAdapter(doc, {
        getView: () => view,
        getActiveContext: () => {
          const region = getRegion();
          return {
            region,
            source: state.doc.sliceString(region.contentFrom, region.contentTo),
            stops: [],
          };
        },
        getBridgeConfig: () => config,
        getGeometry: () => null,
        isOwnedFocusTarget: (node) => node === ownedChild,
        scheduleViewFocusSync: () => {
          syncCalls++;
        },
        setWantsFocus: () => undefined,
        onFocusChanged: () => undefined,
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      // Internal blurs (owned child, mobile-toolbar, contentDOM) do NOT schedule focus sync
      emit("blur", { relatedTarget: ownedChild });
      emit("blur", { relatedTarget: contentDOM });
      assert.equal(syncCalls, 0);

      // 1. IME compositionstart -> external blur WITHOUT compositionend -> commits pending text, schedules sync & resets composing
      emit("compositionstart");
      mockTextarea.value = `${PROXY_SENTINEL}ni`;
      emit("blur", { relatedTarget: null });
      assert.equal(mockTextarea.value, PROXY_SENTINEL);
      assert.equal(syncCalls, 1);
      assert.equal(state.doc.toString(), "$xni$");

      // A late compositionend after blur sees only sentinel and does not double-commit
      emit("compositionend");
      assert.equal(state.doc.toString(), "$xni$");

      // Focus back onto proxy schedules focus sync (for returning from another pane/window)
      emit("focus");
      assert.equal(syncCalls, 2);
      mockTextarea.value = `${PROXY_SENTINEL}a`;
      emit("input", { inputType: "insertText" });
      assert.equal(state.doc.toString(), "$xnia$");

      // 2. IME compositionstart -> blur to .mobile-toolbar commits pending text & resets composing without external focus sync
      emit("compositionstart");
      mockTextarea.value = `${PROXY_SENTINEL}hao`;
      emit("blur", {
        relatedTarget: { closest: (sel: string) => (sel === ".mobile-toolbar" ? {} : null) },
      });
      assert.equal(mockTextarea.value, PROXY_SENTINEL);
      assert.equal(syncCalls, 2);
      assert.equal(state.doc.toString(), "$xniahao$");
      emit("focus");
      assert.equal(syncCalls, 3);
      mockTextarea.value = `${PROXY_SENTINEL}b`;
      emit("input", { inputType: "insertText" });
      assert.equal(state.doc.toString(), "$xniahaob$");

      // 3. Pending chord started on this view is cleared when proxy blurs outside owned targets
      const makeChordKey = (key: string) =>
        ({
          key,
          code: `Key${key.toUpperCase()}`,
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          preventDefault() {},
          stopPropagation() {},
        }) as unknown as KeyboardEvent;
      assert.equal(tryExecuteSmartInputKeydown(makeChordKey("k"), view, config.smartInput), true);
      emit("blur", { relatedTarget: null });
      assert.equal(tryExecuteSmartInputKeydown(makeChordKey("f"), view, config.smartInput), false);

      // 4. Input event with insertFromPaste forwards isPaste=true (inserts literal '$' instead of exiting)
      mockTextarea.value = `${PROXY_SENTINEL}$`;
      emit("input", { inputType: "insertFromPaste" });
      assert.equal(state.doc.toString(), "$xniahaob$$");
    } finally {
      g.createEl = prevCreateEl;
    }
  });
});

describe("VisualMathRuntime — proxy focus lookup for stale DOMObserver selection guard", () => {
  it("reports proxy focus strictly for the matching attached EditorView state and cleans up on detach", async () => {
    const { VisualMathRuntime } = await import("../../src/editor/visual/visualMathField");
    const proxy = makeMockProxy(true);
    const stateA = EditorState.create({ doc: "$x$", selection: { anchor: 2 } });
    const stateB = EditorState.create({ doc: "$y$", selection: { anchor: 2 } });
    const docState = { active: proxy as unknown };

    const viewA = {
      state: stateA,
      dom: {
        isConnected: true,
        ownerDocument: {
          hasFocus: () => true,
          get activeElement() {
            return docState.active;
          },
        },
        contains: (n: unknown) => n === proxy,
      },
    } as unknown as EditorView;

    const runtime = new VisualMathRuntime({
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

    let focusedContent = 0;
    let synced = 0;
    runtime.attachView(viewA, {
      scheduleFocusSync: () => {
        synced++;
      },
      focusContentDom: () => {
        focusedContent++;
      },
    });

    assert.equal(runtime.isProxyFocusedForState(stateA), true);
    assert.equal(runtime.isProxyFocusedForState(stateB), false);
    runtime.scheduleViewFocusSync(viewA);
    runtime.focusContentDom(viewA);
    assert.equal(synced, 1);
    assert.equal(focusedContent, 1);

    docState.active = null;
    assert.equal(runtime.isProxyFocusedForState(stateA), false);

    docState.active = proxy;
    runtime.detachView(viewA);
    assert.equal(runtime.isProxyFocusedForState(stateA), false);
  });
});
