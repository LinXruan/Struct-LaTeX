import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MathRegion } from "../../src/editor/mathRegion";
import { attachTouchGesture } from "../../src/editor/visual/touchGesture";
import { VisualActionPill } from "../../src/editor/visual/visualActionPill";
import {
  FocusContainerLike,
  isVisualProxyFocusedInEditor,
  ObsidianEditorLike,
  VISUAL_PROXY_CLASS,
  VisualEditorFocusBridge,
} from "../../src/editor/visual/visualEditorFocusBridge";
import {
  classifyProxyBeforeInput,
  classifyProxyInput,
  handleVisualKeydown,
  handleVisualTextInput,
  PROXY_SENTINEL,
  resolveArrowSkipTarget,
  VisualBridgeConfig,
} from "../../src/editor/visual/visualInputBridge";
import { VisualSelectionOverlay } from "../../src/editor/visual/visualSelectionOverlay";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";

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

describe("VisualEditorFocusBridge — Obsidian Mobile Toolbar focus compatibility", () => {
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

  it("wraps Editor prototype hasFocus idempotently and restores cleanly on uninstall", () => {
    class MockObsidianEditor implements ObsidianEditorLike {
      cmFocused = false;
      cm: { dom: FocusContainerLike };
      containerEl: FocusContainerLike;
      editorComponent: { activeCM: { dom: FocusContainerLike } };

      constructor(dom: FocusContainerLike) {
        this.cm = { dom };
        this.containerEl = dom;
        this.editorComponent = { activeCM: { dom } };
      }

      hasFocus(): boolean {
        return this.cmFocused;
      }
    }

    const proxy = makeMockProxy(true);
    const otherProxy = makeMockProxy(true);
    const docState = { focused: true, active: proxy as unknown };

    const domA: FocusContainerLike = {
      ownerDocument: {
        hasFocus: () => docState.focused,
        get activeElement() {
          return docState.active;
        },
      },
      contains: (n) => n === proxy,
    };
    const domB: FocusContainerLike = {
      ownerDocument: domA.ownerDocument,
      contains: (n) => n === otherProxy,
    };

    const editorA = new MockObsidianEditor(domA);
    const editorB = new MockObsidianEditor(domB);
    const origProtoFn: unknown = Object.getOwnPropertyDescriptor(
      MockObsidianEditor.prototype,
      "hasFocus"
    )?.value;

    const bridge = new VisualEditorFocusBridge();
    assert.equal(bridge.attachToEditor(editorA), true);
    assert.equal(bridge.attachToEditor(editorB), true); // idempotent on same prototype

    // Proxy focused in editor A -> editor A reports focused, editor B does not
    assert.equal(editorA.hasFocus(), true);
    assert.equal(editorB.hasFocus(), false);

    // Document unfocused -> returns false even if activeElement remains proxy
    docState.focused = false;
    assert.equal(editorA.hasFocus(), false);

    // Native CM focus still returns true via original implementation
    docState.focused = true;
    docState.active = null;
    editorB.cmFocused = true;
    assert.equal(editorA.hasFocus(), false);
    assert.equal(editorB.hasFocus(), true);

    // Uninstall restores original prototype method
    docState.active = proxy;
    bridge.uninstall();
    assert.equal(
      Object.getOwnPropertyDescriptor(MockObsidianEditor.prototype, "hasFocus")?.value,
      origProtoFn
    );
    assert.equal(editorA.hasFocus(), false);
  });

  it("refuses to patch Object.prototype for plain object literals", () => {
    const bridge = new VisualEditorFocusBridge();
    assert.equal(bridge.attachToEditor({ hasFocus: () => false }), false);
    bridge.uninstall();
  });
});

