import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState, StateEffect, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import {
  collectPassiveShieldDecorations,
  PassiveMathWidget,
  resolveNextPassiveHoldRange,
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

function createTestState(doc: string, selection: EditorSelection | { anchor: number; head?: number }): EditorState {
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

describe("resolveNextPassiveHoldRange — unified passive shield transition rules", () => {
  it("arms passive hold when exiting active region while pointer is pressed, and skips on keyboard exit", () => {
    const doc = "Before\n$$\nx + y\n$$\nAfter";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.indexOf("$$", blockFrom + 2) + 2;
    const insideState = createTestState(doc, { anchor: blockFrom + 4 });
    const region = findActiveVisualRegion(insideState, blockFrom + 4);
    assert.ok(region);

    const trExit = insideState.update({
      selection: { anchor: doc.indexOf("After") + 2 },
      userEvent: "select.pointer",
    });

    // Pointer held -> holds exited region
    const held = resolveNextPassiveHoldRange({
      prevActive: true,
      prevRegion: region,
      prevPassiveHoldRange: null,
      tr: trExit,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(held, { from: blockFrom, to: blockTo });

    // Keyboard exit (pointer not held) -> no passive hold
    const kbExit = resolveNextPassiveHoldRange({
      prevActive: true,
      prevRegion: region,
      prevPassiveHoldRange: null,
      tr: trExit,
      pointerExitHeld: false,
      sourceRange: null,
      clearHold: false,
    });
    assert.equal(kbExit, null);
  });

  it("maps held region across doc edits when jumping directly from R1 to an earlier R2 that normalizes scripts", () => {
    const doc = "$x^2$\n\n$$\na + b\n$$\nTail";
    const r2From = doc.indexOf("$x^2$");
    const r1From = doc.indexOf("$$");
    const r1To = doc.indexOf("$$", r1From + 2) + 2;
    const stateInR1 = createTestState(doc, { anchor: r1From + 4 });
    const r1 = findActiveVisualRegion(stateInR1, r1From + 4);
    assert.ok(r1);

    // Entering R2 normalizes `x^2` -> `x^{2}` (+2 chars before R1) and moves cursor into R2
    const trJump = stateInR1.update({
      changes: { from: r2From + 3, to: r2From + 4, insert: "{2}" },
      selection: { anchor: r2From + 2 },
      userEvent: "select.struct-latex",
    });

    const hold = resolveNextPassiveHoldRange({
      prevActive: true,
      prevRegion: r1,
      prevPassiveHoldRange: null,
      tr: trJump,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(hold, { from: r1From + 2, to: r1To + 2 });

    // Dragging selection inside R2 preserves R1 hold
    const r2 = findActiveVisualRegion(trJump.state, r2From + 2);
    assert.ok(r2);
    const trDragInR2 = trJump.state.update({
      selection: { anchor: r2From + 1, head: r2From + 5 },
      userEvent: "select.struct-latex",
    });
    const kept = resolveNextPassiveHoldRange({
      prevActive: true,
      prevRegion: r2,
      prevPassiveHoldRange: hold,
      tr: trDragInR2,
      pointerExitHeld: true,
      sourceRange: null,
      clearHold: false,
    });
    assert.deepEqual(kept, { from: r1From + 2, to: r1To + 2 });
  });

  it("keeps hold during external drag-select and drops immediately when drag enters formula or pointer releases", () => {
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
      resolveNextPassiveHoldRange({
        prevActive: false,
        prevRegion: null,
        prevPassiveHoldRange: holdRange,
        tr: trDragOutside,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      holdRange
    );

    // Drag-selecting back into/across formula drops hold immediately
    const trDragInto = stateOut.update({
      selection: { anchor: outsidePos, head: blockFrom + 4 },
      userEvent: "select.pointer",
    });
    assert.equal(
      resolveNextPassiveHoldRange({
        prevActive: false,
        prevRegion: null,
        prevPassiveHoldRange: holdRange,
        tr: trDragInto,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: false,
      }),
      null
    );

    // Explicit clearHold or any post-release selection drops hold
    assert.equal(
      resolveNextPassiveHoldRange({
        prevActive: false,
        prevRegion: null,
        prevPassiveHoldRange: holdRange,
        tr: trDragOutside,
        pointerExitHeld: true,
        sourceRange: null,
        clearHold: true,
      }),
      null
    );
    assert.equal(
      resolveNextPassiveHoldRange({
        prevActive: false,
        prevRegion: null,
        prevPassiveHoldRange: holdRange,
        tr: trDragOutside,
        pointerExitHeld: false,
        sourceRange: null,
        clearHold: false,
      }),
      null
    );
  });
});

describe("collectPassiveShieldDecorations — unified block/inline passive shielding", () => {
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
      { from: blockFrom, to: blockTo },
      true
    );
    assert.equal(blockShield.decos.length, 1);
    assert.equal(blockShield.hasBlockWidget, true);
    assert.deepEqual(blockShield.effectiveHoldRange, { from: blockFrom, to: blockTo });
    const blockSpec = blockShield.decos[0].value.spec as { widget?: unknown };
    const blockWidget = blockSpec.widget;
    assert.ok(blockWidget instanceof PassiveMathWidget);
    assert.equal(blockWidget.isBlockWidget, true);

    // 2. Inline math held while cursor is outside -> inline PassiveMathWidget with hasBlockWidget=false
    const inlineShield = collectPassiveShieldDecorations(
      stateOut,
      null,
      null,
      { from: inlineFrom, to: inlineTo },
      true
    );
    assert.equal(inlineShield.decos.length, 1);
    assert.equal(inlineShield.hasBlockWidget, false);
    assert.deepEqual(inlineShield.effectiveHoldRange, { from: inlineFrom, to: inlineTo });

    // 3. Cursor jumps directly into inline math while block math is held -> block math shielded alongside active inline
    const stateInInline = createTestState(doc, { anchor: inlineFrom + 2 });
    const activeInline = findActiveVisualRegion(stateInInline, inlineFrom + 2);
    assert.ok(activeInline);
    const crossShield = collectPassiveShieldDecorations(
      stateInInline,
      activeInline,
      null,
      { from: blockFrom, to: blockTo },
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
      { from: blockFrom, to: blockTo },
      true
    );
    assert.equal(boundaryShield.decos.length, 1);
    assert.deepEqual(boundaryShield.effectiveHoldRange, { from: blockFrom, to: blockTo });

    // 5. Explicit sourceRange covering held region suppresses passive shield
    const suppressed = collectPassiveShieldDecorations(
      stateOut,
      null,
      { from: blockFrom, to: blockTo },
      { from: blockFrom, to: blockTo },
      true
    );
    assert.equal(suppressed.decos.length, 0);
    assert.equal(suppressed.effectiveHoldRange, null);
  });
});

describe("PointerExitHoldTracker — zero-overhead press/release lifecycle", () => {
  function createMockTrackerEnv() {
    const scrollerListeners = new Map<string, Array<(ev: unknown) => void>>();
    const docListeners = new Map<string, Array<(ev: unknown) => void>>();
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

    const doc = {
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

    const hostState = { enabled: true, active: true, hasHold: true, destroyed: false };
    const tracker = new PointerExitHoldTracker(view, {
      isEnabled: () => hostState.enabled,
      isVisualActive: () => hostState.active,
      hasPassiveHold: () => hostState.hasHold,
      isViewDestroyed: () => hostState.destroyed,
    });

    const emitScroller = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(scrollerListeners.get(type) ?? [])]) fn(ev);
    };
    const emitDoc = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
    };

    return { tracker, hostState, state, docListeners, scrollerListeners, dispatched, emitScroller, emitDoc };
  }

  it("ignores inactive state, right clicks, scrollbar gutter, and clicks inside visual math", () => {
    const env = createMockTrackerEnv();

    // Non-active visual mode -> zero document listeners armed
    env.hostState.active = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length ?? 0, 0);

    // Active visual mode, right-click -> ignored
    env.hostState.active = true;
    env.emitScroller("mousedown", { button: 2, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);

    // Active visual mode, scrollbar gutter click (clientX > left + clientWidth = 800) -> ignored
    env.emitScroller("mousedown", { button: 0, clientX: 810, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);

    // Active visual mode, inside .sl-visual-math / .sl-visual-action-pill -> ignored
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

    env.tracker.destroy();
  });

  it("arms on outside left mousedown, flushes non-history releasePassiveHoldEffect on mouseup/drag microtask, and cleans up", async () => {
    const env = createMockTrackerEnv();

    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);
    assert.equal(env.docListeners.get("mouseup")?.length, 1);

    // Non-primary mouseup does not release
    env.emitDoc("mouseup", { button: 2 });
    assert.equal(env.tracker.isHeld(), true);

    // Primary mouseup clears hold synchronously and dispatches release effect in microtask
    env.emitDoc("mouseup", { button: 0 });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length, 0);
    assert.equal(env.dispatched.length, 0);

    await flushMicrotasks();
    assert.equal(env.dispatched.length, 1);
    const effect = env.dispatched[0].effects as StateEffect<unknown>;
    assert.equal(effect.is(releasePassiveHoldEffect), true);
    const annos = env.dispatched[0].annotations as Array<{ type: unknown; value: unknown }>;
    assert.equal(annos.some((a) => a.type === Transaction.addToHistory && a.value === false), true);

    // Drag release with hasHold=false skips redundant dispatch
    env.hostState.hasHold = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);
    env.emitDoc("drag", {});
    assert.equal(env.tracker.isHeld(), false);
    await flushMicrotasks();
    assert.equal(env.dispatched.length, 1);

    // Destroy removes all listeners and cancels pending microtask
    env.hostState.hasHold = true;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    env.emitDoc("mouseup", { button: 0 });
    env.hostState.destroyed = true;
    env.tracker.destroy();
    await flushMicrotasks();
    assert.equal(env.dispatched.length, 1);
    assert.equal(env.scrollerListeners.get("mousedown")?.length, 0);
  });

  it("clears stale held state if a subsequent mousedown arrives after a lost mouseup", () => {
    const env = createMockTrackerEnv();
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), true);

    // Visual mode is now inactive and previous mouseup was lost; next mousedown resets stale hold
    env.hostState.active = false;
    env.emitScroller("mousedown", { button: 0, clientX: 200, target: { closest: () => null } });
    assert.equal(env.tracker.isHeld(), false);
    assert.equal(env.docListeners.get("mouseup")?.length, 0);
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
    // Sanity check exported type remains structurally aligned
    const dummy: VisualFieldValue | null = null;
    assert.equal(dummy, null);
  });
});
