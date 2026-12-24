import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { computeCaretRect, hitTestCaretStop } from "../../src/editor/visual/caretGeometry";
import { startDragSession } from "../../src/editor/visual/dragSession";
import {
  getGeometryScale,
  MeasuredGeometry,
  measureElementScale,
  measureVisualGeometry,
  translateMeasuredGeometry,
} from "../../src/editor/visual/geometryMap";
import {
  computeActionPillPosition,
  computeHandleLayerOffset,
  computeOverlayViewportAnchor,
  computeSelectionOverlay,
  getVisibleViewportRect,
  isPointInSelectionOverlay,
  resolveNonOverlappingRowRects,
} from "../../src/editor/visual/selectionGeometry";
import { VisualHandleController } from "../../src/editor/visual/visualHandleController";
import { VisualSelectionOverlay } from "../../src/editor/visual/visualSelectionOverlay";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";
import { collectSelectedVisualRuns } from "../../src/visual/selectionOps";

type ListenerMap = Map<string, Set<(ev: unknown) => void>>;

function createEventTargetStub() {
  const listeners: ListenerMap = new Map();
  return {
    listeners,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
  };
}

function mkDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return this;
    },
  };
}

test("VE-10: measureVisualGeometry normalizes 0.5x and 1.5x CSS scale into identical local CSS coordinates and exact hit-testing", () => {
  const tree = buildMathTree("a+b");
  const stops = collectCaretStops(tree);

  const measureAtScale = (scale: number) => {
    const originX = 120;
    const originY = 80;
    const toViewport = (lx: number, ly: number, lw: number, lh: number): DOMRect =>
      mkDomRect(originX + lx * scale, originY + ly * scale, lw * scale, lh * scale);

    const nodeA = {
      tagName: "MJX-MI",
      children: [],
      classList: ["mjx-sl-o", "mjx-sl-id-1"],
      hasAttribute: () => false,
      getBoundingClientRect: () => toViewport(0, 0, 12, 16),
    };
    const nodePlus = {
      tagName: "MJX-MO",
      children: [],
      classList: ["mjx-sl-o", "mjx-sl-id-2"],
      hasAttribute: () => false,
      getBoundingClientRect: () => toViewport(16, 2, 10, 12),
    };
    const nodeB = {
      tagName: "MJX-MI",
      children: [],
      classList: ["mjx-sl-o", "mjx-sl-id-3"],
      hasAttribute: () => false,
      getBoundingClientRect: () => toViewport(30, 0, 12, 16),
    };
    const container = {
      tagName: "MJX-CONTAINER",
      children: [nodeA, nodePlus, nodeB],
      classList: [],
      hasAttribute: () => false,
      getBoundingClientRect: () => toViewport(0, 0, 42, 16),
    };

    const originEl = {
      getBoundingClientRect: () => mkDomRect(originX, originY, 0, 0),
    } as unknown as HTMLElement;

    const rootEl = {
      offsetWidth: 200,
      offsetHeight: 40,
      ownerDocument: { defaultView: null },
      getBoundingClientRect: () => toViewport(0, 0, 200, 40),
    } as unknown as HTMLElement;

    const mathHost = {
      offsetWidth: 42,
      offsetHeight: 16,
      querySelector: (sel: string) => (sel === "mjx-container" ? container : null),
      querySelectorAll: () => [nodeA, nodePlus, nodeB],
      getBoundingClientRect: () => toViewport(0, 0, 42, 16),
    } as unknown as HTMLElement;

    return {
      geom: measureVisualGeometry(rootEl, mathHost, originEl),
      originRect: mkDomRect(originX, originY, 0, 0),
    };
  };

  const g1 = measureAtScale(1);
  const gHalf = measureAtScale(0.5);
  const gLarge = measureAtScale(1.5);

  assert.deepEqual(getGeometryScale(gHalf.geom), { scaleX: 0.5, scaleY: 0.5 });
  assert.deepEqual(getGeometryScale(gLarge.geom), { scaleX: 1.5, scaleY: 1.5 });

  // Local CSS rects are identical across 0.5x, 1x, and 1.5x
  for (const marker of ["mjx-sl-id-1", "mjx-sl-id-2", "mjx-sl-id-3"]) {
    const r1 = g1.geom.rects.get(marker)!;
    const rHalf = gHalf.geom.rects.get(marker)!;
    const rLarge = gLarge.geom.rects.get(marker)!;
    assert.ok(Math.abs(rHalf.left - r1.left) < 1e-6);
    assert.ok(Math.abs(rHalf.width - r1.width) < 1e-6);
    assert.ok(Math.abs(rLarge.left - r1.left) < 1e-6);
    assert.ok(Math.abs(rLarge.width - r1.width) < 1e-6);
  }

  // Caret rects match identically in local CSS space
  const endStop = stops[stops.length - 1];
  assert.deepEqual(computeCaretRect(endStop, gHalf.geom), computeCaretRect(endStop, g1.geom));
  assert.deepEqual(computeCaretRect(endStop, gLarge.geom), computeCaretRect(endStop, g1.geom));

  // Hit-testing scaled viewport pointer hits exact stop (after `b`, local x = 42)
  const hitHalf = hitTestCaretStop(
    stops,
    gHalf.geom,
    gHalf.originRect,
    120 + 42 * 0.5,
    80 + 8 * 0.5
  );
  const hitLarge = hitTestCaretStop(
    stops,
    gLarge.geom,
    gLarge.originRect,
    120 + 42 * 1.5,
    80 + 8 * 1.5
  );
  assert.equal(stops[hitHalf].offset, 3);
  assert.equal(stops[hitLarge].offset, 3);

  // Scroll translation preserves scale metadata
  const shifted = translateMeasuredGeometry(gHalf.geom, -10, 0);
  assert.deepEqual(getGeometryScale(shifted), { scaleX: 0.5, scaleY: 0.5 });
  assert.equal(shifted.rects.get("mjx-sl-id-1")?.left, -10);

  // Handle layer offset normalizes viewport delta before adding local scrollLeft/clientLeft
  const offHalf = computeHandleLayerOffset(
    { left: 150, top: 100 },
    { left: 100, top: 60, clientLeft: 2, clientTop: 1, scrollLeft: 30, scrollTop: 120 },
    { scaleX: 0.5, scaleY: 0.5 }
  );
  assert.deepEqual(offHalf, { x: (150 - 100) / 0.5 - 2 + 30, y: (100 - 60) / 0.5 - 1 + 120 });

  // Viewport anchor for fixed action pill scales local overlay bounds back to viewport pixels
  const runs = collectSelectedVisualRuns(tree, 0, 3);
  const overlay = computeSelectionOverlay(runs, stops, 0, 3, gHalf.geom);
  assert.ok(overlay);
  const anchorHalf = computeOverlayViewportAnchor(
    gHalf.originRect,
    overlay,
    null,
    true,
    gHalf.originRect,
    getGeometryScale(gHalf.geom)
  );
  assert.ok(Math.abs(anchorHalf.left - (120 + overlay.bounds.left * 0.5)) < 1e-6);
  assert.ok(Math.abs(anchorHalf.right - (120 + (overlay.bounds.left + overlay.bounds.width) * 0.5)) < 1e-6);

  // Selection overlay hit-testing uses scale
  assert.equal(
    isPointInSelectionOverlay(overlay, gHalf.originRect, 120 + 20 * 0.5, 80 + 8 * 0.5, 2, {
      scaleX: 0.5,
      scaleY: 0.5,
    }),
    true
  );
  assert.equal(
    isPointInSelectionOverlay(overlay, gHalf.originRect, 120 + 60 * 0.5, 80 + 8 * 0.5, 2, {
      scaleX: 0.5,
      scaleY: 0.5,
    }),
    false
  );
});

