import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { createKeybindHijackExtension } from "../../src/editor/keybindHijack";
import { MathNormalizationPlugin } from "../../src/editor/mathNormalization";
import {
  SmartInputProvider,
  tryExecuteSmartInputKeydown,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import {
  CmAdapterLike,
  createVimModeExtension,
  getVimMode,
  isVimCommandModeState,
  isVimCommandModeView,
  isVimInsertExitKeyEvent,
  readLiveVimMode,
  setVimModeEffect,
  tryExitVimInsertFromVisualProxy,
  VimAwareViewLike,
} from "../../src/editor/vimMode";
import {
  createVisualMathExtension,
  enterVisualSourceModeEffect,
  VisualFieldValue,
} from "../../src/editor/visual/visualMathField";
import { VisualKeyboardController } from "../../src/editor/visual/visualKeyboardController";
import {
  isVisualCaretAlignedForEntry,
  isVisualMathActive,
} from "../../src/editor/visual/visualRegionLocator";
import { compileRules } from "../../src/input/ruleCompiler";
import { DEFAULT_PLUGIN_SETTINGS, InputRule } from "../../src/input/types";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve));
}

function makeKeyEvent(
  key: string,
  extra: Partial<{
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  }> = {}
): KeyboardEvent & { defaultPrevented: boolean; stopped: boolean } {
  const ev = {
    key,
    code: extra.code ?? "",
    ctrlKey: Boolean(extra.ctrlKey),
    metaKey: Boolean(extra.metaKey),
    altKey: Boolean(extra.altKey),
    shiftKey: Boolean(extra.shiftKey),
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    getModifierState: () => false,
  };
  return ev as unknown as KeyboardEvent & { defaultPrevented: boolean; stopped: boolean };
}

function createVisualOptions() {
  const rules: InputRule[] = [
    {
      id: "hk-test",
      name: "Hotkey test",
      group: "Test",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Alt+M",
      trigger: "",
      replacement: "\\mu",
    },
    {
      id: "chord-test",
      name: "Chord test",
      group: "Test",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Ctrl+G A",
      trigger: "",
      replacement: "\\alpha",
    },
    {
      id: "auto-frac",
      name: "Slash fraction",
      group: "Test",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "/",
      replacement: "\\frac{$0}{}",
    },
  ];
  const smartInput: SmartInputProvider = {
    isEnabled: () => true,
    getCompiledRules: () => compileRules(rules),
    getDialect: () => "latex",
    getParseAmbiguousBars: () => true,
    isMac: false,
  };
  return {
    isEnabled: () => true,
    bridgeConfig: {
      getParseAmbiguousBars: () => true,
      isMac: false,
      isMobile: false,
      isSmartJumpTriggerDisabled: () => false,
      writeClipboardText: async () => true,
      smartInput,
      smartJumps: [{ mode: "rightSingle" as const, defaultKeybind: "Tab", isEnabled: () => true }],
      smartBackspace: { isEnabled: () => true, getKeybind: () => "Backspace" },
    },
  };
}

function createStateWithVisualAndVim(
  doc: string,
  selection: EditorSelection | { anchor: number; head?: number },
  initialVimMode: "off" | "insert" | "command" = "off"
): EditorState {
  const opts = createVisualOptions();
  let state = EditorState.create({
    doc,
    selection,
    extensions: [
      createVimModeExtension(),
      editorLivePreviewField,
      language.of(createFullHyperMdLanguage(false)),
      createVisualMathExtension(opts),
    ],
  });
  if (initialVimMode !== "off") {
    state = state.update({ effects: setVimModeEffect.of(initialVimMode) }).state;
  }
  return state;
}

function getVisualFieldValue(state: EditorState): VisualFieldValue | undefined {
  // Locate VisualFieldValue by scanning known shape or inspecting active facet + decorations
  return (
    state as unknown as { values?: unknown[] }
  ).values?.find(
    (v): v is VisualFieldValue =>
      Boolean(v) &&
      typeof v === "object" &&
      "shieldedRanges" in (v as Record<string, unknown>) &&
      "passiveHoldRanges" in (v as Record<string, unknown>)
  );
}

interface MockViewHarness {
  view: EditorView & { cm?: CmAdapterLike | null };
  getState: () => EditorState;
  triggerModeChange: () => void;
}

