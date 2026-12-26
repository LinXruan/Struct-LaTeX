import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState, StateEffect, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import {
  collectPassiveShieldDecorations,
  PassiveMathWidget,
  resolveNextPassiveHoldRanges,
} from "../../src/editor/visual/passiveMathWidget";
import {
  createVisualMathExtension,
  enterVisualSourceModeEffect,
  releasePassiveHoldEffect,
  VisualFieldValue,
} from "../../src/editor/visual/visualMathField";
import { PointerExitHoldTracker } from "../../src/editor/visual/visualMathRuntime";
import {
  doesSelectionOverlapRange,
  findActiveVisualRegion,
  findVisualRegionAtRange,
  isVisualMathActive,
} from "../../src/editor/visual/visualRegionLocator";
import { compileRules } from "../../src/input/ruleCompiler";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function createTestState(
  doc: string,
  selection: EditorSelection | { anchor: number; head?: number }
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [editorLivePreviewField, language.of(createFullHyperMdLanguage(false))],
  });
}

function createVisualOptions(isEnabled = () => true) {
  return {
    isEnabled,
    bridgeConfig: {
      getParseAmbiguousBars: () => true,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex" as const,
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    },
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve));
}

describe("visualRegionLocator — passive shield range helpers", () => {
  it("doesSelectionOverlapRange matches strict interior carets and overlapping spans only", () => {
    const range = { from: 10, to: 20 };
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(5), range), false);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(10), range), false);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(20), range), false);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(11), range), true);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(19), range), true);

    // Non-empty ranges touching outer boundary without entering do not overlap
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(2, 10), range), false);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(20, 25), range), false);

    // Non-empty ranges entering or spanning the range overlap
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(15, 25), range), true);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(25, 15), range), true);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(5, 25), range), true);
    assert.equal(doesSelectionOverlapRange(EditorSelection.single(10, 20), range), true);

    // Multi-cursor with one cursor strictly inside overlaps
    assert.equal(
      doesSelectionOverlapRange(
        EditorSelection.create([EditorSelection.cursor(15), EditorSelection.cursor(30)]),
        range
      ),
      true
    );
  });

  it("findVisualRegionAtRange validates intact closed math spans and rejects broken bounds", () => {
    const doc = "Before\n$$\nx + y\n$$\nAfter $a + b$ end";
    const state = createTestState(doc, { anchor: 0 });

    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;
    const blockRegion = findVisualRegionAtRange(state, { from: blockFrom, to: blockTo });
    assert.ok(blockRegion);
    assert.equal(blockRegion.isBlock, true);
    assert.equal(blockRegion.blockFrom, blockFrom);
    assert.equal(blockRegion.blockTo, blockTo);

    const inlineFrom = doc.indexOf("$a + b$");
    const inlineTo = inlineFrom + "$a + b$".length;
    const inlineRegion = findVisualRegionAtRange(state, { from: inlineFrom, to: inlineTo });
    assert.ok(inlineRegion);
    assert.equal(inlineRegion.isBlock, false);

    // Mismatched bounds or non-math offset return null
    assert.equal(findVisualRegionAtRange(state, { from: blockFrom, to: blockTo - 1 }), null);
    assert.equal(findVisualRegionAtRange(state, { from: 0, to: 6 }), null);
  });
});

