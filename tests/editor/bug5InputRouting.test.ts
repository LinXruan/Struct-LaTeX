import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState, Facet, Transaction, TransactionSpec } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { createKeybindHijackExtension } from "../../src/editor/keybindHijack";
import {
  extractComposeCommit,
  runPostCommitMathTriggers,
} from "../../src/editor/mathTriggerRunner";
import {
  SmartInputProvider,
  tryExecuteSmartInputKeydown,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import { createDefaultRules } from "../../src/input/defaultRules";
import {
  hasModifierInCombo,
  keyboardEventToCombo,
  KeyEventLike,
  matchesKeyEventCombo,
  normalizeComboForPlatform,
  normalizeKeyCombo,
  textCharToConfirmKey,
} from "../../src/input/keybindUtils";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { TriggerRule } from "../../src/input/triggerTypes";
import { InputRule } from "../../src/input/types";

const TEST_NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting-math-begin" }),
  NodeType.define({ id: 3, name: "math" }),
  NodeType.define({ id: 4, name: "formatting-math-end" }),
  NodeType.define({ id: 5, name: "inline-code" }),
]);

function createMathAndCodeLanguage(): Language {
  const parser = new (class extends Parser {
    createParse(input: Input): PartialParse {
      const text = input.read(0, input.length);
      const buffer: number[] = [];
      let i = 0;
      while (i < text.length) {
        if (text[i] === "`") {
          const close = text.indexOf("`", i + 1);
          if (close >= 0) {
            buffer.push(5, i, close + 1, 4);
            i = close + 1;
            continue;
          }
        } else if (text[i] === "$") {
          const close = text.indexOf("$", i + 1);
          if (close >= 0) {
            buffer.push(2, i, i + 1, 4);
            if (close > i + 1) buffer.push(3, i + 1, close, 4);
            buffer.push(4, close, close + 1, 4);
            i = close + 1;
            continue;
          }
        }
        i++;
      }
      const tree = Tree.build({ buffer, nodeSet: TEST_NODE_SET, topID: 1, length: text.length });
      return {
        parsedPos: text.length,
        stoppedAt: null,
        stopAt() {},
        advance() {
          return tree;
        },
      };
    }
  })();
  return new Language(defineLanguageFacet({}), parser, [], "mock-math-code");
}

function makeMockView(doc: string, cursor: number) {
  let state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [language.of(createMathAndCodeLanguage())],
  });
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  return { view, getState: () => state };
}

function makeKeyEvent(
  key: string,
  opts: Partial<
    Pick<KeyEventLike, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code"> & {
      isComposing: boolean;
      keyCode: number;
    }
  > = {}
) {
  let prevented = false;
  let stopped = false;
  const ev = {
    key,
    code: opts.code ?? "",
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    isComposing: opts.isComposing ?? false,
    keyCode: opts.keyCode ?? 0,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
  };
  return ev as unknown as KeyboardEvent & {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
  };
}

