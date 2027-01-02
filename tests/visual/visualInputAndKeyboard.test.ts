import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";
import { findMathRegion, MathRegion } from "../../src/editor/mathRegion";
import { executeSmartJump } from "../../src/editor/smartJump";
import {
  AsyncPasteElementLike,
  canCommitAsyncVisualPaste,
  classifyProxyBeforeInput,
  classifyProxyInput,
  PROXY_SENTINEL,
} from "../../src/editor/visual/proxyInputProtocol";
import {
  VisualBridgeConfig,
  VisualEditSession,
} from "../../src/editor/visual/visualEditSession";
import {
  nextCodePointPos,
  prevCodePointPos,
} from "../../src/editor/visual/visualSelectionActions";
import {
  classifyUnhandledModifierKey,
  shouldBypassObsidianRootScope,
  VisualKeyboardController,
} from "../../src/editor/visual/visualKeyboardController";
import {
  isVisualMathActive,
  visualMathActiveFacet,
} from "../../src/editor/visual/visualRegionLocator";
import { resolveArrowSkipTarget, VisualNavigator } from "../../src/editor/visual/visualNavigation";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";

function makeMockView(docStr: string, anchor: number, head = anchor, extensions: Extension[] = []) {
  let state = EditorState.create({
    doc: docStr,
    selection: { anchor, head },
    extensions,
  });
  const dispatches: unknown[] = [];
  const verticalMoves: Array<{ pos: number; forward: boolean }> = [];
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      dispatches.push(spec);
      state = state.update(spec).state;
    },
    moveVertically(range: EditorState["selection"]["main"], forward: boolean) {
      verticalMoves.push({ pos: range.head, forward });
      return range;
    },
    moveToLineBoundary(range: EditorState["selection"]["main"]) {
      return range;
    },
  };
  return {
    view: view as unknown as EditorView,
    dispatches,
    verticalMoves,
    getState: () => state,
  };
}

function makeKeyEvent(
  key: string,
  shiftKey = false,
  mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; altGraph?: boolean } = {}
) {
  let prevented = false;
  let stopped = false;
  const ev = {
    key,
    code: key,
    shiftKey,
    ctrlKey: Boolean(mods.ctrlKey),
    metaKey: Boolean(mods.metaKey),
    altKey: Boolean(mods.altKey),
    isComposing: false,
    getModifierState: (name: string) => name === "AltGraph" && Boolean(mods.altGraph),
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  } as unknown as KeyboardEvent;
  return { ev, isPrevented: () => prevented, isStopped: () => stopped };
}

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
      isPaste: false,
    });
    assert.deepEqual(classifyProxyBeforeInput("deleteContentBackward", true, true), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", true, null), {
      kind: "ignore",
    });
  });

  it("preserves paste/drop source on input events and never turns pasted newlines into Enter [5.8]", () => {
    for (const inputType of [
      "insertFromPaste",
      "insertFromPasteAsQuotation",
      "insertFromDrop",
      "insertFromYank",
    ]) {
      assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}$`, inputType, false, null), {
        kind: "text",
        text: "$",
        isPaste: true,
      });
      assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, inputType, false, null), {
        kind: "text",
        text: "\n",
        isPaste: true,
      });
      assert.deepEqual(classifyProxyInput("", inputType, false, null), {
        kind: "ignore",
      });
    }
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\r\n`, "insertFromPaste", false, null), {
      kind: "text",
      text: "\r\n",
      isPaste: true,
    });
  });
});