test("VE-10: measureElementScale snaps 1x subpixel offsetWidth jitter and prefers offsetParent for inline widgets", () => {
  const inlineParent = {
    offsetWidth: 600,
    offsetHeight: 400,
    getBoundingClientRect: () => mkDomRect(0, 0, 900, 600),
  } as unknown as HTMLElement;
  const inlineWidget = {
    offsetWidth: 10,
    offsetHeight: 16,
    offsetParent: inlineParent,
    getBoundingClientRect: () => mkDomRect(0, 0, 15.6, 24),
  } as unknown as HTMLElement;
  const fakeWin = {
    getComputedStyle: () => ({ display: "inline" }),
  } as unknown as Window;
  assert.deepEqual(measureElementScale(inlineWidget, inlineWidget, fakeWin), {
    scaleX: 1.5,
    scaleY: 1.5,
  });

  // At 1x scale, small subpixel rounding (10.4 vs offsetWidth 10) snaps cleanly to 1
  const jitterEl = {
    offsetWidth: 10,
    offsetHeight: 16,
    getBoundingClientRect: () => mkDomRect(0, 0, 10.4, 16.3),
  } as unknown as HTMLElement;
  assert.deepEqual(measureElementScale(jitterEl, jitterEl, null), { scaleX: 1, scaleY: 1 });
});