describe("resolveNextPassiveHoldRanges — unified shielded-set transition rules", () => {
  it("promotes previously shielded spans on pointer exit and skips on keyboard exit", () => {
    const doc = "Before\n$$\nx + y\n$$\nAfter";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;
    const blockRange = { from: blockFrom, to: blockTo };
    const insideState = createTestState(doc, { anchor: blockFrom + 4 });
    const trExit = insideState.update({
      selection: { anchor: doc.indexOf("After") + 2 },
      userEvent: "select.pointer",
    });

    // Pointer held -> promotes shielded region
    const held = resolveNextPassiveHoldRanges({
      prevShieldedRanges: [blockRange],
      prevPassiveHoldRanges: [],
      tr: trExit,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(held, [blockRange]);

    // Keyboard exit (pointer not held) -> empty hold
    const kbExit = resolveNextPassiveHoldRanges({
      prevShieldedRanges: [blockRange],
      prevPassiveHoldRanges: [],
      tr: trExit,
      pointerExitHeld: false,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(kbExit, []);
  });

  it("holds boundary-adjacent inline and double-adjacent ($a$|$b$) formulas on outside pointer press", () => {
    const doc = "hello $a$$b$ world";
    const aFrom = doc.indexOf("$a$");
    const aTo = aFrom + "$a$".length;
    const bFrom = doc.indexOf("$b$");
    const bTo = bFrom + "$b$".length;
    const aRange = { from: aFrom, to: aTo };
    const bRange = { from: bFrom, to: bTo };

    // Caret between $a$ and $b$ (both shielded passively) -> click outside holds both
    const betweenState = createTestState(doc, { anchor: aTo });
    const trClickOut = betweenState.update({
      selection: { anchor: 1 },
      userEvent: "select.pointer",
    });
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [aRange, bRange],
        prevPassiveHoldRanges: [],
        tr: trClickOut,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      [aRange, bRange]
    );

    // Caret between $a$ and $b$ -> click directly into $b$ holds $a$ and releases $b$ for active editing
    const trClickIntoB = betweenState.update({
      selection: { anchor: bFrom + 1 },
      userEvent: "select.struct-latex",
    });
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [aRange, bRange],
        prevPassiveHoldRanges: [],
        tr: trClickIntoB,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      [aRange]
    );
  });

  it("maps held regions across doc edits when jumping directly from R1 to an earlier R2 that normalizes scripts", () => {
    const doc = "$x^2$\n\n$$\na + b\n$$\nTail";
    const r2From = doc.indexOf("$x^2$");
    const r1From = doc.indexOf("$$");
    const r1To = doc.indexOf("$$", r1From + 2) + 2;
    const stateInR1 = createTestState(doc, { anchor: r1From + 4 });

    // Entering R2 normalizes `x^2` -> `x^{2}` (+2 chars before R1) and moves cursor into R2
    const trJump = stateInR1.update({
      changes: { from: r2From + 3, to: r2From + 4, insert: "{2}" },
      selection: { anchor: r2From + 2 },
      userEvent: "select.struct-latex",
    });

    const hold = resolveNextPassiveHoldRanges({
      prevShieldedRanges: [{ from: r1From, to: r1To }],
      prevPassiveHoldRanges: [],
      tr: trJump,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(hold, [{ from: r1From + 2, to: r1To + 2 }]);

    // Dragging selection inside R2 preserves R1 hold while excluding active R2
    const r2Region = findActiveVisualRegion(trJump.state, r2From + 2);
    assert.ok(r2Region);
    const r2Range = { from: r2Region.blockFrom, to: r2Region.blockTo };
    const trDragInR2 = trJump.state.update({
      selection: { anchor: r2From + 1, head: r2From + 5 },
      userEvent: "select.struct-latex",
    });
    const kept = resolveNextPassiveHoldRanges({
      prevShieldedRanges: [r2Range, ...hold],
      prevPassiveHoldRanges: hold,
      tr: trDragInR2,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(kept, [{ from: r1From + 2, to: r1To + 2 }]);
  });

  it("keeps hold during external drag-select, drops on overlap or release, and preserves across pre-flush non-selection updates", () => {
    const doc = "Before\n$$\nx + y\n$$\nGauss-Seidel";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;
    const holdRange = { from: blockFrom, to: blockTo };
    const outsidePos = doc.indexOf("Gauss");
    const stateOut = createTestState(doc, { anchor: outsidePos });

    // Drag-selecting outside formula preserves hold
    const trDragOutside = stateOut.update({
      selection: { anchor: outsidePos, head: outsidePos + 5 },
      userEvent: "select.pointer",
    });
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [holdRange],
        prevPassiveHoldRanges: [holdRange],
        tr: trDragOutside,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      [holdRange]
    );

    // Drag-selecting back into/across formula drops hold immediately
    const trDragInto = stateOut.update({
      selection: { anchor: outsidePos, head: blockFrom + 4 },
      userEvent: "select.pointer",
    });
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [holdRange],
        prevPassiveHoldRanges: [holdRange],
        tr: trDragInto,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      []
    );

    // Explicit clearHold drops hold
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [holdRange],
        prevPassiveHoldRanges: [holdRange],
        tr: trDragOutside,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: true,
      }),
      []
    );

    // Post-release selection transaction drops hold
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [holdRange],
        prevPassiveHoldRanges: [holdRange],
        tr: trDragOutside,
        pointerExitHeld: false,
        sourceRange: null,
        clearHold: false,
      }),
      []
    );

    // Post-release non-selection/non-doc transaction (e.g. tree update before microtask) preserves prior hold only
    const trNoop = stateOut.update({});
    assert.deepEqual(
      resolveNextPassiveHoldRanges({
        prevShieldedRanges: [holdRange],
        prevPassiveHoldRanges: [holdRange],
        tr: trNoop,
        pointerExitHeld: false,
        sourceRange: null,
        clearHold: false,
      }),
      [holdRange]
    );
  });
});