describe("Async visual clipboard paste guard [5.3]", () => {
  const makeLeaf = (active: boolean): AsyncPasteElementLike => ({
    classList: { contains: (cls) => cls === "mod-active" && active },
  });

  const makeEl = (inMenu = false): AsyncPasteElementLike => ({
    closest: (sel) => (sel === ".menu" && inMenu ? {} : null),
  });

  const makeCtx = (overrides: Record<string, unknown> = {}) => {
    const doc = { id: "doc1" };
    const sel = { id: 1, eq(other: { id: number }) { return other.id === this.id; } };
    const body = makeEl(false);
    const insideEl = makeEl(false);
    return {
      destroyed: false,
      rootConnected: true,
      text: "x+1",
      readOnly: false,
      doc,
      expectedDoc: doc,
      selection: sel,
      expectedSelection: sel,
      viewDestroyed: false,
      visualActive: true,
      ownerDocument: {
        activeElement: insideEl,
        body,
        hasFocus: () => true,
      },
      workspaceLeaf: makeLeaf(true),
      isInsideEditor: (el: AsyncPasteElementLike) => el === insideEl,
      proxyIsActiveElement: false,
      wantsFocus: true,
      ...overrides,
    };
  };

  it("allows commit when editor/proxy holds focus or focus is neutral with wantsFocus", () => {
    assert.equal(canCommitAsyncVisualPaste(makeCtx()), true);
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          proxyIsActiveElement: true,
          ownerDocument: { activeElement: null, body: makeEl(), hasFocus: () => true },
          wantsFocus: false,
        })
      ),
      true
    );

    const body = makeEl();
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: body, body, hasFocus: () => true },
          wantsFocus: true,
        })
      ),
      true
    );
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: null, body, hasFocus: () => true },
          wantsFocus: true,
        })
      ),
      true
    );
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: makeEl(true), body, hasFocus: () => true },
          wantsFocus: true,
        })
      ),
      true
    );
  });

  it("rejects commit when lifecycle, state, leaf, window focus, or focus intent changed", () => {
    const body = makeEl();
    const otherInput = makeEl(false);
    const otherSel = { id: 2, eq(other: { id: number }) { return other.id === this.id; } };

    assert.equal(canCommitAsyncVisualPaste(makeCtx({ destroyed: true })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ rootConnected: false })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ text: "" })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ readOnly: true })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ doc: { id: "doc2" } })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ selection: otherSel })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ viewDestroyed: true })), false);
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ visualActive: false })), false);
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: null, body, hasFocus: () => false },
        })
      ),
      false
    );
    assert.equal(canCommitAsyncVisualPaste(makeCtx({ workspaceLeaf: makeLeaf(false) })), false);
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: body, body, hasFocus: () => true },
          wantsFocus: false,
        })
      ),
      false
    );
    assert.equal(
      canCommitAsyncVisualPaste(
        makeCtx({
          ownerDocument: { activeElement: otherInput, body, hasFocus: () => true },
          wantsFocus: true,
        })
      ),
      false
    );
  });
});

