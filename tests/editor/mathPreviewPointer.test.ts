import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { InlinePreviewTooltipController } from "../../src/editor/inlineMathPreviewView";
import { syncPreviewOverlay } from "../../src/editor/mathPreviewOverlay";
import { MathPreviewPointerController } from "../../src/editor/mathPreviewPointer";
import { MathPreviewStage } from "../../src/editor/mathPreviewStage";
import {
  clearTabstopsEffect,
  hasActiveTabstops,
  setTabstopsEffect,
  tabstopField,
} from "../../src/editor/tabstopField";
import { setVimModeEffect, vimModeField, VimModeState } from "../../src/editor/vimMode";
import { MeasuredGeometry } from "../../src/editor/visual/geometryMap";
import { VisualRenderMathJaxDeps } from "../../src/editor/visual/visualRenderController";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";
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
  vimMode?: VimModeState;
  installTabstops?: boolean;
  allowScrollbarBypass?: boolean;
  allowInteraction?: boolean;
  viewportWidth?: number;
  viewportScrollWidth?: number;
  viewportLeft?: number;
  viewportClientHeight?: number;
  viewportClientTop?: number;
  viewportRectHeight?: number;
  scrollDomHeight?: number;
  scrollDomScrollHeight?: number;
  scrollDomTop?: number;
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

  const extensions = [];
  if (opts.readOnly) extensions.push(EditorState.readOnly.of(true));
  if (opts.vimMode !== undefined) extensions.push(vimModeField);
  if (opts.installTabstops) extensions.push(tabstopField);

  let state = EditorState.create({
    doc: opts.doc,
    selection: EditorSelection.single(opts.initialAnchor, opts.initialHead ?? opts.initialAnchor),
    extensions,
  });
  if (opts.vimMode && opts.vimMode !== "off") {
    state = state.update({ effects: setVimModeEffect.of(opts.vimMode) }).state;
  }

  let hasFocus = opts.hasFocus ?? true;
  let focusCalls = 0;
  const dispatches: Array<{
    anchor?: number;
    head?: number;
    effects?: readonly StateEffect<unknown>[];
    scrollIntoView: boolean | undefined;
    userEvent: string | undefined;
  }> = [];

  const scrollDOM = {
    scrollTop: 40,
    clientHeight: opts.scrollDomHeight ?? 120,
    scrollHeight: opts.scrollDomScrollHeight ?? 400,
    getBoundingClientRect: () =>
      mkDomRect(0, opts.scrollDomTop ?? 0, 400, opts.scrollDomHeight ?? 120),
  };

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
    scrollDOM,
    contentDOM,
    dispatch(spec: {
      selection?: { anchor: number; head?: number };
      effects?: StateEffect<unknown> | readonly StateEffect<unknown>[];
      scrollIntoView?: boolean;
      userEvent?: string;
    }) {
      const effects = spec.effects
        ? Array.isArray(spec.effects)
          ? spec.effects
          : [spec.effects]
        : undefined;
      state = state.update({
        ...(spec.selection
          ? { selection: EditorSelection.single(spec.selection.anchor, spec.selection.head ?? spec.selection.anchor) }
          : {}),
        ...(effects ? { effects } : {}),
      }).state;
      dispatches.push({
        anchor: spec.selection?.anchor,
        head: spec.selection ? (spec.selection.head ?? spec.selection.anchor) : undefined,
        effects,
        scrollIntoView: spec.scrollIntoView,
        userEvent: spec.userEvent,
      });
    },
  };

  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const winStub = {
    ...createEventTargetStub(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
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
  const vpRectHeight = opts.viewportRectHeight ?? 40;
  const viewportEl = {
    scrollLeft: 0,
    clientWidth: vpWidth,
    scrollWidth: vpScrollWidth,
    clientHeight: opts.viewportClientHeight ?? vpRectHeight,
    clientTop: opts.viewportClientTop ?? 0,
    getBoundingClientRect: () => mkDomRect(vpLeft, 50, vpWidth, vpRectHeight),
  };

  const glyphEl = {};
  const canvasEl = {
    contains: (node: unknown) => node === canvasEl || node === glyphEl,
  };

  const hitRootTarget = createEventTargetStub();
  const hitRootEl = {
    ownerDocument: { defaultView: winStub },
    addEventListener: (type: string, fn: (ev: unknown) => void) => hitRootTarget.addEventListener(type, fn),
    removeEventListener: (type: string, fn: (ev: unknown) => void) => hitRootTarget.removeEventListener(type, fn),
  };

  let interactive = opts.interactive ?? true;
  let allowInteraction = opts.allowInteraction ?? true;
  let measureCalls = 0;
  const controller = new MathPreviewPointerController({
    hitRootEl: hitRootEl as unknown as HTMLElement,
    viewportEl: viewportEl as unknown as HTMLElement,
    canvasEl: canvasEl as unknown as HTMLElement,
    allowScrollbarBypass: opts.allowScrollbarBypass ?? false,
    getOriginRect: () => mkDomRect(vpLeft - viewportEl.scrollLeft, 50, 0, 0),
    getContext: (allowMeasure) => {
      if (allowMeasure) measureCalls++;
      return interactive
        ? {
            view: view as unknown as EditorView,
            tree,
            stops,
            geom,
            contentFrom: opts.contentFrom,
            contentTo: opts.contentTo,
            allowInteraction,
          }
        : null;
    },
  });

  const fireMouseDown = (
    extra: Partial<{
      button: number;
      clientX: number;
      clientY: number;
      detail: number;
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
      target: unknown;
    }>
  ) => {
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

  const fireMouseUp = (button = 0) => {
    winStub.dispatch("mouseup", { button });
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
    scrollDOM,
    canvasEl,
    glyphEl,
    hitRootTarget,
    winStub,
    dispatches,
    getState: () => state,
    setState: (next: EditorState) => {
      state = next;
    },
    getFocusCalls: () => focusCalls,
    getMeasureCalls: () => measureCalls,
    setInteractive: (val: boolean) => {
      interactive = val;
    },
    setAllowInteraction: (val: boolean) => {
      allowInteraction = val;
    },
    fireMouseDown,
    fireMouseMove,
    fireMouseUp,
    flushOneRaf,
  };
}

interface StageClassList {
  length: number;
  [index: number]: string;
  add: (...c: string[]) => void;
  remove: (...c: string[]) => void;
  toggle: (c: string, force?: boolean) => void;
  contains: (c: string) => boolean;
  [Symbol.iterator]: () => IterableIterator<string>;
}

interface StageMockEl {
  tagName: string;
  className: string;
  textContent: string;
  isConnected: boolean;
  offsetWidth: number;
  offsetHeight: number;
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  scrollWidth: number;
  clientHeight: number;
  clientTop: number;
  children: StageMockEl[];
  parentNode: StageMockEl | null;
  style: {
    fontSize: string;
    transform: string;
    width: string;
    height: string;
    props: Map<string, string>;
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  classList: StageClassList;
  addClass: (c: string) => void;
  removeClass: (c: string) => void;
  createDiv: (info?: { cls?: string; attr?: Record<string, string> }) => StageMockEl;
  createSpan: (info?: { cls?: string; text?: string; attr?: Record<string, string> }) => StageMockEl;
  appendChild: (child: StageMockEl) => StageMockEl;
  replaceChildren: (...nodes: StageMockEl[]) => void;
  remove: () => void;
  contains: (node: unknown) => boolean;
  querySelector: (sel: string) => StageMockEl | null;
  querySelectorAll: (sel: string) => StageMockEl[];
  hasAttribute: () => boolean;
  getClientRects: () => DOMRect[];
  getBoundingClientRect: () => DOMRect;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  dispatch: (type: string, ev: unknown) => void;
  ownerDocument: { defaultView: unknown };
}

function makeStageEl(
  ownerWin: unknown,
  tag = "DIV",
  cls = "",
  rect: DOMRect = mkDomRect(100, 50, 200, 24)
): StageMockEl {
  const classes: string[] = cls ? cls.split(/\s+/).filter(Boolean) : [];
  const syncList = (list: StageClassList) => {
    for (let i = 0; i < list.length; i++) delete list[i];
    list.length = classes.length;
    for (let i = 0; i < classes.length; i++) list[i] = classes[i];
  };
  const classList: StageClassList = {
    length: 0,
    add: (...c: string[]) => {
      for (const x of c) {
        if (!classes.includes(x)) classes.push(x);
      }
      syncList(classList);
    },
    remove: (...c: string[]) => {
      for (const x of c) {
        const idx = classes.indexOf(x);
        if (idx >= 0) classes.splice(idx, 1);
      }
      syncList(classList);
    },
    toggle: (c: string, force?: boolean) => {
      const has = classes.includes(c);
      const want = force === undefined ? !has : force;
      if (want && !has) classes.push(c);
      else if (!want && has) classes.splice(classes.indexOf(c), 1);
      syncList(classList);
    },
    contains: (c: string) => classes.includes(c),
    [Symbol.iterator]: () => classes.values(),
  };
  syncList(classList);
  const target = createEventTargetStub();
  const props = new Map<string, string>();
  const el: StageMockEl = {
    tagName: tag.toUpperCase(),
    className: cls,
    textContent: "",
    isConnected: true,
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: rect.width,
    scrollWidth: rect.width,
    clientHeight: rect.height,
    clientTop: 0,
    children: [],
    parentNode: null,
    style: {
      fontSize: "",
      transform: "",
      width: "",
      height: "",
      props,
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      removeProperty: (k: string) => {
        props.delete(k);
      },
    },
    classList,
    addClass: (c: string) => classList.add(c),
    removeClass: (c: string) => classList.remove(c),
    createDiv: (info?: { cls?: string }) => {
      const child = makeStageEl(ownerWin, "DIV", info?.cls ?? "", rect);
      el.appendChild(child);
      return child;
    },
    createSpan: (info?: { cls?: string; text?: string }) => {
      const child = makeStageEl(ownerWin, "SPAN", info?.cls ?? "", rect);
      if (info?.text) child.textContent = info.text;
      el.appendChild(child);
      return child;
    },
    appendChild: (child: StageMockEl) => {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    replaceChildren: (...nodes: StageMockEl[]) => {
      el.children.length = 0;
      for (const n of nodes) el.appendChild(n);
    },
    remove: () => {
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      }
    },
    contains: (node: unknown) => node === el || el.children.some((c) => c.contains(node)),
    querySelector: (sel: string): StageMockEl | null => {
      const matches = el.querySelectorAll(sel);
      return matches[0] ?? null;
    },
    querySelectorAll: (sel: string): StageMockEl[] => {
      const out: StageMockEl[] = [];
      const visit = (node: StageMockEl) => {
        for (const c of node.children) {
          const hit =
            (sel === "mjx-container" && c.tagName === "MJX-CONTAINER") ||
            (sel === "mjx-merror" && c.tagName === "MJX-MERROR") ||
            (sel.includes(".mjx-sl-o") && c.classList.contains("mjx-sl-o"));
          if (hit) out.push(c);
          visit(c);
        }
      };
      visit(el);
      return out;
    },
    hasAttribute: () => false,
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    addEventListener: (type: string, fn: (ev: unknown) => void) => target.addEventListener(type, fn),
    removeEventListener: (type: string, fn: (ev: unknown) => void) => target.removeEventListener(type, fn),
    dispatch: (type: string, ev: unknown) => target.dispatch(type, ev),
    ownerDocument: { defaultView: ownerWin },
  };
  return el;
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

    const res = h.fireMouseDown({ clientX: 168, clientY: 60 });
    h.fireMouseUp();

    assert.equal(res.prevented, true);
    assert.equal(res.stopped, true);
    assert.equal(h.getFocusCalls(), 0);
    assert.equal(h.dispatches.length, 1);
    assert.deepEqual(h.dispatches[0], {
      anchor: 6,
      head: 6,
      effects: undefined,
      scrollIntoView: false,
      userEvent: "select.pointer",
    });

    // Repeat click at same spot dispatches nothing when no tabstops active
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

    // Overlay scrollbar fallback: target === viewportEl outside canvasEl -> ignored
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
    assert.equal(h.dispatches[0].anchor, 5);

    h.controller.destroy();
  });

  it("BUG-85: drag-selects forwards, coalesces moves via rAF, sweeps back across anchor, auto-scrolls, and flushes pendingMove on mouseup", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      viewportWidth: 60,
      viewportScrollWidth: 200,
    });

    h.fireMouseDown({ clientX: 122, clientY: 60 });
    assert.equal(h.getState().selection.main.head, 3);

    // Leading move delivers immediately (`"a"` backward `2 -> 1`)
    h.fireMouseMove(100, 60);
    assert.equal(h.getState().selection.main.anchor, 2);
    assert.equal(h.getState().selection.main.head, 1);
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );

    // Same-frame sweep over `+` coalesces until next rAF
    h.fireMouseMove(146, 60);
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );
    h.flushOneRaf();
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "+"
    );

    // Drag near right viewport edge -> rAF delivers move & arms edge auto-scroll; next rAF scrolls
    h.fireMouseMove(165, 60);
    h.flushOneRaf();
    const prevScroll = h.viewportEl.scrollLeft;
    h.flushOneRaf();
    assert.ok(h.viewportEl.scrollLeft > prevScroll);

    // Move back to `a` (accounting for auto-scroll offset) right before mouseup -> flushed synchronously on mouseup
    h.fireMouseMove(100 - h.viewportEl.scrollLeft, 60);
    h.fireMouseUp();
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );
    const afterUpScroll = h.viewportEl.scrollLeft;
    h.flushOneRaf();
    assert.equal(h.viewportEl.scrollLeft, afterUpScroll);

    h.controller.destroy();
  });

  it("BUG-101: Shift+mousedown extends selection and continues dragging smoothly for both in-formula and external anchors", () => {
    const h = createPointerHarness({
      doc: "pre $a + b$ post",
      contentFrom: 5,
      contentTo: 10,
      initialAnchor: 6, // `a| + b`
    });

    // Shift+mousedown after `+` selects `+`, and keeping mouse held drags to `+ b` then back to `a`
    h.fireMouseDown({ clientX: 146, clientY: 60, shiftKey: true });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "+"
    );
    assert.equal(h.controller.isPointerInteracting(), true);

    h.fireMouseMove(168, 60);
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "+ b"
    );
    h.flushOneRaf();
    h.fireMouseMove(100, 60);
    h.flushOneRaf();
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );
    h.fireMouseUp();
    assert.equal(h.controller.isPointerInteracting(), false);

    // Double-click selects `a`, triple-click on `a` expands to `a + b`
    h.fireMouseDown({ clientX: 102, clientY: 60, detail: 2 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );
    h.fireMouseDown({ clientX: 102, clientY: 60, detail: 3 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a + b"
    );
    h.controller.destroy();

    // Cross-boundary Shift+mousedown preserves external anchor (1) AND extends on drag
    const cross = createPointerHarness({
      doc: "pre $a + b$ post",
      contentFrom: 5,
      contentTo: 10,
      initialAnchor: 1,
      initialHead: 6,
    });
    cross.fireMouseDown({ clientX: 146, clientY: 60, shiftKey: true });
    assert.equal(cross.getState().selection.main.anchor, 1);
    assert.equal(cross.getState().selection.main.head, 9);
    cross.fireMouseMove(168, 60);
    assert.equal(cross.getState().selection.main.anchor, 1);
    assert.equal(cross.getState().selection.main.head, 10);
    cross.fireMouseUp();
    cross.controller.destroy();
  });

  it("BUG-36 & BUG-64: canInteract() enforces Vim command mode, allowInteraction, readOnly, composing, and does not force measure", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      vimMode: "insert",
    });
    assert.equal(h.controller.canInteract(), true);
    assert.equal(h.getMeasureCalls(), 0); // allowMeasure=false in canInteract()

    // Entering Vim command mode disables canInteract() and ignores mousedown
    h.setState(h.getState().update({ effects: setVimModeEffect.of("command") }).state);
    assert.equal(h.controller.canInteract(), false);
    assert.equal(h.fireMouseDown({ clientX: 168 }).prevented, false);
    assert.equal(h.dispatches.length, 0);

    // Back to insert mode, allowInteraction=false disables interaction (BUG-37)
    h.setState(h.getState().update({ effects: setVimModeEffect.of("insert") }).state);
    assert.equal(h.controller.canInteract(), true);
    h.setAllowInteraction(false);
    assert.equal(h.controller.canInteract(), false);
    assert.equal(h.fireMouseDown({ clientX: 168 }).prevented, false);

    // Non-interactive, modifiers, non-left clicks, readOnly, composing all ignored
    h.setAllowInteraction(true);
    h.setInteractive(false);
    assert.equal(h.controller.canInteract(), false);
    assert.equal(h.fireMouseDown({ clientX: 168 }).prevented, false);
    h.setInteractive(true);
    assert.equal(h.fireMouseDown({ clientX: 168, button: 2 }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, ctrlKey: true }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, metaKey: true }).prevented, false);
    assert.equal(h.fireMouseDown({ clientX: 168, altKey: true }).prevented, false);
    h.controller.destroy();

    const ro = createPointerHarness({ doc: "$a + b$", contentFrom: 1, contentTo: 6, initialAnchor: 1, readOnly: true });
    assert.equal(ro.controller.canInteract(), false);
    assert.equal(ro.fireMouseDown({ clientX: 168 }).prevented, false);
    ro.controller.destroy();

    const ime = createPointerHarness({ doc: "$a + b$", contentFrom: 1, contentTo: 6, initialAnchor: 1, composing: true });
    assert.equal(ime.controller.canInteract(), false);
    assert.equal(ime.fireMouseDown({ clientX: 168 }).prevented, false);
    ime.controller.destroy();
  });

  it("BUG-65: clicking the same caret position still dispatches clearTabstopsEffect when tabstops are active", () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 6, // already right of `b`
      installTabstops: true,
    });
    h.setState(
      h.getState().update({
        effects: setTabstopsEffect.of({
          scopeFrom: 1,
          scopeTo: 6,
          stops: [{ pos: 4, expectForward: false }],
        }),
      }).state
    );
    assert.equal(hasActiveTabstops(h.getState()), true);

    // Click at exact same caret stop (offset 6)
    h.fireMouseDown({ clientX: 168, clientY: 60 });
    h.fireMouseUp();
    assert.equal(h.dispatches.length, 1);
    assert.equal(h.dispatches[0].anchor, undefined);
    assert.equal(h.dispatches[0].userEvent, "select.pointer");
    assert.equal(h.dispatches[0].scrollIntoView, false);
    assert.equal(h.dispatches[0].effects?.some((e) => e.is(clearTabstopsEffect)), true);
    assert.equal(hasActiveTabstops(h.getState()), false);

    // Clicking same spot again now deduplicates cleanly
    h.fireMouseDown({ clientX: 168, clientY: 60 });
    h.fireMouseUp();
    assert.equal(h.dispatches.length, 1);
    h.controller.destroy();
  });

  it("BUG-84: tall block preview drags auto-scroll view.scrollDOM vertically, while inline previews do not", () => {
    const block = createPointerHarness({
      doc: "$$\na + b\n$$",
      contentFrom: 2,
      contentTo: 9,
      initialAnchor: 3,
      allowScrollbarBypass: true,
      scrollDomHeight: 120,
      scrollDomScrollHeight: 400,
      scrollDomTop: 0,
    });
    block.fireMouseDown({ clientX: 122, clientY: 60 });
    // Drag near bottom edge of scrollDOM (top=0, bottom=120 -> y=115)
    block.fireMouseMove(146, 115);
    const prevTop = block.scrollDOM.scrollTop;
    block.flushOneRaf();
    assert.ok(block.scrollDOM.scrollTop > prevTop);
    block.fireMouseUp();
    block.controller.destroy();

    const inline = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      allowScrollbarBypass: false,
      scrollDomHeight: 120,
      scrollDomScrollHeight: 400,
    });
    inline.fireMouseDown({ clientX: 122, clientY: 60 });
    inline.fireMouseMove(146, 115);
    const inlineTop = inline.scrollDOM.scrollTop;
    inline.flushOneRaf();
    assert.equal(inline.scrollDOM.scrollTop, inlineTop);
    inline.fireMouseUp();
    inline.controller.destroy();
  });

  it("BUG-100: classic horizontal scrollbar uses clientHeight geometry rather than false-rejecting viewport baseline gaps", () => {
    const h = createPointerHarness({
      doc: "$$\na + b\n$$",
      contentFrom: 2,
      contentTo: 9,
      initialAnchor: 3,
      allowScrollbarBypass: true,
      viewportWidth: 100,
      viewportScrollWidth: 300,
      viewportRectHeight: 40,
      viewportClientHeight: 24, // 16px classic horizontal scrollbar at y in [74, 90)
      viewportClientTop: 0,
    });

    // Click at y=70 (< 50 + 24 = 74) even on viewportEl outside canvasEl -> NOT scrollbar!
    const aboveTrack = h.fireMouseDown({ clientX: 122, clientY: 70, target: h.viewportEl });
    h.fireMouseUp();
    assert.equal(aboveTrack.prevented, true);
    assert.equal(h.dispatches.length, 1);

    // Click at y=76 (>= 74, inside scrollbar track) -> bypassed cleanly!
    const onTrack = h.fireMouseDown({ clientX: 122, clientY: 76, target: h.viewportEl });
    assert.equal(onTrack.prevented, false);
    assert.equal(h.dispatches.length, 1);
    h.controller.destroy();
  });

  it("BUG-102: triple-click expands existing selection only when 3rd click hits inside or trailing space after selection", () => {
    const doc = "$\\frac{a + b}{c + d}$";
    const h = createPointerHarness({
      doc,
      contentFrom: 1,
      contentTo: doc.length - 1,
      initialAnchor: 1,
    });

    // Find visual x coordinates for `a` (inside numerator) and `c` (inside denominator)
    const objA = h.tree.allObjects.find((o) => o.kind === "atom" && h.tree.source.slice(o.coreFrom, o.coreTo) === "a")!;
    const objC = h.tree.allObjects.find((o) => o.kind === "atom" && h.tree.source.slice(o.coreFrom, o.coreTo) === "c")!;
    const idxA = h.tree.allObjects.indexOf(objA);
    const idxC = h.tree.allObjects.indexOf(objC);
    const xA = 100 + idxA * 24 + 5;
    const xAfterA = 100 + idxA * 24 + 22; // trailing space stop right after `a`
    const xC = 100 + idxC * 24 + 5;

    // Double-click `a` -> selects `"a"`
    h.fireMouseDown({ clientX: xA, clientY: 60, detail: 2 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );

    // Triple-click on trailing space right after `a` -> expands to numerator `"a + b"`
    h.fireMouseDown({ clientX: xAfterA, clientY: 60, detail: 3 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a + b"
    );

    // Re-select `"a"` in numerator, then triple-click on `c` in denominator -> selects `"c + d"`, NOT `"a + b"`!
    h.fireMouseDown({ clientX: xA, clientY: 60, detail: 2 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );
    h.fireMouseDown({ clientX: xC, clientY: 60, detail: 3 });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "c + d"
    );
    h.controller.destroy();
  });

  it("BUG-86: mobile touch supports tap, double-tap, 400ms long-press slide selection, 700ms synthetic mouse guard, and stopDrag cancel", async () => {
    const h = createPointerHarness({
      doc: "$a + b$",
      contentFrom: 1,
      contentTo: 6,
      initialAnchor: 1,
      hasFocus: false,
    });

    // 1. Touch tap focuses editor, places caret, and guards against synthetic mousedown
    h.hitRootTarget.dispatch("touchstart", { touches: [{ identifier: 1, clientX: 168, clientY: 60 }], target: h.glyphEl });
    h.hitRootTarget.dispatch("touchend", { touches: [] });
    assert.equal(h.getFocusCalls(), 1);
    assert.equal(h.getState().selection.main.head, 6);

    const synthetic = h.fireMouseDown({ clientX: 102, clientY: 60 });
    assert.equal(synthetic.prevented, true);
    assert.equal(synthetic.stopped, true);
    assert.equal(h.getState().selection.main.head, 6); // unchanged!

    // 2. Touch double-tap selects object `"a"`
    h.hitRootTarget.dispatch("touchstart", { touches: [{ identifier: 2, clientX: 102, clientY: 60 }], target: h.glyphEl });
    h.hitRootTarget.dispatch("touchend", { touches: [] });
    h.hitRootTarget.dispatch("touchstart", { touches: [{ identifier: 3, clientX: 102, clientY: 60 }], target: h.glyphEl });
    h.hitRootTarget.dispatch("touchend", { touches: [] });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a"
    );

    // 3. Long-press (400ms) starts slide selection and extends across `+`
    h.hitRootTarget.dispatch("touchstart", { touches: [{ identifier: 4, clientX: 102, clientY: 60 }], target: h.glyphEl });
    await new Promise((r) => setTimeout(r, 430));
    assert.equal(h.controller.isPointerInteracting(), true);
    h.winStub.dispatch("touchmove", {
      touches: [{ identifier: 4, clientX: 146, clientY: 60 }],
      cancelable: true,
      preventDefault: () => undefined,
    });
    assert.equal(
      h.getState().doc.sliceString(h.getState().selection.main.from, h.getState().selection.main.to),
      "a +"
    );
    h.winStub.dispatch("touchend", { touches: [] });
    h.hitRootTarget.dispatch("touchend", { touches: [] });
    assert.equal(h.controller.isPointerInteracting(), false);

    // 4. stopDrag() cancels pending touch long-press without removing touch listeners
    h.hitRootTarget.dispatch("touchstart", { touches: [{ identifier: 5, clientX: 168, clientY: 60 }], target: h.glyphEl });
    h.controller.stopDrag();
    await new Promise((r) => setTimeout(r, 430));
    assert.equal(h.controller.isPointerInteracting(), false);
    h.hitRootTarget.dispatch("touchend", { touches: [] });

    h.controller.destroy();
  });

  it("BUG-09, BUG-15, BUG-26, BUG-32, BUG-37, BUG-55, BUG-80: MathPreviewStage 4-state render machine, rAF edit coalescing, sync fallback, scrollLeft & allowAutoScroll", async () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const winStub = {
      ...createEventTargetStub(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame(cb: FrameRequestCallback) {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id: number) {
        rafQueue.delete(id);
      },
      getComputedStyle: () => ({ fontSize: "16px", display: "block" }),
    };
    const flushOneRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(16);
    };

    let mathJaxLoaded = true;
    const loadDeferred: { resolve?: () => void } = {};
    const renderedCalls: Array<{ tex: string; display: boolean }> = [];

    const makeMathNode = (treeObjIds: number[], isError: boolean) => {
      const container = makeStageEl(winStub, "MJX-CONTAINER", "", mkDomRect(100, 50, 200, 20));
      if (isError) {
        container.appendChild(makeStageEl(winStub, "MJX-MERROR", "", mkDomRect(100, 50, 60, 20)));
        return container;
      }
      let x = 100;
      for (const id of treeObjIds) {
        container.appendChild(
          makeStageEl(winStub, "MJX-MI", `mjx-sl-o mjx-sl-id-${id}`, mkDomRect(x, 50, 20, 20))
        );
        x += 24;
      }
      return container;
    };

    const failSet = new Set<string>();
    const mathJaxDeps: VisualRenderMathJaxDeps = {
      isMathJaxLoaded: () => mathJaxLoaded,
      ensureMathJax: () =>
        new Promise<void>((res) => {
          loadDeferred.resolve = () => {
            mathJaxLoaded = true;
            res();
          };
        }),
      renderTexToElement: (targetEl, tex, display, opts) => {
        renderedCalls.push({ tex, display });
        const hasError = failSet.has(tex);
        if (hasError && opts?.skipMountOnError) {
          return { ok: true, cached: false, hasError: true };
        }
        const treeIds = [1, 2, 3, 4, 5, 6, 7];
        const node = makeMathNode(treeIds, hasError);
        targetEl.appendChild(node as unknown as HTMLElement);
        return { ok: true, cached: !hasError, hasError };
      },
      flushFinishRenderMath: () => Promise.resolve(),
    };

    let state = EditorState.create({ doc: "$a+b$ $x+y$", selection: EditorSelection.cursor(1) });
    const fakeView = {
      get state() {
        return state;
      },
      hasFocus: true,
      composing: false,
      dom: { isConnected: true },
      scrollDOM: { scrollTop: 0, clientHeight: 200, scrollHeight: 400, getBoundingClientRect: () => mkDomRect(0, 0, 400, 200) },
      contentDOM: { focus: () => undefined },
      dispatch(spec: { selection?: { anchor: number; head?: number } }) {
        if (spec.selection) {
          state = state.update({
            selection: EditorSelection.single(spec.selection.anchor, spec.selection.head ?? spec.selection.anchor),
          }).state;
          stage.syncSelectionOnly(spec.selection.anchor - 1, (spec.selection.head ?? spec.selection.anchor) - 1, true, "dim-boundary");
        }
      },
    } as unknown as EditorView;

    const hostEl = makeStageEl(winStub, "DIV", "host", mkDomRect(100, 50, 200, 24));
    let pendingCalls = 0;
    let layoutCalls = 0;
    const stage = new MathPreviewStage(hostEl as unknown as HTMLElement, {
      display: false,
      onRenderPending: () => pendingCalls++,
      onLayoutChanged: () => layoutCalls++,
      interactive: { view: fakeView, allowScrollbarBypass: false },
      mathJax: mathJaxDeps,
    });
    const vpMock = stage.viewportEl as unknown as StageMockEl;
    vpMock.clientWidth = 80;
    vpMock.scrollWidth = 300;
    vpMock.scrollLeft = 50;

    const makePayload = (src: string, contentFrom: number, allowInteraction = true) => {
      const tree = buildMathTree(src);
      const stops = collectCaretStops(tree);
      const built = buildAnnotatedRenderTex(tree);
      return {
        tree,
        stops,
        annotatedTex: built.ok ? built.tex : null,
        fallbackTex: src,
        display: false,
        showOverlay: true,
        allowInteraction,
        hasFocus: true,
        selAnchor: 0,
        selHead: 0,
        tokenCaretMode: "dim-boundary" as const,
        contentFrom,
        contentTo: contentFrom + src.length,
      };
    };

    // 1. Initial mount commits immediately and transitions to annotated + interactive
    const p1 = makePayload("a+b", 1);
    stage.sync(p1);
    assert.equal(stage.hasRenderedContent(), true);
    assert.equal(stage.stageEl.classList.contains("is-interactive"), true);
    assert.equal(pendingCalls, 0);

    // 2. BUG-15: Pointer click near left edge does NOT move viewportEl.scrollLeft via syncPreviewOverlay
    vpMock.scrollLeft = 50;
    (stage.stageEl as unknown as StageMockEl).dispatch("mousedown", {
      button: 0,
      clientX: 102,
      clientY: 60,
      detail: 1,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: stage.canvasEl,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    winStub.dispatch("mouseup", { button: 0 });
    assert.equal(vpMock.scrollLeft, 50);

    // Direct syncPreviewOverlay check: allowAutoScroll=false keeps scrollLeft, true scrolls it
    syncPreviewOverlay(
      { stageEl: stage.stageEl, viewportEl: stage.viewportEl, selectionLayerEl: stage.selectionLayerEl, caretEl: stage.caretEl },
      { selRectEls: [], lastCaretKey: null },
      p1,
      () => ({
        baseFontPx: 16,
        scaleX: 1,
        scaleY: 1,
        contentRect: { left: 0, right: 200, top: 0, bottom: 20, width: 200, height: 20, fontPx: 16 },
        rects: new Map([["mjx-sl-id-1", { left: 0, right: 20, top: 0, bottom: 20, width: 20, height: 20, fontPx: 16 }]]),
      }),
      false
    );
    assert.equal(vpMock.scrollLeft, 50);
    syncPreviewOverlay(
      { stageEl: stage.stageEl, viewportEl: stage.viewportEl, selectionLayerEl: stage.selectionLayerEl, caretEl: stage.caretEl },
      { selRectEls: [], lastCaretKey: null },
      p1,
      () => ({
        baseFontPx: 16,
        scaleX: 1,
        scaleY: 1,
        contentRect: { left: 0, right: 200, top: 0, bottom: 20, width: 200, height: 20, fontPx: 16 },
        rects: new Map([["mjx-sl-id-1", { left: 0, right: 20, top: 0, bottom: 20, width: 20, height: 20, fontPx: 16 }]]),
      }),
      true
    );
    assert.equal(vpMock.scrollLeft, 0);

    // 3. BUG-37: allowInteraction=false drops .is-interactive immediately
    stage.sync({ ...p1, allowInteraction: false });
    assert.equal(stage.stageEl.classList.contains("is-interactive"), false);
    stage.sync({ ...p1, allowInteraction: true });
    assert.equal(stage.stageEl.classList.contains("is-interactive"), true);

    // 4. BUG-80 & BUG-55: rapid same-formula edits preserve scrollLeft and coalesce into 1 rAF render
    vpMock.scrollLeft = 20;
    renderedCalls.length = 0;
    stage.sync({ ...makePayload("a+b+c", 1), selAnchor: 2, selHead: 2 });
    stage.sync({ ...makePayload("a+b+c+d", 1), selAnchor: 2, selHead: 2 });
    assert.equal(vpMock.scrollLeft, 20); // same contentFrom -> scrollLeft preserved!
    assert.equal(renderedCalls.length, 0); // coalesced in rAF!
    assert.equal(stage.hasRenderedContent(), false); // pending
    assert.equal(stage.stageEl.classList.contains("is-interactive"), false);
    flushOneRaf();
    assert.equal(renderedCalls.length, 1);
    assert.equal(stage.hasRenderedContent(), true);
    assert.equal(vpMock.scrollLeft, 20);

    // 5. BUG-55: switching formula (contentFrom changed) resets scrollLeft=0 and commits immediately
    vpMock.scrollLeft = 66;
    renderedCalls.length = 0;
    const pSwitch = makePayload("x+y", 7);
    stage.sync(pSwitch);
    assert.equal(vpMock.scrollLeft, 0);
    assert.equal(renderedCalls.length, 1); // immediate commit without waiting for rAF

    // 6. BUG-09, BUG-26, BUG-32: switching to failing annotated TeX drops interactive, triggers onRenderPending, and runs fallback synchronously on microtask (zero extra rAF)
    const pFail = makePayload("z+1", 12);
    failSet.add(pFail.annotatedTex!);
    pendingCalls = 0;
    layoutCalls = 0;
    stage.sync(pFail);
    assert.equal(stage.hasRenderedContent(), false);
    assert.equal(stage.stageEl.classList.contains("is-interactive"), false);
    assert.equal(pendingCalls, 1);
    await Promise.resolve(); // flush microtask onRenderFailed -> synchronous fallback
    assert.equal(stage.hasRenderedContent(), true);
    assert.equal(stage.stageEl.classList.contains("is-interactive"), false);
    assert.equal(layoutCalls, 1);
    assert.equal(rafQueue.size, 0); // BUG-32: zero extra rAF needed for fallback when MathJax loaded!

    // 7. BUG-26: when MathJax is NOT loaded, fallback stays pending & fires onRenderPending until ensureMathJax resolves
    mathJaxLoaded = false;
    pendingCalls = 0;
    const pAsync = makePayload("w", 20);
    stage.sync({ ...pAsync, annotatedTex: null });
    assert.equal(stage.hasRenderedContent(), false);
    assert.equal(pendingCalls, 1);
    loadDeferred.resolve?.();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(stage.hasRenderedContent(), true);

    stage.destroy();
  });

  it("BUG-37 & BUG-26: InlinePreviewTooltipController gates interactive on occupyLine and wires onRenderPending to is-measuring", () => {
    const winStub = {
      ...createEventTargetStub(),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => undefined,
      getComputedStyle: () => ({ fontSize: "16px", display: "block" }),
    };
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateDiv = g.createDiv;
    g.createDiv = (info?: { cls?: string }) => makeStageEl(winStub, "DIV", info?.cls ?? "");
    try {
      const state = EditorState.create({ doc: "$x$", selection: EditorSelection.cursor(2) });
      const view = {
        state,
        hasFocus: true,
        composing: false,
        dom: makeStageEl(winStub, "DIV"),
        contentDOM: makeStageEl(winStub, "DIV"),
        scrollDOM: makeStageEl(winStub, "DIV"),
        requestMeasure: () => undefined,
      } as unknown as EditorView;

      const floating = new InlinePreviewTooltipController(
        view,
        () => ({
          blockFrom: 0,
          blockTo: 3,
          contentFrom: 1,
          contentTo: 2,
          tex: "x",
          position: "below",
          align: "left",
          occupyLine: false,
          cursorEnabled: true,
          tokenCaretMode: "dim-boundary",
          parseAmbiguousBars: false,
        }),
        false
      );
      assert.equal(floating.dom.classList.contains("is-interactive"), false);
      floating.destroy();

      const occupied = new InlinePreviewTooltipController(
        view,
        () => ({
          blockFrom: 0,
          blockTo: 3,
          contentFrom: 1,
          contentTo: 2,
          tex: "x",
          position: "below",
          align: "left",
          occupyLine: true,
          cursorEnabled: true,
          tokenCaretMode: "dim-boundary",
          parseAmbiguousBars: false,
        }),
        true
      );
      assert.equal(occupied.dom.classList.contains("is-measuring"), true);
      occupied.destroy();
    } finally {
      g.createDiv = prevCreateDiv;
    }
  });

  it("BUG-58, BUG-86, BUG-100: styles.css sets pointer-events, -webkit-touch-callout, flex-shrink, and vertical-align on preview stages", () => {
    const css = readFileSync(resolve(process.cwd(), "styles.css"), "utf8");
    assert.match(
      css,
      /\.cm-tooltip\.struct-latex-inline-preview-tooltip\.is-interactive:not\(\.is-measuring\)\s*\{[^}]*pointer-events:\s*auto;[^}]*-webkit-touch-callout:\s*none;/
    );
    assert.match(
      css,
      /\.sl-block-preview\s*\{[^}]*-webkit-touch-callout:\s*none;/
    );
    assert.match(
      css,
      /\.sl-preview-stage\.sl-preview-inline\s+\.sl-preview-canvas\s*\{[^}]*flex-shrink:\s*0;/
    );
    assert.match(
      css,
      /\.sl-preview-stage\.sl-preview-block\s+\.sl-preview-canvas\s*\{[^}]*vertical-align:\s*top;/
    );
    assert.match(
      css,
      /\.sl-preview-stage\.is-interactive\s+\.sl-preview-canvas\s*\{[^}]*cursor:\s*text;/
    );
  });
});