describe("collectPassiveShieldDecorations — unified boundary, selection-touch, and hold shielding", () => {
  it("shields exited block and inline formulas, deduplicates boundary touches, and respects sourceRange", () => {
    const doc = "Intro $a + b$ mid\n$$\nx + y\n$$\nGauss-Seidel";
    const inlineFrom = doc.indexOf("$a + b$");
    const inlineTo = inlineFrom + "$a + b$".length;
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;
    const outsidePos = doc.indexOf("Gauss");

    // 1. Block math held while cursor is outside -> block PassiveMathWidget with hasBlockWidget=true
    const stateOut = createTestState(doc, { anchor: outsidePos });
    const blockShield = collectPassiveShieldDecorations(
      stateOut,
      null,
      null,
      [{ from: blockFrom, to: blockTo }],
      true
    );
    assert.equal(blockShield.decos.length, 1);
    assert.equal(blockShield.hasBlockWidget, true);
    assert.deepEqual(blockShield.shieldedRanges, [{ from: blockFrom, to: blockTo }]);
    assert.deepEqual(blockShield.effectiveHoldRanges, [{ from: blockFrom, to: blockTo }]);
    const blockSpec = blockShield.decos[0].value.spec as { widget?: unknown };
    assert.ok(blockSpec.widget instanceof PassiveMathWidget);
    assert.equal(blockSpec.widget.isBlockWidget, true);

    // 2. Inline math held while cursor is outside -> inline PassiveMathWidget with hasBlockWidget=false
    const inlineShield = collectPassiveShieldDecorations(
      stateOut,
      null,
      null,
      [{ from: inlineFrom, to: inlineTo }],
      true
    );
    assert.equal(inlineShield.decos.length, 1);
    assert.equal(inlineShield.hasBlockWidget, false);
    assert.deepEqual(inlineShield.effectiveHoldRanges, [{ from: inlineFrom, to: inlineTo }]);

    // 3. Cursor jumps directly into inline math while block math is held -> block math shielded alongside active inline
    const stateInInline = createTestState(doc, { anchor: inlineFrom + 2 });
    const activeInline = findActiveVisualRegion(stateInInline, inlineFrom + 2);
    assert.ok(activeInline);
    const crossShield = collectPassiveShieldDecorations(
      stateInInline,
      activeInline,
      null,
      [{ from: blockFrom, to: blockTo }],
      true
    );
    assert.equal(crossShield.decos.length, 1);
    assert.equal(crossShield.decos[0].from, blockFrom);
    assert.equal(crossShield.hasBlockWidget, true);

    // 4. Cursor lands directly on blockTo boundary while held -> single deduplicated passive decoration
    const stateAtBoundary = createTestState(doc, { anchor: blockTo });
    const boundaryShield = collectPassiveShieldDecorations(
      stateAtBoundary,
      null,
      null,
      [{ from: blockFrom, to: blockTo }],
      true
    );
    assert.equal(boundaryShield.decos.length, 1);
    assert.deepEqual(boundaryShield.shieldedRanges, [{ from: blockFrom, to: blockTo }]);
    assert.deepEqual(boundaryShield.effectiveHoldRanges, [{ from: blockFrom, to: blockTo }]);

    // 5. Explicit sourceRange covering held region suppresses passive shield
    const suppressed = collectPassiveShieldDecorations(
      stateOut,
      null,
      { from: blockFrom, to: blockTo },
      [{ from: blockFrom, to: blockTo }],
      true
    );
    assert.equal(suppressed.decos.length, 0);
    assert.deepEqual(suppressed.shieldedRanges, []);
    assert.deepEqual(suppressed.effectiveHoldRanges, []);
  });

  it("shields formulas touched externally by non-empty or multi-cursor selections without blocking overlapping selection", () => {
    const doc = "我们认为$\\sin x=1$是条件";
    const mathFrom = doc.indexOf("$\\sin x=1$");
    const mathTo = mathFrom + "$\\sin x=1$".length;
    const mathRange = { from: mathFrom, to: mathTo };

    // Left boundary caret: 我们认为|$\sin x=1$是条件
    const leftCaret = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: mathFrom }),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(leftCaret.shieldedRanges, [mathRange]);
    assert.deepEqual(leftCaret.effectiveHoldRanges, []);

    // Right boundary caret: 我们认为$\sin x=1$|是条件
    const rightCaret = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: mathTo }),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(rightCaret.shieldedRanges, [mathRange]);

    // Non-empty selection touching left boundary (`我们认为`) -> shields adjacent formula
    const leftSel = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: 0, head: mathFrom }),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(leftSel.shieldedRanges, [mathRange]);

    // Non-empty selection touching right boundary (`是条件`) -> shields adjacent formula
    const rightSel = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: mathTo, head: doc.length }),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(rightSel.shieldedRanges, [mathRange]);

    // Selection overlapping formula interior -> no passive shield so native selection works
    const overlapSel = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: 0, head: mathFrom + 3 }),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(overlapSel.shieldedRanges, []);

    // Multi-cursor with one cursor inside formula and one at outer boundary -> no passive shield
    const multiOverlap = collectPassiveShieldDecorations(
      createTestState(
        doc,
        EditorSelection.create([EditorSelection.cursor(mathFrom + 2), EditorSelection.cursor(mathTo)])
      ),
      null,
      null,
      [],
      true
    );
    assert.deepEqual(multiOverlap.shieldedRanges, []);
  });

  it("shields both adjacent formulas at $a$|$b$ and holds both simultaneously", () => {
    const doc = "hello $a$$b$ world";
    const aFrom = doc.indexOf("$a$");
    const aTo = aFrom + "$a$".length;
    const bFrom = doc.indexOf("$b$");
    const bTo = bFrom + "$b$".length;
    const both = [
      { from: aFrom, to: aTo },
      { from: bFrom, to: bTo },
    ];

    const between = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: aTo }),
      null,
      null,
      [],
      true
    );
    assert.equal(between.decos.length, 2);
    assert.deepEqual(between.shieldedRanges, both);
    assert.deepEqual(between.effectiveHoldRanges, []);

    const heldBoth = collectPassiveShieldDecorations(
      createTestState(doc, { anchor: 1 }),
      null,
      null,
      both,
      true
    );
    assert.equal(heldBoth.decos.length, 2);
    assert.deepEqual(heldBoth.shieldedRanges, both);
    assert.deepEqual(heldBoth.effectiveHoldRanges, both);
  });
});