describe("VisualKeyboardController — Unhandled Modifier Key Guard [5.11]", () => {
  it("classifies pure modifiers, F-keys, AltGr/Option chars, paste, global shortcuts, and blocked keys", () => {
    // Pure modifiers and F-keys always allow
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Shift", true).ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Control", false, { ctrlKey: true }).ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("F2").ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("F4", false, { altKey: true }).ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("F12").ev, true), "allow");

    // International character combos: AltGr and macOS Option+char
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("{", false, { ctrlKey: true, altKey: true }).ev, false),
      "allow"
    );
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("}", false, { altKey: true, altGraph: true }).ev, false),
      "allow"
    );
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("[", false, { altKey: true }).ev, true),
      "allow"
    );
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("Dead", false, { altKey: true }).ev, true),
      "allow"
    );

    // Native paste stops propagation without preventDefault
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("v", false, { ctrlKey: true }).ev, false), "paste");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("V", true, { ctrlKey: true }).ev, false), "paste");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("v", false, { metaKey: true }).ev, true), "paste");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("V", true, { metaKey: true }).ev, true), "paste");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("v", false, { ctrlKey: true }).ev, true), "block");

    // Global Obsidian / workspace shortcuts
    for (const k of ["p", "o", "f", "h", "g", "n", "t", "w", "s", ",", "q", "e", "0", "1", "9", "=", "+", "-"]) {
      assert.equal(
        classifyUnhandledModifierKey(makeKeyEvent(k, false, { ctrlKey: true }).ev, false),
        "allow",
        `Win Mod+${k}`
      );
      assert.equal(
        classifyUnhandledModifierKey(makeKeyEvent(k, false, { metaKey: true }).ev, true),
        "allow",
        `Mac Mod+${k}`
      );
    }
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("F", true, { ctrlKey: true }).ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("T", true, { metaKey: true }).ev, true), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("I", true, { ctrlKey: true }).ev, false), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("+", true, { ctrlKey: true }).ev, false), "allow");
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("ArrowLeft", false, { ctrlKey: true, altKey: true }).ev, false),
      "allow"
    );
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("ArrowRight", false, { metaKey: true, altKey: true }).ev, true),
      "allow"
    );
    assert.equal(
      classifyUnhandledModifierKey(makeKeyEvent("i", false, { metaKey: true, altKey: true }).ev, true),
      "allow"
    );
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Tab", false, { ctrlKey: true }).ev, true), "allow");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Tab", true, { metaKey: true }).ev, true), "allow");

    // Blocked editor shortcuts
    for (const k of ["b", "i", "k", "/", "d", "x", "c", "Backspace", "Delete", "ArrowLeft", "ArrowRight"]) {
      assert.equal(
        classifyUnhandledModifierKey(makeKeyEvent(k, false, { ctrlKey: true }).ev, false),
        "block",
        `Win block Mod+${k}`
      );
      assert.equal(
        classifyUnhandledModifierKey(makeKeyEvent(k, false, { metaKey: true }).ev, true),
        "block",
        `Mac block Mod+${k}`
      );
    }
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Backspace", false, { altKey: true }).ev, false), "block");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("Backspace", false, { altKey: true }).ev, true), "block");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("ArrowLeft", false, { altKey: true }).ev, true), "block");
    assert.equal(classifyUnhandledModifierKey(makeKeyEvent("k", false, { ctrlKey: true }).ev, true), "block");

    // Capture-phase Obsidian root Scope bypass aligns with the whitelist
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("b", false, { ctrlKey: true }).ev, false), true);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("v", false, { ctrlKey: true }).ev, false), true);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("Escape").ev, false), true);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("p", false, { ctrlKey: true }).ev, false), false);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("F2").ev, false), false);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("{", false, { ctrlKey: true, altKey: true }).ev, false), false);
    assert.equal(shouldBypassObsidianRootScope(makeKeyEvent("Shift", true).ev, false), false);
  });

  it("wires modifier guard after SmartInput hotkeys and handles paste/block/allow on collapsed and selected states", () => {
    const docStr = "$a+b$";
    const region: MathRegion = {
      blockFrom: 0,
      blockTo: docStr.length,
      contentFrom: 1,
      contentTo: docStr.length - 1,
      isBlock: false,
      isClosed: true,
    };
    const active = { region, source: "a+b", stops: collectCaretStops(buildMathTree("a+b")) };

    const makeConfig = (withModBRule: boolean): VisualBridgeConfig => ({
      getParseAmbiguousBars: () => true,
      isMac: false,
      smartInput: {
        isEnabled: () => withModBRule,
        getCompiledRules: () =>
          compileRules(
            withModBRule
              ? [
                  {
                    id: "custom-mod-b",
                    name: "Bold math",
                    group: "test",
                    type: "text",
                    enabled: true,
                    scope: "any",
                    triggerMode: "hotkey",
                    hotkey: "Mod+B",
                    trigger: "",
                    replacement: "\\mathbf{$0}",
                  },
                ]
              : []
          ),
        getDialect: () => "latex",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    });

    // 1. Unhandled Ctrl+B is blocked (preventDefault + stopPropagation)
    const v1 = makeMockView(docStr, 2);
    const modB1 = makeKeyEvent("b", false, { ctrlKey: true });
    new VisualKeyboardController(v1.view, active, null, makeConfig(false), () => undefined).handleKeydown(modB1.ev);
    assert.equal(modB1.isPrevented(), true);
    assert.equal(modB1.isStopped(), true);
    assert.equal(v1.getState().doc.toString(), "$a+b$");

    // 2. Custom SmartInput hotkey on Mod+B runs BEFORE the guard and succeeds
    const v2 = makeMockView(docStr, 2);
    const modB2 = makeKeyEvent("b", false, { ctrlKey: true });
    new VisualKeyboardController(v2.view, active, null, makeConfig(true), () => undefined).handleKeydown(modB2.ev);
    assert.equal(modB2.isPrevented(), true);
    assert.equal(modB2.isStopped(), true);
    assert.equal(v2.getState().doc.toString(), "$a\\mathbf{}+b$");

    // 3. Whitelisted Ctrl+P bubbles untouched
    const v3 = makeMockView(docStr, 2);
    const modP = makeKeyEvent("p", false, { ctrlKey: true });
    new VisualKeyboardController(v3.view, active, null, makeConfig(false), () => undefined).handleKeydown(modP.ev);
    assert.equal(modP.isPrevented(), false);
    assert.equal(modP.isStopped(), false);

    // 4. Ctrl+V calls stopPropagation WITHOUT preventDefault so native proxy paste fires
    const v4 = makeMockView(docStr, 2);
    const modV = makeKeyEvent("v", false, { ctrlKey: true });
    new VisualKeyboardController(v4.view, active, null, makeConfig(false), () => undefined).handleKeydown(modV.ev);
    assert.equal(modV.isPrevented(), false);
    assert.equal(modV.isStopped(), true);

    // 5. Non-empty visual selection also blocks Ctrl+B, allows Ctrl+P, and passes paste on Ctrl+V
    const vSel = makeMockView(docStr, 1, 4);
    const selCtrlB = makeKeyEvent("b", false, { ctrlKey: true });
    const selCtrlP = makeKeyEvent("p", false, { ctrlKey: true });
    const selCtrlV = makeKeyEvent("v", false, { ctrlKey: true });
    const ctrlSel = new VisualKeyboardController(vSel.view, active, null, makeConfig(false), () => undefined);
    ctrlSel.handleKeydown(selCtrlB.ev);
    ctrlSel.handleKeydown(selCtrlP.ev);
    ctrlSel.handleKeydown(selCtrlV.ev);
    assert.equal(selCtrlB.isPrevented(), true);
    assert.equal(selCtrlB.isStopped(), true);
    assert.equal(selCtrlP.isPrevented(), false);
    assert.equal(selCtrlP.isStopped(), false);
    assert.equal(selCtrlV.isPrevented(), false);
    assert.equal(selCtrlV.isStopped(), true);
  });
});