test("VE-18: resolveNonOverlappingRowRects preserves same-row horizontally disjoint segments and anchor order", () => {
  // Left segment (top=10) and right segment (top=8, slightly higher) on the same horizontal band
  const leftSeg = { left: 0, top: 10, width: 40, height: 16 };
  const rightSeg = { left: 60, top: 8, width: 40, height: 16 };
  const resolved = resolveNonOverlappingRowRects([leftSeg, rightSeg]);

  assert.equal(resolved.length, 2);
  // Original logical order preserved (left first, right second) and heights untouched
  assert.deepEqual(resolved[0], leftSeg);
  assert.deepEqual(resolved[1], rightSeg);

  // Vertically overlapping rows with horizontal intersection are still trimmed cleanly
  const row1Left = { left: 0, top: 0, width: 40, height: 22 };
  const row1Right = { left: 60, top: 0, width: 40, height: 22 };
  const row2Full = { left: 0, top: 18, width: 100, height: 22 };
  const multi = resolveNonOverlappingRowRects([row1Left, row1Right, row2Full]);
  assert.ok(multi[0].top + multi[0].height <= multi[2].top + 1e-6);
  assert.ok(multi[1].top + multi[1].height <= multi[2].top + 1e-6);
});

test("VE-12: getVisibleViewportRect and computeActionPillPosition clamp pill above mobile soft keyboard", () => {
  // Full screen 390x844, but soft keyboard shrinks visualViewport to 390x420
  const vp = getVisibleViewportRect({
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: { offsetLeft: 0, offsetTop: 20, width: 390, height: 420 } as VisualViewport,
  });
  assert.deepEqual(vp, { left: 0, top: 20, width: 390, height: 420 });

  // Anchor near bottom of visible viewport (would fall behind keyboard without visualViewport)
  const posBelow = computeActionPillPosition(
    { left: 100, right: 180, top: 24, bottom: 44 },
    200,
    32,
    vp.width,
    vp.height,
    8,
    10,
    30,
    vp.left,
    vp.top
  );
  assert.equal(posBelow.placement, "below");
  assert.ok(posBelow.top >= vp.top + 8);
  assert.ok(posBelow.top + 32 <= vp.top + vp.height - 8);

  // Anchor pushed below keyboard bottom -> clamped into visible viewport above keyboard
  const posClamped = computeActionPillPosition(
    { left: 100, right: 180, top: 520, bottom: 540 },
    200,
    32,
    vp.width,
    vp.height,
    8,
    10,
    30,
    vp.left,
    vp.top
  );
  assert.equal(posClamped.top, vp.top + vp.height - 32 - 8);

  // Fallback when visualViewport is unavailable
  const fallback = getVisibleViewportRect({
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: null,
  });
  assert.deepEqual(fallback, { left: 0, top: 0, width: 390, height: 844 });
});