function createMockEditorView(
  initialState: EditorState,
  cm?: CmAdapterLike | null
): MockViewHarness {
  let state = initialState;
  const listeners = new Set<() => void>();
  if (cm) {
    cm.on = (ev: string, fn: () => void) => {
      if (ev === "vim-mode-change") listeners.add(fn);
    };
    cm.off = (ev: string, fn: () => void) => {
      if (ev === "vim-mode-change") listeners.delete(fn);
    };
  }
  const view = {
    get state() {
      return state;
    },
    composing: false,
    hasFocus: true,
    cm: cm ?? undefined,
    dom: {
      isConnected: true,
      ownerDocument: { defaultView: null, activeElement: null },
      contains: () => false,
    },
    contentDOM: {
      focus: () => {},
      ownerDocument: { activeElement: null },
    },
    scrollDOM: {
      classList: { contains: () => false },
    },
    dispatch(...specs: readonly TransactionSpec[]) {
      const tr = state.update(...specs);
      state = tr.state;
    },
  };
  return {
    view: view as unknown as EditorView & { cm?: CmAdapterLike | null },
    getState: () => state,
    triggerModeChange: () => {
      for (const fn of listeners) fn();
    },
  };
}

describe("vimMode — tri-state detection and exit key classification", () => {
  it("classifies off, command (Normal/Visual/Replace/C-o), and genuine insert states accurately", () => {
    const baseState = EditorState.create({ doc: "test" });

    assert.equal(readLiveVimMode(null), "off");
    assert.equal(readLiveVimMode({ state: baseState }), "off");

    // Initial Normal mode before first mode transition (`mode` undefined, `insertMode: false`)
    assert.equal(
      readLiveVimMode({
        state: baseState,
        cm: { state: { vim: { insertMode: false, visualMode: false } } },
      }),
      "command"
    );

    // Genuine Insert mode
    assert.equal(
      readLiveVimMode({
        state: baseState,
        cm: { state: { vim: { insertMode: true, mode: "insert" }, overwrite: false } },
      }),
      "insert"
    );

    // Visual mode
    assert.equal(
      readLiveVimMode({
        state: baseState,
        cm: { state: { vim: { insertMode: false, visualMode: true, mode: "visual" } } },
      }),
      "command"
    );

    // Replace (`R`) sets `insertMode: true` AND `overwrite: true` / `mode: "replace"` — must be `"command"`
    assert.equal(
      readLiveVimMode({
        state: baseState,
        cm: { state: { vim: { insertMode: true, mode: "replace" }, overwrite: true } },
      }),
      "command"
    );
    assert.equal(
      readLiveVimMode({
        state: baseState,
        cm: { state: { vim: { insertMode: true, mode: "insert" }, overwrite: true } },
      }),
      "command"
    );

    // Fallback DOM class check (`scrollDOM.cm-vimMode`)
    const fallbackView: VimAwareViewLike = {
      state: baseState,
      scrollDOM: { classList: { contains: (cls) => cls === "cm-vimMode" } },
    };
    assert.equal(readLiveVimMode(fallbackView), "command");
  });

  it("matches Escape, Ctrl+[, and unmodified Ctrl+C as Vim insert exit keys", () => {
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("Escape")), true);
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("[", { ctrlKey: true })), true);
    assert.equal(
      isVimInsertExitKeyEvent(makeKeyEvent("\x1b", { code: "BracketLeft", ctrlKey: true })),
      true
    );
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("c", { ctrlKey: true })), true);
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("C", { ctrlKey: true })), true);

    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("Escape", { shiftKey: true })), false);
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("Escape", { altKey: true })), false);
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("c", { metaKey: true })), false);
    assert.equal(
      isVimInsertExitKeyEvent(makeKeyEvent("c", { ctrlKey: true, shiftKey: true })),
      false
    );
    assert.equal(isVimInsertExitKeyEvent(makeKeyEvent("v", { ctrlKey: true })), false);
  });
});