describe("VisualNavigator & VisualKeyboardController — skip, trigger suppression & surrogate safety", () => {
  it("resolveArrowSkipTarget skips inline, standalone block, consecutive block, and boundary formulas", () => {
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

    // 1. Collapsed Tab with triggers disabled: does not jump, still prevents focus escape
    const v1 = makeMockView(docStr, 1);
    const tab1 = makeKeyEvent("Tab", false);
    new VisualKeyboardController(v1.view, active, null, makeConfig(true), () => undefined).handleKeydown(tab1.ev);
    assert.equal(v1.dispatches.length, 0);
    assert.equal(tab1.isPrevented(), true);
    assert.equal(tab1.isStopped(), true);

    // 2. Non-empty selection Tab with triggers disabled: does not collapse, still prevents focus escape
    const v2 = makeMockView(docStr, 1, 3);
    const tab2 = makeKeyEvent("Tab", false);
    new VisualKeyboardController(v2.view, active, null, makeConfig(true), () => undefined).handleKeydown(tab2.ev);
    assert.equal(v2.dispatches.length, 0);
    assert.equal(tab2.isPrevented(), true);

    // 3. Input trigger rule with triggers disabled: falls through to plain character insertion
    const v3 = makeMockView(docStr, 2);
    new VisualEditSession(v3.view, active, makeConfig(true)).commitTextInput(" ", false);
    assert.equal(v3.getState().doc.toString(), "$a +b$");
    assert.equal(v3.getState().selection.main.head, 3);
  });

  it("deletes astral-plane Unicode math symbols cleanly as whole UTF-16 surrogate pairs on Backspace and Delete", () => {
    const docStr = "$x+𝔸$";
    const symStart = docStr.indexOf("𝔸");
    const symEnd = symStart + "𝔸".length;
    assert.equal(symEnd - symStart, 2);

    const textDoc = Text.of([docStr]);
    assert.equal(prevCodePointPos(textDoc, symEnd), symStart);
    assert.equal(nextCodePointPos(textDoc, symStart), symEnd);

    const region: MathRegion = {
      blockFrom: 0,
      blockTo: docStr.length,
      contentFrom: 1,
      contentTo: docStr.length - 1,
      isBlock: false,
      isClosed: true,
    };
    const source = "x+𝔸";
    const stops = collectCaretStops(buildMathTree(source, { parseAmbiguousBars: true }));
    const active = { region, source, stops };
    const config: VisualBridgeConfig = {
      getParseAmbiguousBars: () => true,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "unicode",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    };

    // Fallback Backspace after `𝔸` removes the entire surrogate pair without leaving a lone surrogate
    const vBs = makeMockView(docStr, symEnd);
    new VisualKeyboardController(vBs.view, active, null, config, () => undefined).handleKeydown(
      makeKeyEvent("Backspace").ev
    );
    assert.equal(vBs.getState().doc.toString(), "$x+$");
    assert.equal(vBs.getState().selection.main.head, symStart);

    // Forward Delete before `𝔸` removes the entire surrogate pair cleanly
    const vDel = makeMockView(docStr, symStart);
    new VisualKeyboardController(vDel.view, active, null, config, () => undefined).handleKeydown(
      makeKeyEvent("Delete").ev
    );
    assert.equal(vDel.getState().doc.toString(), "$x+$");
    assert.equal(vDel.getState().selection.main.head, symStart);
  });

  it("reports visual math active state per EditorState via Facet without cross-instance interference", () => {
    const inactiveState = EditorState.create({ doc: "$x$" });
    const activeState = EditorState.create({
      doc: "$x$",
      extensions: [visualMathActiveFacet.of(true)],
    });
    const secondInactive = EditorState.create({
      doc: "$y$",
      extensions: [visualMathActiveFacet.of(false)],
    });

    assert.equal(isVisualMathActive(inactiveState), false);
    assert.equal(isVisualMathActive(activeState), true);
    assert.equal(isVisualMathActive(secondInactive), false);
    // Earlier state remains unaffected after later states are created
    assert.equal(isVisualMathActive(activeState), true);
  });

  it("navigates across every \\text{} space stop symmetrically with ArrowRight and ArrowLeft", () => {
    const src = "\\text{hello world}";
    const docStr = `$${src}$`;
    const region: MathRegion = {
      blockFrom: 0,
      blockTo: docStr.length,
      contentFrom: 1,
      contentTo: docStr.length - 1,
      isBlock: false,
      isClosed: true,
    };
    const stops = collectCaretStops(buildMathTree(src, { parseAmbiguousBars: true }));
    const active = { region, source: src, stops };

    // Walk right from start across every stop including both sides of the space (offsets 11 & 12)
    const mock = makeMockView(docStr, region.contentFrom + stops[0].offset);
    const nav = new VisualNavigator(mock.view, active, null, true, () => undefined);
    const rightOffsets = [mock.getState().selection.main.head - region.contentFrom];
    for (let i = 1; i < stops.length; i++) {
      nav.moveHorizontal(mock.getState().selection.main.head - region.contentFrom, 1);
      rightOffsets.push(mock.getState().selection.main.head - region.contentFrom);
    }
    assert.deepEqual(rightOffsets, stops.map((s) => s.offset));
    assert.ok(rightOffsets.includes(11) && rightOffsets.includes(12));

    // Walk back left from end to start
    const leftOffsets = [mock.getState().selection.main.head - region.contentFrom];
    for (let i = 1; i < stops.length; i++) {
      nav.moveHorizontal(mock.getState().selection.main.head - region.contentFrom, -1);
      leftOffsets.push(mock.getState().selection.main.head - region.contentFrom);
    }
    leftOffsets.reverse();
    assert.deepEqual(leftOffsets, rightOffsets);
  });

  it("recognizes empty inline $|$ in findMathRegion for Tab exit and protects hidden $ delimiters on Backspace/Delete", () => {
    // Empty inline $|$ is recognized by findMathRegion and Tab exits cleanly
    const emptyState = EditorState.create({ doc: "$$", selection: { anchor: 1 } });
    const emptyRegion = findMathRegion(emptyState, 1);
    assert.deepEqual(emptyRegion, {
      blockFrom: 0,
      blockTo: 2,
      contentFrom: 1,
      contentTo: 1,
      isBlock: false,
      isClosed: true,
    });

    const tabMock = makeMockView("$$", 1);
    assert.equal(executeSmartJump(tabMock.view, true, "rightSingle", true), true);
    assert.equal(tabMock.getState().doc.toString(), "$$ ");
    assert.equal(tabMock.getState().selection.main.head, 3);

    // Non-empty `$x+1$` blocks Backspace at contentFrom and Delete at contentTo (never eats hidden `$`)
    const docStr = "$\\frac{a}{b}+x$";
    const src = "\\frac{a}{b}+x";
    const region: MathRegion = {
      blockFrom: 0,
      blockTo: docStr.length,
      contentFrom: 1,
      contentTo: docStr.length - 1,
      isBlock: false,
      isClosed: true,
    };
    const active = { region, source: src, stops: collectCaretStops(buildMathTree(src)) };
    const cfg: VisualBridgeConfig = {
      getParseAmbiguousBars: () => true,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    };

    const atStart = makeMockView(docStr, region.contentFrom);
    new VisualEditSession(atStart.view, active, cfg).deleteBackwardFallback();
    assert.equal(atStart.getState().doc.toString(), docStr);

    const atEnd = makeMockView(docStr, region.contentTo);
    new VisualEditSession(atEnd.view, active, cfg).deleteForwardFallback();
    assert.equal(atEnd.getState().doc.toString(), docStr);

    // Forward Delete at `|\frac{a}{b}+x` atomically removes `\frac{a}{b}`
    new VisualEditSession(atStart.view, active, cfg).deleteForwardFallback();
    assert.equal(atStart.getState().doc.toString(), "$+x$");
    assert.equal(atStart.getState().selection.main.head, 1);

    // Forward Delete before closing `}` inside `\frac{a|}{b}+x` is safely blocked
    const insideFrac = makeMockView(docStr, 1 + 7);
    new VisualEditSession(insideFrac.view, active, cfg).deleteForwardFallback();
    assert.equal(insideFrac.getState().doc.toString(), docStr);
  });

  it("exitVertically treats non-standalone `> $$x$$` as inline and standalone `$$\\nx\\n$$` as block", () => {
    // Non-standalone inline `$$x$$` inside a blockquote uses blockFrom/blockTo + native vertical move
    const inlineBlockDoc = "above\n> $$x$$\nbelow";
    const blockFrom = inlineBlockDoc.indexOf("$$");
    const blockTo = blockFrom + "$$x$$".length;
    const inlineBlockRegion: MathRegion = {
      blockFrom,
      blockTo,
      contentFrom: blockFrom + 2,
      contentTo: blockTo - 2,
      isBlock: true,
      isClosed: true,
    };
    const inlineActive = {
      region: inlineBlockRegion,
      source: "x",
      stops: collectCaretStops(buildMathTree("x")),
    };
    const m1 = makeMockView(inlineBlockDoc, blockFrom + 2);
    new VisualNavigator(m1.view, inlineActive, null, true, () => undefined).exitVertically(1);
    assert.equal(m1.getState().selection.main.head, blockTo);
    assert.deepEqual(m1.verticalMoves, [{ pos: blockTo, forward: true }]);

    // Standalone `$$\nx\n$$` jumps directly to the next line start without calling moveVertically
    const standaloneDoc = "above\n$$\nx\n$$\nbelow";
    const sFrom = standaloneDoc.indexOf("$$");
    const sTo = standaloneDoc.lastIndexOf("$$") + 2;
    const standaloneRegion: MathRegion = {
      blockFrom: sFrom,
      blockTo: sTo,
      contentFrom: sFrom + 2,
      contentTo: sTo - 2,
      isBlock: true,
      isClosed: true,
    };
    const standaloneActive = {
      region: standaloneRegion,
      source: "\nx\n",
      stops: collectCaretStops(buildMathTree("\nx\n")),
    };
    const m2 = makeMockView(standaloneDoc, sFrom + 3);
    new VisualNavigator(m2.view, standaloneActive, null, true, () => undefined).exitVertically(1);
    assert.equal(m2.getState().selection.main.head, standaloneDoc.indexOf("below"));
    assert.deepEqual(m2.verticalMoves, []);
  });

  it("exitHorizontally reuses smartJump exit rules for inline spacing and block/callout newlines", () => {
    const makeRegionActive = (docStr: string, src: string, isBlock: boolean) => {
      const delim = isBlock ? "$$" : "$";
      const blockFrom = docStr.indexOf(delim);
      const blockTo = blockFrom + delim.length + src.length + delim.length;
      const region: MathRegion = {
        blockFrom,
        blockTo,
        contentFrom: blockFrom + delim.length,
        contentTo: blockTo - delim.length,
        isBlock,
        isClosed: true,
      };
      return {
        region,
        source: src,
        stops: collectCaretStops(buildMathTree(src, { parseAmbiguousBars: true })),
      };
    };

    // Inline right exit at end of doc inserts trailing space: `$\sum|$` -> `$\sum$ |`
    let focusReturned = 0;
    const inlineEnd = makeRegionActive("$\\sum$", "\\sum", false);
    const mRight = makeMockView("$\\sum$", inlineEnd.region.contentTo);
    new VisualNavigator(mRight.view, inlineEnd, null, true, () => {
      focusReturned++;
    }).moveHorizontal(inlineEnd.source.length, 1);
    assert.equal(mRight.getState().doc.toString(), "$\\sum$ ");
    assert.equal(mRight.getState().selection.main.head, "$\\sum$ ".length);
    assert.equal(focusReturned, 1);

    // Inline right exit with existing space skips over it without duplicating
    const inlineWithSpace = makeRegionActive("$\\sum$ foo", "\\sum", false);
    const mRightSpace = makeMockView("$\\sum$ foo", inlineWithSpace.region.contentTo);
    new VisualNavigator(mRightSpace.view, inlineWithSpace, null, true, () => undefined)
      .moveHorizontal(inlineWithSpace.source.length, 1);
    assert.equal(mRightSpace.getState().doc.toString(), "$\\sum$ foo");
    assert.equal(mRightSpace.getState().selection.main.head, "$\\sum$ ".length);

    // Inline left exit with tight preceding text inserts space: `foo$|\sum$` -> `foo| $\sum$`
    const inlineTightLeft = makeRegionActive("foo$\\sum$", "\\sum", false);
    const mLeftTight = makeMockView("foo$\\sum$", inlineTightLeft.region.contentFrom);
    new VisualNavigator(mLeftTight.view, inlineTightLeft, null, true, () => undefined)
      .moveHorizontal(0, -1);
    assert.equal(mLeftTight.getState().doc.toString(), "foo $\\sum$");
    assert.equal(mLeftTight.getState().selection.main.head, 3);

    // Inline left exit at line start moves to 0 without inserting leading space
    const mLeftStart = makeMockView("$\\sum$", inlineEnd.region.contentFrom);
    new VisualNavigator(mLeftStart.view, inlineEnd, null, true, () => undefined)
      .moveHorizontal(0, -1);
    assert.equal(mLeftStart.getState().doc.toString(), "$\\sum$");
    assert.equal(mLeftStart.getState().selection.main.head, 0);

    // Standalone block math right exit at EOF inserts newline; with next line just moves
    const blockEof = makeRegionActive("$$\\sum$$", "\\sum", true);
    const mBlockEof = makeMockView("$$\\sum$$", blockEof.region.contentTo);
    new VisualNavigator(mBlockEof.view, blockEof, null, true, () => undefined)
      .moveHorizontal(blockEof.source.length, 1);
    assert.equal(mBlockEof.getState().doc.toString(), "$$\\sum$$\n");
    assert.equal(mBlockEof.getState().selection.main.head, "$$\\sum$$\n".length);

    const blockNextLine = makeRegionActive("$$\\sum$$\nabc", "\\sum", true);
    const mBlockNext = makeMockView("$$\\sum$$\nabc", blockNextLine.region.contentTo);
    new VisualNavigator(mBlockNext.view, blockNextLine, null, true, () => undefined)
      .moveHorizontal(blockNextLine.source.length, 1);
    assert.equal(mBlockNext.getState().doc.toString(), "$$\\sum$$\nabc");
    assert.equal(mBlockNext.getState().selection.main.head, "$$\\sum$$\n".length);

    // Blockquote / Callout block math right exit at EOF preserves `> ` continuation prefix
    const calloutBlock = makeRegionActive("> $$\\sum$$", "\\sum", true);
    const mCallout = makeMockView("> $$\\sum$$", calloutBlock.region.contentTo);
    new VisualNavigator(mCallout.view, calloutBlock, null, true, () => undefined)
      .moveHorizontal(calloutBlock.source.length, 1);
    assert.equal(mCallout.getState().doc.toString(), "> $$\\sum$$\n> ");
    assert.equal(mCallout.getState().selection.main.head, "> $$\\sum$$\n> ".length);
  });

  it("[PLAN 101 / Issue #5] avoids swallowed ArrowRight across whitespace gaps and keeps \\end{align} newline intact through Enter/Backspace", () => {
    const makeActive = (docStr: string, src: string, isBlock: boolean) => {
      const delim = isBlock ? "$$" : "$";
      const blockFrom = docStr.indexOf(delim);
      const blockTo = blockFrom + delim.length + src.length + delim.length;
      const region: MathRegion = {
        blockFrom,
        blockTo,
        contentFrom: blockFrom + delim.length,
        contentTo: blockTo - delim.length,
        isBlock,
        isClosed: true,
      };
      return {
        region,
        source: src,
        stops: collectCaretStops(buildMathTree(src, { parseAmbiguousBars: true })),
      };
    };

    // 1. Empty `mb22` Cell 0 (`rel=18`, placeholder at `19`): ArrowRight steps immediately to Cell 1 (`22`), never stalls on `19`
    const mbSrc = "\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}";
    const mbDoc = `$$${mbSrc}$$`;
    const mbActive = makeActive(mbDoc, mbSrc, true);
    const mbMock = makeMockView(mbDoc, mbActive.region.contentFrom + "\\begin{bmatrix}\n  ".length);
    new VisualNavigator(mbMock.view, mbActive, null, true, () => undefined).moveHorizontal(
      "\\begin{bmatrix}\n  ".length,
      1
    );
    assert.equal(mbMock.getState().selection.main.head - mbActive.region.contentFrom, 22);

    // 2. Inline `\begin{cases} c| \end{cases}` (`rel=15`, stop at `16`): ArrowRight exits cases to `27`, ArrowLeft goes to `14`
    const inlineCases = "\\begin{cases} c \\end{cases}";
    const icDoc = `$${inlineCases}$`;
    const icActive = makeActive(icDoc, inlineCases, false);
    const icRight = makeMockView(icDoc, icActive.region.contentFrom + 15);
    new VisualNavigator(icRight.view, icActive, null, true, () => undefined).moveHorizontal(15, 1);
    assert.equal(icRight.getState().selection.main.head - icActive.region.contentFrom, inlineCases.length);
    const icLeft = makeMockView(icDoc, icActive.region.contentFrom + 15);
    new VisualNavigator(icLeft.view, icActive, null, true, () => undefined).moveHorizontal(15, -1);
    assert.equal(icLeft.getState().selection.main.head - icActive.region.contentFrom, 14);

    // 3. Selection-replace `$a| + y$` (`rel=1`, stop at `2`): ArrowRight steps to `4` (after `+ `), ArrowLeft goes to `0`
    const plusActive = makeActive("$a + y$", "a + y", false);
    const pRight = makeMockView("$a + y$", plusActive.region.contentFrom + 1);
    new VisualNavigator(pRight.view, plusActive, null, true, () => undefined).moveHorizontal(1, 1);
    assert.equal(pRight.getState().selection.main.head - plusActive.region.contentFrom, 4);
    const pLeft = makeMockView("$a + y$", plusActive.region.contentFrom + 1);
    new VisualNavigator(pLeft.view, plusActive, null, true, () => undefined).moveHorizontal(1, -1);
    assert.equal(pLeft.getState().selection.main.head - plusActive.region.contentFrom, 0);

    // 4. End-to-end Issue #5 sequence: Enter + type `&98765` + Backspace x8 keeps `\n\end{align}` cleanly on its own line
    const initDoc = "$$\n\\begin{align}\n&123456789\n\\end{align}\n$$";
    const cursorAfter9 = initDoc.indexOf("9") + 1;
    const mock = makeMockView(initDoc, cursorAfter9, cursorAfter9, [createFullHyperMdLanguage()]);
    const cfg: VisualBridgeConfig = {
      getParseAmbiguousBars: () => true,
      smartInput: { isEnabled: () => false, getCompiledRules: () => compileRules([]), getDialect: () => "latex" },
      smartJumps: [],
      smartBackspace: { isEnabled: () => true },
    };
    const makeLiveSession = () => {
      const docStr = mock.getState().doc.toString();
      const src = docStr.slice(2, docStr.length - 2);
      return new VisualEditSession(mock.view, makeActive(docStr, src, true), cfg);
    };

    makeLiveSession().insertEnter();
    makeLiveSession().commitTextInput("&98765", false);
    assert.equal(
      mock.getState().doc.toString(),
      "$$\n\\begin{align}\n&123456789\\\\\n&98765\n\\end{align}\n$$"
    );
    // 6 backspaces remove `&98765`, 7th removes `\\\n`, 8th removes `9` — never touching `\n\end{align}`
    for (let k = 0; k < 8; k++) makeLiveSession().backspace();
    assert.equal(
      mock.getState().doc.toString(),
      "$$\n\\begin{align}\n&12345678\n\\end{align}\n$$"
    );

    // [PLAN 104] insertEnter inside list-indented block math preserves leading block indent
    const indentedDoc = "1. item\n   $$\n   a\n   $$";
    const aEnd = indentedDoc.indexOf("a") + 1;
    const indentMock = makeMockView(indentedDoc, aEnd, aEnd, [createFullHyperMdLanguage()]);
    const indentBlockFrom = indentedDoc.indexOf("$$");
    const indentBlockTo = indentedDoc.length;
    const indentRegion: MathRegion = {
      blockFrom: indentBlockFrom,
      blockTo: indentBlockTo,
      contentFrom: indentBlockFrom + 2,
      contentTo: indentBlockTo - 2,
      isBlock: true,
      isClosed: true,
    };
    const indentSrc = indentedDoc.slice(indentRegion.contentFrom, indentRegion.contentTo);
    const indentSession = new VisualEditSession(
      indentMock.view,
      { region: indentRegion, source: indentSrc, stops: collectCaretStops(buildMathTree(indentSrc)) },
      cfg
    );
    indentSession.insertEnter();
    assert.equal(indentMock.getState().doc.toString(), "1. item\n   $$\n   a\\\\\n   \n   $$");
  });
});