test("VE-14: touchcancel and window blur cancel caret/edge handle drags without toggling action pill", () => {
  const winStub = createEventTargetStub();
  const caretHandleStub = createEventTargetStub();
  const startHandleStub = createEventTargetStub();
  const endHandleStub = createEventTargetStub();

  let toggleCaretCalls = 0;
  let showSelectionPillCalls = 0;
  let focusCalls = 0;

  const controller = new VisualHandleController({
    getWindow: () => winStub as unknown as Window,
    getRootRect: () => mkDomRect(0, 0, 100, 30),
    getLastTouchAt: () => 0,
    markTouch: () => {},
    syntheticMouseGuardMs: 700,
    isHandleNode: () => false,
    getLastCaretRect: () => ({ left: 10, top: 5, width: 1.5, height: 16 }),
    getLastOverlay: () => ({
      rects: [{ left: 0, top: 0, width: 40, height: 16 }],
      startAnchor: { x: 0, y: 16 },
      endAnchor: { x: 40, y: 16 },
      bounds: { left: 0, top: 0, width: 40, height: 16 },
    }),
    getSelectionRange: () => ({ anchor: 0, head: 2, from: 0, to: 2 }),
    getHeadRelPos: () => 0,
    isEmptyRegion: () => false,
    hitStopOffset: () => 0,
    dispatchCollapsed: () => {},
    selectToPoint: () => {},
    selectAllAtPoint: () => {},
    selectObjectAtPoint: () => {},
    onDragStateChanged: () => {},
    onMousePointerDown: () => {},
    onCaretHandleDragStart: () => {},
    onEdgeHandleDragStart: () => {},
    onHideActionPill: () => {},
    onToggleCaretPill: () => {
      toggleCaretCalls++;
    },
    onShowSelectionPillIfSelected: () => {
      showSelectionPillCalls++;
    },
    onOpenContextMenu: () => {},
    onFocusProxy: () => {
      focusCalls++;
    },
  });

  controller.bindHandles(
    caretHandleStub as unknown as HTMLElement,
    startHandleStub as unknown as HTMLElement,
    endHandleStub as unknown as HTMLElement
  );

  // 1. Caret handle touchstart -> touchcancel => must NOT toggle pill or focus proxy
  caretHandleStub.dispatch("touchstart", {
    touches: [{ identifier: 1, clientX: 10, clientY: 20 }],
    preventDefault() {},
    stopPropagation() {},
  });
  winStub.dispatch("touchcancel", { touches: [] });
  assert.equal(toggleCaretCalls, 0);
  assert.equal(focusCalls, 0);

  // 2. Caret handle touchstart -> window blur => must NOT toggle pill
  caretHandleStub.dispatch("touchstart", {
    touches: [{ identifier: 2, clientX: 10, clientY: 20 }],
    preventDefault() {},
    stopPropagation() {},
  });
  winStub.dispatch("blur", {});
  assert.equal(toggleCaretCalls, 0);
  assert.equal(winStub.listeners.get("blur")?.size ?? 0, 0);

  // 3. Normal caret handle tap (touchend without move) => DOES toggle pill
  caretHandleStub.dispatch("touchstart", {
    touches: [{ identifier: 3, clientX: 10, clientY: 20 }],
    preventDefault() {},
    stopPropagation() {},
  });
  winStub.dispatch("touchend", { touches: [] });
  assert.equal(toggleCaretCalls, 1);
  assert.equal(focusCalls, 1);

  // 4. Edge handle touchcancel => must NOT show selection pill
  startHandleStub.dispatch("touchstart", {
    touches: [{ identifier: 4, clientX: 0, clientY: 16 }],
    preventDefault() {},
    stopPropagation() {},
  });
  winStub.dispatch("touchcancel", { touches: [] });
  assert.equal(showSelectionPillCalls, 0);

  // 5. Direct startDragSession touch blur cancellation cleans up listeners
  let endArgs: [boolean, boolean] | null = null;
  startDragSession({
    win: winStub as unknown as Window,
    mode: "touch",
    startX: 0,
    startY: 0,
    onMove: () => {},
    onEnd: (didMove, cancelled) => {
      endArgs = [didMove, cancelled];
    },
  });
  winStub.dispatch("blur", {});
  assert.deepEqual(endArgs, [false, true]);
  assert.equal(winStub.listeners.get("touchmove")?.size ?? 0, 0);
});