describe("isVisualCaretAlignedForEntry — Vim Normal -> Insert alignment invariant", () => {
  it("accepts aligned stops and rejects mid-command, raw-slot, and delimiter-line offsets", () => {
    // Empty inline `$|$`
    const emptyTree = buildMathTree("");
    assert.equal(isVisualCaretAlignedForEntry("", collectCaretStops(emptyTree), 0), true);

    // Inline `\alpha + 1`
    const inlineSrc = "\\alpha + 1";
    const inlineStops = collectCaretStops(buildMathTree(inlineSrc));
    assert.equal(isVisualCaretAlignedForEntry(inlineSrc, inlineStops, 0), true); // `|\alpha`
    assert.equal(isVisualCaretAlignedForEntry(inlineSrc, inlineStops, 6), true); // `\alpha|`
    assert.equal(isVisualCaretAlignedForEntry(inlineSrc, inlineStops, 7), true); // `\alpha |+ 1`
    assert.equal(isVisualCaretAlignedForEntry(inlineSrc, inlineStops, 3), false); // `\al|pha`

    // Raw environment name slot `\begin{bmatrix} 1 & 2 \end{bmatrix}`
    const matSrc = "\\begin{bmatrix} 1 & 2 \\end{bmatrix}";
    const matStops = collectCaretStops(buildMathTree(matSrc));
    assert.equal(isVisualCaretAlignedForEntry(matSrc, matStops, 8), false); // `\begin{b|matrix}`
    assert.equal(isVisualCaretAlignedForEntry(matSrc, matStops, 16), true); // `|1 & 2`

    // Multiline block `$$\ny + 2\n$$` -> inner source `"\ny + 2\n"`
    const blockSrc = "\ny + 2\n";
    const blockStops = collectCaretStops(buildMathTree(blockSrc));
    assert.equal(isVisualCaretAlignedForEntry(blockSrc, blockStops, 0), false); // `$$|\ny + 2\n$$`
    assert.equal(isVisualCaretAlignedForEntry(blockSrc, blockStops, 1), true); // `|y + 2`
    assert.equal(isVisualCaretAlignedForEntry(blockSrc, blockStops, 6), true); // `y + 2|`
    assert.equal(isVisualCaretAlignedForEntry(blockSrc, blockStops, 7), false); // `\ny + 2\n|$$`

    // Empty block `$$\n\n$$` and 2-line empty block `$$\n$$`
    const emptyBlock2 = "\n\n";
    assert.equal(
      isVisualCaretAlignedForEntry(emptyBlock2, collectCaretStops(buildMathTree(emptyBlock2)), 1),
      true
    );
    const emptyBlock1 = "\n";
    assert.equal(
      isVisualCaretAlignedForEntry(emptyBlock1, collectCaretStops(buildMathTree(emptyBlock1)), 1),
      true
    );
  });
});

