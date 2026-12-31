import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MathPreviewPointerController } from "../../src/editor/mathPreviewPointer";
import { MeasuredGeometry } from "../../src/editor/visual/geometryMap";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";
import { objectMarker } from "../../src/visual/visualTreeModel";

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

interface HarnessOptions {
  doc: string;
  contentFrom: number;
  contentTo: number;
  initialAnchor: number;
  initialHead?: number;
  hasFocus?: boolean;
  readOnly?: boolean;
  composing?: boolean;
  allowScrollbarBypass?: boolean;
  viewportWidth?: number;
  viewportScrollWidth?: number;
  viewportLeft?: number;
  interactive?: boolean;
}

function createPointerHarness(opts: HarnessOptions) {
  const mathSrc = opts.doc.slice(opts.contentFrom, opts.contentTo);
  const tree = buildMathTree(mathSrc);
  const stops = collectCaretStops(tree);

  const rects = new Map<string, MeasuredGeometry["contentRect"]>();
  let cursorX = 0;
  for (const obj of tree.allObjects) {
    rects.set(objectMarker(obj.id), {
      left: cursorX,
      right: cursorX + 20,
      top: 0,
      bottom: 20,
      width: 20,
      height: 20,
      fontPx: 16,
    });
    cursorX += 24;
  }

  const geom: MeasuredGeometry = {
    rects,
    contentRect: {
      left: 0,
      right: Math.max(20, cursorX),
      top: 0,
      bottom: 20,
      width: Math.max(20, cursorX),
      height: 20,
      fontPx: 16,
    },
    baseFontPx: 16,
    scaleX: 1,
    scaleY: 1,
  };

  let state = EditorState.create({
    doc: opts.doc,
    selection: EditorSelection.single(opts.initialAnchor, opts.initialHead ?? opts.initialAnchor),
    extensions: opts.readOnly ? [EditorState.readOnly.of(true)] : [],
  });

  let hasFocus = opts.hasFocus ?? true;
  let focusCalls = 0;
  const dispatches: Array<{
    anchor: number;
    head: number;
    scrollIntoView: boolean | undefined;
    userEvent: string | undefined;
  }> = [];

  const contentDOM = {
    focus: () => {
      focusCalls++;
      hasFocus = true;
    },
  };

  const view = {
    get state() {
      return state;
    },
    get hasFocus() {
      return hasFocus;
    },
    composing: Boolean(opts.composing),
    dom: { isConnected: true },
    contentDOM,
    dispatch(spec: {
      selection?: { anchor: number; head?: number };
      scrollIntoView?: boolean;
      userEvent?: string;
    }) {
      if (spec.selection) {
        const anchor = spec.selection.anchor;
        const head = spec.selection.head ?? anchor;
        state = state.update({ selection: EditorSelection.single(anchor, head) }).state;
        dispatches.push({
          anchor,
          head,
          scrollIntoView: spec.scrollIntoView,
          userEvent: spec.userEvent,
        });
      }
    },
  };

  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const winStub = {
    ...createEventTargetStub(),
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
  };

  const vpLeft = opts.viewportLeft ?? 100;
  const vpWidth = opts.viewportWidth ?? 200;
  const vpScrollWidth = opts.viewportScrollWidth ?? vpWidth;
  const viewportEl = {
    scrollLeft: 0,
    clientWidth: vpWidth,
    scrollWidth: vpScrollWidth,
    getBoundingClientRect: () => mkDomRect(vpLeft, 50, vpWidth, 40),
  };

  const glyphEl = {};
  const canvasEl = {
    contains: (node: unknown) => node === canvasEl || node === glyphEl,
  };

  const hitRootTarget = createEventTargetStub();
  const hitRootEl = {
    ownerDocument: { defaultView: winStub },
    addEventListener: (type: string, fn: (ev: unknown) => void) =>
      hitRootTarget.addEventListener(type, fn),
    removeEventListener: (type: string, fn: (ev: unknown) => void) =>
      hitRootTarget.removeEventListener(type, fn),
  };

  let interactive = opts.interactive ?? true;
  const controller = new MathPreviewPointerController({
    hitRootEl: hitRootEl as unknown as HTMLElement,
    viewportEl: viewportEl as unknown as HTMLElement,
    canvasEl: canvasEl as unknown as HTMLElement,
    allowScrollbarBypass: opts.allowScrollbarBypass ?? false,
    getOriginRect: () => mkDomRect(vpLeft - viewportEl.scrollLeft, 50, 0, 0),
    getContext: () =>
      interactive
        ? {
            view: view as unknown as EditorView,
            tree,
            stops,
            geom,
            contentFrom: opts.contentFrom,
            contentTo: opts.contentTo,
          }
        : null,
  });

  const fireMouseDown = (extra: Partial<{
    button: number;
    clientX: number;
    clientY: number;
    detail: number;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    target: unknown;
  }>) => {
    let prevented = false;
    let stopped = false;
    hitRootTarget.dispatch("mousedown", {
      button: 0,
      clientX: vpLeft,
      clientY: 60,
      detail: 1,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: glyphEl,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      ...extra,
    });
    return { prevented, stopped };
  };

  const fireMouseMove = (clientX: number, clientY = 60, buttons = 1) => {
    winStub.dispatch("mousemove", { clientX, clientY, buttons });
  };

  const fireMouseUp = () => {
    winStub.dispatch("mouseup", {});
  };

  const flushOneRaf = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(16);
  };

  return {
    controller,
    tree,
    stops,
    viewportEl,
    canvasEl,
    glyphEl,
    dispatches,
    getState: () => state,
    getFocusCalls: () => focusCalls,
    setInteractive: (val: boolean) => {
      interactive = val;
    },
    fireMouseDown,
    fireMouseMove,
    fireMouseUp,
    flushOneRaf,
  };
}

