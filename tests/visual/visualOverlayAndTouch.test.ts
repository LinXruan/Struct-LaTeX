import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findTouchById, startDragSession } from "../../src/editor/visual/dragSession";
import { computeAxisEdgeDelta, MathMouseController } from "../../src/editor/visual/mathMouseController";
import { attachTouchGesture } from "../../src/editor/visual/touchGesture";
import { VisualActionPill } from "../../src/editor/visual/visualActionPill";
import { VisualHandleController } from "../../src/editor/visual/visualHandleController";
import { VisualSelectionOverlay } from "../../src/editor/visual/visualSelectionOverlay";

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
  createSpan: (info?: { cls?: string }) => MockEl;
  appendChild: (child: MockEl) => MockEl;
  remove: () => void;
  replaceChildren: () => void;
  contains: (node: unknown) => boolean;
  addEventListener: (type: string, fn: Listener) => void;
  removeEventListener: (type: string, fn: Listener) => void;
  emit: (type: string, ev: unknown) => void;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  ownerDocument: unknown;
}

function makeMockEl(
  rect = { left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 }
): MockEl {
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
    createSpan: (info?: { cls?: string }) => {
      const child = makeMockEl(rect);
      if (info?.cls) child.className = info.cls;
      el.appendChild(child);
      return child;
    },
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
}

function withObsidianDomStubs(
  createStub: (tag: string, info?: { cls?: string; attr?: Record<string, string> }) => unknown,
  fn: () => void
): void {
  const g = globalThis as unknown as Record<string, unknown>;
  const prevDiv = g.createDiv;
  const prevSpan = g.createSpan;
  const prevEl = g.createEl;
  g.createDiv = (info?: { cls?: string; attr?: Record<string, string> }) => createStub("div", info);
  g.createSpan = (info?: { cls?: string; attr?: Record<string, string> }) => createStub("span", info);
  g.createEl = (tag: string, info?: { cls?: string; attr?: Record<string, string> }) =>
    createStub(tag, info);
  try {
    fn();
  } finally {
    g.createDiv = prevDiv;
    g.createSpan = prevSpan;
    g.createEl = prevEl;
  }
}