describe("PointerExitHoldTracker — unified shield press/release lifecycle", () => {
  function createMockTrackerEnv() {
    const scrollerListeners = new Map<string, Array<(ev: unknown) => void>>();
    const docListeners = new Map<string, Array<(ev: unknown) => void>>();
    const winListeners = new Map<string, Array<(ev: unknown) => void>>();
    const dispatched: Array<{ effects?: unknown; annotations?: unknown }> = [];

    const add = (map: Map<string, Array<(ev: unknown) => void>>, type: string, fn: (ev: unknown) => void) => {
      const list = map.get(type) ?? [];
      list.push(fn);
      map.set(type, list);
    };
    const remove = (map: Map<string, Array<(ev: unknown) => void>>, type: string, fn: (ev: unknown) => void) => {
      const list = map.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };

    const win = {
      addEventListener: (type: string, fn: (ev: unknown) => void) => add(winListeners, type, fn),
      removeEventListener: (type: string, fn: (ev: unknown) => void) => remove(winListeners, type, fn),
    };
    const doc = {
      defaultView: win,
      addEventListener: (type: string, fn: (ev: unknown) => void) => add(docListeners, type, fn),
      removeEventListener: (type: string, fn: (ev: unknown) => void) => remove(docListeners, type, fn),
    };
    const scrollDOM = {
      scrollHeight: 1000,
      clientHeight: 500,
      clientWidth: 700,
      getBoundingClientRect: () => ({ left: 100 }),
      addEventListener: (type: string, fn: (ev: unknown) => void) => add(scrollerListeners, type, fn),
      removeEventListener: (type: string, fn: (ev: unknown) => void) => remove(scrollerListeners, type, fn),
    };
    const state = { readOnly: false };
    const view = {
      state,
      scrollDOM,
      contentDOM: scrollDOM,
      dom: { isConnected: true, ownerDocument: doc },
      dispatch: (spec: { effects?: unknown; annotations?: unknown }) => dispatched.push(spec),
    } as unknown as EditorView;

    const hostState = { enabled: true, hasShield: true, hasHold: true, destroyed: false };
    const tracker = new PointerExitHoldTracker(view, {
      isEnabled: () => hostState.enabled,
      hasVisualShield: () => hostState.hasShield,
      hasPassiveHold: () => hostState.hasHold,
      isViewDestroyed: () => hostState.destroyed,
    });

    const emitScroller = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(scrollerListeners.get(type) ?? [])]) fn(ev);
    };
    const emitDoc = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
    };
    const emitWin = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn(ev);
    };

    return {
      tracker,
      hostState,
      state,
      docListeners,
      winListeners,
      scrollerListeners,
      dispatched,
      emitScroller,
      emitDoc,
      emitWin,
    };
  }

  it("ignores zero-shield state, right clicks, scrollbar gutter, and clicks inside active visual math", () => {
    const env = createMockTrackerEnv();

    // No mounted shield -> zero document/window listeners armed
    env.hostState.hasShield = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length ?? 0, 0);
    assert.equal(env.winListeners.get("blur")?.length ?? 0, 0);

    // Shield mounted (active or passive), right-click -> ignored
    env.hostState.hasShield = true;
    env.emitScroller("mousedown", { button: 2, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);

    // Scrollbar gutter click (clientX > left + clientWidth = 800) -> ignored
    env.emitScroller("mousedown", { button: 0, clientX: 810, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);

    // Inside .sl-visual-math / .sl-visual-action-pill -> ignored
    env.emitScroller("mousedown", {
      button: 0,
      clientX: 200,
      target: { closest: (sel: string) => (sel === ".sl-visual-math" ? {} : null) },
    });
    assert.equal(env.tracker.isHeld(), false);
    env.emitScroller("mousedown", {
      button: 0,
      clientX: 200,
      target: { closest: (sel: string) => (sel === ".sl-visual-action-pill" ? {} : null) },
    });
    assert.equal(env.tracker.isHeld(), false);

    // Clicking on a passive shield (.sl-passive-math) still arms so sibling shields stay covered
    env.emitScroller("mousedown", {
      button: 0,
      clientX: 200,
      target: { closest: (sel: string) => (sel === ".sl-passive-math" ? {} : null) },
    });
    assert.equal(env.tracker.isHeld(), true);

    env.tracker.destroy();
  });

  it("arms on outside left mousedown, flushes non-history releasePassiveHoldEffect on mouseup/drag/blur, and cleans up", async () => {
    const env = createMockTrackerEnv();

    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);
    assert.equal(env.docListeners.get("mouseup")?.length, 1);
    assert.equal(env.winListeners.get("blur")?.length, 1);

    // Non-primary mouseup does not release
    env.emitDoc("mouseup", { button: 2 });
    assert.equal(env.tracker.isHeld(), true);

    // Primary mouseup clears hold synchronously and dispatches release effect in microtask
    env.emitDoc("mouseup", { button: 0 });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length, 0);
    assert.equal(env.winListeners.get("blur")?.length, 0);
    assert.equal(env.dispatched.length, 0);

    await flushMicrotasks();
    assert.equal(env.dispatched.length, 1);
    const effect = env.dispatched[0].effects as StateEffect<unknown>;
    assert.equal(effect.is(releasePassiveHoldEffect), true);
    const annos = env.dispatched[0].annotations as Array<{ type: unknown; value: unknown }>;
    assert.equal(annos.some((a) => a.type === Transaction.addToHistory && a.value === false), true);

    // Window blur releases and flushes (e.g. pointer released outside Electron window)
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);
    env.emitWin("blur", {});
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.winListeners.get("blur")?.length, 0);
    await flushMicrotasks();
    assert.equal(env.dispatched.length, 2);

    // Drag release with hasHold=false skips redundant dispatch
    env.hostState.hasHold = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);
    env.emitDoc("drag", {});
    assert.equal(env.tracker.isHeld(), false);
    await flushMicrotasks();
    assert.equal(env.dispatched.length, 2);

    // Destroy removes all listeners and cancels pending microtask
    env.hostState.hasHold = true;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    env.emitDoc("mouseup", { button: 0 });
    env.hostState.destroyed = true;
    env.tracker.destroy();
    await flushMicrotasks();
    assert.equal(env.dispatched.length, 2);
    assert.equal(env.scrollerListeners.get("mousedown")?.length, 0);
    assert.equal(env.winListeners.get("blur")?.length, 0);
  });

  it("clears stale held state if a subsequent mousedown arrives after a lost mouseup", () => {
    const env = createMockTrackerEnv();
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);

    env.hostState.hasShield = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length, 0);
    assert.equal(env.winListeners.get("blur")?.length, 0);
    env.tracker.destroy();
  });
});

describe("createVisualMathExtension — sourceMode and releasePassiveHoldEffect state invariants", () => {
  it("exits cleanly on enterVisualSourceModeEffect and ignores no-op releasePassiveHoldEffect", () => {
    const doc = "Before\n$$\nx + y\n$$\nAfter";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;

    const ext = createVisualMathExtension(createVisualOptions());
    let state = EditorState.create({
      doc,
      selection: EditorSelection.single(blockFrom + 4),
      extensions: [editorLivePreviewField, language.of(createFullHyperMdLanguage(false)), ext],
    });
    assert.equal(isVisualMathActive(state), true);

    // No-op releasePassiveHoldEffect preserves active visual editing
    state = state.update({ effects: releasePassiveHoldEffect.of(null) }).state;
    assert.equal(isVisualMathActive(state), true);

    // Entering source mode disables visual editing immediately
    state = state.update({
      effects: enterVisualSourceModeEffect.of({ from: blockFrom, to: blockTo }),
    }).state;
    assert.equal(isVisualMathActive(state), false);
    const dummy: VisualFieldValue | null = null;
    assert.equal(dummy, null);
  });
});