describe("Proxy textarea mobile input classification & deduplication", () => {
  it("handles cancelable beforeinput once and suppresses duplicate ensuing input event", () => {
    const beforeDel = classifyProxyBeforeInput("deleteContentBackward", true, false);
    assert.deepEqual(beforeDel, {
      kind: "handle",
      action: "backspace",
      suppressInput: "backspace",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", false, "backspace"), {
      kind: "ignore",
    });
    assert.deepEqual(classifyProxyInput("", "", false, "backspace"), {
      kind: "ignore",
    });

    const beforeEnter = classifyProxyBeforeInput("insertLineBreak", true, false);
    assert.deepEqual(beforeEnter, {
      kind: "handle",
      action: "enter",
      suppressInput: "enter",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "insertLineBreak", false, "enter"), {
      kind: "ignore",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "", false, "enter"), {
      kind: "ignore",
    });
  });

  it("defers non-cancelable Android IME beforeinput to the ensuing input event", () => {
    assert.deepEqual(classifyProxyBeforeInput("deleteContentBackward", false, false), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", false, null), {
      kind: "backspace",
    });

    assert.deepEqual(classifyProxyBeforeInput("insertParagraph", false, false), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "insertParagraph", false, null), {
      kind: "enter",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\r\n`, "", false, null), {
      kind: "enter",
    });
  });

  it("passes normal text through and ignores events during IME composition", () => {
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}x`, "insertText", false, null), {
      kind: "text",
      text: "x",
    });
    assert.deepEqual(classifyProxyBeforeInput("deleteContentBackward", true, true), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", true, null), {
      kind: "ignore",
    });
  });

  it("mounts handles onto scrollDOM overlay, removes on destroy, and collapses selection on inside tap", () => {
    type Listener = (ev: unknown) => void;
    interface MockEl {
      className: string;
      isConnected: boolean;
      parentNode: MockEl | null;
      children: MockEl[];
      clientLeft: number;
      clientTop: number;
      scrollLeft: number;
      scrollTop: number;
      style: { setProperty: () => void; transform: string; width: string; height: string };
      classList: {
        add: (...c: string[]) => void;
        remove: (...c: string[]) => void;
        toggle: (c: string, force?: boolean) => void;
        contains: (c: string) => boolean;
      };
      setAttribute: () => void;
      appendChild: (child: MockEl) => MockEl;
      remove: () => void;
      replaceChildren: () => void;
      contains: (node: unknown) => boolean;
      addEventListener: (type: string, fn: Listener) => void;
      removeEventListener: (type: string, fn: Listener) => void;
      emit: (type: string, ev: unknown) => void;
      getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number; width: number; height: number };
      ownerDocument: unknown;
    }

    const makeEl = (rect = { left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 }): MockEl => {
      const classes = new Set<string>();
      const listeners = new Map<string, Listener[]>();
      const el: MockEl = {
        className: "",
        isConnected: true,
        parentNode: null,
        children: [],
        clientLeft: 0,
        clientTop: 0,
        scrollLeft: 0,
        scrollTop: 0,
        style: { setProperty: () => undefined, transform: "", width: "", height: "" },
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) => (force ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => undefined,
        appendChild: (child: MockEl) => {
          child.parentNode = el;
          if (!el.children.includes(child)) el.children.push(child);
          return child;
        },
        remove: () => {
          if (el.parentNode) {
            const idx = el.parentNode.children.indexOf(el);
            if (idx >= 0) el.parentNode.children.splice(idx, 1);
            el.parentNode = null;
          }
        },
        replaceChildren: () => {
          el.children.length = 0;
        },
        contains: (node: unknown) => node === el || el.children.some((c) => c.contains(node)),
        addEventListener: (type: string, fn: Listener) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener: (type: string, fn: Listener) => {
          const list = listeners.get(type);
          if (!list) return;
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        emit: (type: string, ev: unknown) => {
          for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
        },
        getBoundingClientRect: () => rect,
        ownerDocument: null,
      };
      return el;
    };

    const win = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const doc = {
      defaultView: win,
      createElement: () => makeEl(),
    };
    const scroller = makeEl({ left: 0, top: 40, right: 390, bottom: 800, width: 390, height: 760 });
    scroller.scrollTop = 120;
    scroller.ownerDocument = doc;
    const root = makeEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
    root.ownerDocument = doc;

    const dispatched: Array<{ anchor: number; head?: number }> = [];
    let pillHiddenCount = 0;
    let pillVisible = true;
    const stops = [
      { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
      { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
      { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-2"] },
    ];
    const geom = {
      baseFontPx: 16,
      contentRect: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20, fontPx: 16 },
      rects: new Map([
        ["mjx-sl-id-1", { left: 0, top: 2, right: 16, bottom: 18, width: 16, height: 16, fontPx: 16 }],
        ["mjx-sl-id-2", { left: 18, top: 2, right: 34, bottom: 18, width: 16, height: 16, fontPx: 16 }],
      ]),
    };

    const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
      getView: () =>
        ({
          dispatch: (spec: { selection?: { anchor: number; head?: number } }) => {
            if (spec.selection) dispatched.push(spec.selection);
          },
        }) as unknown as EditorView,
      getRegion: () => ({
        blockFrom: 0,
        blockTo: 4,
        contentFrom: 1,
        contentTo: 3,
        isBlock: false,
        isClosed: true,
      }),
      getStops: () => stops,
      getSelectionRange: () => ({ anchor: 0, head: 2, from: 0, to: 2 }),
      getParseAmbiguousBars: () => true,
      isMobile: () => true,
      getScrollContainer: () => scroller as unknown as HTMLElement,
      ensureGeometry: () => geom,
      focusProxy: () => undefined,
      markWantsFocus: () => undefined,
      openContextMenu: () => undefined,
      showActionPill: () => {
        pillVisible = true;
      },
      repositionActionPill: () => undefined,
      hideActionPill: () => {
        pillVisible = false;
        pillHiddenCount++;
      },
      isActionPillVisible: () => pillVisible,
    });

    overlay.mountHandles();
    assert.equal(overlay.handleHostEl.parentNode, scroller);
    assert.equal(overlay.isHandleNode(overlay.caretHandleEl), true);
    assert.equal(overlay.isHandleNode(overlay.startHandleEl), true);
    assert.equal(overlay.isHandleNode(overlay.endHandleEl), true);

    overlay.setFocused(true);
    assert.equal(overlay.handleHostEl.classList.contains("is-focused"), true);

    overlay.revealTouchCaretHandle();
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), true);

    // Tapping inside an active selection immediately hides the pill and collapses to tapped stop
    root.emit("touchstart", { touches: [{ clientX: 37, clientY: 110 }], target: root });
    root.emit("touchend", {});
    assert.equal(pillVisible, false);
    assert.equal(pillHiddenCount, 1);
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), true);
    assert.deepEqual(dispatched, [{ anchor: 2 }]);

    overlay.hideTransientUi();
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), false);
    assert.equal(pillHiddenCount, 2);

    overlay.destroy();
    assert.equal(overlay.handleHostEl.parentNode, null);
  });

  it("supports long-press into live slide selection, cancels on >8px scroll, and removes 350ms tap dead zone", async () => {
    type Listener = (ev: unknown) => void;
    const makeEmitter = () => {
      const map = new Map<string, Listener[]>();
      return {
        addEventListener: (type: string, fn: Listener) => {
          const list = map.get(type) ?? [];
          list.push(fn);
          map.set(type, list);
        },
        removeEventListener: (type: string, fn: Listener) => {
          const list = map.get(type);
          if (!list) return;
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        emit: (type: string, ev: unknown) => {
          for (const fn of [...(map.get(type) ?? [])]) fn(ev);
        },
      };
    };

    const win = {
      ...makeEmitter(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const rootEmitter = makeEmitter();
    const root = {
      ...rootEmitter,
      ownerDocument: { defaultView: win },
    };

    const events: string[] = [];
    const gesture = attachTouchGesture({
      root: root as unknown as HTMLElement,
      isIgnoredTarget: () => false,
      onTouchActivity: () => undefined,
      onTap: (x, y) => events.push(`tap:${x},${y}`),
      onDoubleTap: (x, y) => {
        events.push(`dbl:${x},${y}`);
        return true;
      },
      onLongPressStart: (x, y) => {
        events.push(`lp-start:${x},${y}`);
        return true;
      },
      onLongPressMove: (x, y) => events.push(`lp-move:${x},${y}`),
      onLongPressEnd: () => events.push("lp-end"),
      longPressMs: 30,
      moveCancelPx: 8,
    });

    // 1. Long-press triggers live slide selection, locks scroll via preventDefault, and ends on touchend
    rootEmitter.emit("touchstart", { touches: [{ clientX: 50, clientY: 20 }], target: root });
    await new Promise((r) => setTimeout(r, 45));
    let prevented = false;
    win.emit("touchmove", {
      touches: [{ clientX: 20, clientY: 20 }],
      cancelable: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    win.emit("touchend", {});
    rootEmitter.emit("touchend", {});
    assert.equal(prevented, true);
    assert.deepEqual(events, ["lp-start:50,20", "lp-move:20,20", "lp-end"]);

    // 2. Moving >8px before longPressMs cancels long-press without calling preventDefault
    events.length = 0;
    let scrollBlocked = false;
    rootEmitter.emit("touchstart", { touches: [{ clientX: 50, clientY: 20 }], target: root });
    rootEmitter.emit("touchmove", {
      touches: [{ clientX: 50, clientY: 35 }],
      cancelable: true,
      preventDefault: () => {
        scrollBlocked = true;
      },
    });
    await new Promise((r) => setTimeout(r, 45));
    rootEmitter.emit("touchend", {});
    assert.equal(scrollBlocked, false);
    assert.deepEqual(events, []);

    // 3. Releasing right before longPressMs still fires tap (no dead zone)
    rootEmitter.emit("touchstart", { touches: [{ clientX: 10, clientY: 10 }], target: root });
    await new Promise((r) => setTimeout(r, 15));
    rootEmitter.emit("touchend", {});
    assert.deepEqual(events, ["tap:10,10"]);

    gesture.destroy();
  });

  it("renders VisualActionPill items as minimalist <span role='button'> elements and respects owned handle nodes", () => {
    type Listener = (ev: unknown) => void;
    const createdTags: Array<{ tag: string; role?: string }> = [];
    const docListeners = new Map<string, Listener[]>();
    const makeNode = (tag: string) => {
      const attrs = new Map<string, string>();
      const entry: { tag: string; role?: string } = { tag };
      createdTags.push(entry);
      const classes = new Set<string>();
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        isConnected: true,
        style: { transform: "" },
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) => (force ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          if (k === "role") entry.role = v;
        },
        appendChild: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        getBoundingClientRect: () => ({ width: 140, height: 32, left: 0, right: 140, top: 0, bottom: 32 }),
        contains: (target: unknown) => target === node,
        remove: () => undefined,
      };
      return node;
    };

    const win = {
      innerWidth: 390,
      innerHeight: 844,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const doc = {
      defaultView: win,
      body: makeNode("body"),
      createElement: (tag: string) => makeNode(tag),
      addEventListener: (type: string, fn: Listener) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: Listener) => {
        const list = docListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    };

    const detachedHandle = makeNode("span");
    const outsideNode = makeNode("div");
    const pill = new VisualActionPill(
      doc as unknown as Document,
      makeNode("div") as unknown as HTMLElement,
      {
        onCut: () => undefined,
        onCopy: () => undefined,
        onPaste: () => undefined,
        onSelectAll: () => undefined,
      },
      (target) => target === (detachedHandle as unknown as Node)
    );
    pill.show({ left: 40, right: 140, top: 100, bottom: 130 }, true);
    assert.equal(
      createdTags.some((t) => t.tag === "button"),
      false
    );
    assert.equal(
      createdTags.filter((t) => t.tag === "span" && t.role === "button").length,
      4
    );

    // Touching a detached scrollDOM handle does not falsely dismiss the pill
    for (const fn of [...(docListeners.get("touchstart") ?? [])]) {
      fn({ target: detachedHandle });
    }
    assert.equal(pill.isVisible(), true);

    // Touching an outside editor node dismisses the pill
    for (const fn of [...(docListeners.get("touchstart") ?? [])]) {
      fn({ target: outsideNode });
    }
    assert.equal(pill.isVisible(), false);

    pill.destroy();
  });
});

describe("PLAN 42 — Arrow-key formula skip & visual smart-jump trigger suppression", () => {
  it("resolveArrowSkipTarget skips inline, standalone block, consecutive block, and boundary formulas", () => {
    // 1. Inline formula: `a $x$ b`
    const inlineDoc = Text.of(["a $x$ b"]);
    const inlineRegion: MathRegion = {
      blockFrom: 2,
      blockTo: 5,
      contentFrom: 3,
      contentTo: 4,
      isBlock: false,
      isClosed: true,
    };
    assert.equal(resolveArrowSkipTarget(inlineDoc, inlineRegion, 1), 5);
    assert.equal(resolveArrowSkipTarget(inlineDoc, inlineRegion, -1), 2);

    // 2. Standalone block formula between text lines
    const blockDoc = Text.of(["hello", "$$", "x", "$$", "world"]);
    const blockFrom = blockDoc.line(2).from;
    const blockTo = blockDoc.line(4).to;
    const blockRegion: MathRegion = {
      blockFrom,
      blockTo,
      contentFrom: blockFrom + 2,
      contentTo: blockTo - 2,
      isBlock: true,
      isClosed: true,
    };
    assert.equal(resolveArrowSkipTarget(blockDoc, blockRegion, 1), blockDoc.line(5).from);
    assert.equal(resolveArrowSkipTarget(blockDoc, blockRegion, -1), blockDoc.line(1).to);

    // 3. Standalone block at start & end of document
    const edgeDoc = Text.of(["$$", "x", "$$"]);
    const edgeRegion: MathRegion = {
      blockFrom: 0,
      blockTo: edgeDoc.length,
      contentFrom: 2,
      contentTo: edgeDoc.length - 2,
      isBlock: true,
      isClosed: true,
    };
    assert.equal(resolveArrowSkipTarget(edgeDoc, edgeRegion, 1), edgeDoc.length);
    assert.equal(resolveArrowSkipTarget(edgeDoc, edgeRegion, -1), 0);

    // 4. Quoted block math (`> $$x$$`) is non-standalone and skips to its own delimiters
    const quotedDoc = Text.of(["> $$x$$"]);
    const quotedRegion: MathRegion = {
      blockFrom: 2,
      blockTo: 7,
      contentFrom: 4,
      contentTo: 5,
      isBlock: true,
      isClosed: true,
    };
    assert.equal(resolveArrowSkipTarget(quotedDoc, quotedRegion, 1), 7);
    assert.equal(resolveArrowSkipTarget(quotedDoc, quotedRegion, -1), 2);
  });

  it("suppresses Tab keybind and input triggers in visual mode when disabled while guarding Tab focus escape", () => {
    const docStr = "$a+b$";
    const region: MathRegion = {
      blockFrom: 0,
      blockTo: docStr.length,
      contentFrom: 1,
      contentTo: docStr.length - 1,
      isBlock: false,
      isClosed: true,
    };
    const source = "a+b";
    const stops = collectCaretStops(buildMathTree(source, { parseAmbiguousBars: true }));
    const active = { region, source, stops };

    const makeMockView = (anchor: number, head = anchor) => {
      let state = EditorState.create({
        doc: docStr,
        selection: { anchor, head },
      });
      const dispatches: unknown[] = [];
      const view = {
        get state() {
          return state;
        },
        composing: false,
        dispatch(spec: Parameters<EditorState["update"]>[0]) {
          dispatches.push(spec);
          state = state.update(spec).state;
        },
      };
      return { view: view as unknown as EditorView, dispatches, getState: () => state };
    };

    const compiledJumpTrigger = compileTriggerRules([
      {
        id: "t1",
        name: "Space jump",
        group: "Test",
        type: "text",
        enabled: true,
        trigger: " ",
      },
    ]);

    const makeConfig = (disableTriggers: boolean): VisualBridgeConfig => ({
      getParseAmbiguousBars: () => true,
      isSmartJumpTriggerDisabled: () => disableTriggers,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex",
      },
      smartJumps: [
        {
          mode: "rightSingle",
          defaultKeybind: "Tab",
          isEnabled: () => true,
          getKeybind: () => "Tab",
          getTriggerRules: () => compiledJumpTrigger,
          getParseAmbiguousBars: () => true,
        },
      ],
      smartBackspace: { isEnabled: () => false },
    });

    const makeTabEvent = (shiftKey = false) => {
      let prevented = false;
      let stopped = false;
      const ev = {
        key: "Tab",
        code: "Tab",
        shiftKey,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      } as unknown as KeyboardEvent;
      return { ev, isPrevented: () => prevented, isStopped: () => stopped };
    };

    // 1. Collapsed Tab with triggers disabled: does not jump, still prevents focus escape
    const v1 = makeMockView(1);
    const tab1 = makeTabEvent(false);
    handleVisualKeydown(tab1.ev, v1.view, active, null, makeConfig(true), () => undefined);
    assert.equal(v1.dispatches.length, 0);
    assert.equal(tab1.isPrevented(), true);
    assert.equal(tab1.isStopped(), true);

    // 2. Non-empty selection Tab with triggers disabled: does not collapse, still prevents focus escape
    const v2 = makeMockView(1, 3);
    const tab2 = makeTabEvent(false);
    handleVisualKeydown(tab2.ev, v2.view, active, null, makeConfig(true), () => undefined);
    assert.equal(v2.dispatches.length, 0);
    assert.equal(tab2.isPrevented(), true);

    // 3. Input trigger rule with triggers disabled: falls through to plain character insertion
    const v3 = makeMockView(2);
    handleVisualTextInput(v3.view, " ", active, makeConfig(true), false);
    assert.equal(v3.getState().doc.toString(), "$a +b$");
    assert.equal(v3.getState().selection.main.head, 3);
  });
});