describe("VisualSelectionOverlay, TouchGesture & VisualActionPill", () => {
  it("mounts handles onto scrollDOM overlay, removes on destroy, and collapses selection on inside tap", () => {
    withObsidianDomStubs(() => makeMockEl(), () => {
    const win = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const doc = {
      defaultView: win,
      createElement: () => makeMockEl(),
    };
    const scroller = makeMockEl({ left: 0, top: 40, right: 390, bottom: 800, width: 390, height: 760 });
    scroller.scrollTop = 120;
    scroller.ownerDocument = doc;
    const root = makeMockEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
    root.ownerDocument = doc;

    const dispatched: Array<{ anchor: number; head?: number }> = [];
    let pillHiddenCount = 0;
    let pillVisible = true;
    const repositionCalls: boolean[] = [];
    let activeSelection: { anchor: number; head: number; from: number; to: number } | null = {
      anchor: 0,
      head: 2,
      from: 0,
      to: 2,
    };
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
          state: { doc: { sliceString: () => "" } },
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
      getSelectionRange: () => activeSelection,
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
      repositionActionPill: (_anchor, hasSelection) => {
        repositionCalls.push(hasSelection);
      },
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

    // Syncing when selection becomes empty updates visible action pill to collapsed mode
    activeSelection = null;
    overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, geom);
    assert.deepEqual(repositionCalls, [false]);
    activeSelection = { anchor: 0, head: 2, from: 0, to: 2 };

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
  });

  it("prevents synthetic mousedown focus loss after touch tap and refreshes caret handle transform on same-offset tap", () => {
    withObsidianDomStubs(() => makeMockEl(), () => {
    const win = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const doc = {
      defaultView: win,
      createElement: () => makeMockEl(),
    };
    const scroller = makeMockEl({ left: 0, top: 40, right: 390, bottom: 800, width: 390, height: 760 });
    scroller.ownerDocument = doc;
    const root = makeMockEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
    root.ownerDocument = doc;

    const dispatched: Array<{ anchor: number; head?: number }> = [];
    const stops = [
      { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
      { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"] },
    ];
    const geom = {
      baseFontPx: 16,
      contentRect: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20, fontPx: 16 },
      rects: new Map([
        ["mjx-sl-id-1", { left: 0, top: 2, right: 16, bottom: 18, width: 16, height: 16, fontPx: 16 }],
      ]),
    };

    const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
      getView: () =>
        ({
          state: { doc: { sliceString: () => "a" }, selection: { main: { head: 2 } } },
          dispatch: (spec: { selection?: { anchor: number; head?: number } }) => {
            if (spec.selection) dispatched.push(spec.selection);
          },
        }) as unknown as EditorView,
      getRegion: () => ({
        blockFrom: 0,
        blockTo: 3,
        contentFrom: 1,
        contentTo: 2,
        isBlock: false,
        isClosed: true,
      }),
      getStops: () => stops,
      getSelectionRange: () => null,
      getParseAmbiguousBars: () => true,
      isMobile: () => true,
      getScrollContainer: () => scroller as unknown as HTMLElement,
      ensureGeometry: () => geom,
      focusProxy: () => undefined,
      markWantsFocus: () => undefined,
      openContextMenu: () => undefined,
      showActionPill: () => undefined,
      repositionActionPill: () => undefined,
      hideActionPill: () => undefined,
      isActionPillVisible: () => false,
    });

    overlay.mountHandles();
    overlay.setFocused(true);
    overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, geom);
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), false);

    // Simulate edit hiding transient UI, then stale transform cleared before same-offset tap
    overlay.hideTransientUi();
    overlay.caretHandleEl.style.transform = "";

    // Tap inside active formula
    root.emit("touchstart", { touches: [{ clientX: 37, clientY: 110 }], target: root });
    root.emit("touchend", {});
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), true);
    assert.notEqual(overlay.caretHandleEl.style.transform, "");
    assert.deepEqual(dispatched, [{ anchor: 2 }]);

    // Synthetic mousedown fired right after touchend must be prevented/stopped without clearing handle
    let rootPrevented = false;
    let rootStopped = false;
    root.emit("mousedown", {
      button: 0,
      target: root,
      clientX: 37,
      clientY: 110,
      preventDefault: () => {
        rootPrevented = true;
      },
      stopPropagation: () => {
        rootStopped = true;
      },
    });
    assert.equal(rootPrevented, true);
    assert.equal(rootStopped, true);
    assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), true);

    // Touching the caret handle followed by synthetic mousedown also prevents default focus steal
    (overlay.caretHandleEl as unknown as MockEl).emit("touchstart", {
      touches: [{ clientX: 37, clientY: 120 }],
      target: overlay.caretHandleEl,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    let handlePrevented = false;
    let handleStopped = false;
    (overlay.caretHandleEl as unknown as MockEl).emit("mousedown", {
      button: 0,
      target: overlay.caretHandleEl,
      clientX: 37,
      clientY: 120,
      preventDefault: () => {
        handlePrevented = true;
      },
      stopPropagation: () => {
        handleStopped = true;
      },
    });
    assert.equal(handlePrevented, true);
    assert.equal(handleStopped, true);

    overlay.destroy();
    });
  });

  it("uses layerEl origin rect rather than union root rect for multi-line wrapped inline math hit-testing", () => {
    const layerRect = { left: 220, top: 100, right: 220, bottom: 100, width: 0, height: 0 };
    withObsidianDomStubs(() => makeMockEl(layerRect), () => {
    const win = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const doc = {
      defaultView: win,
      createElement: () => makeMockEl(layerRect),
    };
    // Union bounding rect spans left=20 (Line 2) to right=260 (Line 1)
    const root = makeMockEl({ left: 20, top: 100, right: 260, bottom: 142, width: 240, height: 42 });
    root.ownerDocument = doc;

    const dispatched: Array<{ anchor: number; head?: number }> = [];
    const stops = [
      { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
      { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
      { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-2"] },
    ];
    // Line 1 token at relX=0..16 (viewport 220..236), Line 2 token at relX=-200..-184 (viewport 20..36)
    const geom = {
      baseFontPx: 16,
      contentRect: { left: -200, top: 0, right: 16, bottom: 42, width: 216, height: 42, fontPx: 16 },
      rects: new Map([
        ["mjx-sl-id-1", { left: 0, top: 0, right: 16, bottom: 16, width: 16, height: 16, fontPx: 16 }],
        ["mjx-sl-id-2", { left: -200, top: 26, right: -184, bottom: 42, width: 16, height: 16, fontPx: 16 }],
      ]),
    };

    const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
      getView: () =>
        ({
          state: { doc: { sliceString: () => "ab" } },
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
      getSelectionRange: () => null,
      getParseAmbiguousBars: () => true,
      isMobile: () => true,
      ensureGeometry: () => geom,
      focusProxy: () => undefined,
      markWantsFocus: () => undefined,
      openContextMenu: () => undefined,
      showActionPill: () => undefined,
      repositionActionPill: () => undefined,
      hideActionPill: () => undefined,
      isActionPillVisible: () => false,
    });

    assert.equal(overlay.getOriginRect().left, 220);
    // Syncing inline frame renders per-row frame rects inside frameLayerEl and survives selection clear
    overlay.syncInlineFrame({
      ...geom,
      atomicBoxes: [
        { left: 0, top: 0, right: 16, bottom: 16, width: 16, height: 16, fontPx: 16 },
        { left: -200, top: 26, right: -184, bottom: 86, width: 16, height: 60, fontPx: 16 },
      ],
    });
    const frameLayer = overlay.frameLayerEl as unknown as {
      children: Array<{ className: string; style: Record<string, string> }>;
    };
    assert.equal(frameLayer.children.length, 2);
    assert.equal(frameLayer.children[0].className, "sl-visual-frame-rect");
    assert.equal(frameLayer.children[1].style.height, "64px");

    // Clearing selection via syncVisual never clears the inline editing frame layer
    overlay.syncVisual({ left: 0, top: 0, height: 16, width: 1.5 }, geom);
    assert.equal(frameLayer.children.length, 2);

    // Shrinking back to 1 visual line reuses/trims pooled frame rect elements cleanly
    overlay.syncInlineFrame({
      ...geom,
      atomicBoxes: [{ left: 0, top: -20, right: 90, bottom: 55, width: 90, height: 75, fontPx: 16 }],
    });
    assert.equal(frameLayer.children.length, 1);
    assert.equal(frameLayer.children[0].style.height, "79px");

    // Tap at viewport (35, 134) hits end of Line-2 token (offset 2 -> doc pos 3)
    root.emit("touchstart", { touches: [{ clientX: 35, clientY: 134 }], target: root });
    root.emit("touchend", {});
    assert.deepEqual(dispatched, [{ anchor: 3 }]);

    overlay.destroy();
    });
  });

  it("supports long-press into live slide selection, cancels on >8px scroll, and removes 350ms tap dead zone", async () => {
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

    rootEmitter.emit("touchstart", { touches: [{ clientX: 10, clientY: 10 }], target: root });
    await new Promise((r) => setTimeout(r, 15));
    rootEmitter.emit("touchend", {});
    assert.deepEqual(events, ["tap:10,10"]);

    gesture.destroy();
  });

  it("renders VisualActionPill items as minimalist <span role='button'> elements and respects owned handle nodes", () => {
    const createdTags: Array<{ tag: string; role?: string }> = [];
    const docListeners = new Map<string, Listener[]>();
    const itemListeners: Array<Map<string, Listener[]>> = [];
    const makeNode = (
      tag: string,
      info?: { cls?: string; attr?: Record<string, string> }
    ) => {
      const attrs = new Map<string, string>();
      const entry: { tag: string; role?: string } = { tag };
      createdTags.push(entry);
      const classes = new Set<string>();
      const map = new Map<string, Listener[]>();
      if (tag === "span") itemListeners.push(map);
      const node = {
        tagName: tag.toUpperCase(),
        className: info?.cls ?? "",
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
        createSpan: (childInfo?: { cls?: string; attr?: Record<string, string> }) =>
          makeNode("span", childInfo),
        appendChild: () => undefined,
        addEventListener: (type: string, fn: Listener) => {
          const list = map.get(type) ?? [];
          list.push(fn);
          map.set(type, list);
        },
        removeEventListener: (_type: string, _fn: Listener) => undefined,
        getBoundingClientRect: () => ({
          width: 140,
          height: 32,
          left: 0,
          right: 140,
          top: 0,
          bottom: 32,
        }),
        contains: (target: unknown) => target === node,
        remove: () => undefined,
      };
      if (info?.attr) {
        for (const [k, v] of Object.entries(info.attr)) {
          node.setAttribute(k, v);
        }
      }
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
    let sourceCalls = 0;
    const pill = new VisualActionPill(
      doc as unknown as Document,
      makeNode("div") as unknown as HTMLElement,
      {
        onCut: () => undefined,
        onCopy: () => undefined,
        onPaste: () => undefined,
        onSelectAll: () => undefined,
        onShowSource: () => {
          sourceCalls++;
        },
      },
      (target) => target === (detachedHandle as unknown as Node)
    );
    itemListeners.length = 0;

    withObsidianDomStubs(makeNode, () => {
      pill.show({ left: 40, right: 140, top: 100, bottom: 130 }, true);
      assert.equal(
        createdTags.some((t) => t.tag === "button"),
        false
      );
      const pillButtons = createdTags.filter((t) => t.tag === "span" && t.role === "button");
      assert.equal(pillButtons.length, 5);

      for (const fn of [...(docListeners.get("touchstart") ?? [])]) {
        fn({ target: detachedHandle });
      }
      assert.equal(pill.isVisible(), true);

      pill.reposition({ left: 40, right: 140, top: 100, bottom: 130 }, false);
      // Triggering the 5th item ("Source") hides the pill and invokes onShowSource
      const sourceClick = itemListeners[4]?.get("click") ?? [];
      assert.equal(sourceClick.length, 1);
      sourceClick[0]({ preventDefault: () => undefined, stopPropagation: () => undefined });
      assert.equal(sourceCalls, 1);
      assert.equal(pill.isVisible(), false);

      pill.show({ left: 40, right: 140, top: 100, bottom: 130 }, false);
      for (const fn of [...(docListeners.get("touchstart") ?? [])]) {
        fn({ target: outsideNode });
      }
      assert.equal(pill.isVisible(), false);

      pill.destroy();
    });
  });

  it("right-clicking inside selection keeps it while right-clicking outside collapses cursor and passes hasSelection=false", () => {
    const layerRect = { left: 20, top: 100, right: 20, bottom: 100, width: 0, height: 0 };
    withObsidianDomStubs(() => makeMockEl(layerRect), () => {
      const win = {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const doc = { defaultView: win, createElement: () => makeMockEl(layerRect) };
      const root = makeMockEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
      root.ownerDocument = doc;

      const dispatched: Array<{ anchor: number; head?: number }> = [];
      const menuCalls: boolean[] = [];
      const stops = [
        { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
        { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
        { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-2"], rightMarker: "mjx-sl-id-3" },
        { offset: 3, slotKey: "root", leftMarkers: ["mjx-sl-id-3"] },
      ];
      const geom = {
        baseFontPx: 16,
        contentRect: { left: 0, top: 0, right: 60, bottom: 20, width: 60, height: 20, fontPx: 16 },
        rects: new Map([
          ["mjx-sl-id-1", { left: 0, top: 2, right: 16, bottom: 18, width: 16, height: 16, fontPx: 16 }], // `a`
          ["mjx-sl-id-2", { left: 20, top: 2, right: 32, bottom: 18, width: 12, height: 16, fontPx: 16 }], // `+`
          ["mjx-sl-id-3", { left: 36, top: 2, right: 52, bottom: 18, width: 16, height: 16, fontPx: 16 }], // `b`
        ]),
      };
      const selection = { anchor: 0, head: 1, from: 0, to: 1 };

      const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
        getView: () =>
          ({
            state: EditorState.create({ doc: "$a+b$", selection: { anchor: 2 } }),
            dispatch: (spec: { selection?: { anchor: number; head?: number } }) => {
              if (spec.selection) dispatched.push(spec.selection);
            },
          }) as unknown as EditorView,
        getRegion: () => ({
          blockFrom: 0,
          blockTo: 5,
          contentFrom: 1,
          contentTo: 4,
          isBlock: false,
          isClosed: true,
        }),
        getStops: () => stops,
        getSelectionRange: () => selection,
        getParseAmbiguousBars: () => true,
        isMobile: () => false,
        ensureGeometry: () => geom,
        focusProxy: () => undefined,
        markWantsFocus: () => undefined,
        openContextMenu: (_ev, hasSelection) => menuCalls.push(hasSelection),
        showActionPill: () => undefined,
        repositionActionPill: () => undefined,
        hideActionPill: () => undefined,
        isActionPillVisible: () => false,
      });

      // Fallback before syncVisual (lastOverlay === null): clicking offset 0..1 keeps selection, offset 3 collapses
      root.emit("contextmenu", {
        clientX: 24,
        clientY: 110,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      assert.deepEqual(menuCalls, [true]);
      assert.deepEqual(dispatched, []);

      root.emit("contextmenu", {
        clientX: 70,
        clientY: 110,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      assert.deepEqual(menuCalls, [true, false]);
      assert.deepEqual(dispatched, [{ anchor: 4 }]);

      // Populate lastOverlay for selection `a` (relX -1..17, viewport x=19..37, y=102..118)
      dispatched.length = 0;
      menuCalls.length = 0;
      overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, geom);

      // Right-click INSIDE `a` preserves selection
      root.emit("contextmenu", {
        clientX: 28,
        clientY: 110,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      assert.deepEqual(menuCalls, [true]);
      assert.deepEqual(dispatched, []);

      // Right-click OUTSIDE `a` (over `b` at viewport x=70) collapses cursor to hit stop and passes hasSelection=false
      root.emit("contextmenu", {
        clientX: 70,
        clientY: 110,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      assert.deepEqual(menuCalls, [true, false]);
      assert.deepEqual(dispatched, [{ anchor: 4 }]);

      overlay.destroy();
    });
  });

  it("cancels sliding on multi-touch, ignores secondary-finger lift in drag sessions, and avoids spurious tap on release", async () => {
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

    // 1. startDragSession tracks primary touch identifier across multi-touch moves & secondary finger lift
    const dragWin = makeEmitter();
    const moves: Array<[number, number]> = [];
    const ends: Array<[boolean, boolean]> = [];
    const session = startDragSession({
      win: dragWin as unknown as Window,
      mode: "touch",
      startX: 10,
      startY: 10,
      touchId: 10,
      onMove: (x, y) => moves.push([x, y]),
      onEnd: (didMove, cancelled) => ends.push([didMove, cancelled]),
    });

    assert.equal(findTouchById([{ identifier: 20 } as Touch, { identifier: 10 } as Touch], 10)?.identifier, 10);
    assert.equal(findTouchById([{ identifier: 20 } as Touch], 10), null);

    // Secondary finger only -> ignored
    dragWin.emit("touchmove", { touches: [{ identifier: 20, clientX: 99, clientY: 99 }] });
    assert.deepEqual(moves, []);

    // Primary finger moves while secondary finger is also down -> delivers primary finger coords
    dragWin.emit("touchmove", {
      touches: [
        { identifier: 20, clientX: 99, clientY: 99 },
        { identifier: 10, clientX: 30, clientY: 12 },
      ],
      cancelable: true,
      preventDefault: () => undefined,
    });
    assert.deepEqual(moves, [[30, 12]]);

    // Secondary finger lifts while primary (10) stays down -> drag continues!
    dragWin.emit("touchend", { touches: [{ identifier: 10, clientX: 30, clientY: 12 }] });
    assert.deepEqual(ends, []);

    // Primary finger continues moving
    dragWin.emit("touchmove", { touches: [{ identifier: 10, clientX: 45, clientY: 12 }] });
    assert.deepEqual(moves, [[30, 12], [45, 12]]);

    // Primary finger lifts (even if another finger remains) -> drag finishes
    dragWin.emit("touchend", { touches: [{ identifier: 30, clientX: 1, clientY: 1 }] });
    assert.deepEqual(ends, [[true, false]]);
    session.stop();

    // 2. attachTouchGesture cancels active slide on 2nd finger touchstart and never emits spurious tap
    const win = {
      ...makeEmitter(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const rootEmitter = makeEmitter();
    const root = { ...rootEmitter, ownerDocument: { defaultView: win } };

    const events: string[] = [];
    const gesture = attachTouchGesture({
      root: root as unknown as HTMLElement,
      isIgnoredTarget: () => false,
      onTouchActivity: () => undefined,
      onTap: (x, y) => events.push(`tap:${x},${y}`),
      onDoubleTap: () => false,
      onLongPressStart: (x, y) => {
        events.push(`lp-start:${x},${y}`);
        return true;
      },
      onLongPressMove: (x, y) => events.push(`lp-move:${x},${y}`),
      onLongPressEnd: () => events.push("lp-end"),
      longPressMs: 25,
    });

    rootEmitter.emit("touchstart", {
      touches: [{ identifier: 1, clientX: 50, clientY: 20 }],
      target: root,
    });
    await new Promise((r) => setTimeout(r, 40));

    win.emit("touchmove", {
      touches: [{ identifier: 1, clientX: 60, clientY: 20 }],
      cancelable: true,
      preventDefault: () => undefined,
    });
    // Second finger lands -> cancels sliding immediately and invokes onLongPressEnd once
    rootEmitter.emit("touchstart", {
      touches: [
        { identifier: 1, clientX: 60, clientY: 20 },
        { identifier: 2, clientX: 90, clientY: 40 },
      ],
      target: root,
    });
    // Further moves after cancellation must be ignored
    win.emit("touchmove", { touches: [{ identifier: 1, clientX: 80, clientY: 20 }] });
    // Lifting one finger leaves the other down -> stays cancelled, no tap
    rootEmitter.emit("touchend", { touches: [{ identifier: 1, clientX: 80, clientY: 20 }] });
    // Lifting last finger -> returns to idle cleanly without triggering tap
    rootEmitter.emit("touchend", { touches: [] });
    assert.deepEqual(events, ["lp-start:50,20", "lp-move:60,20", "lp-end"]);

    // Subsequent normal single-finger tap works after reset
    rootEmitter.emit("touchstart", {
      touches: [{ identifier: 3, clientX: 15, clientY: 15 }],
      target: root,
    });
    rootEmitter.emit("touchend", { touches: [] });
    assert.deepEqual(events, ["lp-start:50,20", "lp-move:60,20", "lp-end", "tap:15,15"]);

    gesture.destroy();

    // 3. Edge handle drag threads primary touchId so lifting a secondary finger never ends drag
    const handleLayerRect = { left: 20, top: 100, right: 20, bottom: 100, width: 0, height: 0 };
    withObsidianDomStubs(() => makeMockEl(handleLayerRect), () => {
      const handleWin = {
        ...makeEmitter(),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
      const handleDoc = { defaultView: handleWin, createElement: () => makeMockEl(handleLayerRect) };
      const handleRoot = makeMockEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
      handleRoot.ownerDocument = handleDoc;
      const handleDispatched: Array<{ anchor: number; head?: number }> = [];
      const handleStops = [
        { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
        { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
        { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-2"] },
      ];
      const handleGeom = {
        baseFontPx: 16,
        contentRect: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20, fontPx: 16 },
        rects: new Map([
          ["mjx-sl-id-1", { left: 0, top: 2, right: 16, bottom: 18, width: 16, height: 16, fontPx: 16 }],
          ["mjx-sl-id-2", { left: 18, top: 2, right: 34, bottom: 18, width: 16, height: 16, fontPx: 16 }],
        ]),
      };

      const overlay = new VisualSelectionOverlay(handleRoot as unknown as HTMLElement, {
        getView: () =>
          ({
            state: EditorState.create({ doc: "$ab$", selection: { anchor: 1, head: 2 } }),
            dispatch: (spec: { selection?: { anchor: number; head?: number } }) => {
              if (spec.selection) handleDispatched.push(spec.selection);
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
        getStops: () => handleStops,
        getSelectionRange: () => ({ anchor: 0, head: 1, from: 0, to: 1 }),
        getParseAmbiguousBars: () => true,
        isMobile: () => true,
        ensureGeometry: () => handleGeom,
        focusProxy: () => undefined,
        markWantsFocus: () => undefined,
        openContextMenu: () => undefined,
        showActionPill: () => undefined,
        repositionActionPill: () => undefined,
        hideActionPill: () => undefined,
        isActionPillVisible: () => false,
      });

      overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, handleGeom);
      (overlay.endHandleEl as unknown as MockEl).emit("touchstart", {
        touches: [{ identifier: 7, clientX: 37, clientY: 118 }],
        target: overlay.endHandleEl,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      // Secondary finger (id=8) lifts -> handle drag must stay active!
      handleWin.emit("touchend", { touches: [{ identifier: 7, clientX: 37, clientY: 118 }] });
      // Primary finger (id=7) drags to cover `b` -> dispatches expanded selection
      handleWin.emit("touchmove", {
        touches: [{ identifier: 7, clientX: 54, clientY: 118 }],
        cancelable: true,
        preventDefault: () => undefined,
      });
      assert.deepEqual(handleDispatched, [{ anchor: 1, head: 3 }]);
      // Primary finger (id=7) lifts -> drag ends cleanly
      handleWin.emit("touchend", { touches: [] });
      overlay.destroy();
    });
  });

  it("hideTransientUi clears both caret and mobile selection touch handles and blur drops is-focused", () => {
    const layerRect = { left: 20, top: 100, right: 20, bottom: 100, width: 0, height: 0 };
    withObsidianDomStubs(() => makeMockEl(layerRect), () => {
      const win = {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const doc = { defaultView: win, createElement: () => makeMockEl(layerRect) };
      const root = makeMockEl({ left: 20, top: 100, right: 140, bottom: 140, width: 120, height: 40 });
      root.ownerDocument = doc;

      const stops = [
        { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
        { offset: 1, slotKey: "root", leftMarkers: ["mjx-sl-id-1"] },
      ];
      const geom = {
        baseFontPx: 16,
        contentRect: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20, fontPx: 16 },
        rects: new Map([
          ["mjx-sl-id-1", { left: 0, top: 2, right: 16, bottom: 18, width: 16, height: 16, fontPx: 16 }],
        ]),
      };

      const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
        getView: () =>
          ({
            state: EditorState.create({ doc: "$a$", selection: { anchor: 1, head: 2 } }),
            dispatch: () => undefined,
          }) as unknown as EditorView,
        getRegion: () => ({
          blockFrom: 0,
          blockTo: 3,
          contentFrom: 1,
          contentTo: 2,
          isBlock: false,
          isClosed: true,
        }),
        getStops: () => stops,
        getSelectionRange: () => ({ anchor: 0, head: 1, from: 0, to: 1 }),
        getParseAmbiguousBars: () => true,
        isMobile: () => true,
        ensureGeometry: () => geom,
        focusProxy: () => undefined,
        markWantsFocus: () => undefined,
        openContextMenu: () => undefined,
        showActionPill: () => undefined,
        repositionActionPill: () => undefined,
        hideActionPill: () => undefined,
        isActionPillVisible: () => false,
      });

      overlay.mountHandles();
      overlay.setFocused(true);
      overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, geom);
      assert.equal(overlay.handleHostEl.classList.contains("is-focused"), true);
      assert.equal(overlay.handleHostEl.classList.contains("has-selection"), true);
      assert.equal(overlay.handleHostEl.classList.contains("is-touch-handles"), true);

      // Blur removes is-focused so CSS hides selection handles even while selection state remains
      overlay.setFocused(false);
      assert.equal(overlay.handleHostEl.classList.contains("is-focused"), false);
      overlay.setFocused(true);

      // hideTransientUi clears both caret and touch selection handle classes and flag
      overlay.revealTouchCaretHandle();
      overlay.hideTransientUi();
      assert.equal(overlay.handleHostEl.classList.contains("is-caret-handle"), false);
      assert.equal(overlay.handleHostEl.classList.contains("is-touch-handles"), false);

      // Subsequent syncVisual keeps touch handles hidden until explicitly re-enabled
      overlay.syncVisual({ left: 16, top: 2, height: 16, width: 1.5 }, geom);
      assert.equal(overlay.handleHostEl.classList.contains("is-touch-handles"), false);

      overlay.destroy();
    });
  });

  it("BUG-83: startDragSession ignores non-primary mouseup, cancels mouse drag on Escape, and cancels mouse/touch on visibilitychange hidden", () => {
    const makeEmitter = () => {
      const map = new Map<string, Listener[]>();
      return {
        map,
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

    const doc = { ...makeEmitter(), visibilityState: "visible" };
    const win = { ...makeEmitter(), document: doc };

    // 1. Non-primary mouseup (right/middle button) must NOT finish mouse drag; button 0 does
    const ends: Array<[boolean, boolean]> = [];
    startDragSession({
      win: win as unknown as Window,
      mode: "mouse",
      startX: 10,
      startY: 10,
      onMove: () => undefined,
      onEnd: (didMove, cancelled) => ends.push([didMove, cancelled]),
    });
    win.emit("mousemove", { clientX: 25, clientY: 10, buttons: 1 });
    win.emit("mouseup", { button: 2 });
    win.emit("mouseup", { button: 1 });
    assert.equal(ends.length, 0);
    win.emit("mouseup", { button: 0 });
    assert.deepEqual(ends, [[true, false]]);
    assert.equal(win.map.get("keydown")?.length ?? 0, 0);
    assert.equal(doc.map.get("visibilitychange")?.length ?? 0, 0);

    // 2. Pressing Escape during mouse drag cancels with cancelled=true and detaches all listeners
    ends.length = 0;
    startDragSession({
      win: win as unknown as Window,
      mode: "mouse",
      startX: 10,
      startY: 10,
      onMove: () => undefined,
      onEnd: (didMove, cancelled) => ends.push([didMove, cancelled]),
    });
    win.emit("keydown", { key: "Shift" });
    assert.equal(ends.length, 0);
    win.emit("keydown", { key: "Escape" });
    assert.deepEqual(ends, [[false, true]]);
    assert.equal(win.map.get("mousemove")?.length ?? 0, 0);
    assert.equal(win.map.get("keydown")?.length ?? 0, 0);
    assert.equal(doc.map.get("visibilitychange")?.length ?? 0, 0);

    // 3. visibilitychange to hidden cancels both mouse and touch sessions cleanly
    for (const mode of ["mouse", "touch"] as const) {
      ends.length = 0;
      doc.visibilityState = "visible";
      startDragSession({
        win: win as unknown as Window,
        mode,
        startX: 10,
        startY: 10,
        onMove: () => undefined,
        onEnd: (didMove, cancelled) => ends.push([didMove, cancelled]),
      });
      doc.emit("visibilitychange", {});
      assert.equal(ends.length, 0);
      doc.visibilityState = "hidden";
      doc.emit("visibilitychange", {});
      assert.deepEqual(ends, [[false, true]]);
      assert.equal(doc.map.get("visibilitychange")?.length ?? 0, 0);
    }
  });

  it("BUG-86: TouchGestureHandle.cancel() aborts pending long-press and active slide without detaching listeners", async () => {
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
    const root = { ...rootEmitter, ownerDocument: { defaultView: win } };
    const events: string[] = [];

    const gesture = attachTouchGesture({
      root: root as unknown as HTMLElement,
      isIgnoredTarget: () => false,
      onTouchActivity: () => undefined,
      onTap: (x, y) => events.push(`tap:${x},${y}`),
      onDoubleTap: () => false,
      onLongPressStart: (x, y) => {
        events.push(`lp-start:${x},${y}`);
        return true;
      },
      onLongPressMove: (x, y) => events.push(`lp-move:${x},${y}`),
      onLongPressEnd: () => events.push("lp-end"),
      longPressMs: 25,
    });

    // 1. cancel() during pending phase prevents long-press firing and suppresses tap on release
    rootEmitter.emit("touchstart", { touches: [{ identifier: 1, clientX: 20, clientY: 20 }], target: root });
    gesture.cancel();
    await new Promise((r) => setTimeout(r, 40));
    rootEmitter.emit("touchend", { touches: [] });
    assert.deepEqual(events, []);

    // 2. cancel() during active sliding stops drag session without detaching root listeners
    rootEmitter.emit("touchstart", { touches: [{ identifier: 2, clientX: 30, clientY: 20 }], target: root });
    await new Promise((r) => setTimeout(r, 40));
    gesture.cancel();
    win.emit("touchmove", { touches: [{ identifier: 2, clientX: 60, clientY: 20 }] });
    rootEmitter.emit("touchend", { touches: [] });
    assert.deepEqual(events, ["lp-start:30,20"]);

    // 3. Subsequent tap still works because cancel() keeps DOM listeners bound
    rootEmitter.emit("touchstart", { touches: [{ identifier: 3, clientX: 12, clientY: 14 }], target: root });
    rootEmitter.emit("touchend", { touches: [] });
    assert.deepEqual(events, ["lp-start:30,20", "tap:12,14"]);

    gesture.destroy();
  });

  it("BUG-13, BUG-84, BUG-85: MathMouseController guards re-entrant destroy/stopDrag, coalesces moves via rAF, and supports 2D edge auto-scroll", () => {
    // 1. Pure computeAxisEdgeDelta checks
    assert.equal(computeAxisEdgeDelta(50, 0, 100, 20, 200), 0);
    assert.equal(computeAxisEdgeDelta(5, 0, 100, 0, 200), 0); // already at start
    assert.ok(computeAxisEdgeDelta(5, 0, 100, 30, 200) < 0); // leading zone scrolls backward
    assert.equal(computeAxisEdgeDelta(95, 0, 100, 200, 200), 0); // already at end
    assert.ok(computeAxisEdgeDelta(95, 0, 100, 50, 200) > 0); // trailing zone scrolls forward
    assert.equal(computeAxisEdgeDelta(95, 0, 100, 0, 1), 0); // non-scrollable

    const makeEmitter = () => {
      const map = new Map<string, Listener[]>();
      return {
        map,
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

    const rafQueue = new Map<number, FrameRequestCallback>();
    let rafId = 1;
    const win = {
      ...makeEmitter(),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        const id = rafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue.delete(id);
      },
    };
    const flushRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(16);
    };

    // 2. BUG-13: dispatchCollapsed synchronously calling stopDrag() or destroy() must NOT start leaked drag
    const root1 = makeEmitter();
    let mode1: "stop" | "destroy" = "stop";
    const ctrl1 = new MathMouseController({
      getWindow: () => win as unknown as Window,
      onShiftClick: () => null,
      onDoubleClick: () => undefined,
      onTripleClick: () => undefined,
      hitStopOffset: () => 2,
      dispatchCollapsed: () => {
        if (mode1 === "stop") ctrl1.stopDrag();
        else ctrl1.destroy();
      },
      selectToPoint: () => undefined,
    });
    ctrl1.bind(root1 as unknown as HTMLElement);
    root1.emit("mousedown", {
      button: 0,
      clientX: 10,
      clientY: 10,
      detail: 1,
      shiftKey: false,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(ctrl1.hasActiveSession(), false);
    assert.equal(win.map.get("mousemove")?.length ?? 0, 0);

    mode1 = "destroy";
    root1.emit("mousedown", {
      button: 0,
      clientX: 10,
      clientY: 10,
      detail: 1,
      shiftKey: false,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(ctrl1.hasActiveSession(), false);
    assert.equal(win.map.get("mousemove")?.length ?? 0, 0);
    // Direct startMouseDrag after destroy is a no-op
    ctrl1.startMouseDrag(0, 10, 10);
    assert.equal(ctrl1.hasActiveSession(), false);

    // 3. BUG-85 + BUG-84: leading+trailing rAF move coalescing, mouseup flush, and 2D edge auto-scroll
    const root2 = makeEmitter();
    const moves: Array<[number, number, number]> = [];
    const hVp = {
      scrollLeft: 20,
      clientWidth: 100,
      scrollWidth: 300,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 }),
    };
    const vVp = {
      scrollTop: 30,
      clientHeight: 100,
      scrollHeight: 400,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 }),
    };
    const ctrl2 = new MathMouseController({
      getWindow: () => win as unknown as Window,
      onShiftClick: () => null,
      onDoubleClick: () => undefined,
      onTripleClick: () => undefined,
      hitStopOffset: () => 1,
      dispatchCollapsed: () => undefined,
      selectToPoint: (anchor, x, y) => moves.push([anchor, x, y]),
      getAutoScrollViewport: () => hVp as unknown as HTMLElement,
      getVerticalAutoScrollViewport: () => vVp as unknown as HTMLElement,
    });
    ctrl2.bind(root2 as unknown as HTMLElement);
    root2.emit("mousedown", {
      button: 0,
      clientX: 50,
      clientY: 50,
      detail: 1,
      shiftKey: false,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(ctrl2.hasActiveSession(), true);

    // Leading move delivers immediately; subsequent moves within same frame coalesce
    win.emit("mousemove", { clientX: 60, clientY: 50, buttons: 1 });
    win.emit("mousemove", { clientX: 70, clientY: 50, buttons: 1 });
    win.emit("mousemove", { clientX: 95, clientY: 96, buttons: 1 });
    assert.deepEqual(moves, [[1, 60, 50]]);

    // Flushing rAF delivers latest coalesced move (95, 96) and arms 2D edge auto-scroll
    flushRaf();
    assert.deepEqual(moves, [[1, 60, 50], [1, 95, 96]]);
    // Next rAF ticks 2D auto-scroll on BOTH X and Y viewports simultaneously
    const prevX = hVp.scrollLeft;
    const prevY = vVp.scrollTop;
    flushRaf();
    assert.ok(hVp.scrollLeft > prevX);
    assert.ok(vVp.scrollTop > prevY);

    // Coalesced move right before mouseup is flushed synchronously on mouseup
    win.emit("mousemove", { clientX: 55, clientY: 55, buttons: 1 });
    win.emit("mousemove", { clientX: 42, clientY: 48, buttons: 1 });
    const countBeforeUp = moves.length;
    win.emit("mouseup", { button: 0 });
    assert.equal(moves.length, countBeforeUp + 1);
    assert.deepEqual(moves[moves.length - 1], [1, 42, 48]);
    assert.equal(ctrl2.hasActiveSession(), false);

    // Cancelled drag (Escape) drops pendingMove instead of flushing
    moves.length = 0;
    root2.emit("mousedown", {
      button: 0,
      clientX: 50,
      clientY: 50,
      detail: 1,
      shiftKey: false,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    win.emit("mousemove", { clientX: 60, clientY: 50, buttons: 1 });
    win.emit("mousemove", { clientX: 75, clientY: 50, buttons: 1 });
    win.emit("keydown", { key: "Escape" });
    assert.deepEqual(moves, [[1, 60, 50]]);
    ctrl2.destroy();
  });

  it("BUG-14 & BUG-101: VisualHandleController forwards onDragStateChanged, resets dragging on clicks, extends Shift+drag, and detaches on destroy", () => {
    const makeEmitter = () => {
      const map = new Map<string, Listener[]>();
      return {
        map,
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

    const win = makeEmitter();
    const root = makeEmitter();
    const dragStates: boolean[] = [];
    const selected: Array<[number, number, number]> = [];
    const controller = new VisualHandleController({
      getWindow: () => win as unknown as Window,
      getRootRect: () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }) as DOMRect,
      getLastTouchAt: () => 0,
      markTouch: () => undefined,
      syntheticMouseGuardMs: 700,
      isHandleNode: () => false,
      getLastCaretRect: () => null,
      getLastOverlay: () => null,
      getSelectionRange: () => ({ anchor: 1, head: 2, from: 1, to: 2 }),
      getHeadRelPos: () => 2,
      isEmptyRegion: () => false,
      hitStopOffset: (x) => (x >= 0 ? Math.round(x / 10) : null),
      dispatchCollapsed: () => undefined,
      selectToPoint: (anchor, x, y) => selected.push([anchor, x, y]),
      selectAllAtPoint: () => undefined,
      selectObjectAtPoint: () => undefined,
      onDragStateChanged: (d) => dragStates.push(d),
      onMousePointerDown: () => undefined,
      onCaretHandleDragStart: () => undefined,
      onEdgeHandleDragStart: () => undefined,
      onHideActionPill: () => undefined,
      onToggleCaretPill: () => undefined,
      onShowSelectionPillIfSelected: () => undefined,
      onOpenContextMenu: () => undefined,
      onFocusProxy: () => undefined,
    });
    controller.bindRootMouseEvents(root as unknown as HTMLElement);

    // 1. Plain single click resets dragging to false, drag toggles true -> false on mouseup
    root.emit("mousedown", {
      button: 0,
      clientX: 20,
      clientY: 10,
      detail: 1,
      shiftKey: false,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(dragStates[dragStates.length - 1], false);
    win.emit("mousemove", { clientX: 40, clientY: 10, buttons: 1 });
    assert.equal(dragStates[dragStates.length - 1], true);
    win.emit("mouseup", { button: 0 });
    assert.equal(dragStates[dragStates.length - 1], false);

    // 2. BUG-101: Shift+mousedown selects to click point and continues dragging from fixed anchor (1)
    selected.length = 0;
    root.emit("mousedown", {
      button: 0,
      clientX: 30,
      clientY: 10,
      detail: 1,
      shiftKey: true,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.deepEqual(selected, [[1, 30, 10]]);
    win.emit("mousemove", { clientX: 50, clientY: 10, buttons: 1 });
    assert.deepEqual(selected, [[1, 30, 10], [1, 50, 10]]);
    win.emit("mouseup", { button: 0 });
    assert.equal(dragStates[dragStates.length - 1], false);

    // 3. destroy() detaches both mousedown and contextmenu listeners from root
    controller.destroy();
    assert.equal(root.map.get("mousedown")?.length ?? 0, 0);
    assert.equal(root.map.get("contextmenu")?.length ?? 0, 0);
  });
});