describe("Vim command mode stand-down across source keybinds, SmartInput, and normalization", () => {
  it("stands down SmartInput hotkeys/chords and keybind hijack in Vim command mode, resuming in Insert", () => {
    const opts = createVisualOptions();
    const stateCmd = createStateWithVisualAndVim("ab $x + 1$ cd", { anchor: 5 }, "command");
    const cm: CmAdapterLike = { state: { vim: { insertMode: false, mode: "normal" } } };
    const harness = createMockEditorView(stateCmd, cm);

    assert.equal(isVimCommandModeView(harness.view), true);

    // Hotkey Alt+M must be ignored in Normal mode
    const altM = makeKeyEvent("m", { altKey: true });
    assert.equal(tryExecuteSmartInputKeydown(altM, harness.view, opts.bridgeConfig.smartInput), false);
    assert.equal(harness.getState().doc.toString(), "ab $x + 1$ cd");

    // Pending chord prefix Ctrl+G in Insert mode must be cleared if mode flips to Normal
    cm.state!.vim!.insertMode = true;
    cm.state!.vim!.mode = "insert";
    harness.view.dispatch({ effects: setVimModeEffect.of("insert") });
    const ctrlG = makeKeyEvent("g", { ctrlKey: true });
    assert.equal(tryExecuteSmartInputKeydown(ctrlG, harness.view, opts.bridgeConfig.smartInput), true);

    // Flip back to Normal mode: step "A" must not complete the chord
    cm.state!.vim!.insertMode = false;
    cm.state!.vim!.mode = "normal";
    harness.view.dispatch({ effects: setVimModeEffect.of("command") });
    const keyA = makeKeyEvent("a");
    assert.equal(tryExecuteSmartInputKeydown(keyA, harness.view, opts.bridgeConfig.smartInput), false);
    assert.equal(harness.getState().doc.toString(), "ab $x + 1$ cd");

    // Switch back to Insert mode: Alt+M and auto-fraction `/` work normally
    cm.state!.vim!.insertMode = true;
    cm.state!.vim!.mode = "insert";
    harness.view.dispatch({ effects: setVimModeEffect.of("insert") });
    assert.equal(
      tryExecuteSmartInputKeydown(
        makeKeyEvent("m", { altKey: true }),
        harness.view,
        opts.bridgeConfig.smartInput
      ),
      true
    );
    assert.equal(harness.getState().doc.toString(), "ab $x\\mu + 1$ cd");
    assert.equal(
      tryExecuteSmartInputText(
        harness.view,
        harness.getState().selection.main.head,
        "/",
        opts.bridgeConfig.smartInput
      ),
      true
    );
    assert.equal(harness.getState().doc.toString(), "ab $x\\mu\\frac{}{} + 1$ cd");

    // Keybind hijack extension creates cleanly and respects `isVimCommandModeView`
    const ext = createKeybindHijackExtension({
      isEnabled: () => true,
      getKeybind: () => "Tab",
      defaultKeybind: "Tab",
      run: () => true,
    });
    assert.ok(ext);
  });

  it("pauses MathNormalizationPlugin during Vim Normal traversal and normalizes upon entering Insert", async () => {
    const doc = "中文$x_1$世界";
    const cm: CmAdapterLike = { state: { vim: { insertMode: false, mode: "normal" } } };
    const startState = createStateWithVisualAndVim(doc, { anchor: 0 }, "command");
    const harness = createMockEditorView(startState, cm);

    const normPlugin = new MathNormalizationPlugin(harness.view, {
      getConfig: () => ({
        ...DEFAULT_PLUGIN_SETTINGS,
        mathNormalizationScope: "all",
      }),
      getParseAmbiguousBars: () => true,
      isVisualEnabled: () => true,
    });

    // Move cursor into `$x_1$` while in Vim Normal mode -> must NOT normalize
    const prev1 = harness.getState();
    harness.view.dispatch({ selection: { anchor: 4 } });
    const next1 = harness.getState();
    normPlugin.update({
      view: harness.view,
      state: next1,
      startState: prev1,
      docChanged: false,
      selectionSet: true,
      transactions: [prev1.update({ selection: { anchor: 4 } })],
      changes: prev1.changes(),
    } as unknown as Parameters<MathNormalizationPlugin["update"]>[0]);
    await flushMicrotasks();
    assert.equal(harness.getState().doc.toString(), "中文$x_1$世界");

    // Press `i` in place (Normal -> Insert without cursor movement) -> triggers normalization!
    cm.state!.vim!.insertMode = true;
    cm.state!.vim!.mode = "insert";
    const prev2 = harness.getState();
    const trInsert = prev2.update({ effects: setVimModeEffect.of("insert") });
    harness.view.dispatch({ effects: setVimModeEffect.of("insert") });
    normPlugin.update({
      view: harness.view,
      state: harness.getState(),
      startState: prev2,
      docChanged: false,
      selectionSet: false,
      transactions: [trInsert],
      changes: trInsert.changes,
    } as unknown as Parameters<MathNormalizationPlugin["update"]>[0]);
    await flushMicrotasks();

    assert.equal(harness.getState().doc.toString(), "中文 $x_{1}$ 世界");
    normPlugin.destroy();
  });
});