test("VE-15: mobile double-tap on already-selected object opens action pill immediately without stale pendingPillOnSync", () => {
  // Minimal DOM global shims for Obsidian's `createSpan` / `createDiv`
  const makeFakeEl = (): HTMLElement => {
    const evTarget = createEventTargetStub();
    const classes = new Set<string>();
    const children: HTMLElement[] = [];
    const el = {
      isConnected: true,
      parentNode: null as HTMLElement | null,
      style: { transform: "" },
      classList: {
        add: (...c: string[]) => c.forEach((x) => classes.add(x)),
        remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
        toggle: (c: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains: (c: string) => classes.has(c),
      },
      ownerDocument: {
        defaultView: {
          ...createEventTargetStub(),
          setTimeout: globalThis.setTimeout.bind(globalThis),
          clearTimeout: globalThis.clearTimeout.bind(globalThis),
        },
      },
      contains: (node: unknown) => node === el || children.includes(node as HTMLElement),
      appendChild: (child: HTMLElement) => {
        children.push(child);
        (child as unknown as { parentNode: HTMLElement }).parentNode = el as unknown as HTMLElement;
        return child;
      },
      replaceChildren: () => {
        children.length = 0;
      },
      remove: () => {},
      createSpan: () => makeFakeEl(),
      createDiv: () => makeFakeEl(),
      getBoundingClientRect: () => mkDomRect(100, 100, 40, 20),
      addEventListener: (type: string, fn: (ev: unknown) => void) => evTarget.addEventListener(type, fn),
      removeEventListener: (type: string, fn: (ev: unknown) => void) => evTarget.removeEventListener(type, fn),
      dispatch: (type: string, ev: unknown) => evTarget.dispatch(type, ev),
    };
    return el as unknown as HTMLElement;
  };

  const prevCreateSpan = (globalThis as Record<string, unknown>).createSpan;
  const prevCreateDiv = (globalThis as Record<string, unknown>).createDiv;
  (globalThis as Record<string, unknown>).createSpan = () => makeFakeEl();
  (globalThis as Record<string, unknown>).createDiv = () => makeFakeEl();

  try {
    const docText = "$x$";
    const state = EditorState.create({ doc: docText, selection: { anchor: 1, head: 2 } });
    const region = {
      blockFrom: 0,
      blockTo: 3,
      contentFrom: 1,
      contentTo: 2,
      isBlock: false,
      isClosed: true,
    };
    const tree = buildMathTree("x");
    const stops = collectCaretStops(tree);
    const geom: MeasuredGeometry = {
      baseFontPx: 16,
      scaleX: 1,
      scaleY: 1,
      contentRect: { left: 0, right: 12, top: 0, bottom: 16, width: 12, height: 16, fontPx: 16 },
      rects: new Map([
        ["mjx-sl-id-1", { left: 0, right: 12, top: 0, bottom: 16, width: 12, height: 16, fontPx: 16 }],
      ]),
    };

    let dispatchCount = 0;
    let showPillCalls = 0;
    const fakeView = {
      state,
      dispatch: () => {
        dispatchCount++;
      },
    } as unknown as EditorView;

    const root = makeFakeEl();
    const overlay = new VisualSelectionOverlay(root, {
      getView: () => fakeView,
      getRegion: () => region,
      getStops: () => stops,
      // `x` (0..1) is ALREADY selected!
      getSelectionRange: () => ({ anchor: 0, head: 1, from: 0, to: 1 }),
      getParseAmbiguousBars: () => false,
      isMobile: () => true,
      ensureGeometry: () => geom,
      focusProxy: () => {},
      markWantsFocus: () => {},
      openContextMenu: () => {},
      showActionPill: () => {
        showPillCalls++;
      },
      repositionActionPill: () => {},
      hideActionPill: () => {},
      isActionPillVisible: () => false,
    });

    // Initial sync establishes lastOverlay for the selected `x`
    overlay.syncVisual({ left: 12, top: 0, width: 1.5, height: 16 }, geom);
    assert.equal(showPillCalls, 0);

    // Simulate mobile double-tap on `x` (two quick touchstart/touchend cycles on `root`)
    const rootWithDispatch = root as unknown as { dispatch: (type: string, ev: unknown) => void };
    const fireTap = (id: number) => {
      rootWithDispatch.dispatch("touchstart", {
        target: root,
        touches: [{ identifier: id, clientX: 105, clientY: 108 }],
        preventDefault() {},
        stopPropagation() {},
      });
      rootWithDispatch.dispatch("touchend", {
        target: root,
        touches: [],
        changedTouches: [{ identifier: id, clientX: 105, clientY: 108 }],
        preventDefault() {},
        stopPropagation() {},
      });
    };

    fireTap(1);
    const dispatchesAfterFirstTap = dispatchCount;
    fireTap(2);

    // Second tap triggers double-tap: pill opens immediately WITHOUT a redundant selection dispatch!
    assert.equal(showPillCalls, 1);
    assert.equal(dispatchCount, dispatchesAfterFirstTap);

    // Subsequent unrelated syncVisual must NOT re-open the pill (no stale pendingPillOnSync)
    overlay.syncVisual({ left: 12, top: 0, width: 1.5, height: 16 }, geom);
    assert.equal(showPillCalls, 1);

    overlay.destroy();
  } finally {
    (globalThis as Record<string, unknown>).createSpan = prevCreateSpan;
    (globalThis as Record<string, unknown>).createDiv = prevCreateDiv;
  }
});

test("S-22b: styles.css places .sl-visual-action-pill strictly above .sl-visual-handle-layer", () => {
  const css = readFileSync(resolve(process.cwd(), "styles.css"), "utf8");
  const handleMatch = css.match(/\.sl-visual-handle-layer\s*\{[^}]*z-index:\s*(\d+)\s*;/);
  const pillMatch = css.match(/\.sl-visual-action-pill\s*\{[^}]*z-index:\s*(\d+)\s*;/);
  assert.ok(handleMatch, "expected numeric z-index on .sl-visual-handle-layer");
  assert.ok(pillMatch, "expected explicit numeric z-index on .sl-visual-action-pill");
  assert.ok(
    Number(pillMatch[1]) > Number(handleMatch[1]),
    `expected pill z-index (${pillMatch[1]}) > handle layer z-index (${handleMatch[1]})`
  );
});