describe("BUG 5 — CM6 Keyboard, Modifiers, Context-Aware Chords & IME Routing", () => {
  it("I-06: preserves Meta modifier on non-macOS so Win+key never impersonates unmodified or Ctrl combos", () => {
    assert.equal(normalizeKeyCombo("Meta+Backspace"), "Meta+Backspace");
    assert.equal(normalizeComboForPlatform("Meta+E", false), "Meta+E");
    assert.equal(normalizeComboForPlatform("Meta+E", true), "Mod+E");

    const winBackspace = makeKeyEvent("Backspace", { metaKey: true });
    const winTab = makeKeyEvent("Tab", { metaKey: true });
    const winSpace = makeKeyEvent(" ", { code: "Space", metaKey: true });
    const winE = makeKeyEvent("e", { metaKey: true });

    assert.equal(keyboardEventToCombo(winBackspace, false), "Meta+Backspace");
    assert.equal(keyboardEventToCombo(winTab, false), "Meta+Tab");
    assert.equal(keyboardEventToCombo(winSpace, false), "Meta+Space");
    assert.equal(keyboardEventToCombo(winE, false), "Meta+E");

    assert.equal(matchesKeyEventCombo(winBackspace, "Backspace", "Backspace", false), false);
    assert.equal(matchesKeyEventCombo(winTab, "Tab", "Tab", false), false);
    assert.equal(matchesKeyEventCombo(winSpace, "Space", "Space", false), false);
    assert.equal(matchesKeyEventCombo(winE, "Mod+E", "Tab", false), false);
    assert.equal(matchesKeyEventCombo(winE, "Ctrl+E", "Tab", false), false);

    // SmartInput must also ignore Win+Space when confirmKey is Space
    const rules: InputRule[] = [
      {
        id: "confirm-space",
        name: "Space confirm",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Space",
        trigger: "al",
        replacement: "\\alpha",
      },
    ];
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(rules),
      getDialect: () => "latex",
      isMac: false,
    };
    const h = makeMockView("$al$", 3);
    assert.equal(tryExecuteSmartInputKeydown(winSpace, h.view, provider), false);
    assert.equal(h.getState().doc.toString(), "$al$");
  });

  it("I-07: prevents Shift+Space and Shift+A from bypassing keydown to trigger unmodified confirm rules in inputHandler", () => {
    assert.equal(textCharToConfirmKey("a"), "A");
    assert.equal(textCharToConfirmKey("A"), "Shift+A");
    assert.equal(textCharToConfirmKey(" "), "Space");
    assert.equal(hasModifierInCombo("Space"), false);
    assert.equal(hasModifierInCombo("+"), false);
    assert.equal(hasModifierInCombo("Shift+Space"), true);
    assert.equal(hasModifierInCombo("Shift+A"), true);

    const rules: InputRule[] = [
      {
        id: "confirm-space",
        name: "Space confirm",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Space",
        trigger: "al",
        replacement: "\\alpha",
      },
      {
        id: "confirm-a",
        name: "A confirm",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "A",
        trigger: "bt",
        replacement: "\\beta",
      },
      {
        id: "auto-cap-a",
        name: "Auto xA",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "xA",
        replacement: "\\mathcal{A}",
      },
    ];
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(rules),
      getDialect: () => "latex",
      isMac: false,
    };

    // Shift+Space: keydown declines, subsequent inputHandler(" ") must NOT trigger confirmKey "Space"
    const hShiftSpace = makeMockView("$al$", 3);
    const shiftSpaceEv = makeKeyEvent(" ", { code: "Space", shiftKey: true });
    assert.equal(tryExecuteSmartInputKeydown(shiftSpaceEv, hShiftSpace.view, provider), false);
    assert.equal(tryExecuteSmartInputText(hShiftSpace.view, 3, " ", provider), false);
    assert.equal(hShiftSpace.getState().doc.toString(), "$al$");

    // Mobile / no-keydown path: inputHandler(" ") still triggers confirmKey "Space"
    const hMobileSpace = makeMockView("$al$", 3);
    assert.equal(tryExecuteSmartInputText(hMobileSpace.view, 3, " ", provider), true);
    assert.equal(hMobileSpace.getState().doc.toString(), "$\\alpha$");

    // Shift+A: neither keydown nor inputHandler("A") triggers confirmKey "A"
    const hShiftA = makeMockView("$bt$", 3);
    const shiftAEv = makeKeyEvent("A", { shiftKey: true });
    assert.equal(tryExecuteSmartInputKeydown(shiftAEv, hShiftA.view, provider), false);
    assert.equal(tryExecuteSmartInputText(hShiftA.view, 3, "A", provider), false);
    assert.equal(hShiftA.getState().doc.toString(), "$bt$");

    // Auto rules triggered by uppercase "A" still work after Shift+A keydown
    const hAutoA = makeMockView("$x$", 2);
    assert.equal(tryExecuteSmartInputKeydown(makeKeyEvent("A", { shiftKey: true }), hAutoA.view, provider), false);
    assert.equal(tryExecuteSmartInputText(hAutoA.view, 2, "A", provider), true);
    assert.equal(hAutoA.getState().doc.toString(), "$\\mathcal{A}$");
  });

  it("I-03: chord prefix Mod+K passes through in prose, code, and \\text{} for math-scoped chords and activates in math", () => {
    const rules: InputRule[] = [
      {
        id: "chord-math-only",
        name: "Math chord",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Mod+K M",
        trigger: "",
        replacement: "\\mathbf{$0}",
      },
    ];
    const compiled = compileRules(rules);
    assert.equal(compiled.chordPrefixes.get("Mod+K")?.length, 1);

    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
      isMac: false,
    };

    // 1. Plain prose: must NOT intercept Mod+K
    const prose = makeMockView("hello world", 5);
    const proseEv = makeKeyEvent("k", { ctrlKey: true });
    assert.equal(tryExecuteSmartInputKeydown(proseEv, prose.view, provider), false);
    assert.equal(proseEv.defaultPrevented, false);

    // 2. Inline code: must NOT intercept Mod+K
    const code = makeMockView("`code`", 3);
    const codeEv = makeKeyEvent("k", { ctrlKey: true });
    assert.equal(tryExecuteSmartInputKeydown(codeEv, code.view, provider), false);
    assert.equal(codeEv.defaultPrevented, false);

    // 3. Inside \text{...} in math: default excludeInTextMode blocks chord prefix
    const textMode = makeMockView("$\\text{hi}$", 8);
    const textModeEv = makeKeyEvent("k", { ctrlKey: true });
    assert.equal(tryExecuteSmartInputKeydown(textModeEv, textMode.view, provider), false);
    assert.equal(textModeEv.defaultPrevented, false);

    // 4. Inside math: Mod+K enters pending chord, followed by M expands
    const math = makeMockView("$x+$", 3);
    const prefixEv = makeKeyEvent("k", { ctrlKey: true });
    assert.equal(tryExecuteSmartInputKeydown(prefixEv, math.view, provider), true);
    assert.equal(prefixEv.defaultPrevented, true);

    const stepEv = makeKeyEvent("m");
    assert.equal(tryExecuteSmartInputKeydown(stepEv, math.view, provider), true);
    assert.equal(math.getState().doc.toString(), "$x+\\mathbf{}$");
  });

  it("I-09: extractComposeCommit supports fromA < toA preedit replacements for smartInput and post-commit math triggers", () => {
    // Case 1: Pinyin preedit "yan" replaced by "￥" in prose -> triggers math entry
    const startProse = EditorState.create({
      doc: "你好yan",
      selection: { anchor: 5 },
      extensions: [language.of(createMathAndCodeLanguage())],
    });
    const proseTr = startProse.update({
      changes: { from: 2, to: 5, insert: "￥" },
      selection: { anchor: 3 },
      annotations: Transaction.userEvent.of("input.type.compose"),
    });
    const proseUpdate = {
      docChanged: true,
      startState: startProse,
      state: proseTr.state,
      changes: proseTr.changes,
      transactions: [proseTr],
      view: { composing: false },
    } as unknown as ViewUpdate;

    const proseCommit = extractComposeCommit(proseUpdate);
    assert.ok(proseCommit);
    assert.equal(proseCommit.insertFrom, 2);
    assert.equal(proseCommit.replaceTo, 5);
    assert.equal(proseCommit.inserted, "￥");
    assert.equal(proseCommit.preCommitState.doc.toString(), "你好");
    assert.equal(proseCommit.preCommitState.selection.main.head, 2);

    // Verify default "￥" rule resolves cleanly against preCommitState
    const defaultProvider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(createDefaultRules("zh")),
      getDialect: () => "latex",
    };
    const hProse = makeMockView(proseTr.state.doc.toString(), 3);
    // Simulate smartInput compose handler using preCommitState
    const hPre = makeMockView(proseCommit.preCommitState.doc.toString(), proseCommit.insertFrom);
    assert.equal(tryExecuteSmartInputText(hPre.view, proseCommit.insertFrom, proseCommit.inserted, defaultProvider), true);
    assert.equal(hPre.getState().doc.toString(), "你好 $$");
    assert.equal(hProse.getState().doc.toString(), "你好￥");

    // Case 2: Preedit replacement inside math triggers post-commit math trigger (e.g. "。" -> jump)
    const startMath = EditorState.create({
      doc: "$x+juhao$",
      selection: { anchor: 8 },
      extensions: [language.of(createMathAndCodeLanguage())],
    });
    const mathTr = startMath.update({
      changes: { from: 3, to: 8, insert: "。" },
      selection: { anchor: 4 },
      annotations: Transaction.userEvent.of("input.type.compose"),
    });
    const mathUpdate = {
      docChanged: true,
      startState: startMath,
      state: mathTr.state,
      changes: mathTr.changes,
      transactions: [mathTr],
      view: { composing: false },
    } as unknown as ViewUpdate;

    const mathCommit = extractComposeCommit(mathUpdate);
    assert.ok(mathCommit);
    assert.equal(mathCommit.preCommitState.doc.toString(), "$x+$");

    const triggerRules: TriggerRule[] = [
      {
        id: "jump-cn-period",
        name: "CN period jump",
        group: "test",
        type: "text",
        enabled: true,
        trigger: "。",
      },
    ];
    const compiledTriggers = compileTriggerRules(triggerRules);
    let dispatchedDeleteBefore = -1;
    const mockPostView = {
      state: mathTr.state,
      composing: false,
    } as unknown as EditorView;

    const triggered = runPostCommitMathTriggers(
      mockPostView,
      mathCommit.preCommitState,
      mathCommit.insertFrom,
      mathCommit.inserted,
      {
        isEnabled: () => true,
        getTriggerRules: () => compiledTriggers,
      },
      (ctx) => {
        dispatchedDeleteBefore = ctx.docDeleteBefore;
        return true;
      }
    );
    assert.equal(triggered, true);
    assert.equal(dispatchedDeleteBefore, 1);

    // Case 3: Plugin userEvent transactions in the same update remain ignored to prevent re-trigger loops
    const pluginTr = proseTr.state.update({
      annotations: Transaction.userEvent.of("struct-latex.input"),
    });
    const pluginUpdate = {
      docChanged: true,
      startState: startProse,
      state: pluginTr.state,
      changes: proseTr.changes,
      transactions: [proseTr, pluginTr],
      view: { composing: false },
    } as unknown as ViewUpdate;
    assert.equal(extractComposeCommit(pluginUpdate), null);
  });

  it("I-13: smartInput and keybindHijack ignore keyCode === 229 IME composition events", () => {
    const rules: InputRule[] = [
      {
        id: "confirm-tab",
        name: "Tab confirm",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Tab",
        trigger: "al",
        replacement: "\\alpha",
      },
    ];
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(rules),
      getDialect: () => "latex",
      isMac: false,
    };

    const h = makeMockView("$al$", 3);
    const ime229Ev = makeKeyEvent("Tab", { code: "Tab", isComposing: false, keyCode: 229 });
    assert.equal(tryExecuteSmartInputKeydown(ime229Ev, h.view, provider), false);
    assert.equal(ime229Ev.defaultPrevented, false);
    assert.equal(h.getState().doc.toString(), "$al$");

    // Verify keybindHijack extension ignores keyCode === 229
    let hijackCalled = false;
    const ext = createKeybindHijackExtension({
      isEnabled: () => true,
      getKeybind: () => "Tab",
      defaultKeybind: "Tab",
      isMac: false,
      run: () => {
        hijackCalled = true;
        return true;
      },
    });
    // Extract the domEventHandlers ViewPlugin facet from the state
    type PluginEntry = { plugin: { domEventHandlers?: { keydown?: (ev: KeyboardEvent, v: EditorView) => boolean | void } } };
    const probe = EditorView.domEventHandlers({}) as unknown as { extension: Array<{ facet: Facet<unknown, readonly PluginEntry[]> }> };
    const st = EditorState.create({ doc: "$al$", extensions: [ext] });
    const entries = st.facet(probe.extension[0].facet);
    const keydownHandler = entries.map((e) => e.plugin.domEventHandlers?.keydown).find(Boolean);
    assert.ok(keydownHandler);

    const hijackEv = makeKeyEvent("Tab", { code: "Tab", isComposing: false, keyCode: 229 });
    const handled = keydownHandler(hijackEv, h.view);
    assert.equal(handled, false);
    assert.equal(hijackCalled, false);
    assert.equal(hijackEv.defaultPrevented, false);
  });
});