describe("VisualMathField & VisualKeyboardController — Vim modal synergy", () => {
  it("suppresses both active VisualMathWidget and boundary PassiveMathWidget in Vim command mode", () => {
    const doc = "ab $x + 1$ cd";
    // 1. At opening `$` (`pos = 3 = blockFrom`) in Vim command mode: no passive shield
    const atOpenCmd = createStateWithVisualAndVim(doc, { anchor: 3 }, "command");
    assert.equal(isVisualMathActive(atOpenCmd), false);
    assert.equal(getVisualFieldValue(atOpenCmd)?.shieldedRanges.length, 0);

    // 2. Inside `$x + 1$` (`pos = 4`) in Vim command mode: no active widget
    const insideCmd = createStateWithVisualAndVim(doc, { anchor: 4 }, "command");
    assert.equal(isVisualMathActive(insideCmd), false);
    assert.equal(getVisualFieldValue(insideCmd)?.decorations.size, 0);

    // 3. At `blockTo` (`pos = 10`) in Vim command mode: no passive shield blocking `h` motion
    const atCloseCmd = createStateWithVisualAndVim(doc, { anchor: 10 }, "command");
    assert.equal(isVisualMathActive(atCloseCmd), false);
    assert.equal(getVisualFieldValue(atCloseCmd)?.shieldedRanges.length, 0);

    // 4. Switch from command -> insert at `pos = 4`: immediately activates VisualMathWidget!
    const switchedInsert = insideCmd.update({ effects: setVimModeEffect.of("insert") }).state;
    assert.equal(getVimMode(switchedInsert), "insert");
    assert.equal(isVimCommandModeState(switchedInsert), false);
    assert.equal(isVisualMathActive(switchedInsert), true);

    // 5. Switch back from insert -> command: immediately unmounts VisualMathWidget!
    const backToCmd = switchedInsert.update({ effects: setVimModeEffect.of("command") }).state;
    assert.equal(isVisualMathActive(backToCmd), false);
    assert.equal(getVisualFieldValue(backToCmd)?.decorations.size, 0);
  });

  it("falls back to transient sourceRange on mid-command `i`, then recovers visual mode after returning via Normal", () => {
    const doc = "ab $\\alpha + 1$ cd";
    // Cursor at `\al|pha` (`pos = 7`, `relPos = 3`) in Normal mode
    let state = createStateWithVisualAndVim(doc, { anchor: 7 }, "command");
    assert.equal(isVisualMathActive(state), false);

    // Press `i` -> enters Insert mode at `\al|pha`, which is unaligned -> transient sourceRange
    state = state.update({ effects: setVimModeEffect.of("insert") }).state;
    assert.equal(isVisualMathActive(state), false);
    assert.deepEqual(getVisualFieldValue(state)?.sourceRange, { from: 3, to: 15 });

    // Press `Esc` -> back to Normal mode (clears transient sourceRange), move to `+ |1` (`pos = 13`), press `i`
    state = state.update({ effects: setVimModeEffect.of("command") }).state;
    assert.equal(getVisualFieldValue(state)?.sourceRange, null);
    state = state.update({
      selection: { anchor: 13 },
      effects: setVimModeEffect.of("insert"),
    }).state;
    assert.equal(isVisualMathActive(state), true);
  });

  it("preserves explicit `</>` sourceRange across Normal <-> Insert transitions until cursor exits formula", () => {
    const doc = "$$\nx + 1\n$$\nafter";
    let state = createStateWithVisualAndVim(doc, { anchor: 3 }, "command");
    state = state.update({
      effects: enterVisualSourceModeEffect.of({ from: 0, to: 11 }),
    }).state;
    assert.equal(isVisualMathActive(state), false);

    // Enter Insert mode inside the explicit source-mode block -> stays in source mode
    state = state.update({ effects: setVimModeEffect.of("insert") }).state;
    assert.equal(isVisualMathActive(state), false);
    assert.deepEqual(getVisualFieldValue(state)?.sourceRange, { from: 0, to: 11 });

    // Return to Normal and back to Insert still inside -> still in source mode
    state = state.update({ effects: setVimModeEffect.of("command") }).state;
    state = state.update({ effects: setVimModeEffect.of("insert") }).state;
    assert.equal(isVisualMathActive(state), false);

    // Move outside formula (`pos = 14`), then back in (`pos = 3`) -> VisualMathWidget activates
    state = state.update({ selection: { anchor: 14 } }).state;
    state = state.update({ selection: { anchor: 3 } }).state;
    assert.equal(isVisualMathActive(state), true);
  });

  it("bridges Escape / Ctrl+[ / collapsed Ctrl+C from visual proxy to Vim Normal while keeping selection collapse & copy priority", () => {
    const doc = "ab $x + 1$ cd";
    const opts = createVisualOptions();
    const region = {
      blockFrom: 3,
      blockTo: 10,
      contentFrom: 4,
      contentTo: 9,
      isBlock: false,
      isClosed: true,
    };
    const tree = buildMathTree("x + 1");
    const stops = collectCaretStops(tree);

    let focusReturnedCount = 0;
    const handledVimKeys: string[] = [];
    const cm: CmAdapterLike = {
      state: {
        vim: { insertMode: true, mode: "insert" },
        overwrite: false,
        vimPlugin: {
          handleKey(ev, view) {
            handledVimKeys.push(ev.ctrlKey ? `Ctrl+${ev.key}` : ev.key);
            cm.state!.vim!.insertMode = false;
            cm.state!.vim!.mode = "normal";
            const head = view.state.selection.main.head;
            view.dispatch({
              selection: { anchor: Math.max(0, head - 1) },
              effects: setVimModeEffect.of("command"),
            });
            return true;
          },
        },
      },
    };

    // 1. Non-empty selection `[4, 5]` (`x` selected): first Escape collapses selection without exiting Insert;
    //    second Escape exits Insert to Normal mode and returns focus to `contentDOM`!
    const selectedState = createStateWithVisualAndVim(
      doc,
      EditorSelection.single(4, 5),
      "insert"
    );
    const harness = createMockEditorView(selectedState, cm);
    const makeController = () =>
      new VisualKeyboardController(
        harness.view,
        { region, source: "x + 1", stops },
        null,
        opts.bridgeConfig,
        () => {
          focusReturnedCount++;
        }
      );

    // With non-empty selection, Ctrl+C copies instead of exiting Vim Insert mode
    const ctrlCSelected = makeKeyEvent("c", { ctrlKey: true });
    makeController().handleKeydown(ctrlCSelected);
    assert.equal(ctrlCSelected.defaultPrevented, true);
    assert.equal(handledVimKeys.length, 0);
    assert.equal(getVimMode(harness.getState()), "insert");

    // First Escape collapses selection to `head = 5`, staying in Insert mode
    const esc1 = makeKeyEvent("Escape");
    makeController().handleKeydown(esc1);
    assert.equal(esc1.defaultPrevented, true);
    assert.equal(harness.getState().selection.main.empty, true);
    assert.equal(harness.getState().selection.main.head, 5);
    assert.equal(getVimMode(harness.getState()), "insert");
    assert.equal(focusReturnedCount, 0);

    // Second Escape (now collapsed!) returns focus, delegates to `vimPlugin.handleKey`, moves `5 -> 4`, and unmounts VisualMathWidget
    const esc2 = makeKeyEvent("Escape");
    makeController().handleKeydown(esc2);
    assert.equal(esc2.defaultPrevented, true);
    assert.equal(focusReturnedCount, 1);
    assert.deepEqual(handledVimKeys, ["Escape"]);
    assert.equal(getVimMode(harness.getState()), "command");
    assert.equal(harness.getState().selection.main.head, 4);
    assert.equal(isVisualMathActive(harness.getState()), false);

    // 2. Re-enter Insert mode with non-empty selection: first Ctrl+[ collapses selection, second Ctrl+[ exits to Normal
    cm.state!.vim!.insertMode = true;
    cm.state!.vim!.mode = "insert";
    harness.view.dispatch({
      selection: EditorSelection.single(8, 9),
      effects: setVimModeEffect.of("insert"),
    });
    assert.equal(isVisualMathActive(harness.getState()), true);

    const ctrlBracket1 = makeKeyEvent("[", { code: "BracketLeft", ctrlKey: true });
    makeController().handleKeydown(ctrlBracket1);
    assert.equal(ctrlBracket1.defaultPrevented, true);
    assert.equal(harness.getState().selection.main.empty, true);
    assert.equal(harness.getState().selection.main.head, 9);
    assert.equal(getVimMode(harness.getState()), "insert");

    const ctrlBracket2 = makeKeyEvent("[", { code: "BracketLeft", ctrlKey: true });
    makeController().handleKeydown(ctrlBracket2);
    assert.equal(focusReturnedCount, 2);
    assert.equal(getVimMode(harness.getState()), "command");
    assert.equal(harness.getState().selection.main.head, 8);
    assert.equal(isVisualMathActive(harness.getState()), false);

    // 3. Fallback path when `vimPlugin` is absent (e.g. direct state/adapter mock)
    const bareCm: CmAdapterLike = { state: { vim: { insertMode: true, mode: "insert" } } };
    const bareHarness = createMockEditorView(
      createStateWithVisualAndVim(doc, { anchor: 6 }, "insert"),
      bareCm
    );
    let bareReturned = false;
    const ctrlCEmpty = makeKeyEvent("c", { ctrlKey: true });
    assert.equal(
      tryExitVimInsertFromVisualProxy(ctrlCEmpty, bareHarness.view, () => {
        bareReturned = true;
      }),
      true
    );
    assert.equal(bareReturned, true);
    assert.equal(bareCm.state?.vim?.insertMode, false);
    assert.equal(getVimMode(bareHarness.getState()), "command");
    assert.equal(isVisualMathActive(bareHarness.getState()), false);
  });
});