describe("MathPreviewPointerController — Click, Drag, Shift, Double/Triple & Host Boundaries", () => {
  it("clicks to position caret without scrolling, prevents default focus loss, and deduplicates repeat clicks", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      hasFocus: true,
    });

    // Click right of `b` (3rd object at local x=48..68 -> vpLeft + 68 = 168)
    const res = h.fireMouseDown({ clientX: 168, clientY: 60 });
    h.fireMouseUp();

    assert.equal(res.prevented, true);
    assert.equal(res.stopped, true);
    assert.equal(h.getFocusCalls(), 0); // Already focused; no redundant focus()
    assert.equal(h.dispatches.length, 1);
    assert.deepEqual(h.dispatches[0], {
      anchor: 6,
      head: 6,
      scrollIntoView: false,
      userEvent: "select.pointer",
    });

    // Repeat click at same spot dispatches nothing
    h.fireMouseDown({ clientX: 168, clientY: 60 });
    h.fireMouseUp();
    assert.equal(h.dispatches.length, 1);

    h.controller.destroy();
  });

  it("restores contentDOM focus when clicking a blurred block preview and bypasses scrollbar hits", () => {
    const h = createPointerHarness({
      doc: "$$\na + b\n$$",
      contentFrom: 2,
      contentTo: 9,
      initialAnchor: 3,
      hasFocus: false,
      allowScrollbarBypass: true,
      viewportWidth: 100,
      viewportScrollWidth: 300,
    });

    // Click on scrollbar (target === viewportEl, outside canvasEl) -> ignored completely
    const sb = h.fireMouseDown({ clientX: 150, clientY: 88, target: h.viewportEl });
    assert.equal(sb.prevented, false);
    assert.equal(sb.stopped, false);
    assert.equal(h.dispatches.length, 0);
    assert.equal(h.getFocusCalls(), 0);

    // Click inside canvasEl -> restores focus and jumps caret cleanly
    const hit = h.fireMouseDown({ clientX: 122, clientY: 60, target: h.glyphEl });
    h.fireMouseUp();
    assert.equal(hit.prevented, true);
    assert.equal(h.getFocusCalls(), 1);
    assert.equal(h.dispatches.length, 1);
    assert.equal(h.dispatches[0].anchor, 5); // `a |+ b` (after trailing space)

    h.controller.destroy();
  });

  it("drag-selects forwards, sweeps back across the fixed anchor, trims math trailing spaces, and auto-scrolls wide viewports", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      viewportWidth: 60,
      viewportScrollWidth: 200,
    });

    // Start between `a` and `+` (local x=22 -> clientX=122 -> stop offset 2 `a |+ b`)
    h.fireMouseDown({ clientX: 122, clientY: 60 });
    assert.equal(h.getState().selection.main.head, 3);

    // Drag left across `a` (clientX=100 -> stop offset 0): selects `"a"` backward (`2 -> 1`)
    h.fireMouseMove(100, 60);
    assert.equal(h.getState().selection.main.anchor, 2);
    assert.equal(h.getState().selection.main.head, 1);
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );

    // Sweep right across the original anchor over `+` (clientX=146 -> stop offset 4):
    // original anchor (2) stays intact so selection is ONLY `"+"` (`3 -> 4`)!
    h.fireMouseMove(146, 60);
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "+"
    );

    // Drag near right viewport edge (vpLeft + vpWidth = 160) -> triggers smooth edge auto-scroll
    h.fireMouseMove(165, 60);
    const prevScroll = h.viewportEl.scrollLeft;
    h.flushOneRaf();
    assert.ok(h.viewportEl.scrollLeft > prevScroll);

    h.fireMouseUp();
    const afterUpScroll = h.viewportEl.scrollLeft;
    h.flushOneRaf();
    assert.equal(h.viewportEl.scrollLeft, afterUpScroll);

    h.controller.destroy();
  });

  it("handles Shift+Click (in-formula aligned & cross-boundary external anchor), double-click, and triple-click", () => {
    // 1. Shift+Click with cursor at `a| + b` (offset 2 = rel 1, inside trailing-space interval of `a`)
    const h = createPointerHarness({
      doc: "pre $a + b$ post",
      contentFrom: 5,
      contentTo: 10,
      initialAnchor: 6, // `a| + b`
    });

    // Shift+Click after `+` (clientX=146 -> stop offset 4) selects ONLY `+`
    h.fireMouseDown({ clientX: 146, clientY: 60, shiftKey: true });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "+"
    );

    // Double-click on `a` (clientX=102) selects `"a"`
    h.fireMouseDown({ clientX: 102, clientY: 60, detail: 2 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );

    // Triple-click expands from `"a"` to `"a + b"`
    h.fireMouseDown({ clientX: 102, clientY: 60, detail: 3 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a + b"
    );
    h.controller.destroy();

    // 2. Cross-boundary Shift+Click preserves anchor outside `[contentFrom, contentTo]`
    const cross = createPointerHarness({
      doc: "pre $a + b$ post",
      contentFrom: 5,
      contentTo: 10,
      initialAnchor: 1, // inside `pre`
      initialHead: 6,
    });
    cross.fireMouseDown({ clientX: 168, clientY: 60, shiftKey: true });
    assert.equal(cross.getState().selection.main.anchor, 1);
    assert.equal(cross.getState().selection.main.head, 10);
    cross.controller.destroy();
  });

  it("ignores non-interactive fallback, readOnly, composing, modifier keys, and non-left clicks", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      interactive: false,
    });
    assert.equal(h.fireMouseDown({ clientX: 168 }).prevented, false);
    assert.equal(h.dispatches.length, 0);

    h.setInteractive(true);
    assert.equal(h.fireMouseDown({ clientX: 168, button: 2 }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, ctrlKey: true }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, metaKey: true }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, altKey: true }).prevented, false);
    assert.equal(h.dispatches.length, 0);
    h.controller.destroy();

    const ro = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      readOnly: true,
    });
    assert.equal(ro.fireMouseDown({ clientX: 168 }).prevented, false);
    ro.controller.destroy();

    const ime = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      composing: true,
    });
    assert.equal(ime.fireMouseDown({ clientX: 168 }).prevented, false);
    ime.controller.destroy();
  });

  it("styles.css enables pointer-events only on interactive non-measuring inline tooltips and text cursor on interactive stages", () => {
    const css = readFileSync(resolve(process.cwd(), "styles.css"), "utf8");
    assert.match(
      css,
      /\.cm-tooltip\.struct-latex-inline-preview-tooltip\.is-interactive:not\(\.is-measuring\)\s*\{[^}]*pointer-events:\s*auto;/
    );
    assert.match(
      css,
      /\.sl-preview-stage\.is-interactive\s+\.sl-preview-canvas\s*\{[^}]*cursor:\s*text;/
    );
  });
});
